//! Explicit opt-in cloud operations for the background controller. No tokens,
//! passwords or signed URLs are stored in the library or included in errors.
mod range;
mod storage;
mod sync;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::{
    StatusCode, Url,
    blocking::{Client, RequestBuilder, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    io::Read,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

const NETWORK: &str = "Cloud request failed. Check your connection and retry.";
const INVALID: &str = "Invalid cloud response.";
const LOGIN: &str = "Cloud session expired. Sign in again.";

fn origin(value: &str) -> Result<String, String> {
    let url = Url::parse(value).map_err(|_| "Invalid cloud origin.")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Configure an HTTPS cloud origin.".into());
    }
    Ok(url.origin().ascii_serialization())
}

// Filter privileged configuration mistakes only. Supabase and the Worker
// authenticate requests, never authorization decisions based on client claims.
fn public_key(value: &str) -> bool {
    if let Some(key) = value.strip_prefix("sb_publishable_") {
        return !key.is_empty();
    }
    value
        .split('.')
        .nth(1)
        .and_then(|p| URL_SAFE_NO_PAD.decode(p).ok())
        .and_then(|p| serde_json::from_slice::<Value>(&p).ok())
        .is_some_and(|p| p["role"] == "anon")
}

fn valid_id(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}
fn owned(owner: &str, id: &str, key: &str, kind: &str) -> bool {
    valid_id(owner)
        && valid_id(id)
        && key
            .strip_prefix(&format!("users/{owner}/tracks/{id}/{kind}."))
            .is_some_and(|ext| match kind {
                "audio" => matches!(
                    ext,
                    "mp3"
                        | "m4a"
                        | "m4b"
                        | "aac"
                        | "wav"
                        | "wave"
                        | "ogg"
                        | "oga"
                        | "opus"
                        | "flac"
                        | "webm"
                        | "weba"
                        | "mp4"
                ),
                "artwork" => matches!(ext, "jpg" | "jpeg" | "png" | "webp" | "gif"),
                _ => false,
            })
}

fn signed(value: &str, key: &str) -> Result<Url, String> {
    let url = Url::parse(value).map_err(|_| INVALID)?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || !url
            .host_str()
            .is_some_and(|h| h.ends_with(".r2.cloudflarestorage.com"))
        || !url.path().ends_with(&format!("/{key}"))
        || !url
            .query_pairs()
            .any(|(k, v)| k == "X-Amz-Signature" && !v.is_empty())
    {
        return Err(INVALID.into());
    }
    Ok(url)
}

fn check(response: Response) -> Result<Response, String> {
    match response.status() {
        status if status.is_success() => Ok(response),
        StatusCode::UNAUTHORIZED => Err(LOGIN.into()),
        status => Err(format!("Cloud service returned {status}.")),
    }
}
fn read_json<T: serde::de::DeserializeOwned>(response: Response) -> Result<T, String> {
    const MAX: u64 = 8 * 1024 * 1024;
    let mut bytes = Vec::new();
    check(response)?
        .take(MAX + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| NETWORK)?;
    if bytes.len() as u64 > MAX {
        return Err("Cloud response exceeds size limit.".into());
    }
    serde_json::from_slice(&bytes).map_err(|_| INVALID.into())
}

struct Config {
    client: Client,
    base: String,
    key: String,
    worker: String,
}
impl Config {
    fn load() -> Result<Self, String> {
        let env = |name: &str| {
            std::env::var(name).map_err(|_| format!("Set {name} to enable cloud access."))
        };
        let key = env("GMUSIC_SUPABASE_ANON_KEY")?;
        if !public_key(&key) {
            return Err("Use only a Supabase publishable or anonymous key.".into());
        }
        Ok(Self {
            client: Client::builder()
                .https_only(true)
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(5))
                .timeout(Duration::from_secs(15))
                .build()
                .map_err(|_| NETWORK)?,
            base: origin(&env("GMUSIC_SUPABASE_URL")?)?,
            worker: origin(&env("GMUSIC_WORKER_URL")?)?,
            key,
        })
    }
    fn auth(&self, path: &str) -> RequestBuilder {
        self.client
            .post(format!("{}/auth/v1/{path}", self.base))
            .header("apikey", &self.key)
    }
    fn token(&self, grant: &str, body: Value) -> Result<Token, String> {
        let response = self
            .auth(&format!("token?grant_type={grant}"))
            .json(&body)
            .send()
            .map_err(|_| NETWORK)?;
        let token: Token = read_json(response)?;
        if !valid_id(&token.user.id)
            || token.access_token.is_empty()
            || token.refresh_token.is_empty()
            || token.expires_in == 0
        {
            return Err(INVALID.into());
        }
        Ok(token)
    }
}
#[derive(Deserialize)]
struct User {
    id: String,
}
#[derive(Deserialize)]
struct Token {
    user: User,
    access_token: String,
    refresh_token: String,
    expires_in: u64,
}
struct Session {
    cfg: Config,
    owner: String,
    token: Mutex<Option<(Instant, Token)>>,
}

pub struct Cloud {
    session: Arc<Session>,
}

impl Cloud {
    pub fn login(email: &str, password: &str) -> Result<Self, String> {
        let cfg = Config::load()?;
        let token = cfg.token(
            "password",
            json!({"email":email.trim(),"password":password}),
        )?;
        Ok(Self {
            session: Arc::new(Session {
                cfg,
                owner: token.user.id.clone(),
                token: Mutex::new(Some((Instant::now(), token))),
            }),
        })
    }
    pub fn signup(email: &str, password: &str) -> Result<String, String> {
        let cfg = Config::load()?;
        let result: Value = read_json(
            cfg.auth("signup")
                .json(&json!({"email":email.trim(),"password":password}))
                .send()
                .map_err(|_| NETWORK)?,
        )?;
        if !result["id"].is_string() && !result["user"]["id"].is_string() {
            return Err(INVALID.into());
        }
        Ok("Registration requested. Check your email, then sign in.".into())
    }
    pub fn sign_out(&mut self) -> Result<(), String> {
        let s = &self.session;
        let token = s.token.lock().map_err(|_| LOGIN)?.take();
        if let Some((_, token)) = token {
            check(
                s.cfg
                    .auth("logout?scope=local")
                    .bearer_auth(token.access_token)
                    .send()
                    .map_err(|_| NETWORK)?,
            )?;
        }
        Ok(())
    }
}
impl Drop for Cloud {
    fn drop(&mut self) {
        if let Ok(mut token) = self.session.token.lock() {
            *token = None;
        }
    }
}

impl Session {
    fn access(&self, rejected: Option<&str>) -> Result<String, String> {
        let mut lock = self.token.lock().map_err(|_| LOGIN)?;
        let (issued, token) = lock.as_mut().ok_or(LOGIN)?;
        if issued.elapsed().as_secs() + 30 >= token.expires_in
            || Some(token.access_token.as_str()) == rejected
        {
            let next = self.cfg.token(
                "refresh_token",
                json!({"refresh_token":token.refresh_token}),
            )?;
            if next.user.id != self.owner {
                *lock = None;
                return Err(LOGIN.into());
            }
            *issued = Instant::now();
            *token = next;
        }
        Ok(token.access_token.clone())
    }
    fn send(&self, request: impl Fn() -> RequestBuilder) -> Result<Response, String> {
        let token = self.access(None)?;
        let mut response = request().bearer_auth(&token).send().map_err(|_| NETWORK)?;
        if response.status() == StatusCode::UNAUTHORIZED {
            response = request()
                .bearer_auth(self.access(Some(&token))?)
                .send()
                .map_err(|_| NETWORK)?;
        }
        check(response)
    }
    fn worker(&self, route: &str, body: Value) -> Result<Value, String> {
        read_json(self.send(|| {
            self.cfg
                .client
                .post(format!("{}/api/audio/{route}", self.cfg.worker))
                .json(&body)
        })?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_accepts_configured_https_origins_and_public_keys() {
        assert!(origin("https://demo.supabase.co/").is_ok());
        for invalid in [
            "http://example.org",
            "https://user@example.org",
            "https://example.org/a",
            "https://example.org?key=123",
        ] {
            assert!(origin(invalid).is_err());
        }
        assert!(public_key("sb_publishable_example"));
        assert!(!public_key("sb_secret_example"));
        assert!(!public_key("a.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.b"));
    }
    #[test]
    fn signed_links_must_address_the_owned_object() {
        let key = "users/owner/tracks/song/audio.mp3";
        assert!(owned("owner", "song", key, "audio"));
        assert!(!owned("other", "song", key, "audio"));
        assert!(!owned("owner", "other", key, "audio"));
        assert!(!owned(
            "owner",
            "song",
            "users/owner/tracks/song/audio.mp3?token=x",
            "audio"
        ));
        let url =
            format!("https://bucket.account.r2.cloudflarestorage.com/{key}?X-Amz-Signature=x");
        assert!(signed(&url, key).is_ok());
        assert!(
            signed(
                &url.replace("bucket.account.r2.cloudflarestorage.com", "evil.example"),
                key
            )
            .is_err()
        );
        assert!(signed(&url.replace("/song/", "/other/"), key).is_err());
    }
}

#[cfg(test)]
mod fixture;

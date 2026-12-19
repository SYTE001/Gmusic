use super::{
    Cloud, INVALID, LOGIN, NETWORK, Session, check, owned,
    range::{Fetch, Ranged},
    signed, valid_id,
};
use crate::{
    audio::{Failure, Input},
    persistence::{models::TrackDto, repository},
};
use reqwest::{
    StatusCode, Url,
    blocking::Body,
    header::{CONTENT_RANGE, ETAG, IF_MATCH, RANGE},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    fs::File,
    io::{self, Read},
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};
use symphonia::core::io::MediaSource;

struct Storage {
    session: Arc<Session>,
    key: String,
    len: u64,
    link: Option<(Url, Instant)>,
    etag: Option<String>,
}

impl MediaSource for Ranged<Storage> {
    fn is_seekable(&self) -> bool {
        true
    }
    fn byte_len(&self) -> Option<u64> {
        Some(self.len)
    }
}

impl Storage {
    fn url(&mut self) -> Result<Url, String> {
        if self.session.token.lock().map_err(|_| LOGIN)?.is_none() {
            return Err(LOGIN.into());
        }
        if let Some((url, until)) = &self.link
            && *until > Instant::now()
        {
            return Ok(url.clone());
        }
        let data = self
            .session
            .worker("play-url", json!({"objectKey":self.key}))?;
        if data["objectKey"] != self.key {
            return Err(INVALID.into());
        }
        let url = signed(data["url"].as_str().ok_or(INVALID)?, &self.key)?;
        let ttl = data["expiresIn"]
            .as_u64()
            .filter(|v| (1..=3600).contains(v))
            .ok_or(INVALID)?;
        self.link = Some((
            url.clone(),
            Instant::now() + Duration::from_secs(ttl.saturating_sub(10)),
        ));
        Ok(url)
    }
}

impl Fetch for Storage {
    fn fetch(&mut self, start: u64, end: u64) -> io::Result<Vec<u8>> {
        for attempt in 0..2 {
            let url = self.url().map_err(io::Error::other)?;
            let mut request = self
                .session
                .cfg
                .client
                .get(url)
                .header(RANGE, format!("bytes={start}-{end}"));
            if let Some(tag) = &self.etag {
                request = request.header(IF_MATCH, tag);
            }
            let response = request.send().map_err(|_| io::Error::other(NETWORK))?;
            if attempt == 0
                && matches!(
                    response.status(),
                    StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
                )
            {
                self.link = None;
                continue;
            }
            let range = format!("bytes {start}-{end}/{}", self.len);
            if response.status() != StatusCode::PARTIAL_CONTENT
                || response
                    .headers()
                    .get(CONTENT_RANGE)
                    .and_then(|h| h.to_str().ok())
                    != Some(&range)
            {
                return Err(io::Error::other(
                    "Cloud storage did not return the requested audio range.",
                ));
            }
            let etag = response
                .headers()
                .get(ETAG)
                .and_then(|h| h.to_str().ok())
                .ok_or_else(|| io::Error::other(INVALID))?;
            if self.etag.as_ref().is_some_and(|old| old != etag) {
                return Err(io::Error::other("Cloud audio changed during playback."));
            }
            self.etag = Some(etag.to_owned());
            let mut bytes = Vec::with_capacity((end - start + 1) as usize);
            response
                .take(end - start + 2)
                .read_to_end(&mut bytes)
                .map_err(|_| io::Error::other(NETWORK))?;
            return Ok(bytes);
        }
        Err(io::Error::other(NETWORK))
    }
}

fn verified(value: &Value, key: &str, size: u64, mime: &str) -> bool {
    value["verified"] == true
        && value["objectKey"] == key
        && value["size"] == size
        && value["contentType"] == mime
}

impl Cloud {
    /// The controller resolves a permitted local source first. Constructing a
    /// fallback is inert. A new link is minted only when the decoder reads.
    pub fn input(&self, track: &TrackDto) -> Option<Input> {
        let key = track.object_key.clone()?;
        if !owned(&self.session.owner, &track.id, &key, "audio") || track.file_size <= 0 {
            return None;
        }
        let len = track.file_size as u64;
        let session = self.session.clone();
        Some(Input {
            extension: key.rsplit('.').next()?.to_owned(),
            open: Arc::new(move || {
                let mut source = Storage {
                    session: session.clone(),
                    key: key.clone(),
                    len,
                    link: None,
                    etag: None,
                };
                source.url().map_err(|_| Failure::Network)?;
                Ok(Box::new(Ranged::new(source, len)))
            }),
        })
    }

    /// Only called for an explicitly selected local file. Use a conditional
    /// PUT so a stale client cannot replace an existing object.
    pub fn upload(&mut self, conn: &mut Connection, id: &str) -> Result<String, String> {
        self.bind(conn)?;
        let mut track = repository::get_track(conn, id)?.ok_or("Unknown track.")?;
        track.validate()?;
        if !valid_id(id) || track.object_key.is_some() {
            return Err("Choose an unlinked local audio file.".into());
        }
        let (path, file): (std::path::PathBuf, Box<dyn MediaSource>) =
            match track.access_mode.as_str() {
                "desktop-path" => {
                    let path = crate::artwork::validate_safe_audio_path(Path::new(
                        track
                            .desktop_path
                            .as_deref()
                            .ok_or("Relink this track first.")?,
                    ))?;
                    let file = File::open(&path).map_err(|_| "Could not open audio file.")?;
                    (path, Box::new(file))
                }
                "stored-copy" => {
                    let db = conn.path().ok_or("No local database path.")?;
                    let file = crate::library::managed(Path::new(db), id)
                        .map_err(|_| "Missing local audio copy.")?;
                    (Path::new(&track.file_name).to_owned(), file)
                }
                _ => return Err("Choose an unlinked local audio file.".into()),
            };
        let name = path
            .file_name()
            .and_then(|v| v.to_str())
            .ok_or("Invalid filename.")?;
        let extension = path
            .extension()
            .and_then(|v| v.to_str())
            .ok_or("Missing extension.")?
            .to_ascii_lowercase();
        let mime = crate::mime_type_for_path(&path);
        if mime.is_empty() {
            return Err("Unsupported file type.".into());
        }
        let size = file.byte_len().ok_or("Unknown audio size.")?;
        if size == 0 || size as i64 != track.file_size {
            return Err("Local audio changed. Relink before uploading.".into());
        }
        let version = self.upload_version(conn, &track)?;
        let s = &self.session;
        let spec = s.worker(
            "upload-url",
            json!({"kind":"audio","trackId":id,"fileName":name,"sizeBytes":size,"mimeType":mime}),
        )?;
        let key = format!("users/{}/tracks/{id}/audio.{extension}", s.owner);
        if spec["objectKey"] != key
            || spec["requiredHeaders"]["content-type"] != mime
            || spec["kind"] != "audio"
        {
            return Err(INVALID.into());
        }
        let intent = spec["uploadIntent"]
            .as_str()
            .filter(|v| !v.is_empty())
            .ok_or(INVALID)?;
        let url = signed(spec["uploadUrl"].as_str().ok_or(INVALID)?, &key)?;
        let response = s
            .cfg
            .client
            .put(url)
            .timeout(Duration::from_secs(120))
            .header("content-type", mime)
            .header("if-none-match", "*")
            .body(Body::sized(file, size))
            .send()
            .map_err(|_| NETWORK)?;
        check(response)?;
        let result=s.worker("complete",json!({"uploadIntent":intent,"objectKey":key,"trackId":id,"sizeBytes":size,"mimeType":mime}))?;
        if !verified(&result, &key, size, mime) {
            return Err("Cloud upload could not be verified.".into());
        }
        track.object_key = Some(key);
        track.mime_type = mime.to_owned();
        track.storage_provider = Some("r2".into());
        track.cloud_status = Some("ready".into());
        track.last_synced_at = Some(repository::now_ms());
        self.link_upload(conn, &track, version.as_deref())?;
        repository::put_tracks(conn, &[track])?;
        Ok("Audio uploaded and verified.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn completion_requires_matching_size_type_key_and_confirmation() {
        let verified_body =
            json!({"verified":true,"objectKey":"owned","contentType":"audio/mpeg","size":500});
        assert!(verified(&verified_body, "owned", 500, "audio/mpeg"));
        for field in ["verified", "objectKey", "contentType", "size"] {
            let mut incomplete = verified_body.clone();
            incomplete[field] = Value::Null;
            assert!(!verified(&incomplete, "owned", 500, "audio/mpeg"));
        }
    }
}

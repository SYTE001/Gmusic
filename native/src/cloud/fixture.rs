//! Offline protocol tests. Credentials, responses and library are synthetic.
use super::*;
use crate::persistence::repository;
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    thread,
};

fn fixture(script: Vec<(&'static str, u16, Value)>) -> (Cloud, thread::JoinHandle<Vec<String>>) {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", server.local_addr().unwrap());
    let worker = thread::spawn(move || {
        let mut requests = Vec::new();
        for (expected, status, payload) in script {
            let (mut socket, _) = server.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut reader = BufReader::new(&socket);
            let mut header = String::new();
            while !header.ends_with("\r\n\r\n") {
                assert!(reader.read_line(&mut header).unwrap() > 0);
            }
            assert!(header.starts_with(expected), "Unexpected request {header}");
            let size = header
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length: ")?
                        .parse::<usize>()
                        .ok()
                })
                .unwrap_or(0);
            let mut body = vec![0; size];
            reader.read_exact(&mut body).unwrap();
            requests.push(header + &String::from_utf8(body).unwrap());
            let json = payload.to_string();
            write!(socket,"HTTP/1.1 {status} Fixture\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{json}",json.len()).unwrap();
        }
        requests
    });
    let cloud = Cloud {
        session: Arc::new(Session {
            cfg: Config {
                client: Client::builder()
                    .no_proxy()
                    .timeout(Duration::from_secs(3))
                    .build()
                    .unwrap(),
                base: base.clone(),
                worker: base,
                key: "public".into(),
            },
            owner: "owner".into(),
            token: Mutex::new(Some((
                Instant::now(),
                Token {
                    user: User { id: "owner".into() },
                    access_token: "first".into(),
                    refresh_token: "rotate".into(),
                    expires_in: 3600,
                },
            ))),
        }),
    };
    (cloud, worker)
}

#[test]
fn rotates_one_rejected_session_and_never_sends_the_refresh_token_to_storage() {
    let (mut cloud, worker) = fixture(vec![
        ("POST /api/audio/play-url", 401, json!({})),
        (
            "POST /auth/v1/token?grant_type=refresh_token",
            200,
            json!({"user":{"id":"owner"},"access_token":"second","refresh_token":"next","expires_in":300}),
        ),
        ("POST /api/audio/play-url", 200, json!({"ok":true})),
        ("POST /auth/v1/logout?scope=local", 200, json!({})),
    ]);
    assert_eq!(
        cloud.session.worker("play-url", json!({})).unwrap()["ok"],
        true
    );
    cloud.sign_out().unwrap();
    assert!(cloud.session.access(None).is_err());
    let requests = worker.join().unwrap();
    assert!(requests[0].contains("Bearer first"));
    assert!(requests[1].contains("rotate"));
    assert!(requests[2].contains("Bearer second"));
    assert!(!requests[2].contains("rotate"));
    assert!(!requests[2].contains("apikey"));
}

#[test]
fn repeated_pull_preserves_local_audio_and_manual_lyrics() {
    let tracks = json!([{"id":"song","user_id":"owner","title":"Song","file_name":"a.mp3","file_size":20,
      "mime_type":"audio/mpeg","artist":"A","album":"B","added_at":"2025-01-01T00:00:00Z","updated_at":"2025-01-02T00:00:00Z",
      "is_liked":true,"play_count":0,"metadata_from_filename":false,"object_key":"users/owner/tracks/song/audio.mp3"}]);
    let playlists = json!([{"id":"mix","name":"Mix","description":"","user_id":"owner","created_at":"2025-01-01T00:00:00Z","updated_at":"2025-01-01T00:00:00Z"}]);
    let membership =
        json!([{"user_id":"owner","playlist_id":"mix","track_id":"song","position":0}]);
    let lyrics = json!([{"user_id":"owner","track_id":"song","source_name":"song.txt","format":"txt","lines":[],"offset_ms":10,"skipped_lines":0,"updated_at":"2025-01-01T00:00:00Z"}]);
    let mut changed = lyrics.clone();
    changed[0]["offset_ms"] = json!(500);
    let mut script = Vec::new();
    for words in [lyrics, changed] {
        script.extend([
            ("GET /rest/v1/tracks?", 200, tracks.clone()),
            ("GET /rest/v1/playlist_tracks?", 200, membership.clone()),
            ("GET /rest/v1/playlists?", 200, playlists.clone()),
            ("GET /rest/v1/track_lyrics?", 200, words),
        ]);
    }
    let (mut cloud, worker) = fixture(script);
    let temp = tempfile::tempdir().unwrap();
    let mut db = repository::open_and_initialize_db(&temp.path().join("library.db")).unwrap();
    cloud.sync(&mut db).unwrap();
    let mut track = repository::get_track(&db, "song").unwrap().unwrap();
    track.access_mode = "desktop-path".into();
    track.desktop_path = Some("C:/fixture/a.mp3".into());
    repository::put_tracks(&mut db, &[track]).unwrap();
    let report = cloud.sync(&mut db).unwrap();
    assert!(report.contains("1 conflicting"));
    assert_eq!(repository::list_tracks(&db).unwrap().len(), 1);
    assert_eq!(
        repository::get_track(&db, "song")
            .unwrap()
            .unwrap()
            .desktop_path
            .as_deref(),
        Some("C:/fixture/a.mp3")
    );
    assert_eq!(
        repository::list_playlists(&db).unwrap()[0].track_ids,
        ["song"]
    );
    assert_eq!(
        repository::get_lyrics(&db, "song")
            .unwrap()
            .unwrap()
            .offset_ms,
        10
    );
    assert!(
        worker
            .join()
            .unwrap()
            .iter()
            .all(|req| req.contains("user_id=eq.owner"))
    );
}

#[test]
fn local_sync_shares_metadata_not_paths_or_audio() {
    let (mut cloud, worker) = fixture(vec![
        ("GET /rest/v1/tracks?", 200, json!([])),
        (
            "POST /rest/v1/tracks",
            201,
            json!([{"user_id":"owner","id":"song"}]),
        ),
        ("GET /rest/v1/playlist_tracks?", 200, json!([])),
        ("GET /rest/v1/playlists?", 200, json!([])),
        ("GET /rest/v1/track_lyrics?", 200, json!([])),
    ]);
    let dir = tempfile::tempdir().unwrap();
    let mut db = repository::open_and_initialize_db(&dir.path().join("native.db")).unwrap();
    let local = crate::persistence::models::TrackDto {
        id: "song".into(),
        title: "Edited title".into(),
        artist: "Artist".into(),
        file_name: "song.wav".into(),
        desktop_path: Some("C:/Private/song.wav".into()),
        access_mode: "desktop-path".into(),
        availability: "available".into(),
        file_size: 1234,
        is_liked: true,
        ..Default::default()
    };
    repository::put_tracks(&mut db, std::slice::from_ref(&local)).unwrap();
    cloud.sync(&mut db).unwrap();
    let requests = worker.join().unwrap();
    assert!(!requests[1].contains("Private"));
    assert!(!requests[1].contains("desktop"));
    let body: Value = serde_json::from_str(requests[1].split_once("\r\n\r\n").unwrap().1).unwrap();
    assert_eq!(body["title"], "Edited title");
    assert_eq!(body["is_liked"], true);
    assert_eq!(body["user_id"], "owner");
    assert_eq!(body["object_key"], Value::Null);
    assert_eq!(repository::get_track(&db, "song").unwrap(), Some(local));
}

#[test]
fn foreign_rows_and_service_errors_never_replace_local_records_or_expose_credentials() {
    let (mut cloud, worker) = fixture(vec![
        ("GET /rest/v1/tracks?", 200, json!([{"user_id":"other"}])),
        ("GET /rest/v1/tracks?", 500, json!({"error":"secret-value"})),
    ]);
    let dir = tempfile::tempdir().unwrap();
    let mut db = repository::open_and_initialize_db(&dir.path().join("native.db")).unwrap();
    assert_eq!(cloud.sync(&mut db).unwrap_err(), INVALID);
    let error = cloud.sync(&mut db).unwrap_err();
    assert!(!error.contains("secret-value"));
    assert!(repository::list_tracks(&db).unwrap().is_empty());
    worker.join().unwrap();
}

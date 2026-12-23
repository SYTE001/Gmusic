use gmusic_probe::{
    library::Library,
    persistence::{models::*, repository as repo},
};
#[path = "../src/migration.rs"]
mod migration;
use migration::Preview;
use serde_json::json;
use std::fs;
fn track(id: &str) -> TrackDto {
    TrackDto {
        id: id.into(),
        file_name: "Moon.wav".into(),
        title: "月".into(),
        artist: "Artist".into(),
        availability: "available".into(),
        access_mode: "stored-copy".into(),
        is_liked: true,
        ..Default::default()
    }
}
fn backup() -> serde_json::Value {
    json!({"app":"local-music","schemaVersion":1,"tracks":[track("a")],"lyrics":[],"playlists":[],"preferences":{"theme":"light","password":"ignore"}})
}
#[test]
fn portable_is_metadata_only_and_never_replaces() {
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("月.json");
    let mut l = Library::open(&root.path().join("v2")).unwrap();
    let mut data = backup();
    data["preferences"]["reducedMotion"] = json!("on");
    data["preferences"]["appearancePreset"] = json!("soft-ambient");
    data["preferences"]["visualMode"] = json!("lite");
    data["preferences"]["autoArt"] = json!(false);
    data["preferences"]["autoFetchLyrics"] = json!(false);
    data["preferences"]["showStartupAnimation"] = json!(false);
    data["preferences"]["artworkTint"] = json!(false);
    data["preferences"]["miniPlayerMode"] = json!("expanded");
    data["preferences"]["lyricsStyle"] = json!("line");
    data["preferences"]["lyricFontSize"] = json!(36);
    data["preferences"]["lyricLineSpacing"] = json!(1.9);
    data["tracks"][0]["desktopPath"] = json!("C:/unexpected.wav");
    fs::write(&file, data.to_string()).unwrap();
    let p = Preview::read(&l, &file).unwrap();
    assert!(repo::list_tracks(&l.db).unwrap().is_empty());
    p.apply(&mut l).unwrap();
    let t = l.track("a").unwrap();
    assert!(t.desktop_path.is_none() && t.is_liked && t.availability == "missing");
    assert!(Preview::read(&l, &file).is_err());
    let prefs = repo::get_pref_json(&l.db, "nativeAppearance")
        .unwrap()
        .unwrap();
    assert_eq!(prefs["light"], true);
    assert_eq!(prefs["reduced"], "on");
    assert!(prefs.get("password").is_none());
    let exported = root.path().join("out.json");
    migration::export(&l, &exported).unwrap();
    let data: serde_json::Value = serde_json::from_slice(&fs::read(&exported).unwrap()).unwrap();
    assert_eq!(data["preferences"]["reducedMotion"], "on");
    assert!(migration::export(&l, &exported).is_err());
    let mut target = Library::open(&root.path().join("empty")).unwrap();
    Preview::read(&target, &exported)
        .unwrap()
        .apply(&mut target)
        .unwrap();
    let restored = repo::get_pref_json(&target.db, "nativeAppearance")
        .unwrap()
        .unwrap();
    assert_eq!(restored["ambient"], true);
    assert_eq!(restored["visualMode"], "lite");
    assert_eq!(restored["autoArt"], false);
    assert_eq!(restored["autoLyrics"], false);
    assert_eq!(restored["artTint"], false);
    assert_eq!(restored["startupAnimation"], false);
    assert_eq!(restored["dockMode"], "Expanded");
    assert_eq!(restored["lineByLine"], true);
    assert_eq!(restored["size"], 36);
    assert_eq!(restored["lyricSpacing"], 1.9);
    assert_eq!(restored["reduced"], "on");
    assert!(
        !fs::read_to_string(exported)
            .unwrap()
            .contains("desktopPath")
    );
}
#[test]
fn import_honors_local_discovery_opt_out_at_confirmation() {
    let root = tempfile::tempdir().unwrap();
    let mut target = Library::open(&root.path().join("empty")).unwrap();
    let file = root.path().join("v1.json");
    let mut data = backup();
    data["preferences"]["autoFetchLyrics"] = json!(true);
    fs::write(&file, data.to_string()).unwrap();
    let preview = Preview::read(&target, &file).unwrap();
    repo::put_pref_json(
        &mut target.db,
        "nativeAppearance",
        &json!({"autoArt":false,"autoLyrics":false}),
    )
    .unwrap();
    preview.apply(&mut target).unwrap();
    let p = repo::get_pref_json(&target.db, "nativeAppearance")
        .unwrap()
        .unwrap();
    assert_eq!(p["autoArt"], false);
    assert_eq!(p["autoLyrics"], false);
    assert_eq!(p["lineByLine"], true);
}
#[test]
fn invalid_backup_and_late_conflict_leave_target_intact() {
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("bad.json");
    let mut l = Library::open(&root.path().join("v2")).unwrap();
    for bad in [
        json!({"tracks":[track("a"),track("a")]}),
        json!({"schemaVersion":99}),
        json!({"lyrics":[{"trackId":"other"}]}),
        json!({"app":"other"}),
    ] {
        let mut data = backup();
        for (k, v) in bad.as_object().unwrap() {
            data[k] = v.clone()
        }
        fs::write(&file, data.to_string()).unwrap();
        assert!(Preview::read(&l, &file).is_err());
    }
    fs::write(&file, backup().to_string()).unwrap();
    let p = Preview::read(&l, &file).unwrap();
    repo::put_tracks(&mut l.db, &[track("preserve")]).unwrap();
    assert!(p.apply(&mut l).is_err());
    assert_eq!(repo::list_tracks(&l.db).unwrap(), vec![track("preserve")]);
}
#[test]
fn closed_v1_copy_keeps_order_art_audio_lyrics_and_original() {
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("gmusic.sqlite3");
    let mut l = Library::open(&root.path().join("v2")).unwrap();
    let mut db = repo::open_and_initialize_db(&file).unwrap();
    db.execute("UPDATE migration_state SET authority='sqlite'", [])
        .unwrap();
    repo::put_tracks(&mut db, &[track("a"), track("b")]).unwrap();
    repo::put_playlist(
        &mut db,
        &PlaylistDto {
            id: "p".into(),
            name: "Mix".into(),
            track_ids: vec!["b".into(), "a".into()],
            ..Default::default()
        },
    )
    .unwrap();
    repo::put_lyrics(
        &mut db,
        &TrackLyricsDto {
            track_id: "a".into(),
            format: "lrc".into(),
            source_name: "manual".into(),
            offset_ms: -280,
            lines: vec![gmusic_probe::lyrics::Line {
                text: "hello".into(),
                time_ms: Some(100),
                ..Default::default()
            }],
            ..Default::default()
        },
    )
    .unwrap();
    let mut audio=b"RIFF\x24\x10\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\0\x10\0\0".to_vec();
    audio.resize(4140, 0);
    repo::put_audio_blob(&mut db, "a", "audio/wav", &audio).unwrap();
    repo::put_artwork(
        &mut db,
        &root.path().join("artwork-v1"),
        "a",
        include_bytes!("../../public/brand/logo-mark.png"),
        None,
    )
    .unwrap();
    repo::put_pref_json(
        &mut db,
        "playback",
        &json!({"queueTrackIds":["b","a"],"queueIndex":1,"positionMs":200}),
    )
    .unwrap();
    drop(db);
    let before = fs::read(&file).unwrap();
    fs::write(root.path().join("gmusic.sqlite3-wal"), "pending").unwrap();
    assert!(Preview::read(&l, &file).is_err());
    fs::remove_file(root.path().join("gmusic.sqlite3-wal")).unwrap();
    let p = Preview::read(&l, &file).unwrap();
    println!("{}", p.summary);
    p.apply(&mut l).unwrap();
    assert_eq!(before, fs::read(&file).unwrap());
    assert_eq!(
        repo::list_playlists(&l.db).unwrap()[0].track_ids,
        ["b", "a"]
    );
    assert_eq!(
        repo::get_lyrics(&l.db, "a").unwrap().unwrap().offset_ms,
        -280
    );
    assert!(repo::get_artwork(&l.db, &l.art, "a").unwrap().is_some());
    assert_eq!(l.session().unwrap().position_ms, 200);
    assert_eq!(repo::get_audio_blob(&l.db, "a").unwrap().unwrap().1, audio);
    let src = gmusic_probe::library::managed(&l.root.join("native.sqlite3"), "a").unwrap();
    let mut reader =
        gmusic_probe::decode::Reader::open(src, "wav", std::time::Duration::ZERO).unwrap();
    assert!(reader.packet().unwrap().is_some());
    assert_eq!(l.track("b").unwrap().availability, "missing");
    let wav = root.path().join("relink.wav");
    fs::write(&wav, audio).unwrap();
    gmusic_probe::import::relink(&mut l.db, "b", &wav).unwrap();
    assert_eq!(l.track("b").unwrap().availability, "available");
}
#[test]
fn full_database_rolls_back_then_retries_large_library() {
    let root = tempfile::tempdir().unwrap();
    let mut l = Library::open(&root.path().join("v2")).unwrap();
    let path = root.path().join("large.json");
    let mut data = backup();
    data["tracks"] = json!(
        (0..10000)
            .map(|i| track(&i.to_string()))
            .collect::<Vec<_>>()
    );
    fs::write(&path, data.to_string()).unwrap();
    let p = Preview::read(&l, &path).unwrap();
    l.db.execute_batch("PRAGMA main.max_page_count=1").unwrap();
    let err = p.apply(&mut l).unwrap_err();
    assert!(err.contains("full"), "{err}");
    assert!(repo::list_tracks(&l.db).unwrap().is_empty());
    l.db.execute_batch("PRAGMA main.max_page_count=1000000")
        .unwrap();
    Preview::read(&l, &path).unwrap().apply(&mut l).unwrap();
    assert_eq!(repo::list_tracks(&l.db).unwrap().len(), 10000);
}
#[test]
fn older_schema_only_migrates_on_copy_and_rejects_indexeddb() {
    let root = tempfile::tempdir().unwrap();
    let mut l = Library::open(&root.path().join("v2")).unwrap();
    let path = root.path().join("old.sqlite3");
    let mut db = rusqlite::Connection::open(&path).unwrap();
    gmusic_probe::persistence::schema::apply_migrations_up_to(&mut db, 1, &[]).unwrap();
    db.execute(
        "INSERT INTO migration_state(id,authority) VALUES(1,'indexeddb')",
        [],
    )
    .unwrap();
    drop(db);
    assert!(Preview::read(&l, &path).is_err());
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("UPDATE migration_state SET authority='sqlite'")
        .unwrap();
    drop(db);
    let before = fs::read(&path).unwrap();
    Preview::read(&l, &path).unwrap().apply(&mut l).unwrap();
    assert_eq!(before, fs::read(&path).unwrap());
    assert!(Preview::read(&l, &path).is_err());
}

#[test]
fn native_motion_preferences_accept_previous_booleans() {
    for (value, expected) in [
        (json!(true), "on"),
        (json!(false), "off"),
        (json!("on"), "on"),
        (json!("off"), "off"),
        (json!("system"), "system"),
        (json!(null), "system"),
    ] {
        assert_eq!(migration::motion_mode(&value), expected);
    }
}

#[test]
fn system_theme_survives_portable_backup() {
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("system.json");
    let mut library = Library::open(&root.path().join("native")).unwrap();
    let mut data = backup();
    data["preferences"]["theme"] = json!("system");
    fs::write(&file, data.to_string()).unwrap();
    Preview::read(&library, &file)
        .unwrap()
        .apply(&mut library)
        .unwrap();
    let exported = root.path().join("backup.json");
    migration::export(&library, &exported).unwrap();
    let result: serde_json::Value = serde_json::from_slice(&fs::read(exported).unwrap()).unwrap();
    assert_eq!(result["preferences"]["theme"], "system");
}

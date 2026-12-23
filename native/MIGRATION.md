# Moving a library into GMusic 2.0.0

Keep v1.2.0 installed and back up originals separately. GMusic 2.0.0 uses the existing native preview profile by default. If you used a native preview, close it and back up its profile before opening the release build. Do not run both at once. For a migration trial, run the standalone build from its directory with a fresh profile root.

```powershell
$trial = Join-Path $env:TEMP ("GMusic-" + [guid]::NewGuid())
.\GMusic-2.0.0-x64.exe --profile $trial
```

For an installed copy, use `GMusic.exe` instead of the standalone filename. The app creates `com.gmusic.native.preview` below the supplied root. A trial profile remains separate from normal launches.

Open **Settings**, then **Library & backup**, then **Preview import**. Selecting a file creates a temporary staging copy, including any managed audio inside SQLite. Allow space for the staged database and artwork before choosing the file. The confirmation shows the source, destination, counts and estimated additional space. Review these before confirming. Existing tracks, playlists and prior imports block the operation. Confirmation replaces appearance and playback preferences in the empty destination.

## Desktop snapshot

Use a trusted, closed, consistent database backup from your own v1 installation. The release stores the database under the roaming app directory in `persistence-v1` and durable artwork in local app data. Supply a separate folder with the following layout.

```text
MyCopy/
  gmusic.sqlite3
  persistent-artwork-v1/
    blobs/
      ..._orig.png
```

Close all v1 processes before taking the copy. If the source has WAL, SHM or rollback journal files, stop. Do not discard companions or copy only the main file. Obtain a consistent SQLite backup or use the portable export. A detached main file cannot reveal every omitted pending transaction. Never include browser data or credentials. GMusic 2.0.0 accepts SQLite-authoritative schema versions 1 through 3 and upgrades only its temporary copy. Include all referenced originals from the durable artwork folder. Disposable thumbnails can be regenerated.

The importer checks SQLite integrity, relationships, image digests, row counts and managed audio digests. It retains supported accessible local file paths after a size check. This does not prove file identity or decodability. Review missing tracks under Broken and use Relink audio. Session restoration uses saved queue order, index and position. Appearance, motion, lyric alignment, volume, shuffle and repeat map to native equivalents. Browser handles, login tokens and pending cloud operations are excluded. Sign in again to verify remote sources.

## Portable metadata

In the original web or desktop player, export a local-music JSON backup in Settings. Keep the original browser profile and origin available. IndexedDB, handles and browser-only stored audio remain there. Schema 1 JSON up to 64 MiB carries tracks, likes, history, playlists, lyrics and selected preferences. It cannot restore audio, artwork, machine paths or playback position. Native Settings also exports metadata to a new JSON filename. Never rely on JSON as your only backup.

## Recovery

Dismiss the preview to cancel. Failed database writes roll back. If the machine loses power during the artwork directory rename, a separate artwork directory can remain. Retry in a fresh profile and keep the failed folder for inspection. To roll back, close GMusic 2.0.0 and use the unchanged v1 app and source data. Never downgrade a database in place. Verify counts, sample playback, lyrics, artwork and relinking before considering any transition.

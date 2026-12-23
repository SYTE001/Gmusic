# GMusic 2.0.0 release notes

**Windows x64 release candidate**

GMusic 2.0.0 brings the personal music player to a native Windows interface built with Rust and Slint. Import, organize and play local files offline without signing in. The web player, installed PWA and Tauri v1 desktop client remain separate options.

## What's new

- **Redesigned library and controls.** Browse Home, albums, artists, recent tracks and playlists. Search the library, edit metadata, customize artwork and relink unavailable files from Broken. The floating dock opens Now Playing in the same window.
- **Regular Glass.** In dark mode, the three sidebar groups and player dock refract the page as it scrolls. The GPU samples the current frame before drawing controls, keeping text and icons sharp. Light mode keeps its existing surfaces. Settings include visual quality, Soft Ambient, reduced motion and the five-second startup movie.
- **Playback and Windows integration.** The queue, dock, full player, Windows media controls and optional Notch Island mini player share one playback engine. Restore queue order and position, adjust seek and volume, shuffle, repeat or set a sleep timer.
- **Synchronized lyrics.** Follow progressive highlighting across wrapped text when word timing is available. Seek from timed lines, adjust a per-song offset, select a different match or import your own lyrics. Line-timed lyrics stay line-timed. Plain text supports manual scrolling.
- **Native architecture.** A Rust transport owns playback, SQLite stores the library, and workers handle persistence and provider requests. Slint renders the interface without an embedded browser. A local change to the FemtoVG renderer places the OpenGL material pass between page content and foreground controls.

## Installation and compatibility

Choose the standalone EXE, per-user NSIS setup or machine-wide MSI. See the [Windows installation guide](PREVIEW.md) for filenames, system requirements and checksum verification. This candidate is unsigned. Keep the third-party notices with redistributed files.

Earlier native previews and 2.0.0 share the same per-user data directory, even though the installers have separate identities. Close other builds and back up that directory before switching. For upgrades within the release channel, keep the same installer type and scope.

There is no automatic migration from the v1 desktop client or browser. Use **Settings > Library & backup > Preview import** with an empty destination. A consistent desktop database copy can carry managed audio. A portable JSON export transfers metadata only. Keep original media, artwork and browser storage until you have verified the result. See the [migration guide](MIGRATION.md).

## Known limitations

- Regular Glass and animated Soft Ambient require compatible OpenGL hardware and drivers. Use `--software` for a static fallback. The startup movie requires Windows Media Foundation.
- Playback depends on access to the original media or an available managed copy. Browser-only files may need to be selected again. Discovery and cloud operations require connectivity and appropriate settings.
- Word-level highlighting depends on real timing data. Provider coverage and match quality vary by recording.
- A single Windows smoke test cannot establish compatibility across all graphics drivers, mixed-DPI displays, audio devices, library sizes or enterprise installation policies.

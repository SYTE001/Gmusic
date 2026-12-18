# Phase 0 audit • 18 December 2026

## Baseline and boundaries

The starting checkout was dirty on `feat/offline-ux-improvements` at `b24aa838738be38addcde2d2620e5cc349a4637b`. The experiment uses a separate worktree on `experiment/native-v2`. The upstream annotated tag `v1.2.0` (object `fb46a973d3479b7706db6df879ea0918f0742418`) peeled to `c13cfc418ef506cd70a303daa3f49eaa4055db3f`, the locally recorded main after PRs #44 and #45. Live main was already at `08fda1a1d2478bba222f375945d60a7a855cab7e`. The released commit is the stable reference for this audit. No native package existed there.

The per-user uninstall entry and `%LOCALAPPDATA%\GMusic\gmusic.exe` both identify **1.1.0**, 21,556,224 bytes, SHA-256 `d80a15e86894b66aa8a83b6a2f467ee0c509cb107583ce7095ce9d4c0be49628`. An installed 1.2.0 baseline is missing. Leave this install alone. Do not run an installer against the owner's profile to fill the gap.

The release lockfiles resolve React 19.3.1, Zustand 5.0.16, Vite 6.4.5, Tailwind 4.3.3, AMLL core 0.6.0, Tauri 2.12.6, rusqlite 0.32.1, Tokio 1.54.1, image 0.25.10 and reqwest 0.12.28 for the declared 0.12 client. Tauri identifier `com.gmusic.desktop`. No v1 package, build script or workspace depends on this probe.

## Storage boundary

Release source [schema](../src-tauri/src/persistence/schema.rs) targets version 3. Tracks include paths, fingerprints, availability, history, likes and cloud references. V2 of the schema added metadata_edited and V3 added custom_artwork. Other tables cover playlists and ordered playlist_tracks, lyrics and lyrics_meta, prefs, artwork_refs, audio_blobs and migration_state. Check authority before trusting any copy (indexeddb, migrating, sqlite, recovery-required per [persistence bridge](../src/services/platform/persistence.ts)).

Directory metadata only showed `%APPDATA%\com.gmusic.desktop\persistence-v1\gmusic.sqlite3` with WAL and SHM companions and `%LOCALAPPDATA%\com.gmusic.desktop` with artwork-v1, persistent-artwork-v1, lyrics-v1 and EBWebView. Live schema, contents, migration state and browser stores intentionally unexamined. Never infer installed schema from the release. A future approved snapshot needs a closed source or SQLite backup and independent integrity checks. Preserve managed bytes, manual artwork and originals. [Portable JSON](../src/services/backup/backupService.ts) omits audio, handles, desktop paths and last track/position. Cloud keys are references only.

The probe opens one explicit fixture and writes no app data. Proposed preview identity `com.gmusic.native.preview`, root `%LOCALAPPDATA%\com.gmusic.native.preview`, shortcut **GMusic Native Preview**, separate installer identities and upgrade codes. No uninstall, file association takeover, registry migration, credential copying or v1 write connection.

## Compatibility map

These are preservation requirements for review. No ports, retirements or approved losses in this spike.

| Source and surface | Disposition |
|---|---|
| [Engine](../src/services/audio/engine.ts), [store](../src/stores/playbackStore.ts), [queue](../src/features/player/queue.ts) | Port one clock and output owner, play/pause/seek, volume/mute, generation guards, error recovery, previous/next, reorder/play next, shuffle cycles, repeat off/all/one, auto-advance, sleep timer and session checkpoint/restore. |
| Library, Home, albums/artists, Liked, Recent, playlists, broken tracks | Retain SQLite models and IDs. Port search, sort, selection, file/folder/drop import, duplicates, tag and filename inference, edits, relink, history and ordered membership. Separate file access from UI commands. |
| [Lyrics](../src-tauri/src/lyrics/mod.rs) and [editor surface](../src/features/lyrics/LyricsView.tsx) | Retain parser, provider ranking and cache. Port TXT/LRC, manual edits/import, offsets, picker, line seek, real word timing and accessible scrolling. |
| [Artwork](../src-tauri/src/artwork/mod.rs) | Retain embedded art, provider validation, matching, thumbnails and cache bounds. Inject paths outside Tauri. Protect user covers. |
| [Settings](../src/features/settings/SettingsPage.tsx), shell, player | Port Classic and Soft Ambient, theme, motion, lyrics, playback, storage and backup controls. Keep Now Playing, mini-player, queue, window controls, focus indicators, Tab, Escape, search and keyboard commands. |
| [Notch](../src/features/notch/Notch.tsx), [Win32 owner](../src-tauri/src/notch.rs) | Port compact, expanded, preview and super-compact with settings, dwell, 3000 ms idle, 120 ms compact expansion, 350 ms exit delay, 250 ms reveal step, DPI, hit regions and no focus theft. Preserve controls and media integration. This probe only tests a rectangular window. |
| Optional cloud and web | Owner approved parity for optional cloud sync and remote playback. Preserve opt-in authentication, local-first source resolution, existing access controls and short-lived signed URLs. Keep v1 and web available for cloud-only libraries. Keep PWA, browser data and web deployment intact. Only consider retirement after separate cutover approval. |

### Codec audit

The [desktop allowlist](../src-tauri/src/lib.rs) describes accepted names. WebView2 playback still depends on content and platform codecs.

| v1 extensions | Probe scope |
|---|---|
| mp3 | Symphonia MP3 via Rodio. Generated CBR fixture only. VBR, malformed streams, long-file seek and decoder seek accuracy remain unqualified. |
| wav, wave, flac | PCM/WAVE and FLAC untested |
| aac, m4a, m4b, mp4 | AAC/ADTS, MP4 audio variants and other container payloads untested |
| ogg, oga, opus | Vorbis and Opus untested |
| webm, weba | WebM audio tracks and codecs untested |

No other format is promised or dropped. The probe decodes up to 100 seconds or 10 million f32 samples, whichever comes first, before showing the window. This deliberately costs about 8.24 MiB of PCM for the fixture plus temporary allocations. Position is Rodio Player time, with possible output latency. Seek exercises the buffered samples. Neither direct decoder seeking nor bounded streaming is established. Rodio internals still need a real-time safety review before production use.

## Distribution decisions

* Keep GMusic MIT. Slint 1.19.1 offers GPL-3.0-only, LicenseRef-Slint-Royalty-free-2.0 or LicenseRef-Slint-Software-3.0. Reviewed the packaged `LICENSES/LicenseRef-Slint-Royalty-free-2.0.md` §§1–3 and [vendor options](https://slint.dev/pricing). Owner approved Slint royalty-free 2.0 with AboutSlint in the top-level About dialog accessible from the main menu. Preserve notices, avoid standalone/API redistribution. Local probe only, attribution and complete third-party notices required before distribution. Rodio MIT or Apache-2.0, Symphonia MPL-2.0 and CPAL Apache-2.0 need their own notice review. No purchase or relicensing.
* [Rust MSVC](https://doc.rust-lang.org/rustc/platform-support/windows-msvc.html) sets a Windows 10 client floor. Owner approved Windows 10 22H2 x64 and Windows 11 x64 as support targets, subject to Winit, accessibility, driver, audio and runtime testing on each. Only Windows 11 build 26200 was exercised. One host cannot establish a minimum working OS for the entire dependency graph.
* See [STATUS](STATUS.md) for manual acceptance, renderer measurements and the deferred physical 125% check (music-eyl). The preview identity remains a proposal for packaging review. Until accepted, keep the v1 desktop and web player available.

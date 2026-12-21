# GMusic V2 product requirements

**Stage** — The native Windows preview has an approved pre-redesign baseline, tagged locally as `gmusic-v2-golden-baseline`. The next stage is the UI redesign. Production rollout remains a separate decision.

## Product goal

Let people play and organize their own music with reliable offline access, readable synchronized lyrics and low overhead on everyday Windows laptops. A listener must be able to import, browse, play and recover a local library without signing in. Online services are optional. GMusic does not supply a streaming catalog.

The primary native reference is a ThinkPad L570 with Intel HD Graphics 520 at 1366 × 768. Maintain usability at 1200 × 680, keyboard access, readable contrast and user control of motion. Keep the web player, installed PWA and Tauri desktop available to existing users.

## Implemented capabilities and acceptance criteria

### Library and data integrity

- Import files and folders, read embedded metadata and artwork, handle duplicates and fall back to filenames. Keep track identity stable through edits, playlist changes and relinking.
- Support Home, songs, album and artist groups, search, filtering, sorting, likes, recent history, playlists and queue management. Keep selection, context actions and page position consistent.
- Distinguish unavailable media from playable local or remote sources. Allow recovery through relinking or reimport. Removing a library entry must never delete the original audio.
- Store the native library separately from v1. Preserve existing SQLite compatibility. Confirm staged imports into an empty profile, validate the source and roll back failed writes. Retain the prior profile for recovery.
- Portable JSON is a metadata transfer. Explain missing files, browser-only copies, unavailable artwork and excluded credentials before users rely on a backup. See [migration and recovery](native/MIGRATION.md).

### Playback and Windows integration

- One transport owns position, decoder state, queue order, repeat, shuffle, volume and mute. Support pause, seek, track changes and sleep controls. Restore queue, index and position without starting playback unexpectedly.
- Rapid requests must not revive an old track or publish stale metadata. Device errors must preserve the current selection. Avoid infinite skip loops on unavailable files.
- The dock opens Now Playing without changing native window bounds, entering Windows fullscreen or flashing a different page. Closing restores the previous view. Native fullscreen has its own action.
- Keep system media controls synchronized. Notch Island shares playback, supports compact, passive and expanded states, and respects hover intent, idle collapse, focus and minimize/restore. A passive strip must not capture unrelated input.

### Lyrics and artwork

- Support embedded and imported lyrics, provider search, manual matching, editing and per-track offsets. Keep manual content authoritative over late discovery results. Reject ambiguous automatic matches.
- Plain text stays readable and manually scrollable. Timed lines support seeking and follow the actual playback clock. Line-by-line mode remains available. Never manufacture word times for plain or line-only lyrics.
- For genuine timed words, fill progressively across measured glyphs and wrapped rows. Preserve valid anchors, distribute grouped text over the available cue interval, and keep completed words lit. Verify apostrophes, Unicode, repeated words, fast cues, instrumental gaps, pause and backward seeks.
- Preserve staggered motion, edge fading, accurate hit testing and the 2.5-second manual-scroll grace period. The ADÉLA *Ain't In LA* regression requires separate progressive fills after “Civic” through the wrapped “rain” at both reported occurrences.
- Retain the current cover until its replacement is ready. Respect manual artwork, reject stale results and bound decoded image memory.

### Appearance and performance

Light, dark and system appearance, Classic and Soft Ambient, Full/Balanced/Lite quality, reduced motion, lyric typography and alignment are user preferences. Preserve existing animation values, focus order, title-bar interactions and clipping unless a redesign change is explicitly accepted.

Target smooth foreground motion near 60 FPS where supported. Keep the ambient renderer independently paced, with static fallback where required. Avoid repeated layout, image decoding and database work during animation. Reuse measured lyric geometry and render the visible range with overscan. Keep idle, paused and minimized work bounded. Measure startup, interaction latency, frame pacing, CPU and working set on equivalent workloads before claiming an improvement.

### Optional connectivity

Local playback and manual imports remain available offline. Respect artwork and lyric discovery preferences. Show recoverable provider failures without erasing saved data. Cloud operations require explicit configuration and authentication, private user-scoped storage, verified completion and renewable access URLs. Cloud failure or sign-out must not erase local music.

## Architecture

Rust and Slint provide the native Windows UI. The application owns mutable presentation state, transport owns playback, and workers perform database and provider operations. The UI applies replies in order and checks request identity. The native crate shares selected backend sources with Tauri. The web player uses React, Zustand, an audio service and IndexedDB. Optional services use Supabase and Cloudflare Workers with private R2 storage. See the [source map](AGENTS.md).

## Limitations and roadmap

1. **Next — UI redesign.** Use the approved checkpoint as a comparison. Redesign incrementally through shared Slint controls and screen modules. Compare both reference sizes, themes, keyboard and pointer interaction, rapid lyrics, Island behavior and resource use. Maintain the existing playback and storage contracts.
2. **Compatibility and reliability.** Extend testing across Windows 10 and 11, scaling and mixed displays, hardware media keys, device changes, very large libraries, long lyrics, live providers, cloud recovery and sustained idle/minimized use. A local smoke run covers only its tested configuration.
3. **Distribution.** Verify third-party notices, installer signing, clean install, same-scope upgrade, rollback and uninstall on clean systems. Keep the preview separate until accepted. No automatic production migration is approved.
4. **Web continuity.** Retain the original HTTPS origin, app entry and service worker fallback. Before any landing-page cutover, test old installations online and offline, worker activation, deep links, multiple tabs, export, relinking and rollback on staging. A different origin cannot read existing browser storage.

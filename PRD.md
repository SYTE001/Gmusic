# GMusic Native 2.0.0 product requirements

**Stage** — Windows x64 release candidate. The approved design is recorded at `f77da5a` (local tag `gmusic-v2-regular-glass-stable`). The earlier `gmusic-v2-golden-baseline` remains the pre-redesign comparison point. Publication is a separate decision.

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

In dark mode, Regular Glass covers three rounded sidebar groups and the floating dock. Sample the same frame's scrolled page after layout and before drawing foreground controls. Preserve the approved blur of 0.12, refraction of 1.34, edge highlight of 0.07 and Fresnel exponent of 2. Keep the final list item reachable, controls sharp and hit testing aligned through resizing and DPI changes. Preserve light mode and the standard surfaces when glass is unavailable.

The embedded five-second MP4 intro respects startup and motion preferences. Missing media support must allow startup to continue. The intro must leave queue position and playback state intact.

Target smooth foreground motion near 60 FPS where supported. Keep the ambient renderer independently paced, with static fallback where required. Avoid repeated layout, image decoding and database work during animation. Reuse measured lyric geometry and render the visible range with overscan. Keep idle, paused and minimized work bounded. Measure startup, interaction latency, frame pacing, CPU and working set on equivalent workloads before claiming an improvement.

### Optional connectivity

Local playback and manual imports remain available offline. Respect artwork and lyric discovery preferences. Show recoverable provider failures without erasing saved data. Cloud operations require explicit configuration and authentication, private user-scoped storage, verified completion and renewable access URLs. Cloud failure or sign-out must not erase local music.

## Architecture

Rust and Slint provide the native Windows UI. The application owns mutable presentation state, transport owns playback, and workers perform database and provider operations. The UI applies replies in order and checks request identity. The native crate shares selected backend sources with Tauri. The web player uses React, Zustand, an audio service and IndexedDB. Optional services use Supabase and Cloudflare Workers with private R2 storage. See the [source map](AGENTS.md).

The native build uses the vendored Slint FemtoVG renderer to insert the OpenGL material pass between the page and foreground controls. Keep the [paint boundary](native/vendor/BOUNDARY.md), shaders, bundled fonts, icons, startup movie and license texts together in the source tree.

## Windows distribution

- Deliver the same 2.0.0 x64 player as a standalone executable, per-user NSIS setup and per-machine MSI. Preserve installer identity within each scope and keep release installations separate from v1 and preview installations.
- Retain the existing per-user native profile name `com.gmusic.native.preview` across delivery formats. Installing, upgrading or removing the player must preserve libraries, artwork, preferences, lyrics and original media. Avoid simultaneous access by two builds.
- Include notices, artifact SHA-256 checksums and build metadata. Report actual signature status. Keep [installation guidance](native/PREVIEW.md) and [release notes](native/RELEASE_NOTES.md) aligned with packaging.

## Remaining validation

1. **Design fidelity.** Compare both reference sizes against the approved checkpoint. Check live refraction during scrolling, title-bar actions, keyboard and pointer access, lyric timing, Island behavior and software fallback.
2. **Compatibility and reliability.** Extend testing across Windows 10 and 11, scaling and mixed displays, hardware media keys, device changes, very large libraries, long lyrics, live providers, cloud recovery and sustained idle/minimized use. A local smoke run covers only its tested configuration.
3. **Distribution.** Verify third-party notices, installer signing, clean install, same-scope upgrade, rollback and uninstall on clean systems. Use isolated profiles and confirm that uninstall preserves user data. No automatic migration is approved.
4. **Web continuity.** Retain the original HTTPS origin, app entry and service worker fallback. Before any landing-page cutover, test old installations online and offline, worker activation, deep links, multiple tabs, export, relinking and rollback on staging. A different origin cannot read existing browser storage.

# GMusic 2.0 — Native Edition
**Master PRD | Phase 0–7 | 18 December 2026 | Status: proposed, ready for Phase 0**

Repository: [SYTE001/Gmusic](https://github.com/SYTE001/Gmusic)
Stable product: **v1.2.0 (Windows x64 + web)**
Development branch: **`experiment/native-v2`**
Target: **native Rust Windows x64 desktop**, with Slint UI and no browser runtime; website becomes a lightweight landing page only after an explicit migration/cutover gate.

## 1. Product goal

Build a genuinely native, offline-first GMusic using the Rust components already developed in v1.x. Replace the desktop's HTMLAudioElement and React/Tauri/WebView2 shell, not the entire product. Preserve the familiar GMusic experience: a responsive library, playback, playlists, synchronized lyrics, artwork, appearance settings, and Notch Island.

Prioritize reliability, low resource usage and smooth interactions on modest hardware (especially ThinkPad L570 / Intel HD 520). Native does not automatically mean faster: measure against the installed v1.2.0 under comparable conditions. **40–80 MB RAM is an aspirational target, not a benchmark result or guaranteed acceptance threshold.**

### Decision register

| Question | Decision | Reason / boundary |
|---|---|---|
| Rust for native desktop core and audio? | YES | One playback owner; reuse native v1 code. |
| Slint for desktop UI? | YES, subject to Phase 0 gate | Native rendering; verify renderer, text, accessibility and Notch feasibility on target Windows hardware. |
| Rodio first, Symphonia decoding, CPAL lower-level? | YES, benchmark first | Prefer the simplest viable path; use direct CPAL only for measured gaps. |
| SQLite / existing Rust lyrics and artwork? | YES, reuse | Retain tested domain logic; remove Tauri coupling incrementally. |
| React, Node, WebView2, Tauri in native runtime? | NO | No embedded web player, JS bridge, local web server or secondary browser-based desktop engine in v2. Legacy tooling is allowed to continue building v1/web. |
| Keep the same GitHub repo and v1.2.0 release? | YES | Isolate experiments; protect shipped tags, artifacts, deployment and data. |
| Rewrite all v1 code? | NO | Extract portable modules and port business behavior; only replace runtime-specific boundaries. |
| New audio DSP, crossfade, guaranteed gapless, streaming services, plugins? | NO | No scope creep. Codec-specific gapless is not implied by native playback. |
| Drop cloud sync / remote playback? | UNDECIDED | Existing optional functionality; owner must explicitly decide parity or documented deferral in Phase 0. Never silently lose access to cloud-only tracks. |
| Retire web player today? | NO | Keep it available until desktop, data export and communication gates pass. |
| Full visual redesign? | NO | Preserve GMusic identity and usability; native equivalents where web-only effects cannot be reproduced efficiently. |
| Windows Sandbox or massive local test loops? | NO | Focused checks, real Windows smoke tests and existing CI for release certification. |

## 2. Current repository baseline (verified source inspection)

The following files were inspected on `main` on 18 December 2026. They report v1.2.0. Re-read the actual checkout and record its HEAD in Phase 0; this inspection is not a benchmark, dependency compatibility test or observation of an installed Windows build.

| Existing source | Evidence and implication |
|---|---|
| [README](https://github.com/SYTE001/Gmusic/blob/main/README.md), [package.json](https://github.com/SYTE001/Gmusic/blob/main/package.json) | React 19, Zustand 5, Vite 6, Tailwind 4, AMLL core 0.6.0; desktop and web share the UI. v1 supports optional cloud sync. |
| [Audio engine](https://github.com/SYTE001/Gmusic/blob/main/src/services/audio/engine.ts), [architecture](https://github.com/SYTE001/Gmusic/blob/main/docs/ARCHITECTURE.md) | Single HTMLAudioElement; event-driven playback, source generation guards, queue and resume. Port contracts, not DOM APIs. Architecture has web-specific descriptions; check desktop source for current behavior. |
| [Rust manifest](https://github.com/SYTE001/Gmusic/blob/main/src-tauri/Cargo.toml), [lib.rs](https://github.com/SYTE001/Gmusic/blob/main/src-tauri/src/lib.rs) | Existing Rust/Tauri uses Tokio, reqwest/rustls, rusqlite bundled, image, serde and windows-sys. File APIs and supported extension list already exist. |
| [Lyrics](https://github.com/SYTE001/Gmusic/blob/main/src-tauri/src/lyrics/mod.rs) | Rust parser, provider discovery, matching and cache. Retain genuine line/word timing, manual lyrics and offset semantics. |
| [Artwork](https://github.com/SYTE001/Gmusic/blob/main/src-tauri/src/artwork/mod.rs) | Rust extraction, matching, providers, processing, cache and file validation; some entry points depend on Tauri. |
| [Persistence](https://github.com/SYTE001/Gmusic/blob/main/src-tauri/src/persistence/mod.rs) | SQLite repository, models and schema already implemented; connection work uses spawn_blocking. Tauri app-data path ends with `persistence-v1/gmusic.sqlite3`; artwork cache under `artwork-v1`. |
| [Notch](https://github.com/SYTE001/Gmusic/blob/main/src-tauri/src/notch.rs) | Windows native region, monitor/DPI and subclass code surrounds a Tauri WebviewWindow; modes include compact, expanded, super-compact and preview. Reuse Win32 behavior, not the webview/IPC. |
| [Backup service](https://github.com/SYTE001/Gmusic/blob/main/src/services/backup/backupService.ts) | Portable JSON contains metadata, playlists, lyrics and selected preferences; strips desktop paths and does not carry audio bytes, handles or last playback session. **Not a full migration backup.** |
| [Tauri config](https://github.com/SYTE001/Gmusic/blob/main/src-tauri/tauri.conf.json), [release notes](https://github.com/SYTE001/Gmusic/blob/main/RELEASE_NOTES.md), [release engineering](https://github.com/SYTE001/Gmusic/blob/main/docs/desktop/RELEASE.md) | Stable identity `com.gmusic.desktop`; existing per-user NSIS EXE and per-machine WiX MSI; v1.2.0 unsigned, needs WebView2; docs distinguish installer artifacts from runtime acceptance. Notch 125% verification is outstanding in release notes. |

## 3. Target architecture

```text
Slint main window     Slint Notch Island       Windows media controls
       |                    |                         |
       +-------- commands / read-only snapshots ------+
                            |
                     Rust AppController
                    /        |          \
      Playback service   Library/API     Lyrics & Artwork
      (one audio owner)  (Rust models)   (native modules)
              |               |                 |
      Rodio / decoder    SQLite repository    bounded cache
              |
        CPAL / WASAPI
```

Suggested layout, not a mandatory directory reorganization: create a self-contained `native/` Rust package/workspace beside the existing v1 sources. Initially use a few modules (`audio`, `library`, `lyrics`, `artwork`, `platform`, `ui`, `migration`), extracting separate crates only where actual reuse requires it. Keep dependencies and Cargo.lock pinned. Do not expand workspace scope so that installing or testing v1 requires Slint.

- UI sends typed commands; Rust owns track identity, queue, actual playback clock, error classification, and database state. Slint reads small snapshots and changed rows; no independent playback engine or second clock.
- Audio output stays independent of UI rendering. Decode, disk, database, image/network calls run away from the UI event loop and audio callback; use bounded messages, cancellable work and generation IDs. No blocking, file access or unbounded allocation in the audio callback.
- Local media first, no login requirement. Existing optional network lookup stays optional; preserve previous user content on provider failure. No telemetry or new external service.
- Development copies and v2 preview use isolated app data, install identity and shortcuts. Exact identifier/location and later upgrade policy are finalized in Phase 0/6. Never open the live v1 database with a v2 write connection.
- Website remains in its current deployable form through Phase 6. Native binaries never depend on it for offline playback.

### Technology references and limitations

- [Slint repository](https://github.com/slint-ui/slint), [Winit backend](https://docs.slint.dev/latest/docs/slint/guide/backends-and-renderers/backend_winit/), [renderers](https://docs.slint.dev/latest/docs/slint/guide/backends-and-renderers/backends_and_renderers/): evaluate GPU and software renderers, especially older iGPU and transparent windows. Software rendering has feature limitations; do not assume blur, transforms or multilingual text quality match React. Choose based on real tests.
- [Slint licensing](https://github.com/slint-ui/slint/blob/master/LICENSE.md), [license options](https://slint.dev/pricing): GMusic currently uses MIT. Slint framework is multi-licensed, not simply MIT. Inspect the terms of the pinned version and choose an owner-approved compatible distribution path (royalty-free desktop option with required attribution is the proposed candidate); record notices and comply before distributing. Do not silently relicense GMusic or buy a license.
- [Rodio](https://github.com/RustAudio/rodio), [Player API](https://docs.rs/rodio/latest/rodio/struct.Player.html), [seek example](https://docs.rs/crate/rodio/latest/source/examples/seek_mp3.rs): higher-level playback and seek; some sources cannot seek, position reporting has limitations and APIs vary by version.
- [Symphonia](https://github.com/pdeljanov/Symphonia), [codec/format support](https://docs.rs/symphonia/latest/symphonia/): explicit codec features; a filename extension alone does not establish decode support. Check Opus, AAC/M4A, WebM and malformed files rather than assuming v1 coverage.
- [CPAL](https://github.com/RustAudio/cpal), [WASAPI backend](https://github.com/RustAudio/cpal/blob/master/src/host/wasapi/mod.rs): Windows output backend; lower-level route increases responsibility for resampling, device lifecycle and buffering. Only choose it directly if the simpler Rodio path fails a concrete gate.
- [Slint ListView](https://docs.slint.dev/latest/docs/slint/reference/std-widgets/views/listview/): virtualized visible rows; still benchmark model/thumbnail churn.
- [Slint WindowHandle](https://docs.slint.dev/latest/docs/rust/slint/struct.WindowHandle), [Win32 SetWindowPos](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwindowpos), [WM_DPICHANGED](https://learn.microsoft.com/en-us/windows/win32/hidpi/wm-dpichanged): platform integration requires actual HWND, event-loop lifetime, DPI and input validation; no private framework internals as core dependencies.
- [SQLite backup API](https://www.sqlite.org/backup.html): consistent database snapshot; copying a live main file alone is unsafe when WAL changes are pending.
- [NSIS reference](https://nsis.sourceforge.io/Docs/Chapter4.html), [WiX major upgrades](https://docs.firegiant.com/wix/tutorial/sprint1/spike-explore-package/): use installer-native upgrade/privilege semantics; match documentation to the pinned WiX version. A new native EXE is not automatically an upgrade-compatible Tauri MSI.

These sources describe available APIs, not proven GMusic performance or feature parity. Read documentation for the actual locked versions and check licenses of reused code/assets before copying any examples.

## 4. Execution contract (applies to every phase)

**One phase per agent session.** Dependencies: 0 → 1 → 2 → 3 → 4 → 5 → 6 → 7. A later phase may not begin until the current phase gate passes (or owner approves a documented exception). Phase 0 only prototypes/audits, not a full app.

1. Read repository AGENTS.md and this PRD. Inspect `git status --short`, current branch, HEAD and recent commits. Do not discard local changes.
2. Work only on `experiment/native-v2` or a phase branch based on it. If the branch does not exist, establish it from the owner-reviewed stable main baseline. Do not force-push, retag or change the existing release/deployment.
3. Review the previous phase report and actual code; do not rerun completed work. List affected files, assumptions, focused verification and any blocked decisions.
4. Implement only the current phase. Prefer existing patterns, minimal dependencies, small reviewable commits. Keep important v1 regression tests intact; add narrow tests for actual risks, not test-count targets.
5. Run `git diff --check`, Rust formatting/check/test for affected modules and relevant web checks **only if shared v1 code was touched**. Use existing cache/toolchain, no clean-build loop or broad dependency updates. Report exact commands, results, skipped tests and why. A Windows-only manual gate cannot pass from Linux compilation alone.
6. Stop with a concise phase report: status (PASS/BLOCKED), branch/commit, changes, evidence, open limitations, user verification steps, rollback and next phase. Keep `native/STATUS.md` as the proposed compact handoff (no duplicate PRD). If a PR is explicitly requested, target the experiment branch for phase reviews, leave it unmerged; any integration into main/release remains manual owner approval.

If a gate fails: fix the task's own defects or stop with evidence, minimal alternatives and the decision needed. Never bypass a gate or invent results to continue. No automatic phase chaining, main merge, release tags, publishing or production web changes.

## Phase 0 — Architecture audit & feasibility prototype

**Goal:** prove the risky fundamentals before committing to the rewrite.

**Implementation / investigation**
- Pin the baseline: stable release tag/commit (verify actual tag), installed build, dependency versions and existing app data/schema. Map v1 feature matrix to retain, port, defer with owner approval, or retire only at cutover. Include optional cloud, codec matrix, queue/session, metadata, lyrics/editor, artwork, settings, mini-player and keyboard accessibility.
- Build a small Slint window with native Rust audio proof: local MP3 start/pause/seek from Rust, actual position, and UI response while audio is running. Add a minimal secondary always-on-top window with raw-handle access and validate position, focus and input. This is a feasibility spike, not production Notch.
- Try Winit with supported GPU renderer(s) and software fallback on the real Intel HD 520 Windows target. Check 100%/125% DPI; rendering/resize/Alt-Tab, text in Indonesian plus representative non-Latin metadata/lyrics, list scroll, focus/tab order and basic accessibility. Record any gaps.
- Capture v1 and prototype release-build baseline with the protocol in Phase 6 (prototype measurements are not full-product comparisons). Record build size, startup, working set and idle/play CPU. Choose renderer/Slint feature set and exact Rust/audio dependency versions only after evidence.
- Resolve license/attribution, minimum Windows version supported by chosen libraries, package identity/data isolation and optional cloud strategy. No silent functional removal. Document approved deferrals and fallback to v1 if native replacement is not yet compatible.

**Reference:** Slint backend/renderer, raw-window-handle and licensing links (§3); Rodio seek example. Existing `src-tauri/src/notch.rs` is a behavior guide, not portable UI code.

**Gate:** reproducible build and audible native playback on Windows, basic UI responsive during audio, at least one viable renderer, raw window/Notch path demonstrated or clear approved alternative, and explicit decisions for licensing/cloud/target OS. If real hardware unavailable, report BLOCKED for those gates; local compilation alone is incomplete. Record source baseline and measurements. **NO** feature porting or removal of v1 source.

## Phase 1 — Native audio & playback state

**Depends on:** approved Phase 0 feasibility choices.

**Goal:** replace HTMLAudioElement contract with one production-quality native service independent of Slint.

- Define commands and events: load/unload, play/pause, seek, volume/mute, current position/duration, buffering/loading, ended exactly once, typed errors, source generation. Preserve play state and seek position across pause, UI hide and reopen.
- Start with Rodio plus validated decoder features. Test actual formats against v1 extension list (MP3, FLAC, WAV, AAC, M4A/M4B, OGG/Vorbis, Opus, WebM/WEBA, MP4 and aliases). Test VBR, long files, unknown duration, malformed content and unsupported codecs; do not advertise a format tested only by extension. For concrete unsupported cases, evaluate a minimal compatible decoder/fallback or explicitly document and get owner approval for a compatibility loss.
- Audio device lifecycle: default device, no device, disconnect/reconnect, sleep/resume, pause/seek after source change. Surface recoverable errors instead of claiming playback; define behavior if recovery requires the user to restart playback. No system-global media command hooks here.
- Port queue semantics from v1: library playback context, next/previous, shuffle/repeat off/all/one, queue reorder/play-next, end-of-track auto advance and sleep timer. Preserve stable IDs, skip/recover broken items without endless loops, handle rapid next/seek and stale completions.
- Keep audio I/O incremental and bounded. Do not fully decode or hold an entire library/file in RAM for playback; no gapless/DSP promise. If cloud is approved, define remote source interface and streaming/buffering requirements now; implement only owner-approved scope in Phase 2. Local playback is independently testable.

**Reference:** existing `AudioEngine` and `src/features/player/queue.ts` contracts; [Rodio Player](https://docs.rs/rodio/latest/rodio/struct.Player.html), [Symphonia](https://docs.rs/symphonia/latest/symphonia/), [CPAL](https://github.com/RustAudio/cpal). Test seek and time accuracy on pinned versions; API support varies by decoder.

**Gate:** focused unit tests for transitions/queue, real Windows audible playback, pause/resume/seek/next/repeat and error recovery; documented codec matrix and resource baseline. Proposed engineering check: 30-minute playback/track-change smoke without unexplained stop, stale audio or growing buffers. Keep test tooling lightweight. **NO** UI redesign or CPAL rewrite without evidence.

## Phase 2 — Rust backend integration

**Depends on:** stable playback service and feature decisions.

**Goal:** preserve mature native Rust behavior and remove Tauri dependencies from the v2 core.

- Extract or adapt existing `lyrics`, `artwork`, `persistence` and relevant safe file/metadata logic. Identify pure domain functions vs Tauri AppHandle/commands/path APIs; replace only the latter with injected paths and ordinary Rust interfaces. Retain reusable unit tests; keep v1 shell operational.
- Use rusqlite and current schema/model behavior where compatible. Preserve track IDs, playlists/order/liked/recent, metadata edits, duplicate handling, broken/relink state, session checkpoints and preferences. Use a bounded DB worker, transactions and indexed queries; no gratuitous database schema rewrite.
- Native file/folder import: preserve tags/title/artist correctness, embedded art, duplicate detection, manual overrides, Unicode/long paths, symlink/reparse restrictions and error handling. Treat missing files as recoverable; avoid full media scan on startup.
- Preserve parser/matching/provider/cache rules: LRC/TXT/enhanced timestamps, duration/version-aware matching, no fabricated word timestamps, manual lyrics protected, manual offset retained, network failures bounded with cancellation/backoff. Artwork retains validation, size limits, thumbnails and LRU; manual cover art is not disposable cache.
- If Phase 0 approved cloud parity: port current auth/RLS/signed-URL protocols without server or schema expansion. Use local-first resolution and bounded range/stream playback where applicable, not unconditional full downloads. Re-authenticate rather than copy secrets into v2, refresh signed URLs explicitly, expose network failures. If scope deferred, show explicit cloud-only/relink/export path and retain v1/web availability; do not imply remote tracks are playable.

**Reference:** `src-tauri/src/{lyrics,artwork,persistence}/` and [v1 architecture](https://github.com/SYTE001/Gmusic/blob/main/docs/ARCHITECTURE.md), [security](https://github.com/SYTE001/Gmusic/blob/main/docs/SECURITY.md), [deployment](https://github.com/SYTE001/Gmusic/blob/main/docs/DEPLOYMENT.md).

**Gate:** representative fixture library import, playlist actions, metadata edits, reopen/checkpoint, missing-file relink, embedded/manual artwork, offline and genuine synced/manual lyrics; relevant ported tests pass. New core builds without Tauri. Legacy v1 remains buildable; shared code changes require targeted v1 checks. **NO** live v1 database migration yet (Phase 5).

## Phase 3 — Native Slint desktop UI

**Depends on:** native audio/backend APIs with stable contracts.

**Goal:** deliver a complete, familiar native GMusic desktop UI.

- Use existing GMusic screenshots under `docs/screenshots/` and actual v1 as visual/functional source: Home, Library/Songs/Albums/Artists/Broken, Liked/Recent, Playlists, Now Playing, Lyrics, Queue, Settings, quick search and import/update dialogs. Prioritize currently shipped interactions, not adding new screens. Map every audited required v1 feature to its native route or documented owner-approved deferral.
- Preserve minimal original GMusic layout, typography, current accent/theme preference, clean controls, custom title bar/window actions, dense library and persistent bottom player. Keep Classic and Soft Ambient behavior; use efficient album-tinted native equivalent when blur/complex effects are unsupported, disclose differences. No glow, generic gradients, glass added arbitrarily or copying proprietary interfaces.
- Slint models/ListView render visible rows; lazy thumbnail loading with bounded cache; incremental search/filter/sort; only affected rows re-render on playback. Keep UI event callbacks small, async results applied on event loop, cancel stale results on navigation.
- Rebuild lyric rendering natively around playback clock: timed-line seek, current-line/word highlighting from genuine data, scrolling, alignment/size, manual offset, reduced motion. No AMLL/DOM/WebView bridge. Preserve manual lyrics editing/import flows and honest loading/error states. Pause idle decorations when hidden.
- Keyboard/focus/accessibility: search shortcut, navigation, play controls, Escape, focus ring, accessible labels; check DPI/text scaling, long labels, multiple language scripts and main window minimize/restore. Prefer native dialogs for file picking and optional platform tasks; no extra UI frameworks.

**Reference:** [GMusic UI screenshots](https://github.com/SYTE001/Gmusic/tree/main/docs/screenshots), [Slint ListView](https://docs.slint.dev/latest/docs/slint/reference/std-widgets/views/listview/), [Slint examples](https://github.com/slint-ui/slint/tree/master/examples). Treat examples as implementation patterns, not design assets.

**Gate:** real Windows smoke of each required page and key interaction at 100%/125%; uninterrupted playback during navigation/minimize, large-library scroll/search without copying all media into UI, lyrics sync/seek verified, no clipping or lost core controls. Compare against actual v1; list intentional deviations and approved deferrals. **NO** Notch rebuild until Phase 4.

## Phase 4 — Native Notch Island & Windows integration

**Depends on:** Phase 3 UI/controller, Phase 0 windowing proof.

**Goal:** preserve GMusic's current desktop signature without a secondary WebView.

- One additional native window, created on demand; same controller and playback snapshot as main window. Reuse safe Win32 behavior from `src-tauri/src/notch.rs` and its idle module, removing Tauri/WebView/JavaScript IPC ownership. No second audio player or full library in the island.
- Preserve shipped compact/expanded/super-compact/preview behavior and exact settings/timing discovered during audit. User intent: near top-center; after roughly 2–4s uninvolved, super-minimize into a subtle visible strip; intentional pointer dwell restores compact then expands. Brief cursor pass must not expand. Separate control clicks from state triggers; preserve seek/previous/play-pause/next and keyboard escape/dismiss paths.
- Windows bounds and hit region must match visible state. Honor monitor work area, physical/logical DPI, negative origin, monitor changes, always-on-top and no unrequested focus theft; avoid invisible overlay blocking browser tabs/close controls. Stable main-window minimize/restore, rapid state transitions, app exit cleanup. Avoid per-frame native resize, global hooks or background busy polling.
- Route Windows media controls through the same owner if approved/in audited scope; use supported platform APIs rather than hidden browser media session. Preserve normal title-bar controls and show a clear fallback if a Windows integration is unavailable.

**Reference:** [current Notch source](https://github.com/SYTE001/Gmusic/blob/main/src-tauri/src/notch.rs), [Slint WindowHandle](https://docs.slint.dev/latest/docs/rust/slint/struct.WindowHandle), Microsoft [SetWindowPos](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwindowpos) and [DPI event](https://learn.microsoft.com/en-us/windows/win32/hidpi/wm-dpichanged). Renderer transparency/input support depends on actual backend: do not force unsupported blur/transparency or private HWND internals.

**Gate:** native Windows checks for compact/expanded/strip, fast cursor pass vs dwell, browser tab close unobstructed, no focus steal, accurate controls, main minimized, DPI 100%/125%, available multi-monitor scenario and repeated open/close. Check idle CPU/memory versus disabled island; timers/listeners stop when not needed. If secondary monitor cannot be tested, label it unverified. **NO** unrelated widgets, weather, notifications or OS-wide overlay framework.

## Phase 5 — Safe v1.x → v2 data migration

**Depends on:** target v2 repository schema and import behavior stable.

**Goal:** let v1 users adopt v2 without losing or modifying existing libraries.

- Inventory actual v1 SQLite schema/version, authority/migration state, preferences/checkpoint, durable artwork/blob references, managed audio copies and user files. Check WebView2/IndexedDB fallback and browser-only data separately; don't assume all older installs completed native migration.
- Add explicit migration wizard/import, preview counts, space estimate, source and destination confirmation. Close v1 before copying its database/app-data/cache companions, or use SQLite's consistent backup API as appropriate; validate snapshot. Use temp destination with separate v2 data directory. Never edit original user audio, source v1 DB or its installer settings. Do not persist credentials or file data unnecessarily.
- Map IDs, playlist order, liked/history, manual metadata/lyrics and offsets, durable artwork, preferences/session info, availability and local paths. Preserve verified original file references; import/copy managed bytes safely only when needed with user confirmation. Cache can be regenerated; user-chosen artwork cannot. If file missing, retain record with relink action. Check counts, referential integrity, blob hashes and sample playback; migration commits atomically or leaves prior target unchanged. Re-running must not duplicate tracks or overwrite v2 changes without explicit conflict handling.
- Support existing portable `local-music` JSON, with compatibility validation and plain disclosure: audio, handles, machine paths and some session settings are absent. Provide relink/import originals and separate data export guidance. Do not access browser private stores or cloud account credentials behind the user's back. If web-only tracks have no original, offer verified existing export path or keep legacy web available.
- Exercise empty, large, duplicate, missing-file, Unicode paths, older schema, retry after failure, disk-full and invalid backup cases using copies/fixtures. Preserve all original data on failure. Rollback: close v2, keep v1 installation/data unchanged; use untouched source/backup; never attempt an unsafe schema downgrade.

**Reference:** [v1 persistence](https://github.com/SYTE001/Gmusic/blob/main/src-tauri/src/persistence/mod.rs), [backup service](https://github.com/SYTE001/Gmusic/blob/main/src/services/backup/backupService.ts), [installation docs](https://github.com/SYTE001/Gmusic/blob/main/docs/desktop/INSTALL.md), [SQLite Backup API](https://www.sqlite.org/backup.html).

**Gate:** real v1.2.0 fixture/profile-copy migration on Windows, documented before/after counts and integrity check, actual sample play including manual lyrics/artwork, missing-file relink, idempotent retry, failure rollback, portable backup import. Owner approves use of any personal library only after dry run and backup. **NO** in-place rewrite, automatic uninstall, or forced migration.

## Phase 6 — Performance, packaging & native release

**Depends on:** Phases 0–5 and approved compatibility decisions.

**Goal:** certify v2 as a materially useful Windows app, not just a compiled binary.

### Benchmark protocol (also used for Phase 0 baseline)
Compare installed v1.2.0 and optimized v2 release build on the same Windows PC, power mode, display scaling, library fixture, artwork cache condition, audio format/track, volume and playback device. No dev server/debug build. Record hardware/OS, build commit, renderer and metric definitions. Use at least three reproducible runs where practical; report median and range, not invented precision.

| Scenario | Evidence |
|---|---|
| Cold/warm launch | Time to interactive main window and usable library; first audible playback. |
| Idle / playing / minimized | CPU average and peak over comparable 60–120s windows; memory after stabilization. Record cumulative private working set (or another consistently named metric) of all relevant app-owned processes, distinguishing shared WebView2 and attributing only identifiable processes. |
| Library / lyrics | Same small and large fixture (e.g. 1k/10k metadata rows), search/scroll, lyrics and artwork update responsiveness; record observed stalls. |
| Notch | Enabled/disabled/compact/expanded/strip/closed; CPU, memory, interaction; repeated cycles. |
| Reliability | Local playback, seek, queue transitions, sleep/wake/device changes, hide/restore and close/reopen. |

**Success:** compare actual improvements and regressions with Phase 0 baseline; owner reviews any meaningful regression. 40–80 MB RAM remains a stretch target with clearly stated working-set metric/scenario. No fixed percentage speedup without measurement. If memory target missed, profile proven bottlenecks and report tradeoffs; do not add unsafe optimizations or weaken features.

### Build / distribution
- Build Windows x64 release with pinned Rust/Slint/codec dependencies and committed lockfiles. Check binary/import/dependency chain; on a Windows test environment with no dependence on WebView2, verify installer and offline local playback. Document OS/graphics/runtime prerequisites honestly, including any MSVC runtime requirements. No claim of universal Windows support.
- Produce NSIS per-user EXE and WiX MSI per-machine (x64) for native v2. Match installer scope, UAC, icons, uninstall and upgrade behavior; keep app data by default. **Initially side-by-side Native Edition preview** with distinct package identity, app data and shortcuts; don't reuse v1's MSI UpgradeCode `a3fbb68b-561c-5177-b577-1b65d5af5bbc` until owner explicitly approves a tested replacement strategy. No mix-and-match MSI/NSIS upgrade assumption. Final package identity/upgrade path requires owner decision; prove upgrade of preview versions as well as clean install.
- Add native-specific CI/artifact pipeline that cannot publish v1 releases or deploy web accidentally. Lock build inputs; generate artifact manifest, SHA256SUMS.txt, license notices/Slint attribution and release notes stating limitations/migration steps. Checksums verify integrity, not publisher identity. Sign if owner has an approved signing setup; otherwise disclose unsigned/SmartScreen implications without weakening security.
- Use real Windows local smoke (skip Sandbox) and existing appropriate CI release gates once; don't confuse compiling with installed behavior. If a clean test machine/device scenario is unavailable, mark unverified and block any release claim that depends on it.

**Reference:** [v1 release engineering](https://github.com/SYTE001/Gmusic/blob/main/docs/desktop/RELEASE.md), [NSIS](https://nsis.sourceforge.io/Docs/Chapter4.html), [WiX upgrade guidance](https://docs.firegiant.com/wix/tutorial/sprint1/spike-explore-package/). Use documented version-specific tooling.

**Gate:** owner-reviewed feature parity/deferrals, truthful benchmark report, real installer launch and playback, migration/data preservation, preview upgrade/uninstall tested, artifacts and checksums verified, licenses covered. V1 release stays downloadable. Agent prepares candidate PR/artifacts; only owner merges/tags/publishes after QA. **NO** auto-updater, auto-release, signing-key purchase or forced replacement.

## Phase 7 — Web transition to landing page

**Depends on:** native release actually published and migration/export readiness independently verified, plus explicit owner cutover approval.

**Goal:** turn the existing public web entry point into a restrained product/download site without trapping existing users.

- Before cutover, keep the functioning web/PWA and its export/backup/relink path available; warn existing users of the platform transition and device/codec limits. Offer clear native download, migration guide, v1 archive and a legacy web entry point as long as needed. Users with mobile-only/browser-only or cloud-only libraries need an accessible export path; migration must be tested from real representative backup formats. A metadata JSON cannot recover absent original media.
- Prepare a static landing page using GMusic identity, actual screenshots (including Notch), short descriptive copy, Windows x64 download links to published GitHub assets, prerequisites, checksums/releases, docs and legacy access. Minimal HTML/CSS; JS only if site functionality genuinely needs it. Do not embed a player or redirect data export pages.
- Audit deployed URL, PWA/service-worker/install behavior and origin-scoped IndexedDB. Old service workers may continue serving app shell; design versioned transition with tested updates and a retained route/origin-compatible legacy player. **Never clear browser IndexedDB, caches containing user data, or cloud account content as a migration shortcut.** Do not assume a different subdomain can read the old origin's data.
- Test production-like deployment in preview first: download link validity, mobile browser and old PWA upgrade behavior, old library export, navigation/404s and rollback. Keep previous deploy recoverable. Actual retirement of the old web player requires separate explicit approval and evidence users have a viable data-access path.

**Reference:** current [web player](https://gmusic-tawny.vercel.app/), [backup service](https://github.com/SYTE001/Gmusic/blob/main/src/services/backup/backupService.ts), [v1 release assets](https://github.com/SYTE001/Gmusic/releases).

**Gate:** desktop ready and downloadable; export/relink/migration tested; legacy data access preserved, preview checked, owner approves production switch. No irreversible removal of web source, prior deployment or user data. **If any gate fails, leave current web player live.**

## 5. Agent start prompt

Use this prompt again with the phase number changed only after the previous phase is accepted:

```text
Read AGENTS.md and GMUSIC_V2_NATIVE_PRD.md completely. Execute PHASE 0 only.
Inspect the current repo/branch and existing implementation before editing.
Follow the decision register, references, limits and phase-specific gate.
Work on experiment/native-v2 (or a phase branch based on it); do not touch the
stable release, production deployment or real user data.
No over-engineering, unnecessary dependencies, Windows Sandbox, broad local
test loops, automatic merge, tag, publication, or next-phase implementation.
Run focused verification and report actual evidence, blockers, rollback,
commit/branch and manual checks needed. Update the compact phase status.
Stop after the phase gate; wait for my approval before continuing.
```

**Definition of done:** each phase is independently reviewable, reproducible and safe to stop at. A native prototype is not v2 release readiness; a successful build is not successful migration; a published desktop binary is not permission to retire the web player.

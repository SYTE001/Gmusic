# GMusic Native Edition — handoff checkpoint
## Objective and source
Implement isolated native Windows GMusic 2.0 in phases 0–7, following `GMUSIC_V2_NATIVE_PRD.md` at repository root. Keep stable v1.2.0/web available; prepare review only, no production cutover.

## Repository state
Development branch `dev/native-v2`, based on `experiment/native-v2` at c13cfc4. Run `git log -6 --oneline` for current commits.
Phase 0 66918e4, Phase 1 e41983a, Phase 2 550c671. Current milestone: Phase 7.
## Approved decisions
- Slint royalty-free 2.0, AboutSlint in top-level About dialog; GMusic remains MIT.
- Preserve optional cloud sync and remote playback parity. Keep v1/web available for cloud-only libraries.
- Target Windows 10 22H2 x64 and Windows 11 x64 subject to testing.
- Defer physical 125% DPI, Windows 10, audibility, Alt+Tab, and installed v1.2.0 comparison to final QA. Never mark passed without evidence.
## Phase summary
- Phase 0 complete and committed. Read `AUDIT.md`. Decision register, codec/storage/feature audit, Slint licensing approval and renderer feasibility baseline. Actual baseline is a limited probe, not v1 comparison. Prior test PC was Windows 11 build 26200, i5-6300U, 4 logical CPU, ~8 GiB, Intel HD 520, OS scale 96 DPI. See historical Phase 0 evidence below.
- Phase 1 complete and committed. Rodio playback owner, Symphonia decoding, bounded PCM queues, generation guards, seek, gain/mute, shuffle/repeat, sleep, checkpoint, codecs. See prior Phase 1 summary below.
- Phase 2 complete and committed. Reused SQLite v1 schema/repository, lyrics/artwork/import/cloud Rust modules. Background DB worker, bounded incremental managed audio, file/folder import, relink, local-first/optional cloud source resolution. Cloud sync limited to metadata/playlists/lyrics. Audio upload explicit. No live cloud/R2 verification.
- Phase 3 UI implemented. Slint multi-route UI and callbacks, virtualized 10k-row catalog, cached artwork, lyrics seek/highlight, settings, track/playlist dialogs, queue, cloud UI, native file/folder dialogs, Explorer drop hook, selections/batch controls and playlist order. Main entry point is wired to database and transport workers. Focused check and release build succeeded before the last staged UI refinements. Latest UI test run reported 22 passed, 0 failed.
## Phase 3 verification and limitations
- `cargo check --offline --locked --release -j 2 --quiet` succeeded before the latest batch-selection/layout refinements. A subsequent release build including those refinements finished successfully.
- `cargo test --offline --locked --release -j 2 --bin gmusic-probe`: 22 passed, 0 failed (latest log `%TEMP%\gmusic-ui3test.log`).
- `cargo fmt -- --check` and `git diff --check` ran before latest refinements. Re-run after final edits.
- Windows UI smoke used generated fixtures and disposable profiles under `%TEMP%\gmusic-p3-*`, never a real library. Actual visible software-rendered UI captured. 10,000 metadata rows loaded; pages, lyrics seek, audio meter, minimize and restore exercised. At startup, 1-track profile reached visible main window in ~241 ms with ~31 MiB RSS. 10k library reached visible main window in ~174 ms, ~48 MiB RSS after settling. Subsequent page smoke RSS ~48–53 MiB. These are single-run observations with synthetic fixture, not comparative certification.
- Audio Core peak meter observed ~0.02375 during play and remained ~0.023 while minimized. This proves signal activity only, not human audibility. A misplaced initial test profile argument was corrected by terminating the exact identified test PID. No lingering process intended.
- Historical first visual capture on a 1120×730 screen clipped bottom controls. UI size reduced and Windows startup placement now sizes/centers on monitor work area. See latest evidence below.
- Earlier binding-loop warnings were absent in the latest release build. GPU renderer, physical DPI, Alt+Tab, screen reader, real audio perception remain unverified.
## Stack and commands
- Rust edition 2024; pinned Slint 1.19.1, Rodio 0.23.0, Symphonia 0.5.5, CPAL 0.18.2, Winit 0.30.13, rusqlite 0.32.1, raw-window-handle 0.6.2, windows-sys 0.61.2, windows 0.62.2. Slint enables software/FemtoVG, accessibility, raw handle and public unstable winit 0.30 hook for Explorer drop.
- Isolated crate `native/Cargo.toml`, bin `gmusic-probe` pending rename to preview app. No Tauri/WebView in native runtime.
- In native PowerShell: `cargo fmt -- --check`; `cargo check --offline --locked --release -j 2`; `cargo test --offline --locked --release -j 2 --bin gmusic-probe`; `cargo build --offline --locked --release -j 2`; `git diff --check`.
- Launch with `native\target\release\gmusic-probe.exe --profile <disposable-root> [audio paths...]`. Profile appends `com.gmusic.native.preview`. Default profile is LocalAppData. Always use unique Temp root for tests.
## Phase 3 checkpoint
19 Dec 2026. Recovered worktree and copied missing root PRD from original checkout (normalized trailing whitespace). The old log confirmed 22 passing tests and a 31,854,592-byte binary. Reproduced bottom clipping at (104,104) on 1366x768. A zero-delay placement still cascaded. One Win32 SetWindowPos on the first UI pump now centers within rcWork. New Windows regression uses a generated silent WAV and a disposable profile.
- Passed cargo fmt -- --check, cargo build/check/test --release --offline --locked -j 2 (test with --bin gmusic-probe, 22 passed), git diff --cached --check, python tests/window_smoke.py target/release/gmusic-probe.exe. Main (123,34)-(1243,734), minimized/restored, exit 0. Separate capture exercised navigation, playlist dialog, light/dark, play, lyrics, queue, AboutSlint and Escape. First automation attempts closed a helper HWND too and had to kill test PIDs. Main-only close exited cleanly.
- UI uses native controls, static tint and list rows. No docs/screenshots in this checkout. Physical 125%, GPU, audible output, screen reader, file dialog/drop, full interaction parity, live cloud and v1 comparison remain manual QA. No release certification.

## Phase 4 checkpoint
Phase 3 b39315d. Mini Player in Settings or Now Playing opens one no-activate Slint window. Fixed 340x126 client, native rounded hit regions, pointer enter/leave and single-shot timers (3000 idle, 250 strip dwell, 120 preview/compact, 350 exit). Wait for Winit HWND availability. Playback commands and Windows SMTC use shared transport. Escape from main or X dismisses. Native region changes are immediate.
- cargo fmt -- --check, cargo build/check/test --release --locked --offline -j 2 (tests --bin gmusic-probe, 24 passed), git diff --check passed. python tests/window_smoke.py target/release/gmusic-probe.exe --island passed at 96 DPI (moves then restores cursor). Compact 145x34, strip 60 wide y 2-6, expanded 340x126. Focus retained, fast pass/dwell, minimized interaction, reopen, exit tested. Physical media keys, hit-testing against browser tabs, mixed DPI/multiple displays and physical 125% remain QA.
- Exploratory 15s samples during compilation, generated WAV, psutil process working set mean 36.17 MiB idle vs 37.03 strip, machine-normalized CPU mean 0.027% vs 0.107%. Different pages, no causal conclusion.

## Phase 5 checkpoint
Phase 4 7c522c4. See MIGRATION.md. Closed SQLite copies or portable JSON staged on DB worker, transactional empty-target import and metadata export. --review-import <file> opens the confirmation only. Choose a trusted copy. Do not select personal data for tests.
- cargo test --release --locked --offline -j 2 --test migration -- --nocapture passed 5. Windows fixture created with actual v1.2.0 repository schema 3. Two tracks, one playlist, one lyric, one cover and one managed WAV retained. One missing track relinked. Source bytes unchanged. Native decoder read first managed packet. Tested schema 1, IndexedDB refusal, WAL refusal, Unicode, invalid and duplicate input, JSON round trip, 10k records, SQLite page-limit rollback and successful retry. Rendered JSON confirmation imported one missing record and exited normally.
- cargo fmt -- --check, cargo build/check/test --release --locked --offline -j 2 (test --bin gmusic-probe 24 passed) and git diff --cached --check passed. Physical disk failure, personal profile migration and human audio perception unverified. Power loss can leave unattached artwork, see recovery instructions.

## Phase 6 checkpoint
Phase 5 d90b617 is the runtime source. Run powershell -NoProfile -File .\package.ps1 from native. Local unsigned artifacts under target/preview (ignored) include GMusicNative.exe, GMusic-Native-Preview-2.0.0-x64-setup.exe, GMusic-Native-Preview-2.0.0-x64.msi, NOTICE.txt, manifest.json and SHA256SUMS.txt. Use PERFORMANCE.md for checksums, launch commands, measurement protocol, compatibility and outstanding QA.
- Windows 11 EXE installed, launched with disposable playback fixture and uninstalled. MSI extracted and verified only. No release approval. Rebuilt notices with MPL-2.0 and Slint royalty-free text. AboutSlint preserved. CI is portable-only and not locally certified.
- python -B tests/measure.py target/preview/GMusicNative.exe passed after fixing benchmark reader cleanup. Visible HWND median 163 ms, mean working set 36.15 MiB idle and 39.96 playing. No comparison to installed v1.2.0. cargo test --release --offline --locked -j 2 with --lib (103 passed, one ignored), --lib cloud:: (14 passed, included), --test codecs (13 passed). No live cloud credentials.

## Phase 7 checkpoint
Phase 6 afd9006. Static review page in native/landing only, real native screenshots with synthetic fixture tracks. Open index.html locally. Headless Chrome offline at 360, 768 and 1366 px verified image load, no horizontal overflow and Tab focus. Current web homepage returned HTTP 200. gh release list and gh release view v1.2.0 showed draft-only assets. Do not advertise a public download or touch the draft. See landing/README.md for origin, worker, staging and rollback constraints.
- Additional Windows check passed with generated silent 90s MP3 via PROBE_MP3 and cargo test --release --offline --locked -j 2 --lib windows_playback -- --ignored --nocapture. All 104 library cases exercised across two commands. No human audibility claim.
Next: Phase implementations are for review only. Inspect git log and gh pr list --head dev/native-v2 for review state. Run remaining acceptance in PERFORMANCE.md and MIGRATION.md before any separate release decision. Preserve the worktree and ignored target/preview installers. Do not merge, tag, publish or deploy.
## Constraints
No Sandbox, unnecessary rebuilds, Phase skipping/merging, real user data in migration tests, v1 production edits, main merges, release tags, publication/deployment, or production website changes. Owner deferred physical/manual checks stay unverified. Preserve stable v1.2.0 and all pre-existing work. Do not expose secrets. Latest root status must be reviewed before every new session.
## Historical Phase 0 details
Prior baseline renderer selection was software by default with optional FemtoVG. Probe-only Windows measurements and SHA are in the prior Phase 0 section of this file's previous checkpoint and `AUDIT.md`; no full-app/v1 comparison. Final manual checklist includes audibility, Alt+Tab, 125% physical DPI, Windows 10, v1.2.0 comparison.

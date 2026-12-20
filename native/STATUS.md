# Native parity worktree • active handoff

Latest tested native source is 59732bc on dev/native-v2, draft PR #49. See [the player and lyric checks](PARITY.md#player-and-lyric-follow-up). Earlier portable hashes and benchmarks apply only to those builds.

The focused follow-up covers wrapped lyric motion, cached match selection, embedded lyrics on import, a centered dock with vertical volume, fullscreen, and Settings. Build from native with `cargo build --release --locked --offline -j 2`. Run `python -B tests/parity_windows.py target/release/gmusic-probe.exe target/parity/new-review` with an unused output directory. This creates an isolated synthetic profile. Review remains open for minimized memory, very long lyric documents, live providers and broader visual acceptance. No installer or release changes.

# Native parity review — acceptance reopened

Manual review failed on draft PR #49. Phases 2, 3 and 4 are open again under music-9az, music-4j4 and music-6ux. No release approval. Earlier phase, installer and benchmark results below describe older revisions. The reference is v1.2.0 (c13cfc4). See [the comparison report](PARITY.md) for scope and evidence.

The recovery pass includes 15 pairs of running Windows captures, a repeatable six-file fixture generator, the native renderer probe and the revised Rust and Slint implementation. The matching and timing checks passed for the tested fixtures. Fullscreen effects, exact motion and layout, search, menus, settings coverage and physical DPI acceptance remain open.

The release-mode suite passed 153 tests (105 library, 30 binary, 13 codecs and five migration). The separate Windows playback test and 96 DPI Island smoke passed. The portable EXE is local only, SHA-256 `6e1961a3193f46b02d7e5c2d1fecaa5a39b7c0cf827b812a7a6714e867e37aa3`. Earlier installers are stale.

### Validation from native

- `cargo fmt -- --check`, `cargo check --release --offline --locked -j 2`, `cargo test --release --offline --locked -j 2` and `cargo build --release --offline --locked -j 2` passed.
- `cargo test --release --offline --locked -j 2 --lib windows_playback -- --ignored --nocapture` passed with PROBE_MP3 pointing to a generated 90-second silent file.
- `python -B tests/parity_fixtures.py target/parity/regenerated` generated six files matching the original test inputs byte for byte.
- `python -B tests/window_smoke.py target/parity-review/GMusicNative.exe --island` passed. The local review folder and ZIP live under target and are excluded from Git.
- `cargo run --release --offline --locked -j 2 --example software_probe` reproduced the software backend limitation. See PARITY.md for the results and unresolved acceptance criteria.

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
- Phase 3 UI implemented. Slint multi-route UI and callbacks, virtualized 10k-row catalog, cached artwork, lyrics seek/highlight, settings, track/playlist dialogs, queue, cloud UI, native file/folder dialogs, Explorer drop hook, selections/batch controls and playlist order. Main entry point is wired to database and transport workers. Focused check and release build succeeded before the last staged UI refinements. Original UI test run reported 22 passed, 0 failed.
## Phase 3 verification and limitations
- `cargo check --offline --locked --release -j 2 --quiet` succeeded before the latest batch-selection/layout refinements. A subsequent release build including those refinements finished successfully.
- `cargo test --offline --locked --release -j 2 --bin gmusic-probe`: 22 passed, 0 failed (latest log `%TEMP%\gmusic-ui3test.log`).
- `cargo fmt -- --check` and `git diff --check` ran before latest refinements. Final checks below.
- Windows UI smoke used generated fixtures and disposable profiles under `%TEMP%\gmusic-p3-*`, never a real library. Actual visible software-rendered UI captured. 10,000 metadata rows loaded; pages, lyrics seek, audio meter, minimize and restore exercised. At startup, 1-track profile reached visible main window in ~241 ms with ~31 MiB RSS. 10k library reached visible main window in ~174 ms, ~48 MiB RSS after settling. Subsequent page smoke RSS ~48–53 MiB. These are single-run observations with synthetic fixture, not comparative certification.
- Audio Core peak meter observed ~0.02375 during play and remained ~0.023 while minimized. This proves signal activity only, not human audibility. A misplaced initial test profile argument was corrected by terminating the exact identified test PID. No lingering process intended.
- Historical first visual capture on a 1120×730 screen clipped bottom controls. UI size reduced and Windows startup placement now sizes/centers on monitor work area. See latest evidence below.
- Earlier binding-loop warnings were absent in the latest release build. GPU renderer, physical DPI, Alt+Tab, screen reader, real audio perception remain unverified.
## Stack and commands
- Rust edition 2024; pinned Slint 1.19.1, Rodio 0.23.0, Symphonia 0.5.5, CPAL 0.18.2, Winit 0.30.13, rusqlite 0.32.1, raw-window-handle 0.6.2, windows-sys 0.61.2, windows 0.62.2. Slint enables software/FemtoVG, accessibility, raw handle and public unstable winit 0.30 hook for Explorer drop.
- Isolated crate `native/Cargo.toml`, internal bin `gmusic-probe`, packaged as `GMusicNative.exe`. No Tauri/WebView in native runtime.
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
Phase 5 d90b617 was the benchmark source. Run powershell -NoProfile -File .\package.ps1 from native. Local unsigned artifacts under target/preview (ignored) include GMusicNative.exe, GMusic-Native-Preview-2.0.0-x64-setup.exe, GMusic-Native-Preview-2.0.0-x64.msi, NOTICE.txt, manifest.json and SHA256SUMS.txt. Use PERFORMANCE.md for checksums, launch commands, measurement protocol, compatibility and outstanding QA.
- Windows 11 EXE installed, launched with disposable playback fixture and uninstalled. MSI extracted and verified only. No release approval. Rebuilt notices with MPL-2.0 and Slint royalty-free text. AboutSlint preserved. CI is portable-only and not locally certified.
- python -B tests/measure.py target/preview/GMusicNative.exe passed after fixing benchmark reader cleanup. Visible HWND median 163 ms, mean working set 36.15 MiB idle and 39.96 playing. No comparison to installed v1.2.0. cargo test --release --offline --locked -j 2 with --lib (103 passed, one ignored), --lib cloud:: (14 passed, included), --test codecs (13 passed). No live cloud credentials.

## Phase 7 checkpoint
Phase 6 afd9006. Static review page in native/landing only, real native screenshots with synthetic fixture tracks. Open index.html locally. Headless Chrome offline at 360, 768 and 1366 px verified image load, no horizontal overflow and Tab focus. Current web homepage returned HTTP 200. gh release list and gh release view v1.2.0 showed draft-only assets. Do not advertise a public download or touch the draft. See landing/README.md for origin, worker, staging and rollback constraints.
- Additional Windows check passed with generated silent 90s MP3 via PROBE_MP3 and cargo test --release --offline --locked -j 2 --lib windows_playback -- --ignored --nocapture. All 104 library cases exercised across two commands. No human audibility claim.
## Final review
Draft PR #49 against experiment/native-v2. Review found an early-exit race while loading or importing. Two regression tests reproduced lost session data, then passed with restore acknowledgements gating periodic and shutdown saves. Phase 7 commit 37dbf97 preceded this fix. cargo check/test --release --locked --offline -j 2, cargo fmt -- --check and git diff --check passed. 103 library, 26 binary, 13 codecs, five migration tests plus the separately exercised Windows output test. The initial git push triggered an automatic Vercel preview of the existing web app. Both native branch names are now excluded from Vercel Git deployments. Existing rewrites unchanged.
Final local package built from 26597bf including session fix 83ca8b9. See PERFORMANCE.md for final SHA-256. Reran Island smoke, checked EXE install, playback state and uninstall, and verified WiX-extracted player and notices. Performance samples are from d90b617. Check hosted CI with gh pr checks 49.
Next: Phase implementations are for review only. Inspect git log and gh pr list --head dev/native-v2 for review state. Run remaining acceptance in PERFORMANCE.md and MIGRATION.md before any separate release decision. Preserve the worktree and ignored target/preview installers. Do not merge, tag, publish or deploy.
## Constraints
No Sandbox, unnecessary rebuilds, Phase skipping/merging, real user data in migration tests, v1 production edits, main merges, release tags, publication/deployment, or production website changes. Owner deferred physical/manual checks stay unverified. Preserve stable v1.2.0 and all pre-existing work. Do not expose secrets. Latest root status must be reviewed before every new session.
## Historical Phase 0 details
Prior baseline renderer selection was software by default with optional FemtoVG. Probe-only Windows measurements and SHA are in the prior Phase 0 section of this file's previous checkpoint and `AUDIT.md`; no full-app/v1 comparison. Final manual checklist includes audibility, Alt+Tab, 125% physical DPI, Windows 10, v1.2.0 comparison.

## Design system follow-up

Compared the shared Slint controls with v1.2.0 base.css. The native action border obscured keyboard focus, and an empty playlist advertised an enabled Play action. Controls now share the v1 radius tiers, use separate hover and press fills, expose an independent focus ring and disable pointer, keyboard and accessibility activation on unavailable actions. Runtime verification follows with the layout changes.

## Layout follow-up

The baseline track action list lost half its available height to a competing stretch spacer, the queue extended below the reference, and lyric width was calculated without the frame padding. Adjusted those layout inputs and retained scrollable overflow. The Windows checks cover both requested widths.

## Media discovery follow-up

The shared desktop provider rankers and caches guard matching. Native automatically looks up the current track and reopens a validated picker for ambiguous hits. Cover completion previously replaced the whole lyric list and reset its scroll position. Native now replaces lyric rows only when saved lyrics change and rereads saved lyrics if a manual edit wins the automatic save race. The empty lyric view identifies the available recovery actions.

## Settings and player follow-up

Playback settings now expose shuffle, repeat and volume through the existing transport. Lyrics settings expose line or word highlighting, alignment, size and line spacing. The dock and settings share the seek control geometry and keyboard handling. Storage statistics, maintenance actions and command customization remain open.

## Motion follow-up

Soft Ambient fades between bounded, cached cover layers when the image changes. The fade honors reduced motion and has no polling or continuous shader draw. The previously reproduced Winit software renderer limitation still applies to the fullscreen WebGL effect. Island clipping and dwell continue to use the Windows event-driven controller.

The follow-up acceptance matrix in PARITY.md records implemented behavior, remaining partial ports, the renderer limitation and unverified behavior. Phases 2 through 4 remain under review.

## Follow-up review artifacts

The paired views, runtime results and acceptance matrix are in [PARITY.md](PARITY.md). The tested portable executable and full-size gallery are under target/parity-followup-review. Phase 2–4 acceptance remains open.

The follow-up uses an unsigned portable Windows x64 executable with SHA-256 6a494349fbe93c8b2744fbd9c145d050ee239d9e063f1223cb43685dce5cb9e7. Formatting, final release check and build, the separate Windows playback test and the Island smoke passed. The full release suite passed 153 tests before the last page presentation edits. See PARITY.md for the 1200 × 680 performance samples and two-size comparisons.

## Third pass • controls

Started from clean 6c1ebcd, descendant of ee56c5c. Working in the native worktree under music-nan. First change covers theme controls. Next verify layout, media and settings with the six synthetic tracks.

## Third pass • layout

Restored the Local Library card at 680px with a playlist, capped empty panels and added Home shelf links and the library sort menu. Next verify sort regression and discovery.

## Third pass • discovery and lyrics

Reuse the ambiguous result for one picker invocation. Rerank cached lyrics and suppress pointless automatic artwork requests for missing artists. Next implement library diagnostics and settings refinements, then run tests.

## Third pass • settings and playback

Added on-demand library counts, bounded missing artwork recovery, slider keyboard bounds, lyric settings, fullscreen queue and empty queue feedback. Next check animation scope and run Windows verification.

## Third pass • motion

Avoided reloading full artwork for unrelated preference changes. Backdrop now retains the outgoing layer across transient empty pictures. Verify rendered lyric contrast, keyboard controls and the three Island sizes.

## Third pass • regression baseline

On Windows 11 at 96 DPI the 6c1ebcd binary reproduced the missing Duration selection after full navigation at 1200×680 and 1366×768. A separate Rust test reproduced missing history ordering. The library suite passed 105 checks. The next step is the new portable run and full test suite.

## Third pass • corrective review

At 1366 the queue click missed the shorter seek control. Adjusted the capture and added a drawer visibility check. Review found two groups of stretched settings buttons. Fixed those and added the v1 dock mode preference and live previews. Rebuild and recapture required.

## Third pass • verification

Run the native Windows regression harness with Python 3.13, Pillow, pywin32 and FFmpeg in a new directory. It creates synthetic audio, a fresh profile, a playlist and timed lyrics. The first build demonstrated the Duration menu and restored the saved sort and position. The initial recovery test was blocked by a synthetic TrackDto missing its filename and state fields. Valid fixture fields were supplied. The final run details follow.

## Third pass • dock icon regression

The mode control was clickable but its Unicode chevron had no visible pixels in the desktop captures. Switched to v1 SVG paths. Added a pixel assertion at both widths. The final comparison must use the rebuilt executable.

## Current handoff • Windows review

The implementation is 112aaf4 on dev/native-v2, preserving 6c1ebcd and ee56c5c. Draft PR #49 remains under review against experiment/native-v2. Stable sources under src and src-tauri still match c13cfc4. No installer refresh or release approval.

- Run from native with `& .\target\parity-desktop\GMusicNative.exe --profile "$env:TEMP\GMusicReview-$([guid]::NewGuid())"` to open a separate empty library. The executable SHA-256 is `896780eb23af3b9e2c484a46bf7b5f064b2ac84c14c9c5bf8301e07c9007677b`.
- The local ZIP is `target/GMusic-Native-Desktop-x64.zip`. Open `target/parity-desktop/Compare.html` for the four-column comparison and the two paired Home captures. This package is generated locally. Rebuild from the checkout using the commands in [PARITY.md](PARITY.md#third-pass--verification). Never reuse personal profiles for QA.
- Verified 105 library, 32 application, 13 codec, five migration tests and the separate Windows playback test across targeted runs. The final SVG and layout build passed fresh Windows checks at 1200×680 and 1366×768 and the Island smoke. The report records the initial failing tests, exact commands, measurements and current scope.
- Phase 2–4 acceptance is still open under music-9az, music-4j4 and music-6ux. Next reproduce the playlist shelf, Recent dates and command search against the tagged implementation, then close the remaining settings and lyric animation differences in PARITY.md. Check keyboard travel, screen reader output, mixed DPI and monitors, Windows 10, long playback and cloud with authorized QA resources before any acceptance decision.

## Discovery recovery • artwork

Replaced placeholder-only gates in active and recovery paths with a lookup identity. Verify loopback cold and offline cache tests next.

## Discovery recovery • lyrics

Use the same normalized identity for lyrics cache and provider queries. Keep original fields in the selection snapshot. Check media tests and populated playback next.

## Soft Ambient • full cover field

Seven focused media tests passed including synthetic cold provider and warm disk with server stopped. Added a separate full-cover field and sampled accent to Now Playing and Lyrics. Verify build and matched frames next.

## Now Playing • matched layout

Updated cover inset, controls, lyric hierarchy and timing transitions. Retain existing audio-clock sync and timed-line seek. Check release and real interactions next.

## Provider verification • synthetic data

cargo test --release --offline --locked -j 2 --lib passed 108 with the device test ignored. Includes cold and warm artwork, inferred lyrics, ambiguity, cache expiry and late-edit protection. Fixed a Slint property collision caught by the first build. Rebuild underway.

## First visual pass • reference comparison

Both clients reported 5622 ms. Verified lyrics motion, pause, line seek and cover replacement in a disposable copy. Correct stretched transport fills and wide-screen lyric placement, then recapture.

## Ambient playback review

Built the optimized portable in target/ambient-review/GMusicNative.exe. Both paired clients exited with code 0. See PARITY.md for captures and Windows samples. Run application regression checks before handoff.

## Current handoff • 0721409 on dev/native-v2

This checkpoint supersedes the earlier portable paths. See [captured evidence](PARITY.md#captured-evidence) and [performance](PARITY.md#final-portable-measurements). Draft PR #49 remains blocked for release. Stable src and src-tauri are unchanged from c13cfc4. No installer refresh, release or deployment.

- From native run `& .\target\ambient-review\GMusicNative.exe --profile "$env:TEMP\GMusicReview-$([guid]::NewGuid())"`. EXE SHA-256 `3561CED4000168FED7C9D4EF02FCA9D820209297E46C1E70873F4A2F56A43E18`. Local ZIP `target/GMusic-Native-Ambient-x64.zip` includes the EXE, notices, migration guide, report and seven comparison images. ZIP SHA-256 `25c2de5f1a9a72d8876d301997e41337cfea739d415a18e5f45760bfe335dd42`. Verified CRCs and exact equality with target/release/gmusic-probe.exe. Build outputs are local.
- `cargo test --release --offline --locked -j 2 --lib media::tests` passed 7 before the lyrics addition. `cargo test --release --offline --locked -j 2 --lib` passed 108 with one device test ignored. `cargo build --release --offline --locked -j 2`, `cargo fmt -- --check`, `git diff --check` and `cargo test --release --offline --locked -j 2 --bin gmusic-probe` passed, including 32 application tests. Final Windows playback and interaction run exited 0 at 35000 ms. No harness player processes remained.
- Next under music-e0r compare moving background behavior, long wrapped lyric centering, artwork scaling and actions against the captured reference. Validate light, reduced motion, mixed DPI and Windows 10. Historical personal cache origin and real provider coverage remain unknown. Keep provider testing synthetic, retain the shared ranking rules and never open personal profiles. No production or stable branch changes.

## R0 restoration checkpoint

Starting at 47492be on dev/native-v2, draft PR 49 against experiment/native-v2. Confirmed the v1.2.0 tag is c13cfc4 and tracked src and src-tauri match it. Existing paired running-client captures at 1200x680 and 1366x768, fixture definitions and timed samples in PARITY.md remain the baseline. Reuse the captured V1 client because this run excludes WebView2. R1 next: trace current-track request gating and retry behavior against the stable lyrics store. Keep production data and profiles isolated.

R1: Native manual lyrics search now accepts editable title and artist, keeps the original attachment snapshot for revalidation, shows album and candidate count, and dismisses stale searches on track change. Existing automatic ranking remains shared with V1. Focused native verification pending.

R2 starts with a rendering-context probe on the pinned optional FemtoVG backend. Software notifier rejection already recorded; do not infer hardware support from the enabled Cargo feature.

R2: GPU probe on the actual Intel HD Graphics 520 returned NativeOpenGL 3.3.0, build 31.0.101.2111. Added native BeforeRendering underlay using V1 domain warp and the existing album-derived field; default Winit renderer selection permits software fallback. --software selects the fallback explicitly. Capture and performance still pending. R3 next: suspend auto-follow during manual scrolling.

R3: wheel/touch scroll pauses lyric following for the V1 2500 ms interval and resumes against the current audio-clock line. R4 next: correct native shared shell labels and dialog keyboard behavior.

R4: shared song count now handles one song in the sidebar, Home cards, Songs and playlist headers. R5 next: compare album collection actions with the shipped LibraryPage.

R5: verified the stable album card opens playback. Added its two shipped overflow actions, Play all and Add album to queue, reusing the sorted collection and native transport. V1 Artists uses a generic circular music note. Next R6: restore queue entrance, empty state and drawer actions.

R6: queue panel now enters with a reduced-motion-aware transition, hides Clear upcoming when empty and shows the V1 empty queue message. Existing transport owns move, remove, session and end-of-track operations. Drag reordering remains open. R7 next: compare compact and super-minimized Island to V1 CSS and timings.

R7: super-minimized Island uses the shipped 60x4 rounded strip and 72% alpha on a transparent native window; existing region, dwell timers and no-activate policy retained. Actual compositing and click-through need a desktop check. R8: run offline native release suite, isolated portable and GPU comparison. Live cloud remains gated.

First runtime: GPU underlay launched, played and exited normally. 1200x680 HD 520 preview measured 124.08 MiB / 2.043% playing, 127.38 MiB / 0.292% paused (short samples). Paired reference showed insufficient black-to-blue contrast. Replaced rotated sample with V1 160x160 dark tint and eight Kawase offsets, applied once per cover; GPU output uses wrapper scale and saturation. Final capture required.

Keyboard search now opens a native command palette for navigation, playback, playlist creation and ranked track/playlist results. Arrow keys, Enter and Escape operate on stable targets. Compare result grouping and focus against V1.

Populated timed lyrics now reveal the editing strip on hover or keyboard focus. Empty lyrics keep discovery and import visible.

R7 startup: baked the stable V1 vector painter into a 94,476-byte compressed frame asset using local esbuild/jsdom, with native Slint SVG rendering, the original five-second timeline, reduced-motion hold, Escape and a persisted toggle. No JS runtime is included in the portable.

R6: added a queue drag handle with target feedback using the same native move command as keyboard-accessible buttons. Queue updates cancel an in-flight drag, and dropping cannot move played rows.

R1 reversed filename fixture: a tagged TRIGGER (Slowed) matching the left filename component now supplies direct evidence for dvspair as the search artist. Original display metadata and the 115 s duration are preserved. Untagged ambiguous order remains an explicit search decision.

Fresh review corrected desktop search against AppShell's Windows musicOnly flag: both shortcut and sidebar start empty and search only track title/artist/album and playlists. Playing a ranked result queues those results. Edited manual lyric searches use an isolated cache. Added the existing queue projection guard to drag reorder.

Intro preferences are read before command-line imports and catalog hydration, so a slow startup import cannot trigger a late overlay over the working shell.


## Resumed after 4c38321

R4/R6/R8 review on dev/native-v2: restore the empty Windows search bar, keyboard wrap, result ranking and missing sleep duration. Verify the current GPU executable, Island, and portable package with synthetic profiles. Live cloud and physical compatibility gates remain open.

### R8 portable settings and desktop verification at 4c38321
On dev/native-v2, verify inherited changes to discovery, lyrics, Windows motion and Island, search, queue, and Slint. Check src/migration.rs and tests/migration.rs for Soft Ambient loss across native exports. Run offline tests, build and capture disposable Windows profiles. Physical compatibility and live cloud remain open.

R7 review follow-up at 4c38321. In src/mode.rs and src/island.rs, restart strip dwell after coalesced visits and populate each larger region before showing it. Verify mode tests and the interactive Island fixture.

R1 follow-up at 4c38321. In src/main.rs ensure local lyric read and automatic attachment failures end discovery progress for the requesting track and generation only. Verify stale responses and failure routing.

R2 verification after 2272f3d. The default Slint context on Intel HD 520 reported OpenGL ES 2.0 and the static fallback during restoration-1797697802145838000. Request desktop GL 3.3 in src/main.rs and repeat the same synthetic client captures, timing, search, drag, Island and shutdown checks. Retain explicit --software.

## Windows restoration review

Tested source 29a699c on dev/native-v2. Backup fixes 2272f3d, Island ea1a45b, integrated discovery, UI, renderer and smoke checks 29a699c. See [current evidence and limitations](PARITY.md#windows-restoration-review). Draft PR #49 remains blocked for manual acceptance. The earlier installers are stale.

The previous local changes are included. The desktop tests used a disposable profile, silent MP3s and synthetic lyrics. Reproduced missing motion on the default GLES 2 context, a skipped hover delay, failure to collapse on a direct exit, incorrect restore of system theme and Soft Ambient, and incorrect success reporting after a lyric write failure. Regression checks passed after fixes. Search and queue drag persisted the expected IDs. Explicit exit returned zero.

Local review folder under native/target is native-restoration-4c38321-local. Verify GMusicNative.exe SHA-256 9ecb629eeb4ac6348bd3bc7692442dd0e8589665409f777893654a6cce9b8c83. Use a new --profile directory. The ZIP name uses the documentation commit. Do not use the old installer hashes for this build.

Next review should compare transparent cover bounds and hover controls, exercise unsupported graphics and device changes, and profile the 122.84 MiB playback working set. Check the open matrix rows before approval. Keep the restoration brief while material parity gaps remain.

## Follow-up from 5a1aefd

On dev/native-v2, music-6tw. Reuse the R0 tag, isolated six-track profile and prior Windows comparisons. Check R1 recovery, profile R2 working set, compare R3 and R4 player, hover and multiline geometry in ui/main.slint, then verify remaining R5–R7 interactions and R8 build and portable. Keep live accounts, physical hardware and installer gates open.

R1–R7 follow-up. The old portable exited the entire player on Escape from Lyrics. The portable settings test lost visualMode and the artwork tests reproduced deep copies and repeated first-page submissions. Focused cache and recovery checks now pass. Changed actions, main, migration, model, operations, visual, Island, Slint UI and the Windows and migration tests. R8 next, run release verification, matched Windows captures and packaging. The review PC was heavily loaded during compilation. Record playback separately.

R8 first pass. Release tests passed (174 plus one Windows device test), as did Island, search, batch add and both drag workflows. Import and Escape passed after updating the old Import location. The reference run then failed before Duration sort because Broken displaced the remembered library tab. R2 Full measured 147.36 MiB versus 114.45 in Balanced. Replace the expensive animated blur, fix the route, selection marks and wrapped lyric placement, then rerun the affected checks.

After ac0c09f, wrapped seeks at 1200 by 680 follow the 36% anchor. Selection marks, playlist drag, Lite and software timed seeks passed. Missing synthetic audio retained metadata and playback moved to the next song. New reproductions include incorrect numeric title order in model.rs and manual wheel browsing that never resumed on a paused 65-line fixture. Apply the timer fix in ui/main.slint, verify the new Windows regression and sample the final executable before packaging.

The numeric-order regression failed with byte sorting and passed with Windows keys. All 42 binary tests passed. The 65-line manual-scroll capture returned to its original pixels at 51680 ms after starting the timer. The successful +500 ms notification intercepted the next offset click. Move player messages to the title area and recheck both offsets in SQLite. Intermediate Full playback measured 116.26 MiB on the new mask.

## Windows follow-up handoff

Application cf49909 follows ac0c09f on dev/native-v2. Scope includes R1 artwork recovery and preference safety, R2 shared decoded art and a single cover shadow mask, R3 measured lyric position, browsing recovery, offsets and Escape, R4–R7 selection, library navigation, Windows sorting, commands, random-play pool and Island meters. R8 produced an unsigned local review build. See [parity results, commands and open gates](PARITY.md#native-follow-up-against-v120) for exact coverage. Existing V1, web, production and unrelated worktree changes are untouched.

176 distinct native tests passed across the suite, binary rerun and one Windows audio test. Desktop checks included both reference sizes, the 860 × 560 minimum, a 65-line paused scroll, missing-file relink and playlist and queue persistence. A capture at the exact monitor bounds showed stale content. The passing windowed run used a 12 px desktop inset and verified the actual rendered frame. Full animated playback at 1200 × 680 averaged 115.12 MiB and 2.755% CPU. This remains above the 60–100 MiB goal.

Build from native using `cargo build --release --locked --offline -j 2`. Review `target/GMusic-Native-Parity-cf49909-x64.zip` locally. The GMusicNative.exe SHA-256 is `c9a17ef236e397f10119aa505b29c5a0c4610e2e14a798a4704c6bc881532061`. Use the isolated launch command in PREVIEW.md inside the ZIP.

Draft only. Keep music-9az, music-4j4 and music-6ux open. Next check continuous word reveal, native Island morphing and hit regions, screen-sized presentation, large-library memory and long playback on hardware. Live provider, cloud, device, Windows 10, DPI, installer, signing and release acceptance remain open. Retain the temporary brief while these implementation differences are unresolved.

Reopened the local ZIP, checked its CRCs and compared all 13 entries with their inputs. ZIP SHA-256 is `29cef04eb22fe7b4e23c2b06bce86cf052c3fe63a19ec3b1386e1e676839a7e9`. Windows reports NotSigned. The archive predates this checksum note.

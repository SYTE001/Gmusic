# Phase 2 ? Rust library and optional cloud integration

Reused the tagged Rust repository/schema, parser, matching, provider, cache and image modules via source paths with ordinary Rust adapters. Added bounded DB worker, incremental blob reads, history, edits, session repair, folder import and relink. Opt-in cloud uses GMUSIC_SUPABASE_URL, GMUSIC_SUPABASE_ANON_KEY and GMUSIC_WORKER_URL. Credentials and signed URLs are memory-only. Sync covers metadata, playlists and lyrics. Audio upload is separate and explicit. Playback resolves file, managed copy then refreshable 256 KiB remote ranges.

Passed cargo test --release --locked -j 2 --lib -- --skip audio:: --skip queue:: --skip decode:: --test-threads=2 (85), then --lib cloud:: (14 including new loopback cases), cargo check --release --locked -j 2, cargo fmt -- --check and git diff --check. No live account or R2 verification. Conflicting changes, destructive remote deletion and membership removals are not applied. Remote artwork bytes are not transferred. Failed metadata writes after a verified upload may need recovery. Keep v1 available for these gaps.

Next step is Phase 3 Slint UI connected to these workers.

# Phase 1 ? streaming audio and playback state

One controller owns a Rodio default sink, packet decoding worker, generation-specific PCM pipes (16,384 frames each), gain, queue, shuffle/repeat, sleep and retry. Reopenable Input supports remote sources. Device callback errors or stalled output require Play to reconnect. Windows release smoke showed session peaks 0.023747 / 0 / 0.022697 on play, pause and resume and a 26.54 MiB working-set spot sample. No audible or long-run certification.

Passed cargo fmt -- --check, cargo check and build --release --locked -j 2, cargo test --release --locked -j 2 --lib -- --include-ignored (15, PROBE_MP3 as below), --test codecs (13), git diff --check. FFmpeg fixtures verified VBR MP3, WAV/WAVE PCM, FLAC including hour seek, ADTS AAC, M4A/M4B/MP4 AAC, OGG/OGA Vorbis, Opus/Ogg, WebM/WEBA Vorbis and Opus, unknown duration and rejection of malformed and AC3 inputs. Aliases share containers. Opus limited to mono/stereo. Physical device disconnect, sleep/wake and 30-minute playback remain final QA.

Next step is Phase 2 storage, imports, lyrics, artwork and opt-in cloud integration. Phase 0 below is historical.

# Native Phase 0 • implementation complete, final QA deferred • 18 December 2026

`experiment/native-v2` at v1.2.0 `c13cfc418ef506cd70a303daa3f49eaa4055db3f`, review branch `dev/native-v2`, isolated changes under native only. [Baseline, feature and codec audit](AUDIT.md). No application port, deployment, installer, release, data changes or Phase 1 work.

The owner authorized sequential implementation with final QA pending.

## Decisions and remaining gates

* Owner approved Slint royalty-free desktop 2.0 with AboutSlint in a top-level About dialog. Keep GMusic MIT. Include that attribution via the top menu and review notices before distribution. This local prototype has no distribution UI.
* Owner approved parity for optional cloud sync and remote playback. Local playback stays independent of sign-in. Keep v1 and web available for cloud-only libraries. Implementation remains outside Phase 0.
* Owner approved Windows 10 22H2 x64 and Windows 11 x64 as support targets subject to testing. Windows 11 build 26200 was exercised. Windows 10 remains untested. The preview identity in the audit awaits packaging review. The probe has no install identity or persistent profile.
* Software is the probe default based on launch, working set and CPU here. Keep FemtoVG selectable. Retain Rodio for feasibility, with no evidence yet requiring direct CPAL. Re-evaluate after actual library workload and incremental decoding are available.
* Manual acceptance pending. The hash-verified software probe launched with the 90-second fixture and responded at 96 DPI (PID 12220 at launch). Await owner confirmation of audible play, pause, resume, seek, Alt+Tab, rendering, keyboard and secondary-window input. Automated evidence below covers only the listed checks.
* Owner deferred physical 125% DPI testing under Beads music-eyl. Verify 120 DPI on Windows and repeat the UI and input checks on both renderers. The 96 DPI scale override does not satisfy this check.
* Installed v1.2.0 comparison remains blocked. The installed v1.1.0 executable is 21,556,224 bytes versus 16,060,928 bytes for the limited prototype. No comparable v1 RAM, CPU or launch data. Owner deferred this comparison, audible confirmation, Alt+Tab, physical 125% and Windows 10 to final QA. Manual rendering and controls remain unconfirmed. Close the probe to roll back. No migration or downgrade is required.

## Windows evidence

ThinkPad model 20JRS00J0E, i5-6300U, four logical processors, approximately 8 GiB RAM, Intel HD 520 driver 31.0.101.2111, Windows build 26200, Balanced, 96 DPI. Rust/Cargo 1.100.0 x86_64-pc-windows-msvc. Slint 1.19.1, Winit 0.30.13, accessibility, system fonts, raw-window-handle 0.6.2, windows-sys 0.61.2, Rodio 0.23.0 playback + mp3, Symphonia 0.5.5, CPAL 0.18.2. No Tauri/WebView runtime in the active dependency tree.

Three sequential release launches per renderer with the same generated mono MP3, player gain unchanged, default output stereo f32 48 kHz, 2048-frame buffer. Endpoint name and system volume unrecorded. Synthetic 1,000-row list, no library/cache, secondary window closed. Median (min–max) across three runs. Startup measures process creation to visible main HWND answering WM_NULL, with 50 ms discovery intervals. Warm environment, no controlled cold boot. Signal is the first nonzero per-process Core Audio peak after Play mouse-up, approximate with 40 ms initial delay and 10 ms polling. No audible latency claim.

| Metric | Software | FemtoVG GL |
|---|---:|---:|
| Startup ms | 265 (260–705) | 2662 (2594–2678) |
| Signal ms | 53 (53–54) | 54 (53–55) |
| Idle working set MiB | 33.68 (33.68–33.69) | 91.63 (91.57–91.86) |
| Playing working set MiB | 33.76 (33.75–33.77) | 99.37 (99.33–99.64) |
| Idle CPU average % | 0.20 (0.09–0.24) | 0.22 (0.13–0.28) |
| Idle CPU peak % | 1.18 (0.78–1.18) | 1.18 (0.78–1.18) |
| Playing CPU average % | 0.45 (0.38–0.45) | 1.05 (1.03–1.14) |
| Playing CPU peak % | 1.18 (1.18–1.55) | 3.13 (1.95–3.13) |

After roughly 5 s paused and 4 s playing stabilization, sampled 60 × 1 s per state. psutil process CPU divided by logical CPU count, median RSS (total working set including shared pages), no child processes observed. Both binaries 16,060,928 bytes. Benchmark SHA-256 `d747efd86e312f3f48767339f0f841ee4dbdbf7a50d91630735675430cc71310`. Final SHA-256 `a07145c5c7bfbd238aeff0815b6a8f5dca5940726cc24f30847cb05136ae5f72` after changing only the default renderer. Both modes explicitly selected for benchmarks and rechecked after the change. No inference about v1 improvement or full-app targets.

Win32 messages, client-area captures and UI Automation confirmed Indonesian, Japanese, Korean, Cyrillic and Arabic samples, focusable labeled buttons, visible Tab focus on Seek, list scrolling, resize, minimize/restore and advancing position. No screen-reader or full linguistic validation. GPU process loaded Intel ig9icd64.dll. Session peaks ~0.0237 → 0 → ~0.0237 on play/pause/resume. Seek read ~5 s. Main and probe HWNDs resolved after event-loop startup. Topmost probe settled at (573,0) 220×48, foreground unchanged on show, Input counter advanced. First GPU sample briefly showed default placement before settling. No transparent hit-region claim. SLINT_SCALE_FACTOR=1.25 yielded 675×500 main and 275×60 probe at (545,0), still 96 OS DPI. Guarded Alt+Tab skipped because the helper lacked foreground.

## Reproduce from native/ in PowerShell

```powershell
$env:PROBE_MP3="$env:TEMP/gmusic-p0-test.mp3"
ffmpeg -v error -f lavfi -i "sine=frequency=440:sample_rate=24000:duration=90" -af "volume=0.2,tremolo=f=2:d=0.6" -b:a 64k "$env:PROBE_MP3"
cargo fmt -- --check
cargo build --release --locked --offline -j 2
cargo test --offline --locked --release -j 2 -- --include-ignored
cargo check --offline --locked --release -j 2 --quiet
git diff --check
.\target\release\gmusic-probe.exe "$env:PROBE_MP3" software
.\target\release\gmusic-probe.exe "$env:PROBE_MP3" femtovg
```

Omit fixture generation if already present. On an empty cache first use `cargo fetch --locked --target x86_64-pc-windows-msvc`. Formatting, build, both tests (invalid input and generated PCM seek), check and whitespace validation passed. Web tests skipped because v1 was untouched. No Sandbox. Temporary Windows diagnostics were local only.

At 100% now and separately at physical 125% when resumed, listen for the pulsing tone, pause, resume and seek to 5 s. Scroll, Tab, resize, Alt+Tab away and back, then show the probe and click Input. Confirm no stolen focus on show, no obscured controls and exit via main close. For comparable measurements use a separate test profile with installed v1.2.0, the same fixture, power, display, endpoint, gain and cache state. Include attributable WebView2 children, cold/warm interactive and audible timings and minimized sampling. Library, artwork, real Notch states and long-run reliability have no equivalent in this spike.

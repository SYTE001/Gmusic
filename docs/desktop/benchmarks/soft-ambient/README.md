# Soft Ambient on Windows

`measurements.json` contains one observation per condition from the first implementation, before the native minimize fix. The field `gpuProcessCpuPct` is CPU time in the GPU process. The initial screenshots are retained locally. The release benchmark, installer hashes and eight pixel comparisons below were recorded before the feature was integrated with `origin/main` at `8ecee72`.

## Reproduce on Windows

Run from the repository root with the three checked-in `test-media` WAV files. Use Python with Playwright, Pillow and psutil installed, and the installed WebView2 Runtime. The harness uses an isolated QA Tauri identifier and a temporary WebView2 profile. It checks the app identifier and rejects databases that contain tracks outside its fixture IDs before writing fixtures. Ordinary GMusic uses a separate database.

```powershell
node --input-type=module -e "import { build } from 'vite'; await build({envDir:false})"
node scripts/build-sw.mjs
$qaConfig = Join-Path $env:TEMP 'gmusic-soft-ambient-qa.json'
'{"identifier":"com.gmusic.ambientqa","build":{"beforeBuildCommand":""}}' | Set-Content -Encoding ascii $qaConfig
npm.cmd run desktop:build -- --ci --no-bundle --target x86_64-pc-windows-msvc --config $qaConfig -- --locked
$qaExe = 'src-tauri/target/x86_64-pc-windows-msvc/release/gmusic.exe'
$qaDir = 'docs/desktop/benchmarks/soft-ambient'
python "$qaDir/verify.py" $qaExe "$qaDir/native-100.json" native
python "$qaDir/verify.py" $qaExe "$qaDir/native-125.json" native --dpi 1.25
python "$qaDir/verify.py" $qaExe "$qaDir/contrast-125.json" contrast --dpi 1.25
python "$qaDir/verify.py" $qaExe "$qaDir/performance-final.json" performance
python "$qaDir/verify.py" $qaExe "$qaDir/warm-reload.json" warm-reload
```

For an actual 125% run, use **Settings → System → Display → Scale** on the monitor hosting GMusic. Run these checks and restore the previous scale afterward. The harness omits WebView2's device-scale override and requires both Win32 120 DPI and WebView2 DPR 1.25.

```powershell
python "$qaDir/verify.py" $qaExe "$qaDir/native-final-system-125.json" native --system-125
python "$qaDir/verify.py" $qaExe "$qaDir/contrast-system-125.json" contrast --system-125
```

To compare startup builds, copy each isolated release executable before building the other. Run `warm-reload` on both executables and `performance` on the candidate with compilers and other test processes idle. `--isolate-css` alternates Classic, Soft Ambient, and Soft Ambient with its rules wrapped in `@media not all`. Both Ambient variants intercept and fulfill the same stylesheet request. Request interception affects cache behavior, so compare only samples within that probe. `ambientAppliedMs` marks when the preset attribute appeared. The FCP samples and that mark record different events.

### MSI and NSIS package checks on the host

Use the cloud-config-free `dist` built above. Keep the default production package identity from [RELEASE.md](../../RELEASE.md) and stage one installer of each format in a new directory.

```powershell
$releaseConfig = Join-Path $env:TEMP 'gmusic-soft-ambient-production.json'
'{"build":{"beforeBuildCommand":""}}' | Set-Content -Encoding ascii $releaseConfig
npm.cmd run desktop:build -- --ci --target x86_64-pc-windows-msvc --bundles msi,nsis --config $releaseConfig -- --locked
$stage = Join-Path $env:TEMP "gmusic-packages-$(Get-Date -Format yyyyMMddHHmmss)"
node scripts/collect-desktop-artifacts.mjs src-tauri/target/x86_64-pc-windows-msvc/release/bundle $stage
Get-FileHash -Algorithm SHA256 "$stage\Gmusic_1.1.0_x64_en-US.msi", "$stage\Gmusic_1.1.0_x64-setup.exe"
Get-AuthenticodeSignature "$stage\Gmusic_1.1.0_x64_en-US.msi", "$stage\Gmusic_1.1.0_x64-setup.exe"
```

Verify the executable payload separately for each format. Expand the MSI using `msiexec /a` with `TARGETDIR` set to a fresh temporary directory. Extract `gmusic.exe` from the NSIS archive with 7-Zip. Compare both extracted SHA-256 values against `installer-artifacts.json`. Tauri writes bundle-type metadata into each payload during packaging.

### Interpretation

- **Native lifecycle.** The harness changes tracks while the Win32 window is minimized. It checks that the last displayed palette holds, counts 32×32 canvas readbacks, and checks that restore shows the latest track color. It also exercises maximize, narrow resize, dark/light switching, Classic teardown and preference reload. `--dpi 1.25` overrides only WebView2's device scale factor. `--system-125` verifies the host's actual scale without an override.
- **Contrast.** The harness measures computed CSS colors, including alpha over both endpoints of the backdrop and representative surfaces, and records RGB pairs for the lyrics stage and selected settings controls. It uses unrounded luminance ratios. Normal text requires 4.5:1 and essential non-text cues require 3:1. These checks cover the listed pairs and do not certify the full interface, every interaction state, antialiasing, or all text shown over imagery. See [W3C 1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) and [W3C 1.4.11](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html).
- **Performance.** One release executable, one fixture and viewport, sequential Classic/Ambient/Ambient/Classic/Classic/Ambient, three samples per preset. Assert the persisted preset on every process launch. Measure launch-to-shell including CDP attachment, new process FCP with a reused disk profile, warm reload FCP, seven route-to-frame timings, and p95 of 120 frame intervals with idle and lyrics. Measure six seconds of process-tree CPU and working set both visible and minimized. Windows PDH provides busiest GPU engine utilization for the process tree where available. A null GPU measurement means unavailable. Run with other builds and heavy processes idle. New-process startup does not measure an OS cold cache.

## Initial verification on 2026-11-26

Host: Intel Core i5-6300U, four logical processors, Windows build 26200 and WebView2 158.0.4370.33.

- WebView2 `Edg/158.0.4370.33` on Windows `10.0.26200` reported zero palette readbacks during real Win32 minimize at DPR 1 and 1.25, even though `document.hidden` stayed false. Restore used the latest artwork. The final runs also verified playlist artwork precedence, command palette and queue dismissal, theme and preset switching, audio continuity, maximize, narrow resize and preference reload. Win32 reported 96 DPI, so OS scaling and native title bar metrics at 120 DPI still need a separate run. See `native-100.json` and `native-125.json`.
- Eight web snapshots at 360 and 1280 CSS pixels matched the archived baseline pixel for pixel. The web smoke injected a saved preset and a URL query flag. Settings hid the desktop selector and no AmbientBackdrop resources loaded. On the final production web build, an isolated Chrome PWA reloaded and opened Settings offline with 37 cached URLs and zero AmbientBackdrop assets.
- The initial 424-pair contrast run found six light-theme muted text cases below 4.5:1 on raised or hover surfaces. The worst case was 4.247:1. After adjusting the light Soft Ambient `--text-muted` token, the new Windows release passed all 424 pairs at DPR 1.25. The final minimums were 4.672:1 for normal text, 6.137:1 for lyrics, and 9.254:1 for measured non-text pairs. See `contrast-125.json`.
- Typecheck, ESLint, production web build, Rust fmt/clippy, 71 Rust tests, and the Windows x64 debug and QA release builds passed. Both Windows builds used `--no-bundle`. MSI and NSIS packaging were outside this verification. The first full Vitest run recorded 1,018 passed and one timeout in `LibraryMetadataSection.test.tsx` waiting for the save confirmation. A focused retry passed 9/9. A full retry with the compiler and benchmarks idle passed all 1,019 tests across 85 files. Neither the metadata source nor its test changed.
- The preexisting `DESIGN.md` describes a dark-only preset. These results cover the implementation already present in the working tree, which supports light and dark as permitted by the feature brief.

### Classic vs Soft Ambient

Medians from three runs per preset at 1280 × 749 CSS pixels and DPR 1.0, using the release with the native lifecycle fix before the light-theme muted text adjustment. All six runs used dark mode. The complete samples and executable hash are in `performance.json`.

| Metric | Classic | Soft Ambient |
| --- | ---: | ---: |
| Process start to observed shell (ms) | 2,799.56 | 2,909.86 |
| New-process FCP (ms) | 780 | 668 |
| Warm reload FCP (ms) | 732 | 816 |
| Library navigation (ms) | 42.5 | 40.9 |
| Idle frame p95 (ms) | 16.8 | 16.8 |
| Lyrics frame p95 (ms) | 16.9 | 16.8 |
| Idle CPU (% of one core) | 18.432 | 17.412 |
| Minimized CPU (% of one core) | 5.713 | 4.935 |
| Idle combined working set (MiB) | 493.15 | 496.16 |
| Minimized combined working set (MiB) | 540.59 | 548.71 |
| Idle busiest GPU engine utilization (%) | 0.368 | 0.406 |
| Minimized busiest GPU engine utilization (%) | 0.367 | 0.416 |

Warm reload FCP was 11.5% higher. GPU utilization rose 0.038 percentage points visible and 0.049 points minimized (10.3% and 13.4% relative). The first Classic idle CPU observation was 2.339% versus 18.432% and 18.703% on its other runs. Frame pacing and memory showed small changes in this sample, but the FCP and GPU results call for a repeat before signing off on performance.

The repeat used the final executable (same SHA-256 as the final native and contrast results). Six raw runs are in `performance-final.json`.

| Metric | Classic | Soft Ambient |
| --- | ---: | ---: |
| Process start to observed shell (ms) | 2,670.88 | 3,342.15 |
| New-process FCP (ms) | 708 | 716 |
| Warm reload FCP (ms) | 660 | 748 |
| Library navigation (ms) | 37.5 | 37.0 |
| Idle and lyrics frame p95 (ms) | 16.8 | 16.8 |
| Idle CPU (% of one core) | 14.291 | 18.714 |
| Minimized CPU (% of one core) | 4.676 | 4.415 |
| Idle combined working set (MiB) | 497.82 | 498.63 |
| Minimized combined working set (MiB) | 537.75 | 545.37 |
| Idle busiest GPU engine utilization (%) | 0.347 | 0.342 |
| Minimized busiest GPU engine utilization (%) | 0.384 | 0.388 |

Warm reload FCP was 13.3% higher in the repeat, above the 10% investigation threshold in both sets. The process-to-shell observation includes DevTools connection time. It was 25.1% higher in the repeat and 3.9% higher in the first set. Idle CPU changed direction between sets, as did visible GPU utilization. Treat those changes as inconclusive on this host. Frame pacing, Library navigation and minimized CPU were stable or improved over both sets. Startup performance remains open.

Eight additional alternating warm reloads within one WebView2 process produced medians of 506 ms Classic and 552 ms Soft Ambient (+9.1%). Ambient resources finished 182–202 ms after navigation, before FCP on every measured run. This narrows the result without attributing the difference to asset transfer or ruling out setup and paint costs. See `warm-reload.json`.

### Contrast limits

The 424-pair matrix measures Soft Ambient text, lyrics, focus color and selected controls. It excludes inherited semantic status colors. A separate upper-bound calculation for light mode shows that the inherited danger text (`#d2454f`) on a 15% danger fill reaches only 3.64:1 even over white. The inherited success text (`#1d8f66`) reaches 4.06:1 over white. Settings destructive actions and the lyrics match status use these colors. The preset matrix passes, while these inherited normal-text cases fall short of 4.5:1.

## Acceptance follow-up

The original startup mounted a second lazy Suspense boundary when the saved preset resolved. In `startup-before.json`, all four Soft Ambient reloads applied the preset 296–307 ms after both backdrop asset responses completed. This matches the installed React DOM retry path's 300 ms fallback throttle (`FALLBACK_THROTTLE_MS`). In the separate stylesheet isolation run, median FCP was 860 ms with the rules applied and 896 ms with the rules disabled. That test retained the lazy boundary and did not reproduce a benefit from disabling the rules.

The candidate loads the optional module after yielding a frame and mounts it without Suspense. It applied the preset 7–11 ms after the last backdrop response. The same-process median FCP was 470 ms Classic and 504 ms Soft Ambient before the change (+7.2%), and 550 ms Classic and 580 ms Soft Ambient after it (+5.5%). Use the within-build comparisons because the process-to-process baseline shifted. These timings record the startup code before the final semantic-color adjustments. See `startup-before.json`, `startup-after.json`, and `startup-css-probe.json`.

The final QA executable `f1bec53f`, which also contains the contrast fixes, recorded same-process median FCP of 514 ms Classic and 498 ms Soft Ambient (−3.1%). The time from the last backdrop response to activation ranged from 2.5 to 16.6 ms. See `startup-final.json` for all eight reloads.

The six-process candidate run used 1280 × 749 CSS pixels at DPR 1.0. Medians below use three runs per preset. Process-to-shell includes CDP attachment. The CPU and GPU data are six-second samples, with visible GPU readings as low as 0.0% in one Classic run. See `performance-startup-candidate.json` for the spread and executable hash.

| Metric | Classic | Soft Ambient |
| --- | ---: | ---: |
| Process start to observed shell (ms) | 2,454.90 | 1,846.96 |
| New-process FCP (ms) | 656 | 384 |
| Warm reload FCP (ms) | 656 | 512 |
| Library navigation (ms) | 36.9 | 31.7 |
| Idle and lyrics frame p95 (ms) | 16.8 | 16.8 |
| Idle CPU (% of one core) | 13.511 | 13.522 |
| Minimized CPU (% of one core) | 4.941 | 3.894 |
| Idle combined working set (MiB) | 494.17 | 499.37 |
| Minimized combined working set (MiB) | 537.56 | 543.50 |
| Idle busiest GPU engine utilization (%) | 0.403 | 0.376 |
| Minimized busiest GPU engine utilization (%) | 0.419 | 0.390 |

The same six-process run on final QA executable `f1bec53f` recorded median launch-to-observed-shell of 1,774 ms Classic and 1,670 ms Soft Ambient. New-process FCP was 416/420 ms (+1.0%) and warm-reload FCP was 516/528 ms (+2.3%). Idle frame p95 was 16.9/16.9 ms and lyrics frame p95 was 17.0/16.9 ms. Library navigation (31.2/38.7 ms) and minimized CPU (3.377/4.939% of one core) were higher for Soft Ambient in this run and lower in the preceding candidate run. Both metrics varied between runs. See `performance-follow-up-final.json` for all six observations.

### Actual 125% scaling and contrast

The final isolated release `f1bec53f` ran at Windows system Scale 125%, Win32 120 DPI and WebView2 DPR 1.25. `native-final-system-125.json` records successful maximize, restore, narrow resize to 466 × 683 CSS pixels, theme and preset switching, command palette and queue dismissal, playback continuity and latest artwork on restore. Minimize produced zero 32 × 32 palette readbacks with `document.hidden` still false. The host scale returned to 100% after the check.

`contrast-first-pass-system-125.json` records 18 failures in the expanded intermediate matrix. Settings danger-button hover and semantic text required additional color tuning. One selected preset label was sampled during a theme color transition. The harness now awaits the selected control's transition before sampling its settled state. The final `contrast-system-125.json` passed 672 of 672 pairs across four artwork fixtures and both themes. Minimum ratios were 4.672:1 for normal text, 4.883:1 for danger/success samples, and 9.254:1 for the measured non-text cues. This matrix covers the listed CSS pairs in settled states.

The final web build matched the eight archived snapshots for Home, Library, Playlists and Settings at 360 and 1280 CSS pixels. The run injected a stored preset and URL flag, and asserted zero loads of AmbientBackdrop assets. A separate Chrome PWA smoke passed offline reload and Settings navigation with 37 cached URLs and zero cached backdrop assets.

Typecheck, ESLint, `npm run build`, the cloud-config-free QA release build, Rust formatting, Clippy with warnings denied, all 71 Rust tests, release config validation and all three release script tests passed. The initial broad Vitest run had one LyricsView failure and two LibraryMetadataSection failures while other work ran. A full retry with `npm test -- --maxWorkers=2 --reporter=dot` passed all 1,020 tests across 86 files, including the startup deferral regression test.

### Local installer verification

The production x64 build generated the MSI and NSIS 1.1.0 packages. Both staged SHA-256 hashes matched the collector manifest. MSI administrative extraction and NSIS extraction with 7-Zip each produced one `gmusic.exe`. Package and payload hashes and the observed `NotSigned` status are recorded in `installer-artifacts.json`.

**Skipped.** Checks requiring a disposable Windows Sandbox, including fresh install, launch from an installed package, uninstall, WebView2 bootstrapper completion, upgrade and rollback. The build, checksum and extraction checks ran on the host.

## Submission verification

The initial Vitest failures occurred while the release compiler and visual checks were active. The lyrics test waits for the lazy AMLL renderer before clicking a timed line. The metadata tests wait for the asynchronous save result, and one captured failure still displayed “Saving…”. Both use Testing Library's short default query timeout. Three focused repeats of the two files passed 26 of 26 tests each before integration. These observations are consistent with timing sensitivity under load. The original failure was not reproduced in the focused repeats, so the tests and timeout values were kept as written.

After fast-forwarding to `8ecee72`, the preset selector was placed in the new Appearance card. Typecheck, ESLint, 1,026 Vitest tests in 88 files (`--maxWorkers=2`), production web build, all three release tooling tests, rustfmt, Clippy, 71 Rust tests, and a Windows x64 debug build passed. The integrated web PWA smoke again reloaded and opened Settings offline with 37 cached URLs and zero cached backdrop assets.

The integrated debug QA build passed playback continuity, minimize and restore, artwork selection, portal dismissal and resize in Windows WebView2. `native-integrated-debug.json` records WebView2 DPR 1.25 using an override on a 96 DPI host. `contrast-integrated-debug.json` passed all 672 measured pairs, including the new Settings card's actual destructive-button normal and hover states. The lowest text ratio was 4.658:1. The actual Windows system 125% run and the release performance and installer measurements above use the pre-integration executables identified in their result files.

# Windows x64 preview verification, 19 December 2026

Application source d90b617, Rust 1.100.0 x86_64-pc-windows-msvc, release profile and locked dependencies. Windows 11 Pro build 26200, Intel Core i5-6300U (4 logical processors), Intel HD 520, 8,260,544 KiB visible memory, Balanced power plan, 1366×768 at 96 DPI. Slint 1.19.1 software renderer. System audio output and volume were left unchanged. No personal library or cloud credentials used.

## Measurements

From native, run `python -B tests/measure.py target/preview/GMusicNative.exe` with psutil installed on a 96 DPI display. The harness generates 200 seconds of mono 44.1 kHz silent PCM and uses one temporary profile. Time to first visible large HWND is sampled at roughly 50 ms intervals. It excludes the library readiness and audio latency checks. Three sequential launches in a warm environment took 778, 160 and 163 ms (median 163 ms). No controlled cold boot. The packaged file was at a new location for the first launch. Cause of the outlier unknown.

One 60-second window per state, sampled once per second. CPU is the process percentage divided by logical processor count. Working set is total resident memory including shared pages, not private bytes. The strip sample includes the Settings page. The idle sample uses Home. Do not attribute the full difference to the Island.

| State | Mean CPU | Peak CPU | Mean working set | Peak working set |
|---|---:|---:|---:|---:|
| Idle | 0.040% | 0.400% | 36.15 MiB | 36.16 MiB |
| Island strip | 0.047% | 0.400% | 36.93 MiB | 36.93 MiB |
| Playing | 0.717% | 1.550% | 39.96 MiB | 40.00 MiB |
| Playing minimized | 0.581% | 1.950% | 36.93 MiB | 36.98 MiB |

One play was recorded with a 122,002 ms checkpoint after the two playback windows. The process had no children at the final check. The silent fixture tests progress and resource use, not audibility. During the earlier run a Python database connection kept a temporary file open after the player exited. The harness now closes it explicitly. The repeat run exited 0. No full-app metric here proves a particular performance target across devices.

The software feasibility probe at 66918e4 reported median working sets of 33.68 MiB idle and 33.76 MiB playing. That used a synthetic 1,000-row list, MP3 and no library. The full app adds SQLite, controls and more windows. These workloads cannot establish a like-for-like regression. Phase 3 previously observed about 48–53 MiB on a synthetic 10k library. The installed legacy version identified in the audit was 1.1.0. There is no installed v1.2.0 benchmark, measured speedup, or guarantee of a memory ceiling.

## Packaging

Run `powershell -NoProfile -File .\package.ps1` from native with x64 MSVC Rust, Python 3 and the local NSIS 3.13 / WiX 3.14.1 tool paths, or supply -Nsis and -Wix. The Cargo target retains the internal name gmusic-probe to preserve existing crate imports. Packaging copies it byte-for-byte to GMusicNative.exe. The manifest identifies the application source commit before packaging. The CI workflow builds the portable preview and notices only. It cannot sign, publish releases or deploy the site.

- Portable launch from native with `target\preview\GMusicNative.exe --profile "$env:TEMP\GMusicTrial1"`. The default profile is %LOCALAPPDATA%\com.gmusic.native.preview. No automatic import.
- User setup is `target\preview\GMusic-Native-Preview-2.0.0-x64-setup.exe`. After install launch `& "$env:LOCALAPPDATA\Programs\GMusic Native Preview\GMusicNative.exe"`.
- Machine setup is `msiexec /i target\preview\GMusic-Native-Preview-2.0.0-x64.msi`. After installation launch `& "$env:ProgramFiles\GMusic Native Preview\GMusicNative.exe"`. Preview UpgradeCode E3C0478F-C673-4C12-A938-96E5ECE9B90D. Stay with one installer type.
- `dumpbin /dependents` listed VCRUNTIME140.dll, UCRT and Windows libraries including OpenGL, DirectWrite and Core Audio. No direct WebView2 import. This does not establish clean-machine compatibility. All artifacts are unsigned. Checksums verify file integrity only.

## Manual acceptance before distribution

- Windows 10 22H2 and clean Windows 11 x64 without WebView2, x64 runtime missing/present, SmartScreen behavior, installer cancellation, MSI elevation/repair/uninstall, preview upgrade and downgrade protection, v1 coexistence and user-data retention.
- Physical 100% and 125% DPI, negative-origin displays, monitor swap, GPU mode, screen reader, Alt+Tab, keyboard shortcuts, dialog focus, file pick/drop, large-library scroll and search, playlist operations and lyrics edit/search/seek.
- Browser tabs around the Island, dwell, drag seek, control clicks, media keys and metadata, minimized playback, unplug/default-device changes, sleep/wake, audible output, long playback, codecs and rapid switching.
- Test approved profile copies, provenance of exports, managed files, artwork and lyrics, restored preferences, actual low-disk and interrupted import recovery. Verify optional authenticated sync and remote ranges on authorized test infrastructure.
- Repeat matched installed v1.2.0 comparison, cold starts, audible latency, long-running resource sampling and physical accessibility. Review complete third-party and asset licensing, artifact provenance and signing before any release. Keep web/PWA and v1 available.

## Local artifact acceptance

19 December 2026. NSIS installed the final EXE under the unused per-user preview identity. Verified the installed executable hash, shortcut and uninstall registration. In a disposable profile a generated WAV advanced the play count to one. Minimize, restore and exit succeeded. The uninstaller removed the install directory, shortcut and registration. WiX dark.exe extracted the MSI and the player and notice hashes matched. No machine-wide installation performed.

| Unsigned preview file | Bytes | SHA-256 |
|---|---:|---|
| GMusicNative.exe | 32,591,872 | 8f2a194bbb1257acf85f5e7aa21c9a613f1f0752cdc15829c4e5569b7cd6df73 |
| GMusic-Native-Preview-2.0.0-x64-setup.exe | 10,226,632 | 5fc367d8ef020f7e4c9c656b4edf86c571a59ba498b24917c61cc8caa1719e74 |
| GMusic-Native-Preview-2.0.0-x64.msi | 11,059,200 | 992dddfb25d55908a7489c8be849b8debc86c8a77d0c03a5430b50f0bede545c |

These hashes identify this local build. Repackaging may change timestamps and installer identifiers. Do not use these hashes for later artifacts.

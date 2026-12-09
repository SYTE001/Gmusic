# Offline playback and performance polish

## Phase 0 · Audit and production baseline

Base `e6a0a2288e70ea1ec4f53617c6dc4925bc1cc202` (local `origin/main`), branch `perf/offline-polish`, Beads `music-137`. GMusic 1.1.0. The audit adds a QA probe alongside the existing Windows harness. Product code and dependencies are untouched.

### Current implementation

- **Library.** [TrackListSection](../src/components/TrackListSection.tsx) starts with at most 300 rows and adds 100 as the bottom sentinel enters view. Its filtered order is already memoized and supplies the full playback context. [TrackRow](../src/components/TrackRow.tsx) uses per-track boolean playback selectors, so ordinary clock updates keep their values stable. Every mounted row still owns its DOM, artwork component and subscriptions.
- **Startup and persistence.** [App](../src/app/App.tsx) applies settings before initializing playback and the library. Cloud starts independently. [Library store](../src/stores/libraryStore.ts) publishes ready after the initial tracks/playlists reads and metadata cleanup, with access revalidation and paused session restoration afterward. On native, [the persistence bridge](../src/services/platform/persistence.ts) and [Rust repository](../src-tauri/src/persistence/repository.rs) return the full metadata list through Tauri IPC. The [repository facade](../src/services/indexeddb/LibraryRepository.ts) uses IndexedDB on web. Separate SQLite query, IPC transfer, hydration and rendering before attributing startup delay.
- **Playback.** [Playback store](../src/stores/playbackStore.ts) prepares the current queue successor, rejects superseded work using load/source guards and keeps artwork off the play path. [Audio engine](../src/services/audio/engine.ts) owns one element and the real `ended` and time events. [Source resolution](../src/services/file-access/FileAccessService.ts) can stream authorized desktop paths through the asset protocol.
- **Lyrics and artwork.** [AMLL controller](../src/features/lyrics/AmllLyricPlayer.tsx) already uses binary search, cached line measurements and one translated track. Its global `Element.animate` wrapper needs measured evidence and an equivalent lifecycle before any change. [Artwork cache](../src/services/artwork/artworkCache.ts) already bounds the URL cache at 500 entries and coalesces pending loads. The existing [perf instrumentation](../src/utils/perf.ts) gates render counters and timing marks to development. The release probe reads browser and Windows counters externally.

### Upstream review

| Reference | Technique and fit |
| --- | --- |
| [TanStack Virtual dynamic example](https://github.com/TanStack/virtual/blob/b5d5bf53f74b1127e9741b0fae868ac7238786ed/examples/react/dynamic/src/main.tsx), MIT | Renders a measured range inside a full-size scroll surface. Evaluate only for the shared song list if the mounted DOM proves costly. Queue IDs must still come from the entire filtered list. |
| [Zustand useShallow](https://github.com/pmndrs/zustand/blob/e76346b36c1e29e4de747996748fda3b22cda6d9/src/react/shallow.ts), MIT | Returns the previous selected value when the new output is shallow equal. Existing scalar row selectors already have stable outputs. |
| [AMLL overview](https://github.com/amll-dev/applemusic-like-lyrics/blob/4d8e0270e95c49cb061599de9d08ecf93c0147eb/packages/docs/src/content/docs/en/guides/overview/intro.md) | Consulted the DOM renderer documentation. The installed core package is pinned to 0.6.0 and declares AGPL-3.0-only. Keep the installed API and existing integration for this audit. |
| [Strawberry 1.2.25](https://github.com/strawberrymusicplayer/strawberry/releases/tag/1.2.25), `e326f48fcc461bf323e8a7b1208bbea3a542331d`, GPL-3.0 | A failed next-track load caused a possible transition deadlock. Use [issue #2251](https://github.com/strawberrymusicplayer/strawberry/issues/2251) as a regression scenario for GMusic's queue path. |
| [fooyin v0.13.0](https://github.com/fooyin/fooyin/releases/tag/v0.13.0), `31d41ec7fb38c4d2076737c6afc1ae1fb244d738`, GPL-3.0 | Pending embedded artwork is coalesced to reduce duplicate decode and repaint. GMusic already coalesces artwork loads. |
| [Chrome User Timing](https://developer.chrome.com/docs/lighthouse/performance/user-timings/) | Use local marks for frame, media and readiness boundaries in a trace. |

The native player review covers release notes. No upstream code was copied.

### Windows evidence

Physical ThinkPad L570, Core i5-6300U, 8 GiB RAM, Windows 11 build 26200, WebView2 `158.0.4370.61`, 1280 × 788 CSS pixels at DPR 1. The optimized cloud-config-free native build SHA-256 is `22da8f8db3c7faa83726dd3693cdc13b9ba359106429a7bad816e9bab24bf9ed`. Test data lives under the separate `com.gmusic.offlinepolish.baseline` identity and a temporary WebView2 profile. The fixture includes three checked-in local WAVs, cached artwork and timed lyrics. The remaining rows contain synthetic metadata.

The first process reached the observed shell in 5,290 ms, including CDP connection. Empty idle memory was 233 MiB process-tree private bytes and 5.3 MiB JS heap. A separate launch with a seeded library took 25,927 ms. Launch observations varied widely and are single samples. The first probe timed out on the second reload after client-side navigation to `/library`. The revised probe reloads `/` and opens Library through the app router, with longer harness waits for the slow host.

| Fixture | Mounted before → after scroll | Frame p95 | Long tasks in 30 s | Process-tree private before → after | JS heap before → after |
| --- | ---: | ---: | ---: | ---: | ---: |
| 100 | 100 → 100 | 16.8 ms | 0 | 277 → 251 MiB | 11.2 → 7.2 MiB |
| 1,000 | 300 → 1,000 | 101.7 ms | 26 / 6,381 ms | 305 → 390 MiB | 11.0 → 27.5 MiB |
| 10,000 | 300 → 1,600 | 496.4 ms | 52 / 15,320 ms | 352 → 744 MiB | 24.2 → 113.2 MiB |

Each row is one 30-second scripted run. The probe repeatedly scrolls to the current bottom to trigger the existing sentinel. It exercises incremental mounting more aggressively than normal reading or wheel scrolling. Memory uses Windows process-tree private bytes and CDP used heap after a two-second settle. Windows power scheme was Balanced. The 1,000-row run reached all rows in 13.1 seconds and ended with 33,178 document elements. The 10,000-row run ended at 1,600 mounted rows and 52,980 document elements, short of the bottom. Reload to observed shell took 4.22 s at 1,000 tracks and 0.94 s at 10,000. Shell to first observed Library row took 10.73 s and 23.32 s respectively, including routing and first render. These observations need repeats before attributing the startup cost.

| Observed startup boundary, 10,000 tracks | Samples | Median | Range |
| --- | ---: | ---: | ---: |
| New process → interactive Home shell | 5 | 3,288 ms | 2,539–30,425 ms |
| Interactive Home shell → populated library data on Home | 5 | 251 ms | 92–656 ms |
| Warm reload → Home shell | 5 | 638 ms | 577–788 ms |
| Warm Home shell → populated library data on Home | 5 | 70 ms | 56–133 ms |

The first new process used a fresh WebView2 profile and subsequent launches reused it. CDP attachment and splash dismissal are included in the new-process shell timing. A new process can reuse the OS cache. With five observations the table reports ranges. Home's library-ready marker renders fewer rows than the Songs route, so the two measurements capture different workloads.

The muted release QA build switched between the three local WAVs with the 10,000-track library loaded and filtered to those tracks. The measurements use browser event timestamps.

| Transition | Samples | To `playing` median / p95 | To first advancing `timeupdate` median / p95 |
| --- | ---: | ---: | ---: |
| Manual click | 20 | 192.8 / 267.9 ms | 378.9 / 629.1 ms |
| Natural ended, foreground | 10 | 167.7 / 384.4 ms | 588.4 / 851.8 ms |
| Natural ended, minimized | 10 | 148.9 / 203.3 ms | 393.6 / 642.8 ms |

The advancing column includes the browser's event cadence. All 40 switches followed the expected WAV order and the audio was still playing when the window was restored. With 10 samples per automatic condition, p95 is the largest observation.

| Soak elapsed | Automatic switches | Process-tree private | JS heap |
| --- | ---: | ---: | ---: |
| 0 min | 0 | 360 MiB | 12.6 MiB |
| 5 min | 35 | 371 MiB | 10.1 MiB |
| 10 min | 72 | 391 MiB | 10.5 MiB |
| 15 min | 108 | 413 MiB | 10.4 MiB |
| 20 min | 143 | 421 MiB | 10.0 MiB |
| 25 min | 179 | 462 MiB | 10.7 MiB |
| 30 min | 215 | 472 MiB | 11.7 MiB |

A late process snapshot was dominated by WebView2 renderer (237 MiB) and GPU (143 MiB) private bytes. The GMusic executable accounted for 9 MiB. The process-tree private sum grew by 112 MiB with comparatively stable JS heap. The growing allocation remains unidentified. This run closed the app immediately after the last sample, so retained memory after pausing remains open. The probe now includes a 30-second paused sample for the next run.

The native lyric spot check set a temporary +500 ms offset on the QA WAV's timed lyrics. At paused audio times 0.9 s, 2.1 s and 3.7 s, the first, second and third fixture lines were active respectively. The paused sample had 16.8 ms frame p95 and one layout across 120 frame intervals. The lyric track detached on route exit. The original offset was restored. CPU attribution and observer-retention profiling remain open.

### Ranked findings

1. **Confirmed library growth cost.** Retaining previous batches grows the rendered list and its live artwork/subscription workload with scroll depth. The 10,000-row fixture had 15.32 seconds of long tasks and 392 MiB more process-tree private memory by the end of the run. For Phase 2, prototype a bounded visible range in the existing shared `TrackListSection`, retain the full filtered IDs for playback, and compare the same trace. Preserve scroll position, keyboard focus, row menus and navigation. Evaluate a headless virtualizer only if the existing code cannot cover those requirements cleanly.
2. **Startup/ready latency needs attribution.** The five paired runs show a relatively small library-ready wait on Home and a wide new-process shell range. The first-row Songs samples are much slower. Capture settings and persistence, hydration, route/initial paint and splash dismissal separately before changing bootstrap. Missing-path synthetic records can trigger background audio availability checks and are an additional source of contention.
3. **Playback memory warrants isolation.** Repeat the soak with a settled paused sample and per-process private bytes throughout. Use the same WAV queue and record whether the growth follows renderer, GPU or other WebView2 processes before modifying ownership or caches.
4. **No playback latency patch selected.** Manual and natural transitions completed in order on the tested WAV workload. The first advancing event is coarser than the `playing` event. Trace source preparation, load and decode separately if a broader codec or library test shows a reproducible delay.

### Reproduce on the Windows host

Run from the repository root with the existing Playwright, Pillow and psutil QA environment. For a fresh run use a new identifier beginning with `com.gmusic.offlinepolish`. Use the same display scale, power mode and viewport for any comparison.

```powershell
$id = 'com.gmusic.offlinepolish.baseline'
$config = Join-Path $env:TEMP 'gmusic-offline-polish-qa.json'
@{identifier=$id;mainBinaryName='gmusic-offline-polish';build=@{beforeBuildCommand=''}} |
  ConvertTo-Json -Compress | Set-Content -Encoding ascii $config
node --input-type=module -e "import { build } from 'vite'; await build({envDir:false})"
node scripts/build-sw.mjs
npm.cmd run desktop:build -- --ci --no-bundle --target x86_64-pc-windows-msvc --config $config -- --locked
$exe = 'src-tauri/target/x86_64-pc-windows-msvc/release/gmusic-offline-polish.exe'
$result = Join-Path $env:TEMP "gmusic-offline-polish-$(Get-Date -Format yyyyMMddHHmmss).json"
python -B docs/desktop/benchmarks/soft-ambient/offline_polish.py $exe $id $result
```

Use a separate output file with `--playback-only` for manual and automatic transition timing with the WAV subset. Use `--soak` to continue the same workload for 30 minutes and record memory every five minutes. Launch the app visibly on the physical host and keep the machine awake while it runs.

Use `--startup-only` after seeding to record five new-process and five same-process reload observations against the saved fixture. The new-process samples reuse the disk profile within the session. They measure the observable interactive shell including CDP attachment and splash dismissal. Home's populated Quick access marks observed library readiness. When the library is ready before the shell is interactive, the measured interval approaches zero.

For the lyric spot check, play Gentle Rise, enter Lyrics, pause, and temporarily set the fixture offset to +500 ms. Seek the audio to 0.9, 2.1 and 3.7 seconds and compare the active DOM line to the fixture timestamps at 0, 1.5 and 3 seconds using `audioMs - offsetMs`. Restore the offset afterward. This Phase 0 baseline uses WAV, Classic dark and the host's current display scale. Representative MP3/FLAC/M4A, light/Soft Ambient, actual 125% DPI, and physical mobile checks remain outside the sampled matrix.

### Focused checks

- `npm.cmd run typecheck` and `npm.cmd run lint` passed.
- `npm.cmd test -- --dir src src/stores/playbackStore.test.ts src/stores/playbackStore.media.test.ts src/services/audio/engine.test.ts src/components/TrackRow.test.tsx src/features/lyrics/LyricsView.test.tsx src/services/artwork/artworkCache.test.ts src/services/platform/persistence.test.ts --maxWorkers=2 --reporter=dot` passed 118 tests in 7 files. The first filter lacked `--dir src` and picked up sibling worktrees. The reported totals come from the scoped rerun.
- Cloud-config-free Vite production build, service-worker generation and Windows x64 release executable build passed.
- On the Windows host, isolated headless Chrome 158.0.8127.108 at 390 px activated the production service worker, reloaded offline, and opened Library offline. This smoke check used mobile viewport emulation.
- Python syntax and QA CLI checks passed. Windows Sandbox and virtual machines were skipped.

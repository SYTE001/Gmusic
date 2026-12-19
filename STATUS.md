# Native parity review — acceptance reopened

Manual review failed on draft PR #49. Phases 2, 3 and 4 are open again under music-9az, music-4j4 and music-6ux. No release approval. Earlier phase, installer and benchmark results below describe older revisions. The reference is v1.2.0 (c13cfc4). See [the comparison report](native/PARITY.md) for scope and evidence.

The recovery pass includes 15 pairs of running Windows captures, a repeatable six-file fixture generator, the native renderer probe and the revised Rust and Slint implementation. The matching and timing checks passed for the tested fixtures. Fullscreen effects, exact motion and layout, search, menus, settings coverage and physical DPI acceptance remain open.

# Reference visual system

Branch `feat/reference-visual-system` starts at `f82a4d5`. Beads issue `music-q15`.

The existing Windows Soft Ambient preset owns the reference renderer. Classic remains the default and the web app keeps its existing presentation. Settings stores the quality tier locally and uses the existing theme preference for Light, Dark and System. AppShell supplies the page entrance. Artwork comes from the shared cache and playlist or playback track ID. The existing player owns the audio clock, queue, lyrics, and navigation.

## Integration differences

- Scope the reference stylesheet to the selected preset and map its tokens to existing components. FluidSquare previews the current colors in Settings. The account controls live inside Settings, so there is no standalone login screen.
- The six shader bodies are identical to the supplied source. Fullscreen uses the wrapper's tuning, including eight blur passes, half-resolution canvas, quarter-resolution warp target and 30 FPS scheduling.
- Remove the development storage override and remote ambient endpoint. The optional Worker has no configured script source. Tauri permissions and CSP are unchanged.
- Suspend work on native minimize, use the existing reduced-motion preference, and guard initialization, incomplete framebuffers, context loss, image decode/upload failures, superseded images and component teardown. The fallback stays visible when rendering is unavailable.

## Verification

- TypeScript and ESLint passed. Vitest passed 1,052 tests across 90 files. Rust formatting and Clippy passed, and 72 Rust tests passed. The production web build passed, and Chrome opened Home, Library, Playlists and Settings at 360 px and 1280 px without loading the desktop renderer.
- An isolated Tauri QA executable loaded the candidate frontend and played synthetic local audio on Intel HD Graphics 520. Full, Balanced, Lite and Classic worked at native 96 DPI and with a WebView2 1.25 device scale override. Light, Dark and System worked. The circular reveal used 520 ms.
- On both runs, resizing updated the backing canvas, native minimize removed it, and restore resumed rendering. Rapid switching handled a track without artwork, synced lyrics advanced with playback, and Full applied the edge mask and active-line opacity. A new process restored Balanced.
- The reference and integrated warp drew byte-identical PNGs at the same initial animation time, artwork and render size. The runs observed 29.7 to 30.1 warp FPS and 16.8 ms p95 WebView frame intervals. Screenshots and an animated WebP were saved locally.
- The final Tauri release produced the x64 MSI and NSIS installers. The packaged executable loaded the verified frontend hash and switched among all four appearance choices in a separate WebView2 profile.
- Windows Sandbox testing was skipped as requested. WebView2's scale override provided the 125% check while Windows stayed at 96 DPI. At 868 ? 554 CSS pixels the existing stacked layout gives the lyrics pane zero height on both main and the candidate. The synchronized lyrics check at 125% used the maximized window.

## Desktop performance

A matched local sample used the same Tauri QA host, 1084 ? 691 CSS pixels, native 96 DPI, the same local artwork, and paused fullscreen playback. The baseline used main at `f82a4d5` with Soft Ambient. The candidate used Full.

| Metric | Baseline | Full |
| --- | ---: | ---: |
| App and WebView CPU, one logical core = 100% | 16.69% | 32.25% |
| GPU 3D engine utilization | 0.00% | 10.96% |
| App and WebView working set | 554.3 MiB | 589.2 MiB |
| WebView frame interval p95 | 16.8 ms | 16.8 ms |
| Warp draw rate | ? | 30.0 FPS |

These are short local samples on Intel HD Graphics 520. Full increases CPU, GPU and working set while the sampled WebView frame interval holds steady.

# Track metadata status

## 2026-11-28

Implemented on `fix/track-metadata` from `origin/main` at `1992854`. Beads issue `music-p0y`.

- Settings has an independent Artist field below Track Title and optional Description / Notes. Saves use the existing track ID and leave source audio untouched.
- Import previously ran embedded tags through provider-matching heuristics that could swap title and artist. It now uses valid embedded tags directly and splits a filename only when a partial tag or known artist identifies one ordering. Ambiguous names retain the filename stem.
- User edits survive restart, backup and restore, and reimport. Windows SQLite schema v2 persists edit provenance. The upgrade preserves existing rows.
- UI integration tests verify that Library, Mini Player, Now Playing, Playlists, Search, Queue, Recently Played, and Liked Songs reflect one save while playback state and position stay steady.

## Verification

- Focused Vitest suite passed with 234 tests across 18 files.
- Rust SQLite persistence tests passed with 22 tests, including v1 migration and database reopen.
- Typecheck, ESLint, production web build, Rust formatting, and staged whitespace checks passed.
- Native GUI playback, live cloud sync, Windows Sandbox, VMs, and virtualized installer testing were skipped.

## 2026-11-29 merge with main

Merged `origin/main` at `802f5eb` into `fix/track-metadata` and resolved the four PR #30 conflicts. Retained PR #29's Windows search UI, provider lookup order, and lyrics refresh. The shared filename parser now handles primary-artist matches and unambiguous version hints. The editor remains available on Web and Windows, and reimport protects edits and valid metadata on legacy desktop rows.

- Passed 219 Vitest regression tests across 16 files and 22 Rust persistence tests.
- Passed typecheck, lint, production web build, and staged diff checks.
- Native GUI, Windows Sandbox, VMs, and virtualized installer checks were skipped.

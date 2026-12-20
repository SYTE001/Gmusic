# Windows parity comparison

## Player and lyric follow-up

The previous list requested instant visibility and animated the same offset. Highlighting changed the font size and available width, so wrapped rows could change height mid-transition. The native view now uses the laid-out row positions, one animated offset and fixed text metrics. Manual scrolling temporarily suspends follow. The native audio clock still selects lines and real word timestamps.

[Frame displacement](review/refinement49/motion.csv) comes from a 1200 × 680 Windows playback capture of synthetic numbered lyrics every 850 ms, with every fourth entry wrapping to three lines. The 5.19 s sample contains 78 frames and six advances. Matching horizontal text edges across successive frames (normalized correlation of row counts within ±70 px) measured 565 px upward and zero downward steps. This measures sampled text movement, not display frame rate. The local lossless recording remains in `target/parity/parity49-jitter-1797771811251709000/motion.webp`. The capture preceded the final pre-roll reset and control polish.

Windows 96 DPI, Intel HD 520 OpenGL, isolated synthetic profiles. Source 59732bc passed `python -B tests/parity_windows.py target/GMusicUi49.exe target/parity/refine49-final`, including manual scroll and return, offsets, centered transport and queue at 1200 × 680 and [1366 × 768](review/refinement49/wide.png). Additional checks covered rapid seeks, [volume](review/refinement49/volume.png) drag (32.8%), wheel (37.8%), mute, Escape, fullscreen restore, and [light Settings](review/refinement49/settings.png) persistence. The dock uses translucent composition over the existing scene. No new blur pass.

Synthetic provider cache tests during development verified automatic attachment from Home, two identical records yielding one [preview and selection](review/refinement49/matches.png), and both saves in SQLite. The native UI uses English. Live providers, physical high DPI, unusually long documents (all lyric rows are laid out), and exact parity remain unverified. Offline and unreachable hosts may share the same provider error.

At 1200 × 680 after resize and warm-up, mean working set and CPU were 115.63 MiB / 2.91% playing (15 s) and 113.02 MiB / 0.71% minimized (6 s), versus 115.12 / 2.76% and 100.71 / 0.65% previously. Earlier sampling without that warm-up gave 123.72 / 3.53% and 112.48 / 1.04%. Minimized memory remains above baseline. These are short local observations. The earlier library run passed 114 tests with one ignored, then 13 targeted media tests passed including tempo guards. Formatting and diff checks passed.

The review branch is dev/native-v2. The previous preview at 958e2cc failed manual acceptance. Compilation, CI and installer smoke results do not close the three reopened gates.

## Reference and method

The tracked src and src-tauri trees match v1.2.0 at c13cfc4. The release checkout also has gmusic-library.webp, gmusic-lyrics.webp and gmusic-queue.webp under docs/screenshots. Those images show the visual system. The running Windows build determines window chrome, spacing and behavior where they differ.

Verified the draft v1.2.0 x64 MSI SHA-256 (4fe5d7753a100690de5483701260d23f67b27b1558660883d40ae3cdbd023f75) before administrative extraction. Used a disposable copy with an equal-length change to the application identifier for storage isolation and a separate WebView2 profile. No change to the release asset, installed app or v1 sources. Used the native --profile option for each preview. Window captures use the client area of the running apps on the same 96 DPI display. No Windows Sandbox.

Six FFmpeg silent MP3s, 60 to 65 seconds, four embedded GMusic marks, two missing covers. V1 used explicit multi-file selection and native used the same paths on its import command line. The SQLite comparison reads only disposable databases. Paired captures exclude the first discarded picker trial. Silent media exercises state and timing only.

## Baseline findings

| Area | v1.2.0 behavior | Preview failure before recovery |
| --- | --- | --- |
| Import | Prefer valid embedded tags and infer only with evidence | Six fixture records agreed on title, artist, album, track number and duration. Dusk used a partial artist tag and track 4. Blue - Green remained unsplit with Unknown Artist. No justification for a blanket filename split. |
| Artwork | Embedded first, online discovery and cached resolution | Four embedded references survived. V1 reached six artwork references. Preview stayed at four because only manual refresh called the resolver. |
| Lyrics | Automatic ranked search with explicit ambiguous selection | The engine existed but only manual Search could reach it. Highlight was a separate word below the list. |
| Library | Album identity includes artist and numbered playback order | A same-title two-artist test returned one album. Group search included unrelated song titles. A group opened a song filter instead of playing. |
| Shell | Integrated 38 px title bar, compact branding, collapsible navigation, no idle dock | Duplicate title, full logo in a separate sidebar surface, no collapse, persistent idle dock. |
| Home and playlists | Greeting, liked and library counts, recent, playlist and added shelves | Single banner and ordinary list, no greeting or shelves. |
| Library and player | Numbered 56 px rows, selection mode, compact floating dock, fullscreen player | Permanent checkboxes, fixed footer, sidebar and large text actions in Now Playing. |
| Queue and settings | Queue drawer, grouped settings with section navigation | Full route replaced browsing context. Settings were a stack of wide buttons. |
| Appearance | Classic and album-influenced Soft Ambient | Slint 1.19.1 Color::mix weights the receiver. Paper at 0.12 gave the second argument 88%, including the hardcoded blue fallback. |
| Island | Compact artwork, toggle and meter, expanded elapsed and remaining time | Compact logo and truncated title, no meter or times. Existing Win32 clipping and dwell controller already provide four states. |
| Session | Local preferences and paused queue checkpoint | Preview restored a checkpoint but default volume was 100% instead of 90%. No separate playback clock is required. |
## Recovery changes

- The shell uses a shared title area and aligned window actions. Home has library and liked counts, recent tracks, playlists and recently added cards. The dock appears with a track. Albums use cards, artists have grouped rows and selection is explicit. The queue opens over the current page.
- The album key now includes the artist. Playing or appending an album uses track numbers, preserves equal-number order and uses the existing transport. A failing two-artist test reproduced the original merge before this change.
- The native worker requests missing covers on demand and lyrics for the current track. It uses bounded work, cancellation and the existing provider engines. Artist identity is checked before applying online art. A candidate for a different artist was returned during comparison. Uncertain matches must stay unattached. Manual artwork and lyrics take precedence. Revalidation against the saved track and prior media prevents a late result from overwriting an edit.
- The playback clock drives the row meter, Island and timed lyrics. Timed words render in the line using the actual occurrence and UTF-8 boundaries. Untimed text stays untimed. Offset controls and timed-line seeking still use the shared playback engine.
- Classic keeps the paper color. Soft Ambient uses tint.mix(paper, 0.12) with a transparent sentinel for missing art. The receiver carries the fraction in i-slint-core 1.19.1 graphics/color.rs. A worker prepares a single 160 by 48 blurred cover crop with an alpha fade. It is reused on the page, with memory counted in the artwork cache.
- The native compact Island shows artwork, playback and a meter. Expanded mode shows elapsed and remaining time. It continues to use the native controller for dwell, window clipping and focus.

## Renderer investigation

The v1 fullscreen warp in src/features/appearance/warp-background.ts uses a browser WebGL context and shader passes. Run `cargo run --release --offline --locked -j 2 --example software_probe` from native on Windows. The pinned Winit software backend returned `Rendering notifier on Winit software: Err(Unsupported)` for Window::set_rendering_notifier. This rules out injecting GPU draw calls through this API on the preview renderer. It says nothing about other Slint backends. The blurred cover and restrained tint are the current native approximation. Fullscreen warp and its quality modes remain open. No WebView or second graphics runtime was introduced.

## Reproduction

Run `python -B tests/parity_fixtures.py target/review-input` from native with FFmpeg on PATH and a new output directory. The six files regenerated with the same SHA-256 values on the test machine. Use separate empty profiles. Import just the six named files in the same order, then play After Rain from Songs, pause at 0:05 and import fixture.lrc for that song. The word boundary at five seconds is real fixture data. Clicking Home again should seek to 0:20. Do not point a test instance at a personal library.

## Remaining differences and acceptance

| Area | Open review |
| --- | --- |
| Library and menus | The search field filters in place. The v1 command palette, sort menu, artist imagery, playlist management and album overflow actions are still simplified. Track actions use a modal list. |
| Layout and motion | Font rasterization, cover cropping, title weights, spacing, hover and page transitions differ. The dock keeps an inline volume slider. Queue actions are visible and the panel starts below the title controls. |
| Settings and themes | Native settings use a shorter set of sections. Startup, command customization, mini-player modes and visual quality controls do not match v1. The native theme and lyric palette are approximations. |
| Lyrics | Native scrolls by keeping neighboring rows visible with Slint smooth scrolling. V1 uses a custom animated scroll and word reveal. The native player colors real active words and keeps import, editing and offset controls visible. |
| Island | Native clipping, dwell and controls are distinct from v1's WebView presentation. Visual timing, secondary monitor behavior, physical 125% scale, media keys and notification interactions still need acceptance. |
| Validation | Synthetic fixture behavior is scoped to the tested Windows host. Audible fidelity, hardware and display changes, large-library performance and full provider coverage are unverified. No deferrals have been approved. |

## Additional interaction tests

On the Windows desktop I created a playlist using the keyboard, added After Rain from the track menu and removed it again. The six source tracks remained. I edited a fixture title and selected a custom cover, then restarted with the same six files. The edited title, manual cover flag, lyric record and track count survived. The title controls maximized, restored and minimized the app.

A separate generated silent MP3, tagged for a known 213-second recording, exercised real providers in disposable profiles. The initial native run cached the correct artwork but starting playback advanced the track revision and prevented attachment. A restart loaded the cached result. Missing-cover updates now account for play history while preserving the repository checks on identity, tags, version and manual art. A regression test covers a concurrent title edit. V1 and the native candidate both left near-tied lyric candidates unattached. The rebuilt native executable and v1 both saved one cover and zero lyrics on their first run with this fixture. No provider lyric text is included here.

The six-track run restored After Rain paused at 5,633 ms with the imported duration of 65,000 ms, playlist, preferences and word data intact. V1 was paused at 5,304 ms. Clicking the line at 20 seconds and then the one at 2 seconds changed the shared position in both directions. Playing Postcards created a two-track queue. Checked the library at 860 by 560 with expanded and collapsed navigation, plus dark and light appearance at 1200 by 680. The Windows smoke test verified focus, the 145 by 34 compact region, 60 by 6 strip, fast pointer pass, dwell, 340 by 126 expanded region, contraction, minimize, restore, close and reopen.

The executable tested has SHA-256 `6e1961a3193f46b02d7e5c2d1fecaa5a39b7c0cf827b812a7a6714e867e37aa3`. This is an unsigned local review artifact. The installers from the earlier trial do not contain these changes.

## Paired Windows captures

The main client areas are 1200 by 680 at 100% scale. The first four pairs use the same six tracks before playback. Later pairs use After Rain paused at the displayed 0:05. The exact fractional seconds and the capitalization of the test playlist differ. The two automatically resolved covers in v1 failed native identity checks. The separately captured Island windows have their own bounds. Select a capture to inspect it at full size.

| View | GMusic v1.2.0 | Native preview |
| --- | --- | --- |
| Home | [![v1 Home](review/v1-home.png)](review/v1-home.png) | [![Native Home](review/native-home.png)](review/native-home.png) |
| Songs | [![v1 Songs](review/v1-library.png)](review/v1-library.png) | [![Native Songs](review/native-library.png)](review/native-library.png) |
| Albums | [![v1 Albums](review/v1-albums.png)](review/v1-albums.png) | [![Native Albums](review/native-albums.png)](review/native-albums.png) |
| Artists | [![v1 Artists](review/v1-artists.png)](review/v1-artists.png) | [![Native Artists](review/native-artists.png)](review/native-artists.png) |
| Player bar | [![v1 Player bar](review/v1-paused5.png)](review/v1-paused5.png) | [![Native Player bar](review/native-paused5.png)](review/native-paused5.png) |
| Queue | [![v1 Queue](review/v1-queue5.png)](review/v1-queue5.png) | [![Native Queue](review/native-queue5.png)](review/native-queue5.png) |
| Now Playing | [![v1 Now Playing](review/v1-playing.png)](review/v1-playing.png) | [![Native Now Playing](review/native-playing.png)](review/native-playing.png) |
| Timed lyrics | [![v1 Timed lyrics](review/v1-lyrics5.png)](review/v1-lyrics5.png) | [![Native Timed lyrics](review/native-lyrics5.png)](review/native-lyrics5.png) |
| Recently played | [![v1 Recently played](review/v1-home5.png)](review/v1-home5.png) | [![Native Recently played](review/native-home5.png)](review/native-home5.png) |
| Classic | [![v1 Classic](review/v1-settings5.png)](review/v1-settings5.png) | [![Native Classic](review/native-settings5.png)](review/native-settings5.png) |
| Soft Ambient | [![v1 Soft Ambient](review/v1-ambient5.png)](review/v1-ambient5.png) | [![Native Soft Ambient](review/native-ambient5.png)](review/native-ambient5.png) |
| Create playlist | [![v1 Create playlist](review/v1-create.png)](review/v1-create.png) | [![Native Create playlist](review/native-create.png)](review/native-create.png) |
| Playlist | [![v1 Playlist](review/v1-playlist.png)](review/v1-playlist.png) | [![Native Playlist](review/native-playlist.png)](review/native-playlist.png) |
| Compact Island | [![v1 Compact Island](review/v1-compact.png)](review/v1-compact.png) | [![Native Compact Island](review/native-compact.png)](review/native-compact.png) |
| Expanded Island | [![v1 Expanded Island](review/v1-expanded.png)](review/v1-expanded.png) | [![Native Expanded Island](review/native-expanded.png)](review/native-expanded.png) |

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

## Follow-up acceptance matrix

The comparison starts at ee56c5c and uses the same isolated v1.2.0 Windows binary and six generated MP3s. The table records the state of the follow-up. “Implemented” applies to the specific behavior named in the second column.

| Surface | State | Remaining difference or check |
| --- | --- | --- |
| Theme tokens and shared controls | Implemented radius tiers, hover and press states, independent focus ring and disabled Play on empty playlists | Partial typography and icon metrics. Theme segments and volume placement differ from v1. |
| Sidebar, Home, Songs and Recent | Partial | Home playlist shelf uses text actions. The command palette, sort menu, and per-row historical timestamps remain open. |
| Albums and Artists | Partial | Existing album playback and append preserve grouping. Artwork, artist presentation and the full album action menu differ. |
| Liked, Broken and Playlists | Implemented dedicated empty states and liked collection header | Partial playlist editing UI, filtering, ordering and recovery workflows. |
| Metadata | Implemented for matched fixture cases | Additional tag formats, unusual encodings and filename variants need runtime verification. |
| Automatic artwork | Implemented missing cover discovery with identity, manual cover and stale result guards | Partial batch recovery. The fixture returned unrelated covers in v1. Native keeps neutral placeholders. |
| Automatic lyrics | Implemented ranked matching and guarded save through the shared provider engine | Partial status and picker behavior. Strong positives use synthetic provider tests. Broad provider availability remains unverified. |
| Lyrics screen | Implemented genuine active-word or active-line presentation, line clicks, saved alignment, size and spacing | Partial smooth scroll and word reveal. Controls remain below the list rather than in the v1 lyrics menu. |
| Queue and full player | Partial | Native queue actions stay visible and use buttons. V1 drag reordering, the expanded dock and playback action placement differ. |
| Settings | Implemented shared playback controls, line/word settings and deep scroll anchors | Partial section coverage. Storage statistics, advanced artwork maintenance, startup controls and command customization are open. |
| Soft Ambient | Implemented bounded artwork layer crossfade | Full WebGL warp via a rendering notifier is unsupported on the pinned default backend. The probe appears above. |
| Island and window controls | Partial | Tested compact, strip, expanded and primary monitor inputs. High DPI, multi-monitor motion, media shortcuts and notification presentation need review. |
| Migration and cloud | Unverified in the live comparison | Synthetic migration tests remain the evidence for the copy boundary. Live accounts were outside this run. |

The baseline generic empty state on Broken and Liked displayed an import instruction even for a populated library. These two pages now have task-specific text, and Recent uses the v1 heading. The prior headings are visible in the baseline captures.

## Follow-up Windows captures and verification

- [1200 × 680 comparison sheet](review/followup-1200.webp)
- [1366 × 768 comparison sheet](review/followup-1366.webp)

Each sheet contains 13 views from the actual v1.2.0 app, ee56c5c and the follow-up executable. The review ZIP includes the full-size captures and an offline comparison page. The only audio used in this pass was synthetic. The verified isolated v1 run and each native profile agree on the six fixture tracks. External artwork cached by v1 for the two unverified tracks is visible in the v1 column. Native does not attach it. V1 and native playlist naming differs in capitalization. The recorded player time is 0:05 in the paired views.

The release-mode suite passed 153 tests before the final Broken, Liked and Recent presentation changes. The final executable passed the release check and build, formatter check, separate Windows playback test and Windows Island smoke. The smoke exercised no focus theft, fast pointer pass, dwell, 145 × 34 compact, 60 × 6 strip, 340 × 126 expanded, contraction and reopen. The software renderer probe again reported Unsupported. Live Windows checks covered window maximize and restore, timed LRC import, lyric selection, settings navigation and saved playback state. No provider threshold or audio timing was changed.

## Follow-up performance sample

Windows 11 build 26200, Intel Core i5-6300U, 96 DPI, 1200 × 680 before minimization. Classic appearance and six synthetic tracks. Each row uses 12 one-second samples. CPU is the process tree's CPU time as a percent of total logical CPU capacity. Working set sums the process tree, including shared pages. Native runs have one process. V1 includes WebView2 child processes.

| Build and state | CPU mean / peak | Working set mean / peak |
| --- | ---: | ---: |
| v1.2.0, Home paused | 0.944% / 3.516% | 498.61 / 511.77 MiB |
| ee56c5c, Home paused | 0.749% / 2.344% | 104.06 / 104.15 MiB |
| Follow-up, Home paused | 0.521% / 1.562% | 104.08 / 104.09 MiB |
| v1.2.0, Home playing | 7.910% / 20.312% | 495.26 / 512.32 MiB |
| Follow-up, Home playing | 2.604% / 3.906% | 48.12 / 48.12 MiB |
| v1.2.0, minimized playing | 4.753% / 8.203% | 473.11 / 474.18 MiB |
| Follow-up, minimized playing | 1.921% / 3.906% | 45.05 / 45.05 MiB |

These are short observations and include Windows working-set trimming after a minimize and restore. The native playing sample came after a restart and window smoke interactions. Different cache histories, background work and sampled process scheduling can change these numbers. A matched long duration soak, GPU use and frame pacing remain unverified.

Portable executable SHA-256 is 6a494349fbe93c8b2744fbd9c145d050ee239d9e063f1223cb43685dce5cb9e7.

## Third pass • controls

Reference base.css uses #6b6b70 secondary text and #f5f5f7 raised surfaces in light mode. Applied those colors, shared type and size tokens, grouped theme selectors, nav press and primary hover feedback. Retain the independent focus indicator and disabled action guard. Runtime verification pending.

## Third pass • layout

The old sort caption implied a dropdown but cycled through four keys. Exposed all six TrackListSection choices. Playlist scrolling now reserves the footer. Empty panels use a 272px ceiling. Check compact layouts and reflow on the running build.

## Third pass • discovery and lyrics

The shared Rust engine ranks fresh provider results. v1 lyricsService also rechecks cached results. Native now reapplies matching::rank and requires prior acceptance for the identical recording. Manual selection still checks metadata and document freshness. Partial tags retain import.rs evidence rules. No artist means the cover identity check cannot pass, so prompt for metadata. Offset steps now match v1 at 500 ms. Untimed rows no longer advertise a seek.

## Third pass • settings and playback

Counts come from native SQLite on the worker. Database size excludes separate files. Missing-cover recovery queues at most 24 identified tracks per request and reports submissions only. Existing overrides and stored covers are excluded. Settings and dock use the same gain callback. Further work remains on v1 command customization and maintenance.

## Third pass • motion

Added finite lyric color and player cover transitions, reduced-motion support in the Island meter, and a stronger desktop ambient layer. All use existing snapshot changes, without an additional timer. The v1 warp shader is still outside the software notifier API.

## Third pass • regression baseline

The v1 test executable is a disposable copy of the MSI extraction with com.gmusic.desktop changed to the test profile identifier com.gmusic.test9op. A prior helper binary used another identifier and was rejected before launch. The release MSI SHA-256 matches the reference above. The first reference run captured all pages but rediscovery by visible width failed after minimization. The rerun retained the original handle, restored the window and closed cleanly. Both reference and native test profiles contain only the six generated tracks. Native automation now lives in tests/parity_windows.py. It reproduced the baseline failure when asserting the saved Duration sort.

## Third pass • corrective review

The first portable run confirmed Duration selection and the four embedded artwork references. Settings needed intrinsic width cloud and backup actions. The v1 MiniPlayer mode reference resolves Auto to Standard at desktop width and uses a compact layout below 900px. The native dock now has compact controls and progress, expanded lyric and queue links, persistent selection, and a minimum height of 640px for the expanded preview.

## Third pass • verification

The Windows test entry point is `python -B tests/parity_windows.py target/parity-desktop/GMusicNative.exe target/parity/new-run` from native. Always supply a new output directory. It creates a fresh profile, uses PrintWindow for each capture and reads only the generated database in read-only mode. The 96 DPI script sends client coordinates to windows owned by the test process. No audio files, library records or app settings from the installed app are used. In the v1 test profile, two online thumbnails from the earlier discovery run are unrelated to the synthetic tracks. These are visible in captures and excluded from successful match counts.

### Audit and evidence boundaries

- Compared `src/styles/base.css`, Sidebar, TrackListSection and MiniPlayer with `ui/main.slint`. The extra preference for Expanded uses the existing queue and active lyric row. Below 900px the dock is compact. Below 640px height the extra preview is hidden to keep settings reachable.
- Compared `src/services/lyrics/lyricsService.ts`, `src-tauri/src/lyrics` and `src-tauri/src/artwork` with native import, discovery and media. Valid tags win. A partial artist tag plus a track number recovers Dusk. A dash alone in Blue - Green supplies no reliable artist. Both recordings lack embedded art. The reference resolves unrelated images, so copying those hits would fail the identity policy. Native leaves unverified covers blank.
- The native lyrics adapter retains the desktop provider engines and guards for title, artist, recording version, duration and ambiguity. A cached candidate has to survive a new ranking and its prior acceptance. An ambiguous response can be offered immediately for selection. Stale edits and documents are checked before writing. The synthetic offline tests cover strong matches, manual protection and changed identity. Provider availability and v1's automatic upgrade of an existing plain document to a stronger timed result remain outside this evidence.
- The v1 IntroSplash and web warp have separate timelines. The native window does not port those browser animations. The renderer probe applies to the Slint 1.19.1 software backend only. There is no evidence that all Slint renderers lack those capabilities.

## Third pass • dock icon regression

The initial 1200px capture had a uniform RGB 17,17,19 in the expand control. Replaced the text glyphs with ChevronUpIcon and ChevronDownIcon paths from src/components/Icons.tsx. Restored compact padding and reduced shelf spacing when the dock preview is expanded.

### Current classification

| Area | Status | Evidence and outstanding differences |
| --- | --- | --- |
| Controls and layout | Partial | Shared theme segments, button states, SVG chevrons, Local Library card with a playlist, compact cloud and backup actions and bounded empty panels are visible. Weight, line metrics, inactive opacity, heart fill, home playlist cards and drawer geometry still differ. |
| Library | Implemented for the six sort choices | Duration sorts 1:00 through 1:05 and survives restart. Recently played uses live history. V1 locale-aware numerical text ordering, global command search, advanced playlist editing, album menus and Recent dates are partial. |
| Metadata and artwork | Partial | Same six metadata tuples as the v1 database. Four embedded covers. One eligible missing-cover search queued from Settings. No verified extra cover on these fixtures. Recovery stops when the queue fills or after 24 submissions. It has no persistent batch cursor. |
| Lyrics | Partial | The imported LRC has a real word at 0:05. Line style, spacing 1.9, automatic scrolling and a line click seeking to 14,000 ms were exercised. The preview uses line coloring and bounded scrolling. The v1 animated word reveal and menu layout remain different. |
| Dock and playback | Implemented for the tested actions | Confirmed auto, expanded, compact and standard, preview content, fullscreen queue, volume 0.4921875, repeat all, shuffle, pause and restore. Queue drag and drop and v1 volume flyout remain partial. |
| Settings | Partial | Playback, appearance, lyrics, library statistics and recovery controls are present. Startup animation, configurable commands, full advanced maintenance, system motion behavior and visual quality modes remain open. Some count labels use plural wording for one item. |
| Soft Ambient | Partial | Finite cached image transitions and tint. Fullscreen WebGL through the software rendering notifier is unsupported in the tested configuration. |
| Island | Implemented for the 96 DPI smoke | Compact 145×34, strip 60×6 and expanded 340×126, intentional dwell, contraction and reopen. Motion timing, notification parity and secondary displays remain unverified. |
| Broken in prior builds | Reproduced and corrected | 6c1ebcd selected Title instead of offering Duration. The first dock glyph rendered blank. The final script checks the drawer and visible icon regions at both widths. |
| Unverified | Manual acceptance remains open | Windows 10 22H2, physical 125% DPI, mixed monitors, keyboard-only and assistive technology traversal, audible quality and device loss, large libraries, prolonged memory and frame pacing, real cloud synchronization and remote playback. No accounts or user media were used. |

### Verification commands

From `native`, with the existing pinned dependencies and offline Cargo cache, no clean and no dependency changes.

- `cargo fmt -- --check`, `cargo check --release --offline --locked -j 2` and `cargo build --release --offline --locked -j 2` passed.
- `cargo test --release --offline --locked -j 2 --bin gmusic-probe library_sort_matches` first reproduced the history bug. `cargo test --release --offline --locked -j 2 --lib` passed 105 tests with one Windows device test ignored. The combined `cargo test --release --offline --locked -j 2` initially failed on the new recovery fixture's missing filename. Fixed the fixture and reran `cargo test --release --offline --locked -j 2 --bin gmusic-probe` with all 32 passing. The subsequent SVG and layout-only edits were verified by the final build and runtime checks.
- Ran the compiled integration binaries `target/release/build/gmusic-probe/feb7d6aaa7088291/out/codecs-feb7d6aaa7088291.exe` and `target/release/build/gmusic-probe/f970aeac68366e5b/out/migration-f970aeac68366e5b.exe` directly. All 13 codec and five migration tests passed.
- `cargo test --release --offline --locked -j 2 --lib windows_playback -- --ignored --nocapture` passed with PROBE_MP3 set to a generated 90-second silent file. `cargo run --release --offline --locked -j 2 --example software_probe` returned `Rendering notifier on Winit software: Err(Unsupported)`.
- `python -B tests/parity_windows.py target/parity-desktop/GMusicNative.exe target/parity/proof5` and `python -B tests/window_smoke.py target/parity-desktop/GMusicNative.exe --island` passed. The captures for 13 views were inspected at both window sizes. The light theme, import, editor-related controls, menu and additional settings captures are in the local gallery.
- The local Windows harness in `target/parity` used `python -B checkref3.py`, `python -B paired.py proof5` and `python -B extra4.py proof5` for the isolated reference, paired capture and additional interactions. The reference executable, CDP setup, temporary profiles and local-only helper scripts are excluded from Git. The portable gallery compares v1, ee56c5c, 6c1ebcd and this build. Older native columns come from archived fixture runs. Different greetings reflect local capture times.

### Windows measurements and captures

Windows 11 build 26200, i5-6300U, 96 DPI, 1366×768, six silent MP3 files, Home in Classic appearance. After compilation ended, `python -B sample5.py proof5` ran each executable separately. Each row uses 15 one-second intervals measured by a monotonic clock. CPU is user and kernel time divided by elapsed time and logical CPU count. Memory is the sum of working sets, including shared pages. V1 includes WebView2 processes. Native had no child processes at the check.

| Process and state | CPU mean / peak | Working set mean / peak MiB |
| --- | ---: | ---: |
| v1 paused | 0.154% / 1.150% | 485.80 / 511.33 |
| Native paused | 0.360% / 1.552% | 43.83 / 43.83 |
| v1 playing | 5.367% / 23.129% | 492.42 / 512.48 |
| Native playing | 0.845% / 1.922% | 43.81 / 43.83 |
| v1 minimized playing | 3.700% / 6.201% | 468.49 / 471.10 |
| Native minimized playing | 0.489% / 1.543% | 39.93 / 39.93 |

Playback continued through minimization. V1 reported 40.297 s and native saved 40.227 s after restore. Paused CPU was higher in this native sample. These are short observations with different process and cache histories. They cannot establish an idle regression trend, leak freedom, battery impact, GPU load, frame pacing or large-library performance.

The review sheets compare v1.2.0, 6c1ebcd and the current native build. The full local gallery adds the original ee56c5c column. The Home comparison was recaptured with both apps running after the reference startup overlay cleared using `python -B pair-final.py proof5`. Full-size paired captures include the later native shuffle and repeat settings.

| Client | Home and library | Playlist, settings, queue and player |
| --- | --- | --- |
| 1200 × 680 | [Views 1–7](review/parity-1200-1.webp) | [Views 8–13](review/parity-1200-2.webp) |
| 1366 × 768 | [Views 1–7](review/parity-1366-1.webp) | [Views 8–13](review/parity-1366-2.webp) |

Implementation commit 112aaf4, unsigned portable x64 SHA-256 `896780eb23af3b9e2c484a46bf7b5f064b2ac84c14c9c5bf8301e07c9007677b`. No release or installer refresh. The generated package, gallery, checksums and ZIP are local artifacts.

## Discovery recovery • artwork

v1 desktop keeps stored order in normalization.ts (the browser branch also examines filenames). It strips the placeholder, allows a meaningful combined title through artworkService.isInsufficientMetadataForDiscovery, then splits it inside the Rust provider's normalize_metadata_query. V2 blocked unknown artists before the shared ranker and compared the placeholder after lookup. Require a single separator, matching filename title and verified returned artist. No personal cache was opened.

## Discovery recovery • lyrics

v1 desktop lyricsService normalizes before native discovery, then re-ranks and respects the native ambiguity veto. Its web fallback runs when desktop discovery is unavailable. A combined title without an artist is not guaranteed to auto-attach in v1 either. The shared Rust matcher requires score ≥80, title ≥0.85, artist ≥0.75, compatible version and duration within five seconds where available. Retain ambiguity veto and previous lyrics checks.

## Soft Ambient • full cover field

PageCoverBackdrop uses a cropped faded blur. FullscreenAmbient uses a separate runtime. Native had stretched the strip and obscured it on Lyrics. Compare a cached 160×96 sampled field with curved coordinates, blur and vignette against the old strip. Crossfade for 700 ms unless reduced motion. No live shader interpreter.

## Now Playing • matched layout

Compare After Rain at 5622 ms. Keep editing and queue actions reachable. Active line scales and moves forward, neighboring lines fade with distance and word color uses genuine timestamps.

## Provider verification • synthetic data

Import preserves valid tags. Native import.rs::infer requires supporting evidence before storing a split. For lookup, NFC, apostrophe and whitespace cleanup precede the shared separator and noise filters. Filename fallback requires agreement with a nonempty title. A conflicting tagged artist wins. No changes to stored metadata, original files, provider thresholds or cloud.

The artwork engine checks disk cache, then MusicBrainz release groups and releases with Cover Art Archive, then iTunes song, meaningful album and primary artist fallbacks. The normalized artist must still agree before promoting an image into persistent storage. The new loopback test uses generated PNG and synthetic provider JSON with the reported strings, an empty temporary cache, then stops the server and compares bytes on repeat. Prior covers in a personal v1 installation could also be embedded, imported or cached. No evidence here identifies which one was displayed.

Automatic lyrics discovery skips existing documents, uses lrcmux, LRCLIB and LyricsDB, ranks by identity and timing capability, coalesces duplicates and requires selection on genuine conflicts. Exact and search behavior depends on provider. A warm response is re-ranked with its prior acceptance veto. The DB worker checks the original title, artist, filename, normalized query, import time and prior document again before attaching. Manual changes survive in-flight discovery. No real catalogue was queried for the reproduction.

## First visual pass • reference comparison

First comparison showed the header and active word were visible. The transport backgrounds occupied 56px vertically instead of the control's 34px. Wide layout put the first lyric too high. Increased coverage of transparent areas from the palette and adjusted blur.

## Ambient playback review

### Captured evidence

v1.2.0 is on the left and native is on the right in the first three comparisons. The screenshots are unscaled captures of the running apps joined after capture. Both windows used the same client dimensions including their 38px title bar. The v1 inset frame and native edge-to-edge chrome remain visible.

- [Now Playing at 1200×680](review/ambient/player.png)
- [Populated word-synced lyrics at 1200×680](review/ambient/lyrics.png) and [1366×768](review/ambient/wide.png)
- [Native before this change at 1200×680](review/ambient/before.png) with Soft Ambient selected and hidden by the Lyrics surface
- [Native before and after Choose cover](review/ambient/accent.png) at 0:08. The two backgrounds and progress colors respond to the blue and orange fixtures.
- [Playback and timed line seek](review/ambient/follow.png) and [track menu and lyrics editor](review/ambient/actions.png)

Use tests/parity_fixtures.py to generate the isolated six-track set. Import After Rain with its embedded logo and fixture.lrc in disposable profiles. Use dark Soft Ambient, artwork tint enabled, left alignment, 32px lyrics, 1.5 spacing, word mode, zero offset, motion enabled. Pause at 5622 ms. Compare the third line and its second word, play through Home again, pause and click River to sea. Expect 8000 ms. Choose another synthetic cover, select Final verse and check 35000 ms. Inspect Edit lyrics without saving. Do not open production profiles.

Local Windows harness commands in target/parity were `python -B ref6.py`, `python -B inset6.py`, `python -B run6.py prior6`, `python -B paired6.py`, `python -B run6.py result6`, `python -B paired7.py` and `python -B run7.py result7`. The prior6 harness hit a reporting-only AttributeError after saving its captures and waiting for shutdown. The corrected runs recorded exit codes. These local helpers depend on prepared disposable profiles and are excluded from distribution. The paired reference uses the isolated MSI extraction described above. CDP reported 5.622 s and the native saved session was 5622 ms. Reference and native each exited normally. Captures confirm word emphasis, later line emphasis, changed scroll position, backward and forward seek, cover replacement and retained enhanced LRC timestamps.

### Final portable measurements

Windows 11 build 26200, i5-6300U, 96 DPI, 1200×680. Reference shut down, no build in progress. Measured the native process tree with psutil using 15 one-second monotonic intervals per state. CPU is process time divided by actual elapsed time and logical CPU count. RSS sums resident working sets. Paused and playing both show artwork, lyrics and Soft Ambient.

| State | Mean CPU | Peak CPU | Mean RSS | Peak RSS |
| --- | ---: | ---: | ---: | ---: |
| Paused | 0.026% | 0.388% | 46.07 MiB | 46.07 MiB |
| Playing | 1.420% | 5.025% | 48.60 MiB | 48.64 MiB |

Short samples only. Do not infer long-session memory stability or frame pacing from these figures. Native uses a sampled, blurred gradient with cover crossfades. The earlier software_probe result for the current software renderer rules out the direct rendering notifier path there. The WebGL warp and v1 custom script runtime are absent. Differences remain in transparent cover scale, glyph rendering, shadow, background trajectory, lyric viewport centering, visible queue button and always-available editor controls. Verify multi-line lyrics, light and reduced motion, high DPI, Windows 10 and extended playback separately. Personal cache history and live provider availability remain unverified. Release acceptance stays open.

## Restoration matrix at 47492be

Both capture sizes, states, fixture identities and historical CPU/RSS samples are recorded above. Source baseline verified against the v1.2.0 tag. The working copy on the offline-UX branch contains later uncommitted changes and is excluded from the reference.

|Workflow / priority|V1 owner|Native owner|Observed state and verification target|
|---|---|---|---|
|Import and media discovery / P1|importService, lyricsStore, MatchPickerDialog|import.rs, media.rs, discovery.rs, Ops::offer_matches|Partial. Fixture and loopback evidence above. Compare candidate album, duration, capability, retry and late track changes.|
|Soft Ambient / P1|warp-background.ts domain warp|visual::ambient_stage, Main stage|Partial. Static crop and transition only. Probe actual FemtoVG graphics context and capture continuous motion.|
|Player and lyrics / P1|NowPlayingPage, LyricsView, AmllLyricPlayer|main.slint lyric list, App::sync|Partial. Paired screenshots and timestamp seeks above. Check multiline scroll and keyboard access to editing.|
|Shell and themes / P1|AppShell, Sidebar, TopBar|main.slint, Theme|Partial. Verify title controls, focus, reduced motion and page geometry at both sizes.|
|Library / P1|LibraryPage, PlaylistsPage, useTrackActions|model.rs, actions.rs|Partial. Historical desktop fixture confirms sort, album ordering and playlist add/remove. Check navigation and restoration.|
|Queue and transport / P1|playbackStore, QueuePanel|transport.rs, queue.rs, main.slint|Partial. Native playback and restore tested. Compare clear upcoming, reordering, repeat and final-track behavior.|
|Preferences and Island / P1|SettingsPage, notch|actions.rs, island.rs, main.slint|Partial. Prior desktop interaction and dwell tests; physical mixed DPI open.|
|Cloud and migration / P1|cloudStore, migrationService|cloud.rs, migration.rs|Live unverified. Use isolated mocked contracts and verify offline startup.|

## Windows restoration review

Tested source 29a699c on dev/native-v2, baseline v1.2.0 at c13cfc4. The following results supersede the status column of the previous matrix for these cases. The V1 captures are the earlier isolated Windows runs, reused for comparison. The later offline UX and notch changes in the separate web worktree are outside this baseline.

| Phase | Evidence and status | Remaining acceptance |
| --- | --- | --- |
| R0 | Confirmed tag, PR head 4c38321 at intake and all 17 worktree records. Three paths absent. Two worktrees had changes. | The previous matrix groups workflows. A complete control-by-control comparison is still open. |
| R1 | Partial. discovery.rs uses generation checks for late preparations. main.rs reports DB failures to the original search. media.rs and lyrics.rs cover progress, cache and ambiguous results with local fixtures. | Live provider equivalence and recovery during network changes unverified. |
| R2 | GPU motion verified on Intel HD 520 in Now Playing with timed lyrics. Slint defaulted to GLES 2 and silently used static visuals in the first run. Requesting desktop GL 3.3 restored the shader. --software startup and exit passed. | Static backgrounds outside the player. Device loss, unsupported GL startup and exact trajectory unverified. If graphics initialization fails, launch with --software. |
| R3 | Partial. [1200 by 680](review/restoration/lyrics.png) and [1366 by 768](review/restoration/wide.png) at 5622 ms. The active line aligns closely with V1. | Transparent artwork is smaller, shadows and glyphs differ, queue control remains visible. More multiline and hover checks needed. |
| R4 | Partial. [Windows search](review/restoration/search-results.png) selected After Rain with Enter. System motion settings and keyboard navigation updated. | Light theme, focus traversal and scaling need wider manual coverage. |
| R5 | Partial. Playlist tile, recency and grouping tests passed. Album menu opened during desktop review. | Full drag, bulk action and navigation restoration matrix open. |
| R6 | Queue drag persisted the swap of upcoming tracks. Playback continued minimized and resumed at 33054 ms. Silent device test exercised seek, repeat and end. | Hardware keys, audibility, wake and device switching remain unverified. |
| R7 | At 96 DPI, compact 145 by 34, passive 60 by 6 strip, dwell, expanded 340 by 126, direct exit and dismissal passed. System theme, reduced motion and Soft Ambient survived portable restoration. | Physical mixed DPI, real tab close, Alt+Tab and exhaustive preference parity open. |
| R8 | Offline tests and unsigned portable review passed for the cases below. No live account, release, installation or production change. | Live cloud, Windows 10, long sessions, installer certification, signing and owner approval open. |

### Reproduction and performance

Windows 11, i5-6300U, Intel HD Graphics 520 driver 31.0.101.2111, FemtoVG GL 3.3, 96 DPI. Six silent fixtures from the earlier baseline3 profile, auto artwork and lyrics off. Timed After Rain at 1200 by 680 after resizing to 1366 by 768 and back. [12 captured frames](review/restoration/motion.webp) are a short playback sample. [Draw intervals](review/restoration/restoration-1797698148273479600.log) include scheduling and submission. Across ten blocks of 60 intervals, nine medians were 40.04 to 40.52 ms and one was 17.14 ms. Block p95 ranged from 40.70 to 41.58 ms. These measurements do not establish GPU completion time or 60 fps.

Process CPU time divided by elapsed time and logical CPU count. Mean working set sampled every 500 ms with psutil, no child processes observed at sample block boundaries. Short run only. Playback exceeded the 60 to 100 MiB target.

| State | Seconds | CPU | Mean working set |
| --- | ---: | ---: | ---: |
| Paused | 15 | 1.742% | 134.50 MiB |
| Playing | 15 | 2.236% | 122.84 MiB |
| Minimized | 6 | 0.390% | 117.57 MiB |

From native, cargo fmt -- --check and git diff --check passed. Cargo used --release --locked --offline -j 2 for build and test. Library 112 passed, the one ignored windows_playback test passed separately with PROBE_MP3 set to a silent 90-second fixture. Application 39, codecs 13 and migration 7 passed. Run python -B tests/window_smoke.py GMusicNative.exe with --island, --require-gpu or --software separately. The GPU check verifies context initialization. The draw log and motion recording verify actual playback rendering. The local capture helper target/parity/restoration_final.py and baseline profile are outside Git.

## Native follow-up against v1.2.0

Resumed from 5a1aefd on dev/native-v2. The remote draft head matched the clean native checkout. The v1.2.0 tag resolves to c13cfc4 and its src and src-tauri match the native branch. The separate offline UX worktree and installed app are excluded. Reuse the paired Windows reference captures above. The following rows supersede historical open items for the named controls only.

| Phase and priority | V1 owner | Native owner | Behavior and review status |
| --- | --- | --- | --- |
| R0 P1 | Windows v1.2.0, AppShell | Main, tests/parity_windows.py | The reference is the isolated V1 Windows capture. Compare both client sizes at 96 DPI. |
| R1 P1 | artworkService, lyricsService, MatchPickerDialog | media.rs, discovery.rs, operations.rs | Artist, title, album, duration, difference, provider and capability inform selection. V1 offers selection without a lyric-text preview. The missing-cover batch resumes after the last submitted song using added time and ID. A capacity-one test reproduces starvation after an unmatched first request. The count describes submissions only. |
| R2 P1 | AmbientBackdrop, FullscreenAmbient, visualMode | warp.rs, visual.rs, Main | V1 uses a static page crop outside Now Playing. Full and Balanced keep the GL warp during visible playback and pause. Lite and reduced motion use a static cover. Full adds the player shadow. Native does not execute browser effect scripts or reproduce CSS glass filters. |
| R2 P1 | Artwork, artworkCache | ArtCache, Rows::show_image | Decoded player covers are shared across worker replies. Only one full-size cover remains in the worker cache, with the existing 16 MiB overall limit. A repeated row replaces the prior image. The UI still owns its own Slint images. The regression checks allocation identity and eviction with an outstanding reader. |
| R3 P1 | NowPlayingPage desktop layout, Artwork | Cover, Seek, Transport | Match object-cover, 94% paused scale, centered header between the close and right actions, and 44 px time columns. Escape unwinds Lyrics to Now Playing before leaving the player. Queue remains available with Q and in Track options. |
| R3 P1 | LyricsView, AmllLyricPlayer | Main verses, App::sync | Timed rows still read the native clock. Visible rows use measured height and a 36% viewport anchor, clamped to the scrollable range. A distant seek first brings the row into view. Controls appear on hover or keyboard focus. Slint uses row scrolling and timed word color instead of the V1 scroll transform and word reveal. |
| R4 P2 | Sidebar, Windows musicOnly search, IntroSplash | Main, palette.rs, intro.rs | Collapsible navigation, startup preference, search and music-only result selection retained. Compare keyboard focus and real window hit targets. Windows font metrics and native menu layout differ. |
| R5 P1 | LibraryPage, PlaylistDetailPage | Catalog::view, App::navigate, actions.rs | Six sort keys, remembered library offsets, grouped albums, recent history, likes, selection, membership and drag order. The V1 album action starts playback and Artists uses a generic icon. Titles, artists and albums use cached Windows sort keys with numeric ordering and case and accent folding. Visiting Broken no longer replaces the remembered library tab. |
| R6 P1 | playbackStore, queue.ts, commands.ts | transport.rs, Catalog::random_pool | Play Random uses the same filtered IDs for the selected index and queue. Known native failures are excluded unless all tracks are unavailable. The queue drawer retains explicit move buttons and drag handles. Volume stays inline. |
| R7 P1 | SettingsPage, buildCommandCatalog | Main Settings, App::action | The shipped desktop settings list runs commands, without key rebinding. Navigation, current track controls, queue, playlist creation and random playback use the existing callbacks. Visual quality remains independent of reduced motion. |
| R7 P1 | Notch | island.rs, island.slint, mode.rs | Compact and expanded meters use playback position. Paused and reduced-motion meters stay still. Native region transitions remain discrete around the animated content. |
| R8 P1 | backupService, app preferences | migration.rs, App::reply | Portable round trips include quality, startup, artwork tint, dock, lyric style, spacing and discovery switches. V1 named lyric sizes map to 26, 32 and 36 px within native limits. A local discovery opt-out wins at import confirmation. Preferences arrive before the library, and sources still arrive before session restore. |
| R8 P1 | cloudStore, migrationService | cloud.rs, cloud/sync.rs, library.rs | Offline tests cover origin and ownership checks, conflicting updates, rejected local paths, account binding, migration integrity and rollback. No live credentials, uploads or production records used. Keep V1 and web available for cloud-only libraries. |

### Recovery and desktop workflows

The comparison uses the existing isolated V1 Windows captures on the left of [the 1200 pair](review/ambient/lyrics.png) and [the wide pair](review/ambient/wide.png). The old native halves are historical. See the new native [1200 × 680](review/followup49/lyrics.png) and [1366 × 768](review/followup49/wide.png) frames at 5622 ms. The transparent logo now fills the same square. At 1200 px the elapsed and total time labels flank a track from about x139 to x367. The active lyric begins at about x527. Native text metrics, active word color and shadow falloff still differ. The GL animation uses independent phase, so matching elapsed time does not imply matching background pixels.

| Area | Windows exercise | Outcome |
| --- | --- | --- |
| R0, R4 | Import, Home, library tabs, Broken, Liked, Recent, playlist, settings, theme, queue and both player views at both sizes | Tested at 96 DPI. Also checked the collapsed sidebar, keyboard search and the 860 × 560 minimum. |
| R1 | Local media, mock provider and recovery tests | Synthetic matching and failure cases only. No external provider or private media was used to validate accuracy. See [synthetic cases](#provider-verification--synthetic-data). |
| R2 | Full with animated cover, Balanced comparison, Lite, reduced motion and explicit software fallback | Motion on the Intel GPU. Static modes still allowed line seeking and Escape. Full uses one 96 px mask scaled with the cover. A luminance rolloff on the dark stage protects white text. |
| R3 | LRC import, timed line click, forward and backward wrapped seeks, wheel and offset changes, Escape | The long-line test brought a three-line lyric to 36% at 14 s and returned to 5211 ms. A 65-line fixture at 51680 ms returned to the same position after manual scrolling. The timer previously never started. The notification previously intercepted the second offset change. |
| R5 | Songs, Artists, Broken and back, sort, selection, batch add, playlist drag, missing audio and relink | A capacity-limited recovery test and a numeric title ordering test failed before fixes. The library remembered Artists after visiting Broken. Two selected tracks were added, then their stored order reversed by drag. A missing synthetic file kept its metadata and playback moved on. Relink through the Windows picker restored the same track ID to available. |
| R6 | Session, queue and shortcuts | M toggled mute, R cycled all, one and off, S kept six distinct IDs, L persisted the like, and arrows sought ±5 s. Q opened the queue and dragging swapped the expected IDs. Enter on the search result created a one-song queue. |
| R7 | Settings command, motion, Island and windows | The navigation command opened Home. The Island run exercised compact 145 × 34, passive 60 × 6 and expanded 340 × 126, dwell, direct exit, minimize and dismissal. |
| R8 | Preference import, offline suite, Windows playback, review package | Portable preferences include discovery opt-outs. No production library, installer or cloud account involved. |

These checks span incremental binaries on this branch. The final portable was built using `cargo build --release --locked --offline -j 2` from native. `cargo fmt -- --check` and `git diff --check` passed. `cargo test --release --locked --offline -j 2 --quiet` passed 112 library, 41 binary, 13 codec and 8 migration tests. The later `cargo test --release --locked --offline -j 2 --bin gmusic-probe --quiet` passed 42 including the added sort test. One additional device test passed with PROBE_MP3 set to a generated silent MP3 and `cargo test --release --locked --offline -j 2 --lib windows_playback -- --ignored --nocapture`. That gives 176 distinct passing tests across the runs. The last UI-only change was checked on Windows. The Island command was `python -B tests/window_smoke.py target/review49/GMusicNative.exe --island`.

The final executable passed `python -B tests/parity_windows.py target/review49/GMusicNative.exe target/parity/qa49f`. The test now checks the active glyph position independently of the hover background, plus both saved offset changes. [The confirmation](review/followup49/offset.png) now occupies the duplicate title area. Initial 1366 × 768 captures at the exact screen origin intermittently showed a stale or scaled 1200 frame and the drawer check failed. The final test waits for presentation at the new size and for the drawer surface. Both client areas are unchanged. The test window starts at (12, 12) so its bounds differ from the physical monitor. True screen-sized presentation still needs visual confirmation on hardware.

### Memory and frame timing

The review laptop ran Windows 11 on an i5-6300U with Intel HD Graphics 520, driver 31.0.101.2111. FemtoVG initialized desktop GL 3.3. Both runs used the same six silent MP3s, embedded art and timed After Rain lyrics from the isolated baseline3 profile. Automatic searches and startup animation were off. The playback view was 1200 × 680 at 96 DPI after a resize to 1366 × 768 and back. Full kept animated Soft Ambient on with motion enabled. No memory trimming or frame-rate override was applied.

The local psutil harness sampled working set every 500 ms. No child processes appeared at sample block boundaries. CPU is the change in process user plus kernel time divided by wall time and four logical CPUs. Measurements exclude capture of the [12-frame motion sample](review/followup49/motion.webp). See [the draw log](review/followup49/draw.txt) for 11 blocks of 60 visible playback intervals. Block medians ranged from 16.42 to 40.54 ms and p95 from 17.28 to 41.07 ms. This includes scheduling and submission. It does not measure display presentation or guarantee a frame rate.

| Build and mode | Seconds | Mean working set MiB | Peak sample MiB | Mean CPU |
| --- | ---: | ---: | ---: | ---: |
| 29a699c matched rerun, playing | 15 | 122.01 | 134.98 | 2.443% |
| Initial Full with dynamic blur, playing | 15 | 147.36 | 170.00 | 2.464% |
| Initial Balanced without shadow, playing | 15 | 114.45 | 121.95 | 2.751% |
| Final Full, paused | 15.03 | 123.37 | 136.55 | 1.871% |
| Final Full, playing | 15.03 | 115.12 | 122.86 | 2.755% |
| Final Full, minimized playback | 6.02 | 100.71 | 100.79 | 0.649% |

Final playback averaged 6.89 MiB below the matched old portable and 15.12 MiB above the working target ceiling. CPU increased 0.312 percentage points in the matched runs. The earlier 122.84 MiB / 2.24% report was a different run. Another intermediate run measured 116.26 MiB / 4.495%, so these short samples on a shared PC cannot establish a sustained CPU trend. Unique resident memory at the end of final playback was 36.48 MiB. This excludes shared pages and is not the target metric. After restore and pause the persisted position was 33354 ms. The process exited with code zero.

### Open gates for draft #49

- R0–R1. Existing captures cover the major workflows. Exhaustive control-by-control acceptance and live provider results including rate limits, availability and recovery under changing networks remain unverified. The two named matching examples use synthetic responses.
- R2–R4. Keep the visible animation and audio clock. Profile a longer run and a large library before tightening the memory budget. No claim for unsupported GL startup, context loss, all background trajectories, full keyboard traversal or every DPI. Use `--software` if desktop GL 3.3 fails. The native word highlight changes color at the real timestamp. Continuous intra-word reveal, platform font metrics, menu geometry and browser-specific effects remain different.
- R5–R7. Windows collation can differ from Chromium ICU by locale. The native drawer includes move buttons and volume stays inline. The Island animates content but changes its Win32 input region discretely to keep the passive strip click-through. Verify the visual morph, real browser tab close, focus, Alt+Tab, multi-monitor positioning, physical DPI, media keys, audio output and device disconnect, suspend and wake on the target hardware.
- R8. Test auth, sync, conflicts, remote playback and offline fallback on an authorized isolated account. Keep V1 and web for cloud-only libraries. Windows 10 22H2, long sessions, clean install, upgrade and uninstall for both installer scopes, signing, distribution review and owner approval are open. Old installer hashes do not apply. No merge, publication or deployment.

### Local review build

Application commit cf49909. The unsigned executable SHA-256 is `c9a17ef236e397f10119aa505b29c5a0c4610e2e14a798a4704c6bc881532061`. The local archive is `native/target/GMusic-Native-Parity-cf49909-x64.zip`. Extract into a new folder and use `.\GMusicNative.exe --profile (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))` in PowerShell for a clean review. Disable automatic online discovery before adding fixtures. The archive contains no library or credentials.

# Windows parity comparison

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

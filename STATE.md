# GMusic Native UI refinement · 2026-12-24

Implemented and verified on `dev/native-v2` from `6e93c8d`. Both golden checkpoint tags remain unchanged. No merge or release.

## Decisions

- Now Playing and Lyrics share monochrome transport buttons with their existing focus and hover behavior. Track options retains the scrollable track actions and adds import, edit and search or matches for the current track. Attached lyrics enable offset steps of 500 ms within ±10 seconds. Successful changes keep the dialog open and show the committed value.
- Removed the bottom toolbar, its reveal timer and the Windows pointer listener. The independent 2.5-second follow timer, playback clock and karaoke renderer remain in place.
- Removed the inline Songs filter and its retained query. Catalog navigation always passes an empty query. Global search uses the separate palette.
- Diagnostics reads the selected renderer, glass readiness, theme, visual quality and catalog counts. It reuses Broken Tracks availability rules and opens that view. No polling or telemetry.
- The shader derives directional contrast from the four existing axial blur taps and mixes in the original scene at grazing angles. The additive white rim, stroke and inner highlight are gone. Retained blur 0.12, refraction 1.34, edge strength 0.07 and Fresnel exponent 2. No extra passes, texture reads or geometry changes.

## Verification

Windows at 96 DPI, Intel HD Graphics 520, OpenGL 3.3 and software fallback. Commands run from `native/` with isolated silent fixtures.

- `cargo fmt --all -- --check` passed.
- `cargo build --locked --release -j 2` and `cargo clippy --locked --release --no-deps --bin gmusic-probe` passed with warnings including unused preset fields and style suggestions.
- `cargo test --locked --release -j 2` passed 195 tests. The one ignored hardware test also passed separately with PROBE_MP3 pointing at a 90-second silent fixture and `cargo test --locked --release -j 2 --lib audio::tests::windows_playback -- --ignored`.
- `python -B tests/window_smoke.py target/release/gmusic-probe.exe --mouse --require-gpu` and the same script with `--software` passed.
- `python -B tests/parity_windows.py target/release/gmusic-probe.exe target/ui-final` passed at 1200×680 and 1366×768. Updated obsolete playlist coordinates and dock sampling after earlier runs missed their targets. Verified lyric import, manual scroll and follow, offset persistence from 0 to 500 ms and back, navigation, sorting and window bounds.
- Additional 1366×768 captures cover sidebar and slash search, Escape back to all six tracks, Diagnostics, recovery, lyrics actions and scrolling under glass. Local screenshots are excluded from Git. See `native/target/GMusic-1366x768.zip` and the `ui-before`, `ui-after` and `ui-final` directories under `native/target/`.

## Limits

No live provider requests, mixed-DPI checks, screen-reader audit or comparative frame-time benchmark. Synthetic timed lyrics exercise the local workflow. They do not validate provider-specific matching.

## Local Windows package

On 2026-12-24, native/package.ps1 packaged clean dev/native-v2 source 866b6b9 into native/target/package-866b6b9/ with the unsigned x64 NSIS installer, MSI, portable executable, notices, guides, manifest and checksums. The NSIS file GMusic-2.0.0-x64-setup.exe is 11665043 bytes. Its verified SHA-256 is d52d95577dd387ce0b33c70a44ec2dc344ba9b8cde0fab709d0e19b776105ac0. No tests were repeated and no release was published.

## Standalone player volume · 2026-12-24

On dev/native-v2, 5f8c1d2 adds the standalone 148 × 8 px rounded slider, 12 px thumb and 48 px pointer target in Now Playing and Lyrics. The Like icon and duration temporarily hide under the slider. The dock retains its panel. Transport, persistence and keyboard handlers are unchanged.

native/package.ps1 produced the unsigned native/target/volume-5f8c1d2/GMusic-2.0.0-x64-setup.exe. SHA-256 bae8b7d6c89565a7f37f98a79242d19703aaec957edd3415ef574eeaec4ba601.

Focused Windows volume verification at 1366 × 768 used the packaged executable and disposable silent fixture profiles. Checked the visible track above artwork, minimum, midpoint and maximum drags in both views, speaker mute, M, Up, Escape and restored gain. Retried the Lyrics capture with continuous pointer movement after synthetic navigation and a pointer jump missed the control. No broader suite, installer trial or publication.

## Sliding sidebar indicator · 2026-12-25

On dev/native-v2, ece82b1 changes only native/ui/navigation.slint. A single indicator follows the selected button’s layout bounds. Slint animates its position and icon colors over 250 ms with ease-in-out easing. Reduced motion uses zero duration. Navigation callbacks, hit areas, playlist artwork selection and glass composition remain unchanged.

native/package.ps1 created the unsigned native/target/sidebar-ece82b1/GMusic-2.0.0-x64-setup.exe. SHA-256 2546d4e0d7c2e99996c65cba44d03ff9b3ad77c92e410314b0389f084c52af22.

One focused Windows check at 1366 × 768 used the packaged executable and isolated profiles. Captures showed the destination page during movement, a mid-slide redirect toward Library, and direct selection with reduced motion. Sampling was too sparse to assess every animation frame. No wider suite, installer trial or publication.

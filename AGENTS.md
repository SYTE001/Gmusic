# Engineering guide

Read the task, inspect `git status -sb` and `git worktree list`, then check the relevant acceptance criteria in [PRD.md](PRD.md). Follow explicit user scope. Preserve unrelated changes, user profiles and other working trees. Use the current source and lockfiles to resolve implementation details.

## Source map

| Responsibility | Start here |
| --- | --- |
| Native startup, App state, shutdown | `native/src/main.rs`, `bindings.rs`, `jobs.rs` |
| Actions, page state, catalog models | `actions.rs`, `navigation.rs`, `model.rs`, `operations.rs` |
| Playback and session events | `transport.rs`, `playback.rs`, `audio.rs`, `decode.rs`, `queue.rs` |
| Files, library, SQLite and migration | `import.rs`, `library.rs`, `persistence.rs`, `migration.rs` |
| Lookup and media | `track_details.rs`, `discovery.rs`, `media.rs`, `artwork.rs`, `lyrics.rs`, `cloud/` |
| Karaoke and visuals | `lyric_motion.rs`, `visual.rs`, `palette.rs`, `warp.rs` and shaders |
| Windows and Island | `windows_media.rs`, `windows_motion.rs`, `dropfiles.rs`, `island.rs`, `island_idle.rs`, `mode.rs` |
| Slint composition | `native/ui/main.slint`, `theme.slint` (Theme, Motion and model types), `controls.slint` |
| Slint views | `navigation.slint`, `catalog.slint`, `playback.slint`, `queue.slint`, `lyrics.slint`, `settings.slint`, `dialogs.slint`, `island.slint` |

Rust names after the first row are relative to `native/src/`. Native includes selected Rust sources from `src-tauri/src/` by path. Check consumers in both crates before changing shared persistence, artwork or lyrics contracts.

For web and Tauri, start in `src/app/`, `src/features/` or `src/components/`. Zustand stores coordinate actions and services. The shared audio engine lives in `src/services/audio/`. Keep IndexedDB, file access, metadata, provider and cloud operations behind their existing services. Check `src-tauri/src/lib.rs` and the relevant Rust module for desktop commands. Keep both Vite HTML entries, the service worker generator, deployment rules and migrations functional.

## Change boundaries

- Read the smallest relevant owner, its contracts and adjacent tests. Reproduce defects before editing. Prefer focused changes and existing dependencies. Keep generated bundles, lockfile churn and local captures out of diffs.
- Keep one playback authority per client. Native UI callbacks dispatch to the transport. Preserve event order, restore acknowledgements, pending import guards and final database writes. Never block the UI on a lookup or decode.
- Derive lyric progress from playback. Keep offsets separate and timestamps stable. Test duplicate anchors, escaped punctuation, incomplete cues, wrapping, seeks and resume. A test fixture alone cannot establish a real-provider fix.
- Keep UI state local where practical. Reuse Theme and Motion. Preserve hit testing, focus, accessibility, clipping, geometry, reduced motion and all quality tiers. Player expansion stays inside the app. Windows fullscreen is independent.
- Bound caches, validate asynchronous results against the current track and request, and avoid full-list work on frame callbacks. Stop redundant hidden-window work while keeping playback and media controls alive. Compare performance on equivalent hardware, renderer, resolution, power state and content.
- Keep originals intact. Never reset a database to hide an error. Validate imports and backups before replacement. Exclude machine paths, handles, tokens and temporary URLs from portable exports. Keep offline operation independent of authentication.
- Verify identity and ownership on the server. Keep private objects user-scoped. Never log secrets or commit live configuration. Preserve licenses, attribution and original branding.

## Workflow and checks

Use `bd ready`, `bd show <id>` and `bd update <id> --status=in_progress` for Beads tasks. Create a scoped issue if needed and close verified work with `bd close <id>`. Keep the project hooks and local issue database intact. Do not publish, push or synchronize remote state without authorization.

Run checks for the affected surface. See [README.md](README.md) for prerequisites, isolated profiles and packaging.

- **Native** — From `native/`, run `cargo fmt --all -- --check`, `cargo clippy --locked --release --no-deps --bin gmusic-probe`, `cargo test --locked --release -j 2` and `cargo build --locked --release -j 2` as appropriate. Use the Windows smoke and parity scripts for visual changes. Keep the review output outside source directories.
- **Web** — Run `npm run typecheck`, `npm run lint`, `npm test` and `npm run build`. For the library benchmark, run `python docs/desktop/benchmarks/phase3-library.py` after building with Chrome and Python Playwright available.
- **Tauri** — Run Cargo formatting, Clippy and tests with `--manifest-path src-tauri/Cargo.toml`. Test both the main window and Notch Island when shared playback changes.
- **Services** — Run scripts from each affected package. Verify access denial as well as successful operations. Test schema upgrades and recovery against disposable copies.

Review the diff, untracked paths and `git diff --check`. Report actual checks, limitations and remaining risks. Keep the golden baseline tag fixed.

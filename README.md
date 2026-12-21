# GMusic

GMusic is a local-first music player. Import music you own, organize it into playlists, and follow synchronized lyrics. Local playback works without an account. Online artwork and lyrics discovery and optional cloud operations require connectivity.

![GMusic Native library with imported songs and playback controls](native/landing/library.png)

## Choose a player

| Player | Platform | Storage |
| --- | --- | --- |
| Native V2 preview | Windows x64, Rust and Slint | Separate SQLite library under `%LOCALAPPDATA%\com.gmusic.native.preview` |
| Desktop v1 | Windows, Tauri and WebView2 | Desktop persistence and artwork directories |
| [Web player](https://gmusic-tawny.vercel.app/) | Modern browsers, installable where PWA support is available | IndexedDB and browser-granted file access |

Native V2 targets Windows 10 22H2 and Windows 11. It is a preview with no automatic migration or production cutover. See the [installation notes](native/PREVIEW.md), [migration guide](native/MIGRATION.md) and [historical hardware measurements](native/PERFORMANCE.md). Check [GitHub Releases](https://github.com/SYTE001/Gmusic/releases) for published builds and checksums.

## Using Native V2

- Import files or folders. Browse songs, albums, artists, favorites and recently played music. Use **Broken** to find unavailable tracks and relink files.
- Manage the queue and playlists, shuffle or repeat, resume a session, and open Now Playing inside the existing window.
- Import LRC or plain text, search for matches, edit lyrics and adjust a song's offset. Word timing enables a progressive highlight. Timed lines support click-to-seek.
- Choose the theme, Soft Ambient, visual quality and motion preferences in Settings. Enable the Windows mini player to use Notch Island.

![Lyrics over the Soft Ambient background](docs/images/lyrics.png)

### Build and run on Windows

Use the x64 MSVC Rust toolchain pinned in [rust-toolchain.toml](rust-toolchain.toml), Visual Studio C++ Build Tools and a Windows SDK. Start in the repository root in PowerShell.

```powershell
Set-Location native
cargo build --release --locked -j 2 --bin gmusic-probe
$trial = Join-Path $env:TEMP ("GMusic-" + [guid]::NewGuid())
.\target\release\gmusic-probe.exe --profile $trial
```

The app creates its own subdirectory under the supplied profile root. Omit `--profile` for normal use. Never run two instances against the same data. Pass audio paths as additional arguments. Use `--software` for a static fallback when the GPU path is unavailable. End users need a Windows audio device, current graphics drivers and the Visual C++ x64 runtime.

Keep the old player and original media until you have checked the imported library. Use **Settings → Library and backup → Preview import** with a trusted offline copy and an empty destination. A portable JSON export carries metadata, not audio or artwork. Browser-only files may need to be selected again.

### Verify the native build

From `native/`, with locked dependencies available locally, add `--offline` to Cargo commands to avoid downloads.

```powershell
cargo fmt --all -- --check
cargo clippy --release --locked --no-deps --bin gmusic-probe
cargo test --release --locked -j 2
python -B tests/window_smoke.py target/release/gmusic-probe.exe --island --require-gpu
python -B tests/parity_windows.py target/release/gmusic-probe.exe target/parity/trial
```

Use a fresh parity output directory, an interactive 96 DPI desktop, Python, pywin32, Pillow and FFmpeg. The scripts use isolated fixtures and exercise real windows. For local packaging, [package.ps1](native/package.ps1) checks for NSIS 3.13 and WiX 3.14.1. Retain the generated notices, license files and checksums. A successful build does not certify signing, upgrades or distribution.

## Web and Tauri development

Use the Node version in [CI](.github/workflows/ci.yml) and npm from the repository root. Windows desktop development also needs the Rust toolchain, MSVC, Windows SDK and WebView2.

```sh
npm ci
npm run dev
npm run typecheck
npm run lint
npm test
npm run build
npm run preview
```

Run development and preview servers separately. Vite builds the web player and Island entry, then the service worker generator prepares the offline shell in `dist/`. The service worker does not cache user audio. Browser access depends on retained permissions or a stored copy.

Use `npm run desktop:dev` or `npm run desktop:build` for Tauri. Run `cargo test --locked --manifest-path src-tauri/Cargo.toml` for its Rust tests. Check release inputs with `node scripts/validate-desktop-release.mjs` and `node --test scripts/desktop-release.node-test.mjs`. The [Windows release workflow](.github/workflows/release.yml) is draft-only and requires maintainer enablement, protected tags and environment approval. Keep credentials out of release builds.

## Optional services

Copy [.env.example](.env.example) to an untracked local environment file for the web client. Configure public Supabase URL and publishable or anonymous key, storage Worker origin and optional lyrics proxy origins. Native cloud access reads `GMUSIC_SUPABASE_URL`, `GMUSIC_SUPABASE_ANON_KEY` and `GMUSIC_WORKER_URL` at runtime. Use HTTPS origins. Never expose service-role keys, R2 credentials or signing secrets to a client.

- [Supabase migrations](supabase/migrations) define the metadata and access policies. Test them in an isolated project before rollout.
- [Storage Worker](worker/) authenticates Supabase users, derives object keys from verified identity, and handles upload authorization, completion, playback URLs and deletion. Configure the private bucket binding in `wrangler.toml` and server secrets through Wrangler using [the Worker template](worker/.dev.vars.example). Use `npm ci`, `npm run typecheck` and `npm test` inside `worker/`. Tests use Miniflare.
- [LRCLIB](lyrics-lrclib-worker/) and [LyricsDB](lyrics-lyricsdb-worker/) proxies are separate packages with their own manifests and deployment configuration.

Keep the web player's HTTPS origin and offline navigation stable. The [native review page](native/landing/index.html) is standalone and must not replace the deployed PWA.

See [PRD.md](PRD.md) for scope and roadmap, [AGENTS.md](AGENTS.md) for engineering guidance and [LICENSE](LICENSE) for the MIT license. Third-party components retain their own terms.

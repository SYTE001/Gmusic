# GMusic

An offline-first music player for Windows and the web. Bring your own audio files, build playlists and follow synchronized lyrics. Local playback works without an account.

[Windows downloads](https://github.com/SYTE001/Gmusic/releases) · [Open the web player](https://gmusic-tawny.vercel.app/) · [Release notes](RELEASE_NOTES.md) · [Report an issue](https://github.com/SYTE001/Gmusic/issues/new)

## Get started

| Platform | How to start |
| --- | --- |
| Windows x64 | Open [GitHub Releases](https://github.com/SYTE001/Gmusic/releases) and choose the EXE for your account or the MSI for all users. See the [installation guide](docs/desktop/INSTALL.md) for requirements and checksum verification. |
| Web | Open the [web player](https://gmusic-tawny.vercel.app/) in a modern browser. Install it as a progressive web app where supported. |

Windows installers appear under **Assets** after publication. Both v1.2.0 installers are unsigned. Windows may display an unknown publisher warning.

Open **Your Library**, select **Import music** and choose a local file. Use **Folder** to add a collection where folder access is supported.

## Features

- **Library** — Browse by song, album or artist. Edit titles and artists, choose cover art and organize multiple tracks at once. Relink files if you move them.
- **Playback** — Reorder the queue, play a song next, shuffle, repeat or set a sleep timer. Resume your previous session when you return.
- **Lyrics** — Import LRC or TXT files or search online. Select a timed line to seek. Word highlighting appears only when the source includes word timings.
- **Windows controls** — Open a floating player or enable Notch Island under **Settings > Appearance > Mini Player**. Hover at the top of the screen to expand its controls.
- **Keyboard search** — Press `Ctrl+K` or `Cmd+K` to find songs, playlists and commands.
- **Backups** — Export library metadata to JSON. Back up your original audio files separately.

### Windows desktop screenshots

| Home | Library |
| :---: | :---: |
| ![GMusic home with recently played music and Soft Ambient appearance](docs/screenshots/gmusic-desktop-home.webp) | ![GMusic song library with import, filtering and sorting controls](docs/screenshots/gmusic-desktop-library.webp) |
| **Now playing** | **Synchronized lyrics** |
| ![GMusic full-screen artwork and playback controls](docs/screenshots/gmusic-desktop-now-playing.webp) | ![GMusic synchronized lyrics alongside album artwork](docs/screenshots/gmusic-desktop-lyrics.webp) |

### Notch Island for Windows

A compact top-of-screen player that expands to show track information, seek and playback controls.

![Illustrated comparison of GMusic Notch Island in compact and expanded modes](docs/screenshots/gmusic-island-showcase.webp)

<sub>Presentation illustration based on the actual GMusic widget. [Compact screenshot](docs/screenshots/gmusic-island-compact.webp) · [Expanded screenshot](docs/screenshots/gmusic-island-expanded.webp)</sub>

## Storage and privacy

Windows stores library records in SQLite. The web player uses IndexedDB and caches the application shell for offline use. File access and available codecs depend on the browser or WebView2 runtime. Keep original files accessible when playing from their location.

Online artwork and lyrics searches can send track details to external providers. Cloud sync is optional. GMusic has no analytics or advertising.

## Tech stack

### GMusic 2.0.0 for Windows x64

**Release candidate.** The Windows player uses Rust and Slint, a local SQLite library and a single playback transport. Its native interface runs without WebView2. See the [release notes](native/RELEASE_NOTES.md), [installation guide](native/PREVIEW.md) and [migration guide](native/MIGRATION.md). Check [GitHub Releases](https://github.com/SYTE001/Gmusic/releases) for published builds and checksums.

![GMusic Native library with imported songs and playback controls](native/landing/library.png)

### Choose a player

| Player | Platform | Storage |
| --- | --- | --- |
| Native 2.0.0 | Windows x64, Rust and Slint | Separate SQLite library under `%LOCALAPPDATA%\com.gmusic.native.preview` |
| Desktop v1 | Windows, Tauri and WebView2 | Desktop persistence and artwork directories |
| [Web player](https://gmusic-tawny.vercel.app/) | Modern browsers, installable where PWA support is available | IndexedDB and browser-granted file access |

Native 2.0.0 targets Windows 10 22H2 and Windows 11 on x64. Choose the standalone EXE, per-user NSIS installer or machine-wide MSI. Close earlier native builds first. The release keeps the native preview's profile directory for library continuity. Desktop v1 and web data stay separate. There is no automatic import.

### Using GMusic 2.0.0

- Import files or folders. Browse songs, albums, artists, favorites and recently played music. Use **Broken** to find unavailable tracks and relink files.
- Manage the queue and playlists, shuffle or repeat, resume a session, and open Now Playing inside the existing window.
- Import LRC or plain text, search for matches, edit lyrics and adjust a song's offset. Word timing enables a progressive highlight. Timed lines support click-to-seek.
- Choose the theme, Soft Ambient, visual quality and motion preferences in Settings. Enable the Windows mini player to use Notch Island.
- In dark mode, the three sidebar groups and floating dock refract the current page as you scroll. Regular Glass requires the OpenGL renderer. Light mode and software rendering retain the standard controls.

![Lyrics over the Soft Ambient background](docs/images/lyrics.png)

#### Build and run on Windows

Use the x64 MSVC Rust toolchain pinned in [rust-toolchain.toml](rust-toolchain.toml), Visual Studio C++ Build Tools and a Windows SDK. Start in the repository root in PowerShell.

```powershell
Set-Location native
cargo build --release --locked -j 2 --bin gmusic-probe
$trial = Join-Path $env:TEMP ("GMusic-" + [guid]::NewGuid())
.\target\release\gmusic-probe.exe --profile $trial
```

The app creates its own subdirectory under the supplied profile root. Omit `--profile` for normal use. Never run two instances against the same data. Pass audio paths as additional arguments. Use `--software` for a static fallback when the GPU path is unavailable. End users need a Windows audio device and the Visual C++ x64 runtime. Use a current OpenGL 3.3 driver for GPU rendering. The optional MP4 intro uses Windows Media Foundation.

Keep the old player and original media until you have checked the imported library. Use **Settings → Library & backup → Preview import** with a trusted offline copy and an empty destination. A portable JSON export carries metadata only. Back up audio and artwork separately. Browser-only files may need to be selected again.

#### Verify the native build

From `native/`, with locked dependencies available locally, add `--offline` to Cargo commands to avoid downloads.

```powershell
cargo fmt --all -- --check
cargo clippy --release --locked --no-deps --bin gmusic-probe
cargo test --release --locked -j 2
python -B tests/window_smoke.py target/release/gmusic-probe.exe --island --require-gpu
python -B tests/parity_windows.py target/release/gmusic-probe.exe target/parity/trial
```

Use a fresh parity output directory, an interactive 96 DPI desktop, Python, pywin32, Pillow and FFmpeg. The scripts use isolated fixtures and exercise real windows. See [historical hardware measurements](native/PERFORMANCE.md) for context.

#### Package the Windows build

Run [package.ps1](native/package.ps1) from `native/` with Python, NSIS 3.13 and WiX 3.14.1 available. The default output is `target/release-package/`. Keep the standalone executable with its notices. Compare each file's SHA-256 digest against a trusted copy of the checksum list.

| Output | Purpose |
| --- | --- |
| `GMusic-2.0.0-x64.exe` | Standalone player |
| `GMusic-2.0.0-x64-setup.exe` | NSIS setup for the current user |
| `GMusic-2.0.0-x64.msi` | Windows Installer package for all users |
| `NOTICE.txt`, `manifest.json`, `SHA256SUMS.txt` | Attribution, build metadata and artifact integrity |

The Windows PR workflow packages the standalone player and notices using the same script with `-PortableOnly`. Build both installers locally with the pinned tools. Packaging and publication are separate steps. Confirm signature status and verify install, upgrade and uninstall behavior before distribution.

### Optional services

Copy [.env.example](.env.example) to an untracked local environment file for the web client. Configure public Supabase URL and publishable or anonymous key, storage Worker origin and optional lyrics proxy origins. Native cloud access reads `GMUSIC_SUPABASE_URL`, `GMUSIC_SUPABASE_ANON_KEY` and `GMUSIC_WORKER_URL` at runtime. Use HTTPS origins. Never expose service-role keys, R2 credentials or signing secrets to a client.

- [Supabase migrations](supabase/migrations) define the metadata and access policies. Test them in an isolated project before rollout.
- [Storage Worker](worker/) authenticates Supabase users, derives object keys from verified identity, and handles upload authorization, completion, playback URLs and deletion. Configure the private bucket binding in `wrangler.toml` and server secrets through Wrangler using [the Worker template](worker/.dev.vars.example). Use `npm ci`, `npm run typecheck` and `npm test` inside `worker/`. Tests use Miniflare.
- [LRCLIB](lyrics-lrclib-worker/) and [LyricsDB](lyrics-lyricsdb-worker/) proxies are separate packages with their own manifests and deployment configuration.

Keep the web player's HTTPS origin and offline navigation stable. The [native review page](native/landing/index.html) is standalone and must not replace the deployed PWA.

See [PRD.md](PRD.md) for scope and roadmap, [AGENTS.md](AGENTS.md) for engineering guidance and [LICENSE](LICENSE) for the MIT license. Third-party components retain their own terms.

### Web and Tauri v1

Run development and preview servers separately. Vite builds the web player and Island entry, then the service worker generator prepares the offline shell in `dist/`. The service worker does not cache user audio. Browser access depends on retained permissions or a stored copy.

Use `npm run desktop:dev` or `npm run desktop:build` for Tauri. Run `cargo test --locked --manifest-path src-tauri/Cargo.toml` for its Rust tests. Check release inputs with `node scripts/validate-desktop-release.mjs` and `node --test scripts/desktop-release.node-test.mjs`. The [Tauri release workflow](.github/workflows/release.yml) is draft-only and requires maintainer enablement, protected tags and environment approval. Keep credentials out of release builds.

| Layer | Technology |
| --- | --- |
| UI | React 19, React Router 7, Tailwind CSS 4 |
| State | Zustand 5 |
| Build | TypeScript 5.8 (strict), Vite 6 |
| Storage | IndexedDB on the web, SQLite for the Windows library |
| Audio | Single shared `HTMLAudioElement` |
| Tests | Vitest, Testing Library, fake-indexeddb |
| Cloud (optional) | Supabase, Cloudflare R2, Cloudflare Workers |
| Desktop (optional) | Tauri 2 |

## Run from source

Use Node.js and npm. CI uses Node.js 26.13.1. For Windows builds, see the [desktop build instructions](docs/desktop/RELEASE.md#reproducible-inputs-and-build-commands).

```bash
git clone https://github.com/SYTE001/Gmusic.git
cd Gmusic
npm ci
npm run dev
```

Open http://localhost:5173. Local playback requires no environment variables.

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the Vite dev server |
| `npm run build` | Type-check, build, and inject the service worker precache |
| `npm run preview` | Serve the production build locally |
| `npm run typecheck` | TypeScript check (strict) |
| `npm run lint` | ESLint |
| `npm test` | Run the Vitest suite |
| `npm run desktop:dev` | Run the optional Tauri desktop build |

## Optional cloud mode

Cloud mode is additive and opt-in. With nothing configured, no cloud UI appears and no cloud requests are made.

It adds:

- Private audio and artwork storage in Cloudflare R2
- Per-user library sync in Supabase Postgres, protected by Row Level Security
- Short-lived signed URLs issued by a Cloudflare Worker — generated per request, never stored

To enable it, copy `.env.example` to `.env.local` and fill in the browser-safe values:

| Variable | Needed for |
| --- | --- |
| `VITE_SUPABASE_URL` | Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | Supabase publishable key |
| `VITE_WORKER_URL` | Worker that issues signed URLs |

Never put a service-role key, JWT secret, or R2 credential in a `VITE_*` variable — everything with that prefix ships in the public bundle. Full setup for Supabase, R2, and the Workers is in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md).

## Documentation

- [Architecture](docs/ARCHITECTURE.md) — layers, playback engine, and source resolution
- [Development](docs/DEVELOPMENT.md) — local workflow and the three Cloudflare Workers
- [Deployment](docs/DEPLOYMENT.md) — Vercel, Supabase, R2, and Worker setup
- [Environment](docs/ENVIRONMENT.md) — every variable and Worker secret
- [Security](docs/SECURITY.md) — what stays on-device and how cloud access is enforced

## License

[MIT](LICENSE)

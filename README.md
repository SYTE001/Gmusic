# GMusic

An offline-first music player for Windows and the web. Bring your own audio files, build playlists and follow synchronized lyrics. Local playback works without an account.

[Windows downloads](https://github.com/SYTE001/Gmusic/releases) · [Open the web player](https://gmusic-tawny.vercel.app/) · [Release notes](RELEASE_NOTES.md) · [Report an issue](https://github.com/SYTE001/Gmusic/issues/new)

![GMusic web player showing synchronized lyrics with the current line highlighted](docs/screenshots/gmusic-lyrics.webp)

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

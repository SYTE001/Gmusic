# Gmusic

GMusic is an offline-first personal music player for Windows and the web. Import your own audio, build playlists and follow synchronized lyrics. Local playback needs no account. Cloud sync is optional. Online artwork and lyrics searches require a connection.

## Windows x64

**1.2.0 is the proposed first Windows release.** See the [release notes](RELEASE_NOTES.md) and [installation and upgrade guide](docs/desktop/INSTALL.md). When published, installers and checksums will be available on [GitHub Releases](https://github.com/SYTE001/Gmusic/releases).

On Windows, choose **Settings > Appearance > Mini Player** to show Notch Island at the top of the screen. Hover to expand the controls. You can also toggle it from the player menu.

## Features

- **Local library** — Import files or whole folders. Metadata is parsed locally for MP3, M4A, FLAC, and Ogg/Opus (ID3, MP4, FLAC, and Vorbis tags), with filename fallbacks and duplicate detection.

- **Full playback engine** — Queue with drag and keyboard reordering, shuffle, repeat off/all/one, play next, and session restore. Queue and playback position survive a reload.

- **Synced lyrics** — Automatic lookup from multiple providers, plus manual `.lrc` / `.txt` import. Plain, line-synced, and word-by-word lyrics are supported — word highlighting is only shown when the lyrics data actually contains word timing.

- **Honest track states** — Every track shows how it can play: retained file access, a copy stored in the app, re-import required, or cloud. Broken tracks get a dedicated page to restore, relink, or re-import them.

- **Local-first storage** — The browser stores your library in IndexedDB. Windows uses SQLite for library records. Export and restore your library metadata as a validated JSON backup.

- **Installable PWA** — Install it like an app. The service worker caches only the app shell, never your audio, so your library keeps working fully offline.

- **Command palette** — Press `Ctrl+K` / `Cmd+K` to search songs and playlists and trigger playback actions without leaving the keyboard.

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

## Quick start

Requirements: Node.js 20+ and npm.

```bash
git clone https://github.com/SYTE001/Gmusic.git
cd Gmusic
npm install
npm run dev
```

Open http://localhost:5173, import some audio files, and press play. That is the whole setup — local mode needs no environment variables.

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the Vite dev server |
| `npm run build` | Type-check, build, and inject the service worker precache |
| `npm run preview` | Serve the production build locally |
| `npm run typecheck` | TypeScript check (strict) |
| `npm run lint` | ESLint |
| `npm test` | Run the Vitest suite |
| `npm run desktop:dev` | Run the optional Tauri desktop build |

## How it works

Playback timing never goes through React state. One shared `HTMLAudioElement`, owned by the audio engine, is the single clock for progress, queue transitions, and lyric synchronization.

When a track plays, sources resolve locally first — session file, stored copy, retained file handle, then cloud — so a local track never waits on the network.

On Windows Desktop, imports keep valid embedded titles and artists. When a tag is
missing, GMusic can read either filename order using a matching tag, a known local
artist, or a clear version suffix. If the order is unclear, the filename stays
as the title and a missing artist displays as Unknown Artist.

To correct a previously imported track, open **Settings → Library Metadata**,
choose **Edit**, update **Track Title** and **Track Artist**, and save. This updates
the library entry in place and preserves the audio file, playlists, likes, playback
history, and attached lyrics.

```text
UI (pages and components)
  -> Zustand stores (playback, library, lyrics, settings, cloud)
    -> Services (audio engine, import, lyrics, backup, IndexedDB)
      -> IndexedDB / File System Access / optional cloud clients
```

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

## Limitations

- There is no music catalog. Gmusic plays files you already own; it does not stream from any service.
- Persistent access to your original files works best in Chromium-based browsers via the File System Access API. In other browsers, Gmusic stores its own copy of imported files instead.
- Playback depends on the audio codecs your browser supports.

## Documentation

- [Architecture](docs/ARCHITECTURE.md) — layers, playback engine, and source resolution
- [Development](docs/DEVELOPMENT.md) — local workflow and the three Cloudflare Workers
- [Deployment](docs/DEPLOYMENT.md) — Vercel, Supabase, R2, and Worker setup
- [Environment](docs/ENVIRONMENT.md) — every variable and Worker secret
- [Security](docs/SECURITY.md) — what stays on-device and how cloud access is enforced

## Privacy

Your audio, artwork, and library metadata never leave your device unless you explicitly enable a cloud operation. There is no analytics, telemetry, or tracking. Online lyrics lookups send track metadata only (title, artist, album, duration) — never audio.

## License

MIT

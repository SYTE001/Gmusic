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

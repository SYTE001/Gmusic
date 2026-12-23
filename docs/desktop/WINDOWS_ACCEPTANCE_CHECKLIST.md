# Windows manual acceptance checklist (Gmusic 1.1.0, x64)

Purpose: a fillable, evidence-first run sheet for the human acceptance trials that remain after automated gates. It covers installation, upgrade, uninstall, playback, lyrics and resource usage. It is a release gate companion to [RELEASE.md](RELEASE.md) and [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md); Beads `music-6r0` (installer certification) and `music-lua` (runtime certification) track completion.

Rules that make results acceptable as evidence:

- Run in a **disposable Windows VM or user profile** with a recorded pre-test snapshot. Never trial against a real user's library.
- A checkbox passes only with recorded evidence (exit code, log, screenshot, file listing). Do not infer runtime success from packaging or from a green unit suite.
- Record the trial date, OS build, VM resources, WebView2 runtime version, installer format/hash and every deviation.
- Any failure: stop, preserve logs and a closed-process backup, file a Beads issue, and do not retry destructively over the same snapshot.

## 0. Before each trial

- [ ] Snapshot/restore point taken for the disposable VM or profile.
- [ ] Installer SHA-256 verified against the built `SHA256SUMS.txt` (`Get-FileHash -Algorithm SHA256` or `sha256sum --strict --check SHA256SUMS.txt`). Record matched hash.
- [ ] Recorded: OS build, WebView2 runtime version (`Microsoft Edge WebView2 Runtime` in Installed Apps), free disk space, VM CPU/RAM.
- [ ] Expectation set: installers are **NotSigned** — SmartScreen/Unknown-publisher prompts are expected and must be recorded, not bypassed silently.
- [ ] Original audio files chosen for the trial are copies; the app must never mutate them regardless of outcome.

## 1. Fresh install — MSI (per-machine, elevation expected)

- [ ] Install completes; record MSI exit code (`0` expected) and any elevation/UAC prompt.
- [ ] A machine **without** WebView2 and **without** network fails honestly (Evergreen `downloadBootstrapper` needs the runtime or internet); with network, WebView2 bootstrapper completes silently. Record which path was exercised.
- [ ] Start-menu/shortcut identity is `Gmusic`; installed version reported as 1.1.0.
- [ ] Launch succeeds; main window opens with the empty-library shell.
- [ ] `Upgrade Code a3fbb68b-561c-5177-b577-1b65d5af5bbc` discoverable (for later upgrade trials), e.g. `Get-Package -Name '*Gmusic*'` or WiX registry evidence.

## 2. Fresh install — NSIS (per-user, no elevation expected)

- [ ] In a separate disposable profile/VM state: install completes without elevation; record exit code.
- [ ] Shortcut identity and version as above; launch succeeds.
- [ ] Default install mode is current-user (`currentUser`); record install directory chosen.

## 3. First launch, import and native storage (repeat per format)

- [ ] Real WebView2 runtime is used (no fallback rendering); record runtime version.
- [ ] Native SQLite initializes at `com.gmusic.desktop/persistence-v1/gmusic.sqlite3` with `WAL`/`SHM` companions present while running.
- [ ] Import one representative MP3 plus at least one of FLAC/M4A/WAV via the desktop file picker; import completes without orphan records (library counts match files picked).
- [ ] Duplicate re-import of the same file is detected, not double-added.
- [ ] Artwork: embedded/remote artwork resolves and persists; a deliberate offline artwork state degrades gracefully.

## 4. Playback acceptance

- [ ] Audio playback is audible on the installed build (not the dev server).
- [ ] Play/pause/seek/next/previous/track transitions work; seek bar follows the audio element clock without drift.
- [ ] Rapid track switching does not mix up sources (no stale-audio race audible or visible).
- [ ] Queue/shuffle/repeat transitions behave deterministically across restarts of the sequence.
- [ ] Closing and relaunching restores persisted playback position honestly (no fabricated duration/progress).
- [ ] Removing the source file (move/rename) marks the track unavailable/broken with a recoverable state; restoring the file relinks it.

## 5. Lyrics acceptance

- [ ] Plain-text (unsynced) lyrics render without any fabricated synchronization.
- [ ] Line-synced LRC highlights the correct active line against real audio time; clicking a timed line seeks the shared engine.
- [ ] Word-synced lyrics highlight words only when real word timestamps exist.
- [ ] Manually supplied lyrics and a non-zero per-track offset persist across app restart.
- [ ] Auto-scroll follows active-line changes without janky per-frame layout work; `prefers-reduced-motion` respected.

## 6. Restart and offline retention

- [ ] Close the app fully; relaunch **offline** — library, playlists, liked state, artwork, manual lyrics, offsets and settings all retained (SQLite authority).
- [ ] No network connection is required for normal library/playback use after import (local-first check).

## 7. Versioned upgrade (same format; only meaningful once an older released version exists)

- [ ] Close Gmusic first; record closed-process backup of app data directories (database + companions, artwork, settings) before upgrading.
- [ ] Upgrade from the older version in the **same format** (MSI→MSI or NSIS→NSIS); do not mix formats.
- [ ] Library counts, stable IDs, local paths, manual lyrics, offsets and persistent artwork survive; playback position/schema is honored (newer `user_version` refusal only applies downgrades).
- [ ] Interrupted install (cancel at a safe prompt) leaves the previous version launchable; record recovery steps used.
- [ ] Note: a same-version rebuild is **not** an upgrade test. No older version is published in the repository yet, so this section stays unrun until a prior release exists.

## 8. Uninstall

- [ ] MSI uninstall removes installation files; per-user app data retention after MSI uninstall is recorded (verify in the VM; do not assume).
- [ ] NSIS uninstall with **"Delete application data" left unchecked** leaves app data intact; the checkbox is never enabled against real data (destructive).
- [ ] Original audio files elsewhere on disk are untouched after uninstall (byte-identical hashes before/after on the trial copies).
- [ ] Record any leftover registry entries/startup items for triage.

## 9. Resource usage / soak (music-lua certification)

- [ ] Record idle memory/CPU after launch with an imported library (app + WebView2 process tree; `scripts/measure-desktop-process.ps1` samples process metrics).
- [ ] During playback: CPU and memory samples recorded every 5 s for the trial window.
- [ ] One-hour audible soak: representative MP3 plus FLAC/M4A/WAV where supported; repeated seeks, rapid switching, pause/resume, playlist/lyrics navigation, network disable/re-enable, close/restart checkpoints.
- [ ] Compare start/15/30/45/60-min memory: no monotonic unbounded growth, exactly one audio element, no accumulating handles/object URLs, no playback reset on navigation.
- [ ] Record startup-to-interactive time for the installed build.

## Result recording

| Trial | Format | Date | Installer hash | Result (PASS/FAIL/NOT RUN) | Evidence location |
|---|---|---|---|---|---|
| Fresh install | MSI | | | NOT RUN | |
| Fresh install | NSIS | | | NOT RUN | |
| Import/storage/playback/lyrics | MSI | | | NOT RUN | |
| Restart/offline retention | MSI | | | NOT RUN | |
| Import/storage/playback/lyrics | NSIS | | | NOT RUN | |
| Versioned upgrade (same format) | | | | NOT RUN | |
| Uninstall data preservation | | | | NOT RUN | |
| One-hour soak / resource certification | | | | NOT RUN | |

Nothing in this file may be marked PASS without the matching evidence. When trials complete, transfer results into [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) and update Beads `music-6r0`/`music-lua`.

# Windows release acceptance checklist

This is a release gate, not task tracking. Phase6A does **not** publish a release. Keep Beads `music-lua` open until actual desktop runtime certification is complete. A generated installer or green unit suite alone is not release acceptance.

## Build/CI gates

| Gate | Phase6A evidence/status |
|---|---|
| Latest baseline includes merged PR#10 | Verified `origin/main`9fe8936 |
| Baseline lockfile install | First `npm ci` failed EPERM on preview-held native DLL; after stopping task-owned preview processes, rerun PASS |
| Baseline Rust fmt/Clippy/tests | PASS,61 tests |
| Baseline frontend typecheck/lint/tests/build | PASS,947 tests/75 files |
| Version/identity/lockfile/tag helper regressions | PASS,3 Node tests; mismatch/off-main/moved tag/stale artifact rejection |
| Final local Rust/frontend quality gates | PASS: fmt, Clippy `-D warnings`,61Rust tests, typecheck/lint/947Vitest tests75files/webbuild;3Node helper tests. Initial Node-test autodiscovery failure recorded below |
| Production MSI and NSIS build | PASS, optimized release mode x64 MSVC with locked Cargo; release compilation20m55s on this host |
| Actual installer names/byte sizes/SHA256 | Verified below; streaming Node hashes match independent PowerShell Get-FileHash |
| Hosted PR CI | [44389353322](https://github.com/SYTE001/Gmusic/actions/runs/44389353322) SUCCESS, Web quality + Windows native quality incl Tauri compilation; implementation commitf27f020 |
| Public release/tag publication | NOT EXECUTED; not authorized |

## Production artifact evidence (2026-11-19 local)

Windows11 10.0.26200 x64, i5-6300U/8GB, Rust1.100.0 MSVC, Node26.13.1, locked Tauri CLI2.12.4. Built from implementationf27f020 (same runtime sources as main9fe8936). Exact command: `npm run desktop:build -- --ci --target x86_64-pc-windows-msvc --bundles msi,nsis -- --locked`; exited0, `Finished release profile [optimized]`, two bundles. No debug substitute.

| Artifact | Bytes | SHA-256 | Authenticode |
|---|---:|---|---|
| `Gmusic_1.1.0_x64_en-US.msi` |7,798,784|`01f60cd4199fd8efa07c41fb711bce05d86fdaee9e07d26c930c062fb4f9355d`|NotSigned|
| `Gmusic_1.1.0_x64-setup.exe` |5,615,076|`e0ed420e49dc1d333e5aa524c941bec3141fd1be88a4d9e1ad2253850810fcbf`|NotSigned|

Raw manifest: [phase6a-artifacts.json](benchmarks/phase6a-artifacts.json). Generated WXS/NSIS inspection confirms preserved manufacturer `gmusic`, MSI upgrade GUID, MSI perMachine/NSIS currentUser, Evergreen downloadBootstrapper and no added data-reset hooks. This is configuration/build evidence, not a successful upgrade/uninstall trial.

Development failures retained: first baseline npmci EPERM due task-owned preview DLL lock; after stopping only those owned processes npmci passed (existing10audit findings). First final Vitest run reported No test suite found for new Node-runner `.test.mjs`, while947frontend tests passed. Renamed `.node-test.mjs` with explicit Node invocation; full rerun947/947 and3Node tests passed. No test disabled/excluded/assertion weakened. actionlint1.7.12 passed both workflows; shellcheck/pyflakes unavailable and not claimed. No disposable WindowsSandbox/VirtualBox command found; fresh-install/runtime/upgrade/uninstall not attempted on the user's live profile.

No release tag, GitHub Release, signing secret, environment protection or updater was created/enabled. `music-lua` remains open.

## Phase 7 hardening evidence (2026-11-20 to 2026-11-21 local)

| Gate | Status |
|---|---|
| Confirmed playback/persistence/cache regressions | Targeted frontend and Rust tests PASS; see `PHASE7_HARDENING.md` |
| Reproducible matching/artwork/navigation/playback controls | Raw before/after JSON recorded under `docs/desktop/benchmarks/`; claims limited to harness scope |
| Web/Rust full quality gates | PASS. Typecheck, ESLint, 976 Vitest tests across 78 files, web build, 3 release helper tests, Rust fmt, Clippy `-D warnings`, 71 Rust tests, and Windows debug no-bundle build |
| Production MSI/NSIS and independent hashes | PASS. Optimized x64 MSI and NSIS built with cloud configuration disabled |
| Hosted PR CI | See the checks on [PR #13](https://github.com/SYTE001/Gmusic/pull/13/checks) |
| Offline fresh install without WebView2 | BLOCKED. In Windows Sandbox build 26100 with networking disabled, MSI returned 1603 and NSIS returned 2. MSI failed in `DownloadAndInvokeBootstrapper` |
| Fresh install retries | INCONCLUSIVE. The network-enabled Sandbox exited during the MSI trial. A separate offline Sandbox exited during WebView2 prerequisite setup using Microsoft’s signature-verified standalone installer. Neither retry recorded an installer exit code or an app launch |
| Versioned upgrade and uninstall data preservation | NOT RUN. No older installer is published in the repository |
| One-hour installed WebView2 audible playback/resource soak | NOT RUN (`music-lua` remains open) |
| Authenticode signing | NOT RUN; Phase 7 MSI, NSIS and app EXE are `NotSigned` |

Phase 7 production artifacts from runtime commit `05ebc80cc6d154fb7a8e512a446a6412e3cf25de`.

| Artifact | Bytes | SHA-256 | Authenticode |
|---|---:|---|---|
| `Gmusic_1.1.0_x64_en-US.msi` | 7,815,168 | `c2fd2fe79bf0f1c7e32c4fa72c64f5c8a78c4a63cd7211837469590cc064d3e7` | NotSigned |
| `Gmusic_1.1.0_x64-setup.exe` | 5,621,643 | `f56ac2eb9378f16d87335f9b8569665a7749166e0a9addbe5fd7a4e34dfad81e` | NotSigned |
| `gmusic.exe` | 20,990,464 | `1f75273b8a83022dc3e478fcdbab323238b90bd5b380945bc8578ff355765ed7` | NotSigned |

Streaming Node artifact hashes matched independent PowerShell `Get-FileHash`. Production web preview loaded with one audio element and no Tauri marker; after stopping the origin server it reloaded the empty-library shell under active service-worker control. Browser-host file import/audible playback was unavailable and is not claimed. `npm audit` reported 8 moderate/2 critical at the 05ebc80 runtime commit; resolved 2026-11-21 — see the audit remediation evidence below.

## Dependency audit remediation evidence (2026-11-21, `fix/desktop-phase7-hardening`)

| Gate | Status |
|---|---|
| Fresh `npm audit` triage on `7bf1a6c` | 8 moderate / 2 critical, all in dev-only lint/test tooling: `minimatch` via `@typescript-eslint/typescript-estree` (GHSA-g3hv-75wg-m249), `tinypool` under vitest 3.2.7 (GHSA-5gmw-xhrv-c9v3, GHSA-85c8-ppgw-ccpr), `@vitest/mocker` 3.2.7 (GHSA-82fw-gwwq-j7x9, GHSA-qxg6-89mg-rqv8). Zero production-bundle exposure |
| Remediation | `typescript-eslint` `^8.33.0` → `^8.73.0` (pulls patched `minimatch` `^11.0.1`); `vitest` `^3.2.0` → `^4.1.12` (drops tinypool entirely, patches mocker). Smallest sufficient versions; npm's suggested vitest 5.1.1 major jump and forced tinypool overrides were not taken |
| Post-fix `npm audit` | **0 vulnerabilities**; raw output [phase7-npm-audit-after.json](benchmarks/phase7-npm-audit-after.json) |
| Post-fix quality gates | `npm run typecheck`, `npm run lint`, full `npm test` **976/976 across 78 files**, `npm run build`, 3 Node release-helper tests, Rust fmt check, Clippy `-D warnings`, **71 Rust tests** — all PASS |
| Test-only adaptations | `tsconfig.app.json` `types` adds `"node"` (vitest 4 globals no longer re-export Node types); explicit `Mock` typing/implementations in `DynamicIslandNotification.test.tsx` and `mediaSession.test.ts`; `artworkService.test.ts` switches to `vi.resetAllMocks()` (vitest 4 `restoreAllMocks` only restores `vi.spyOn`) |

## Post-merge rebuild evidence (2026-11-21, merged main `9b213ec`)

| Gate | Status |
|---|---|
| PR #13 merge verified | PASS. GitHub API: `state: closed`, `merged: true`, `merged_at 2026-11-21T14:00:27Z`, merge commit `9b213ec0765c59a046bf675a78f9e8144cf144bc` ("Merge pull request #13 from SYTE001/fix/desktop-phase7-hardening"), head `58c8fe0` |
| Local `main` synchronized | PASS. Fast-forward `1ed7c83` → `9b213ec` (`--ff-only`, no history rewrite); `main...origin/main` even afterwards |
| Merged tree equals audited tip | PASS. `git diff 58c8fe0 9b213ec` empty; the audit-remediation gate evidence above applies to identical sources |
| Gates re-run on merged main | PASS. Version validation (`Validated Gmusic 1.1.0`), 3 Node release-helper tests, `npm run typecheck`, `npm run lint`, full `npm test` **976/976 across 78 files**, `npm run build`, Rust fmt check, Clippy `-D warnings`, **71 Rust tests** |
| Production MSI/NSIS build | PASS. `npm run desktop:build -- --ci --target x86_64-pc-windows-msvc --bundles msi,nsis -- --locked`, exit 0, `Finished release profile [optimized]` in 4m 39s (warm Cargo cache; Phase 7 cold build was 20m 55s) |
| Cloud configuration disabled | PASS. `.env.local` held aside during packaging and restored afterwards; packaged `dist` verified to contain **0** occurrences of the configured `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` values. Local env values not committed or reproduced here |
| Freshness proof | PASS. Stale Phase 7 bundles (`c2fd2fe7…` MSI / `f56ac2eb…` NSIS) were present pre-build; post-build hashes differ for both formats |
| Independent SHA-256 verification | PASS. Three-way agreement: streaming Node collection hash, `sha256sum --strict --check SHA256SUMS.txt` (both OK), PowerShell `Get-FileHash` |
| Authenticode signing | NOT RUN/unsigned. `Get-AuthenticodeSignature` reports **NotSigned** for MSI, NSIS installer and app EXE; SmartScreen/unknown-publisher prompts expected |
| Release tag / publication | NOT EXECUTED; not authorized |

Production artifacts built from merged main commit `9b213ec0765c59a046bf675a78f9e8144cf144bc` (tree identical to `58c8fe0`), app version 1.1.0, target x86_64-pc-windows-msvc, Node 26.13.1, Rust 1.100.0 MSVC, locked Tauri CLI.

| Artifact | Bytes | SHA-256 | Authenticode |
|---|---:|---|---|
| `Gmusic_1.1.0_x64_en-US.msi` | 7,815,168 | `6885743db9c6e510a7df3509e1d012e02c5fe19c45b2460b34ece8a46e77197f` | NotSigned |
| `Gmusic_1.1.0_x64-setup.exe` | 5,614,657 | `d56f01411333936e1b6d738188eb89c9eafe697986c22fd6388bf85d2c9b9c4f` | NotSigned |
| `gmusic.exe` | 20,990,464 | `b748b656ac8813ab48a4838184d7d3f5c3ef760d62ef13b921b09f2f73ef7116` | NotSigned |

Raw manifest: [pr13-main-artifacts.json](benchmarks/pr13-main-artifacts.json). Staged installers and `SHA256SUMS.txt` live under `dist/desktop-evidence/pr13-main-9b213ec/` (gitignored local staging; copy, then re-verify hashes after transfer). Checksums detect corruption but do not authenticate the publisher.

Manual acceptance run sheet: [WINDOWS_ACCEPTANCE_CHECKLIST.md](WINDOWS_ACCEPTANCE_CHECKLIST.md). All human trials (fresh install, launch/WebView2/SQLite, audible playback, lyrics, upgrade, uninstall, one-hour soak) remain **NOT RUN**; no manual gate was marked complete on the strength of this rebuild.

## Publication review

The downloaded v1.2.0 installers matched GitHub asset digests, `SHA256SUMS.txt` and `artifacts.json`. See the [verified hashes](../../RELEASE_NOTES.md#sha-256-checksums). If signing changes either file, regenerate and recheck all hashes before publication.

## Required human gates before public publication

| Acceptance gate | Status |
|---|---|
| Configure main/tag rulesets and restrict tag creation/mutation | Not changed by this implementation |
| Require owner-only approval for `desktop-release`, allow self-review, disable admin bypass and restrict deployments to `v*` tags | Verified via GitHub API on 2026-12-17. Recheck before enabling drafts |
| Explicitly enable `DESKTOP_DRAFT_RELEASE_ENABLED` | Verified enabled on 2026-12-17 |
| Review exact tag/version/main commit and successful quality jobs | [v1.2.0](https://github.com/SYTE001/Gmusic/actions/runs/50053378044) passed all five jobs at `c13cfc4`, including owner approval |
| Authenticode signing and timestamp validation (MSI, NSIS, app EXE) | Both v1.2.0 installers returned `NotSigned`. Signing and timestamp acceptance remain open |
| Verify SHA256 against exact signed artifacts and downloaded copies | Required; checksums are not signatures |
| Third-party redistribution notices/license review | Required before publication |
| Resolve/triage dependency audit findings | RESOLVED 2026-11-21: all 8 moderate/2 critical dev-tooling findings fixed (typescript-eslint ^8.73.0, vitest ^4.1.12); `npm audit` now reports 0 vulnerabilities. Re-run `npm audit` before publication |
| Fresh MSI install in disposable Windows environment | Unverified |
| Fresh per-user NSIS install | Unverified |
| Launch/real WebView2/native SQLite init/authority | Unverified for installed production packages |
| Audio import/play/pause/seek/track transitions | Unverified for installed production packages |
| Artwork/manual lyrics/offset/settings persistence after restart | Unverified for installed production packages |
| Same-format upgrade from an older version preserves SQLite/IDs/artwork/lyrics/audio links | Unverified; same-version rebuild is not an upgrade test |
| Interrupted install/upgrade rollback and newer-schema refusal | Installer path unverified; existing native transaction tests pass |
| Uninstall preserves user data by default and never removes original audio | Unverified; NSIS explicit Delete application data is destructive |
| Runtime/performance/long playback certification | `music-lua` OPEN |
| Maintainer approves draft contents and manually publishes | Not executed; workflow never publishes |

## Manual test protocol

The fillable per-trial run sheet is [WINDOWS_ACCEPTANCE_CHECKLIST.md](WINDOWS_ACCEPTANCE_CHECKLIST.md); record evidence there and transfer results back into the gate tables above.

Use a disposable Windows VM/user with a recorded pre-test snapshot. Record OS/MSVC/WebView2 version, installer hash, format, version and test date. Do not overwrite an existing user's profile. Check [RELEASE.md](RELEASE.md) for data paths and consistent closed-process backup requirements.

For each format separately: install fresh, launch, import representative playable MP3 plus another supported format, persist artwork/manual timed lyrics and offset, create/reorder playlist, pause/seek/skip, close/restart offline, confirm SQLite authority and data retention. Upgrade from an earlier version in the same format; preserve library counts/IDs/settings/local paths/manual lyrics/persistent artwork. Uninstall without selecting NSIS delete-data and verify remaining local app data plus untouched original audio. Record pass/fail and actual logs/screenshots; do not infer runtime success from packaging.

Rollback tests need an older compatible schema/backup and explicit confirmation before restore. Never clear SQLite/IndexedDB as a shortcut. Certificate signing and release approval cannot be substituted by SHA256 hashes or publisher text.

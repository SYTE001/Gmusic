# Installing GMusic 2.0.0 for Windows x64

## Requirements

Use Windows 10 22H2 or Windows 11 on x64, the Microsoft Visual C++ x64 runtime (`VCRUNTIME140.dll`) and a working Windows audio device. The native player runs without WebView2. Install a current graphics driver with OpenGL 3.3 support for Regular Glass and animated Soft Ambient. The optional MP4 intro uses Windows Media Foundation and may be skipped if media support is missing.

## Choose one delivery format

| File | Installation |
| --- | --- |
| `GMusic-2.0.0-x64.exe` | Standalone player. Keep `NOTICE.txt` alongside the executable. |
| `GMusic-2.0.0-x64-setup.exe` | NSIS for the current user under `%LOCALAPPDATA%\Programs\GMusic 2`. |
| `GMusic-2.0.0-x64.msi` | Windows Installer for all users under `%ProgramFiles%\GMusic 2`. Requires administrator approval. |

Compare the SHA-256 hash of the selected file against a trusted copy of `SHA256SUMS.txt`. From the download directory, for example, run the following command.

~~~powershell
Get-FileHash -Algorithm SHA256 .\GMusic-2.0.0-x64-setup.exe
~~~

This release candidate is unsigned. A matching checksum alone does not establish publisher identity. If Windows or an organizational policy blocks the installer, keep those protections enabled.

## First launch and recovery

1. Close other GMusic processes. If you have used an earlier native preview, back up the closed profile at `%LOCALAPPDATA%\com.gmusic.native.preview`. All three delivery formats reuse this per-user profile. Running the standalone player also writes settings and library data there.
2. Run the standalone EXE or launch the installed `GMusic.exe`. To test without opening your usual library, pass `--profile` and a fresh folder. The player creates its own subdirectory below that folder.
3. Import your music or follow [MIGRATION.md](MIGRATION.md) to transfer a trusted offline copy into an empty profile. Keep your original files and old client until you have checked playback, artwork, lyrics and playlists.

~~~powershell
$trial = Join-Path $env:TEMP ("GMusic-" + [guid]::NewGuid())
.\GMusic-2.0.0-x64.exe --profile $trial
~~~

If the graphics driver cannot run the default renderer, append `--software` to the launch command. This uses standard surfaces and a static background.

## Upgrades and removal

Use the same installer format and scope for subsequent releases. The release installers have separate identities from v1 and the native preview. They do not automatically replace those installations. Close the running application before updating or switching formats. Never open the same profile in two builds at once.

Use Windows Settings to uninstall the installed edition. The library and preferences remain in the per-user profile. For a standalone copy, close the player and remove its executable. Preserve the profile and original music. Sign in separately if you need optional cloud features.

See **Settings > About** for Slint attribution and `NOTICE.txt` for third-party notices.

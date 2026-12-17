# Install GMusic on Windows x64

Use these steps once [GitHub Releases](https://github.com/SYTE001/Gmusic/releases) lists the reviewed version. The 1.2.0 candidate is pending publication. The current build workflow produces unsigned installers. Wait for the approved release and check its signing information before installing.

1. Download **one** installer and the matching `SHA256SUMS.txt` from the same release. Choose `Gmusic_1.2.0_x64-setup.exe` (NSIS) for your own account or `Gmusic_1.2.0_x64_en-US.msi` for a machine-wide install with administrator approval.
2. In PowerShell in your download folder, run the command below for your file. Compare the entire hash to the entry for that filename. Stop if it differs. A matching hash checks file integrity only.
3. Check the publisher and signature against the release information. Stop on an unexpected warning or a blocked installation. Keep Windows security protections enabled.
4. Run the installer and follow its prompts. GMusic uses Microsoft Edge WebView2 Evergreen. If the runtime is missing, setup needs internet access and permission to install it.
5. Launch GMusic, open Library and import a local audio file or folder. Keep the originals in place. You can play local files without signing in.

```powershell
Get-FileHash .\Gmusic_1.2.0_x64-setup.exe -Algorithm SHA256
Get-FileHash .\Gmusic_1.2.0_x64_en-US.msi -Algorithm SHA256
```

## Upgrading from a test build

Export a metadata backup, close GMusic and back up the [application data directories](RELEASE.md#installer-behavior). Keep a separate copy of your music. Use the same installer format as before. After upgrading, check your library, playlists and playback. If uninstalling, leave **Delete application data** unchecked to keep the library.

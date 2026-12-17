# Install GMusic on Windows x64

Open [GitHub Releases](https://github.com/SYTE001/Gmusic/releases) and find **v1.2.0** under published releases. If it is not listed, wait for publication. You need an x64 Windows PC and Microsoft Edge WebView2 Evergreen. Setup can download the runtime if needed.

> [!IMPORTANT]
> Both v1.2.0 installers are unsigned. Windows may display an unknown publisher warning. Checksums detect file changes but cannot verify the publisher.

1. Download **one** installer and the matching `SHA256SUMS.txt` from the same release. Choose `Gmusic_1.2.0_x64-setup.exe` (NSIS) for your own account or `Gmusic_1.2.0_x64_en-US.msi` for a machine-wide install with administrator approval.
2. In PowerShell in your download folder, run the command below for your file. Compare the entire hash to the entry for that filename in the [release notes](../../RELEASE_NOTES.md#sha-256-checksums) and `SHA256SUMS.txt`. Stop if it differs. A matching hash checks file integrity only.
3. Confirm you downloaded the file from this project. If installation is blocked or you are unsure of the source, stop and keep Windows security protections enabled.
4. Run the installer and follow its prompts. GMusic uses Microsoft Edge WebView2 Evergreen. If the runtime is missing, setup needs internet access and permission to install it.
5. Launch GMusic, open Library and import a local audio file or folder. Keep the originals in place. You can play local files without signing in.

```powershell
Get-FileHash .\Gmusic_1.2.0_x64-setup.exe -Algorithm SHA256
Get-FileHash .\Gmusic_1.2.0_x64_en-US.msi -Algorithm SHA256
```

## Upgrading from a test build

Export a metadata backup, close GMusic and back up the [application data directories](RELEASE.md#installer-behavior). Keep a separate copy of your music. Use the same installer format as before. After upgrading, check your library, playlists and playback. If uninstalling, leave **Delete application data** unchecked to keep the library.

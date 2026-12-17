# GMusic v1.2.0 for Windows

GMusic is an offline-first player for your own music. Import files or folders, organize playlists and follow synchronized lyrics without signing in. This is the first Windows release for x64 PCs.

## Highlights

- **Notch Island** keeps playback controls at the top of the screen. Enable **Settings > Appearance > Mini Player**, then hover to expand the controls or seek through a track.
- **Library management** lets you select multiple songs, edit track details, choose cover art and locate files in Explorer.
- **Playback** includes a reorderable queue, shuffle, repeat and a sleep timer that can stop playback at the end of a track.
- **Lyrics** support local LRC and TXT files. Select a timed line to jump to that point in the song. Word highlighting requires word-level timestamps.

## Install on Windows

You need **64-bit Windows on an x64 PC** and **Microsoft Edge WebView2 Evergreen**. Setup reuses an installed runtime. If it is missing, setup needs internet access and permission to download it.

Choose **one** installer from **Assets** below.

| Installer | Use it for | Size |
| --- | --- | ---: |
| `Gmusic_1.2.0_x64-setup.exe` | Your Windows account (NSIS) | 6,081,865 bytes |
| `Gmusic_1.2.0_x64_en-US.msi` | All users on the PC (requires administrator approval) | 8,294,400 bytes |

> [!IMPORTANT]
> Both installers are **unsigned**. Windows may show an unknown publisher warning. A matching checksum confirms file integrity but cannot authenticate the publisher. Keep Windows security protections enabled.

1. Download the installer and `SHA256SUMS.txt` from this release. Check the file as shown below before running it.
2. Close GMusic if it is running. If upgrading a test build, back up your library and use the same installer format.
3. Run the installer, open GMusic and select **Your Library > Import music** or **Folder**.

## SHA-256 checksums

In PowerShell, open the download folder and run the command for your file. Stop if the hash differs from the corresponding value below.

```powershell
Get-FileHash .\Gmusic_1.2.0_x64-setup.exe -Algorithm SHA256
Get-FileHash .\Gmusic_1.2.0_x64_en-US.msi -Algorithm SHA256
```

```text
4fe5d7753a100690de5483701260d23f67b27b1558660883d40ae3cdbd023f75  Gmusic_1.2.0_x64_en-US.msi
1edf9b2b45ea0fcf9b94156cb44f8b922b443fd465a5a163975f1f56100d5882  Gmusic_1.2.0_x64-setup.exe
```

## Known limitations

- Playback depends on codecs available to WebView2. Keep original audio files accessible. A library metadata backup does not include your music.
- Online lyrics and artwork searches need a connection. Local playback works offline.
- Notch Island still needs native verification at 125% display scaling.

[Project](https://github.com/SYTE001/Gmusic) · [Installation and upgrades](https://github.com/SYTE001/Gmusic/blob/main/docs/desktop/INSTALL.md) · [Report an issue](https://github.com/SYTE001/Gmusic/issues/new) · [Build workflow](https://github.com/SYTE001/Gmusic/actions/runs/50053378044)

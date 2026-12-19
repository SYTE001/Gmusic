# GMusic Native Preview 2.0.0

Windows x64 review build. Keep the stable app and original library. No automatic update or production cutover.

- Target Windows 10 22H2 and Windows 11 with Microsoft Visual C++ x64 runtime (VCRUNTIME140.dll), Windows audio device and current graphics drivers. The default renderer supports animated Soft Ambient on compatible OpenGL hardware. Use `--software` for the static fallback.
- Choose one installer type. EXE installs under LocalAppData/Programs for this user. MSI requires administrator approval and installs to Program Files. Use the same scope for upgrades. Uninstall keeps the separate com.gmusic.native.preview data. Do not run two instances against the same library.
- Unsigned. Verify SHA256SUMS.txt against a trusted source. SmartScreen or enterprise policy may block setup. Do not disable protections.
- See MIGRATION.md for offline copies and portable JSON. Reauthenticate separately for cloud features. Keep v1/web for cloud-only or browser-only libraries.
- Open About for Slint attribution. See NOTICE.txt for dependency sources. Review third-party redistribution and installer acceptance before publication.
- The native runtime uses no embedded browser. Physical DPI, mixed displays, Windows 10, hardware media keys, real cloud playback, device changes, clean-machine installation, upgrades and uninstall need independent verification. See PERFORMANCE.md in the source tree.

# GMusic 1.2.0 for Windows x64

Proposed first GitHub release. Existing Windows test builds used 1.1.0.

## Highlights

- **Notch Island** keeps playback controls at the top of your screen. Hover to expand, skip tracks or seek. The player shrinks when idle and shares playback with the main window.
- **Offline library** supports folder import, multi-track actions, custom cover art and opening a local track in File Explorer.
- **Playback** includes a sleep timer and shuffle cycles. Selecting the same file again refreshes its timing information. While the island is open, duplicate media notifications stay hidden and error alerts remain available.
- **Responsiveness** improvements include bounded track rendering and cached search fields for large libraries. The Windows sidebar magnifies icons on hover, and the startup animation uses SVG.

## Installation and review status

Read the [Windows installation guide](docs/desktop/INSTALL.md) before choosing NSIS or MSI. Keep the same format when upgrading from 1.1.0.

The current workflow builds unsigned installers. Signing, installation and upgrade acceptance, and runtime certification remain pending. Native Notch behavior at 125% display scaling still needs verification.

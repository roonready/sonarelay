# Changelog

Versions follow Semantic Versioning. Stable releases use `x.y.z`; beta releases use `x.y.z-beta.N`.

## [1.4.0-beta.22] - 2026-12-18

- Show the connected Music Scrobbler account and let users retry account lookup.
- Use browser sign-in for local and hosted servers and remove password entry from Scrobbler settings.

## [1.4.0-beta.21] - 2026-12-17

- Restore cover reporting when returning to the same album after a brief switch between playback sources.
- Remove the streaming service selector and omit selectedService from new and queued playback reports.

## [1.4.0-beta.20] - 2026-12-14

- Choose a streaming service for the current session and open its website in your browser.
- Include the selected service in the first playback report and update it when the selection changes.
- Show progress during the initial receiver search and keep receivers visible during background scans.

## [1.4.0-beta.19] - 2026-12-12

- Connect Music Scrobbler through the website and confirm the pairing code in the browser.
- Keep local password sign-in available in developer mode.
- Add a receiver picker to device controls.

## [1.4.0-beta.18] - 2026-11-30

- Measure WASAPI capture processing and stdout writes separately in the playback log.
- Log HTTP backpressure, drain timing and the reason each audio stream closes.

## [1.4.0-beta.17] - 2026-11-30

- Log PCM timing and byte counts in the Windows capture helper and Electron, plus FFmpeg input queue depth.
- Clear the previous HTTP stream error after audio resumes and receiver playback is confirmed.

## [1.4.0-beta.16] - 2026-11-30

- Restore interrupted HTTP audio streams automatically without restarting Windows audio capture.
- Show reconnecting status and log encoder and HTTP queue sizes when a stream fails.

## [1.4.0-beta.15] - 2026-11-30

- Add a rotating playback log for Windows audio capture and receiver connection diagnostics.
- Sign in to Audio Scrobbler with a username and password.
- Send the full Windows media snapshot and use a single playback ID for history, Now Playing, and artwork.
- Remove the Last.fm integration and custom proxy settings.

## [1.4.0-beta.14] - 2026-11-28

- Allow users to correct the Audio Scrobbler API address and transfer their pending scrobbles to it after confirming the change.

## [1.4.0-beta.13] - 2026-11-28

- Add Audio Scrobbler settings, authenticated delivery, Now Playing and artwork uploads.
- Accept private LAN addresses for Audio Scrobbler servers.

## [1.4.0-beta.12] - 2026-11-28

- Read the Windows ARP cache once per receiver discovery cycle.
- Submit Last.fm scrobbles after half the track or two minutes, whichever is earlier. Use two minutes when duration is unknown, and count Windows playing samples when the source also has no usable playback position.

## [1.4.0-beta.11] - 2026-11-24

- Set up a Last.fm proxy with a single address:port:username:password field and encrypted local storage.
- Open Last.fm in a persistent Chrome profile and reuse the proxy tunnel address between app launches.
- Check for and download updates directly.
- Ignore SonaRelay Last.fm browser profiles when selecting an audio capture source.
- Disable HTTP and GPU shader disk caches for Windows development runs.

## [1.4.0-beta.10] - 2026-11-24

- Use MP3 for DLNA receivers that advertise MP3 support without FLAC support.
- Make the updates panel more compact.

## [1.4.0-beta.9] - 2026-11-23

- Include the album artist and track number in Last.fm Now Playing and scrobbles when Windows provides them.

## [1.4.0-beta.8] - 2026-11-23

- Add a checkbox on the Windows installer finish page to launch SonaRelay after installation or update.

## [1.4.0-beta.7] - 2026-11-23

- Find BluOS players using mDNS and Lenbrook UDP discovery. Startup and manual scans also check the standard BluOS port on the selected /24 subnet.

## [1.4.0-beta.6] - 2026-11-23

- Compact always-on-top receiver panel with track, artist and artwork from Windows GSMTC.
- WASAPI Process Loopback captures PCM from the source process tree for network relay.
- Last.fm tracks listening progress from the GSMTC timeline.
- The panel starts at 320 × 520 and discovers receivers through an automatically selected network interface.
- A connected Last.fm account gets a profile link directly below the current track.

## [1.4.0-beta.5] - 2026-11-18

### Fixed

- Keep the selected volume slider position while dragging and while the output confirms the change.
- Remove horizontal scrolling from the volume controls.

## [1.4.0-beta.4] - 2026-11-18

### Changed

- Compact left sidebar on short windows, with scrolling confined to individual sections when needed.

## [1.4.0-beta.2] - 2026-11-18

### Changed

- The track card shows the catalog provider separately from the album label.

## [1.3.0] - 2026-11-17

### Added

- A Windows master-volume slider for local output, available before playback and refreshed when the system volume changes. Existing mute state is preserved.

### Changed

- Selecting a supported output sets its volume to 10 before playback is allowed, including the Windows master volume for local output. Starting a stream preserves subsequent manual volume adjustments; discovery refreshes do not reset them.

## [1.2.0] - 2026-11-16

### Added

- Separate local `release:beta` and `release:stable` publishing commands with version/channel validation.

### Changed

- Development and installed builds use separate Chromium profiles; a second launch of the same profile focuses the existing window instead of sharing its cache.

## [1.2.0-beta.1] - 2026-11-16

### Added

- Separate local `release:beta` and `release:stable` publishing commands with version/channel validation.

### Changed

- Development and installed builds use separate Chromium profiles; a second launch of the same profile focuses the existing window instead of sharing its cache.

## [1.1.1-beta.1] - 2026-11-16

### Fixed

- Show the specific localized Last.fm error when Electron wraps an IPC failure in another Error object.

### Added

- Safe diagnostics for rejected Last.fm authorization responses, reporting response type and token length without exposing tokens or API credentials.
- Regression tests for wrapped authorization errors and secret-free diagnostics.

### Known limitations

- This prerelease is intended for testing Last.fm connection. A reported failure to recognize an authorization token is still under investigation; isolated requests from Node.js and Electron succeeded.
- Last.fm requires locally configured application credentials and browser authorization. Credentials are not included in the installer.
- Stable installations do not automatically receive this beta. Install its Windows x64 installer manually to opt in.

## [1.1.0] - 2026-11-16

### Added

- GitHub Releases publishing from a local Windows x64 computer using electron-builder and NSIS.
- Automatic startup update checks, background downloads, progress and an explicit restart-to-install action.
- Separate stable and beta update policies; stable installations do not receive beta releases.
- English and Russian interface with a saved language preference.
- SonaRelay logo, application icon and favicons.
- Apache License 2.0 and local release documentation.

### Changed

- Unified application branding as SonaRelay.
- User documentation is available in English first, followed by Russian.
- Removed track information and diagnostic counters from the main interface.

## [1.0.3]

- Earlier local Windows installer baseline, before GitHub auto updates were added.

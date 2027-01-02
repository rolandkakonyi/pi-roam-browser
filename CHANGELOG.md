# Changelog

## [Unreleased]

### Added

- Open sites behind HTTP authentication with `https://user:password@host/`. The credentials answer only that origin's challenge. They don't follow redirects or appear in the address, diagnostics or errors. SSH browsers still refuse them.

## [0.2.0]

### Added

- Stream private browser pixels as optional adaptive H.264 video over an owner-configured MoQ connection.
- Opt into one trusted local MV3 action for the owner, with a private interactive popup and mandatory project-wide pause.
- Choose Follow session or Local in owner-only SSH sessions. Browse multiple sites, private services and WebSocket apps in a temporary Chromium profile on the Pi server.
- Explicitly share project sign-ins with a session without exposing existing private tabs.
- Ordered participant input, recent activity and owner-controlled viewport sizing in shared sessions.
- Owner-managed session sharing with temporary isolated profiles for participants, separate from project sign-ins.
- Optional collaborative control per conversation, with an explicit project-wide Pause Pi button.
- Touch gestures for tapping, scrolling, selecting and zooming in the pane.
- Context menus for pages, links, images and text, including PNG copy and save, Inspect and Annotate.
- Plain-text clipboard actions, multi-click selection, keyboard shortcuts and Find in page.
- Link destination previews, modified and middle clicks to open tabs, and mouse history buttons.
- Owner-only desktop sign-in without a Playwright connection. Return to the background browser with the same project profile, then explicitly resume Pi.

### Changed

- Stream binary frames and refresh tab titles without blocking rendering.
- Keep the previous frame visible during JPEG decoding on a full-resolution canvas, with an image fallback.
- Combine queued wheel events and wait for new frames instead of pacing the pane with a timer. 2× capture is opt-in at server launch. Animated pages and higher resolutions can use more bandwidth.

### Fixed

- Finish closing the owner's private extension popup before applying a newly shared browser.
- Keep the selected viewport when a pane measurement arrives during a resize, so annotations use the chosen dimensions.
- Drop stale screencast images with the wrong pixel dimensions after a viewport resize.
- Match streamed pixels to the pane on high-density hosts, release a held mouse after a gesture reset, and preserve Find focus when menus close.
- A failed screencast connection during tab navigation no longer leaves the pane permanently disconnected.
- Opening a new tab restarts Chromium after a crash instead of repeatedly failing until the project times out.

## [0.1.1]

### Added

- Install from npm with `npm:pi-roam-browser` or pin a release with `npm:pi-roam-browser@0.1.1`. Existing Git installs continue to work.

## [0.1.0]

### Added

- A Chromium pane that fits the available space, with fixed desktop, tablet, mobile and custom viewports.
- Conversation tabs, project profiles and project-wide human takeover.
- Element and region comments with screenshot attachments and DOM context.
- Agent browser tools, page JavaScript evaluation, diagnostics and working-folder file transfers.

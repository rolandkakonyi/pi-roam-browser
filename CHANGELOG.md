# Changelog

## [Unreleased]

### Added

- HTTP authentication: credentials in a navigation URL (`https://user:pass@host/`) answer that origin's challenge instead of failing with `ERR_INVALID_AUTH_CREDENTIALS`. They are removed from the visible URL and are not sent to hosts the origin redirects to.

### Fixed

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

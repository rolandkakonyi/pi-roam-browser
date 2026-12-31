# Changelog

## [Unreleased]

### Added

- JavaScript dialogs (`alert`, `confirm`, `prompt`, `beforeunload`) are surfaced instead of silently dismissed. An open dialog appears in the browser state and the pane shows it with Accept/Dismiss controls (and a text box for prompts); a new `dialog` tool lets an agent answer it too. A page action that pops a dialog reports it at once rather than hanging until it times out, so an agent or human knows to answer it.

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

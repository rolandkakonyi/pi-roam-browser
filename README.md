# Pi Roam Browser

Open a real Chromium tab beside your Pi Roam conversation. Ask Pi to try a workflow, take control when you need to, then point to the exact element you want changed.

![In Pi Roam, a reviewer pins a comment to the Explore button, sends it to Pi, and sees the button change to View route.](docs/demo.gif)

*The demo uses a local example page and a scripted agent.*

## Install

In **Plugins → Add plugin**, paste the following source, review it and install:

```text
npm:pi-roam-browser
```

To install from Git, use `git:github.com/rolandkakonyi/pi-roam-browser@v0.2.0` for this release or `git:github.com/rolandkakonyi/pi-roam-browser@main` for development. If Pi can’t use an npm source, try the Git source with `npm` on the Pi server’s `PATH` so it can install dependencies.

Open a session with a working folder on **This device**, then choose **+ → Browser**. Select **Install Chromium** if prompted. The plugin downloads Playwright's matching Chromium build on the Pi Roam server. It doesn't use your personal Chrome profile.

- **Requirements:** Pi Roam 1.10 or later in the 1.x series, network access for installation, and a host that supports sandboxed Chromium. For Linux setup, see [Contributing](CONTRIBUTING.md#run-locally).
- **Updates:** To pin a release, use `npm:pi-roam-browser@0.2.0` or the Git source with a [published tag](https://github.com/rolandkakonyi/pi-roam-browser/releases). Install only sources you trust: plugin code runs on the server.

## Try it

> Open http://localhost:3000, try signing up with a test account, and check the console for errors.

Pi's browser tools open the pane without moving focus out of chat. You can also enter an HTTP(S) URL yourself. With a local working folder, `localhost` means the machine running Pi Roam. In SSH sessions, [choose the browser network](#choose-the-browser-network) first.

- **Take control.** Click **Take over** or interact with the page. Pi's browser tools pause across the project until you click **Resume**. Closing the pane or sending feedback does not resume control.
- **Work alongside Pi.** Switch **Auto takeover** to **Collaborative** to let Pi continue as you interact in this conversation. Use **Pause Pi** before entering anything private. Changing modes never resumes Pi. The mode resets when the browser closes.
- **Give feedback.** Select **Annotate**, click an element or drag over a region, and save a comment. Edit or remove numbered comments before **Send to Pi**. Send drafts before closing the pane or switching conversations.
- **Inspect the page.** Open **Developer tools** for console messages, errors, network summaries or element inspection. Refresh to see new entries. Network summaries include URLs, not response bodies.
- **Transfer files.** Enter a Playwright selector and a project-relative path. Upload a regular file or save a download to a new file in an existing directory inside the working folder.

### Open a site behind HTTP authentication

Enter `https://user:password@host/` as the address. The plugin removes the name and password and uses them once, if that exact origin asks. Chromium then remembers them for the site until the browser closes, for every tab with the same profile, including authenticated shared tabs. SSH browsers don't accept addresses with credentials.

Percent-encode special characters, for example `%40` for `@`. Credentials in a message to Pi, or in an address Pi opens, stay in the conversation. Enter them in the pane yourself to avoid that.

### Share a session browser

Use the **Private** button in the browser footer to choose who can browse. Only the owner can change sharing. The setting applies to this session, not every session in the project, and resets to private on plugin restart.

- **Private** (default) requires an owner-only session. If the session has other members, only its owner can open the sharing form. No private tabs are streamed.
- **Shared, isolated** opens a temporary profile for this session. Participants and editors can browse with you and Pi. Viewers cannot. Project sign-ins and private tabs stay separate. Switching out of this mode, an idle timeout or a restart discards its site data.
- **Shared, authenticated** opens new tabs using the existing project profile. Confirm only if you trust every current and future participant with all its signed-in accounts. They can read and change site data and act as you. Stopping sharing closes shared tabs, not private tabs, and does not undo account actions or changes to sign-ins. Stop authenticated sharing across the project before desktop sign-in.

People in the same conversation see the same page. The footer briefly identifies the last person who interacted. Shared pane inputs run in order, and hovering without pressing doesn't move the shared pointer. The owner's pane sets the viewport; other screens scale to fit. Participants can pause Pi but only the owner can resume it, change control mode or install Chromium. Pausing Pi does **not** hide anything from other people. Shared browsers do not support desktop sign-in. File transfers require direct machine access; shared-session agents cannot transfer files through this plugin.

### Browse from the pane

- On touchscreens, tap to click, swipe to scroll, or hold and drag to select text. Pinch to zoom and pan locally without resizing the page. A new touch stops momentum. The streamed page cannot open a phone's software keyboard.
- Hover over a link to preview its destination without taking over. Middle-click or Cmd-click (Ctrl-click on Windows and Linux) opens it in a new tab. Use the mouse back and forward buttons for history.
- Right-click, or Control-click on macOS, for link, image, editing, inspection and annotation actions. Sites that handle right-click keep their own menus. The pane looks up targets in the main document and open shadow roots, not inside frames.
- **Copy image** and **Save image as…** use PNG. Save to a new file in the working folder. When Chromium can't read the original pixels, including many cross-origin images, the plugin captures the visible area instead.
- Double-click a word or drag to select text. Use Cmd or Ctrl with A/C/X/V for plain-text editing. Copy and paste use the clipboard on the device displaying Pi Roam, not the server. Clipboard actions may require a secure connection and permission. If the menu can't paste, use the keyboard shortcut.
- Use **Find in page** or Cmd/Ctrl+F. Enter searches forward, Shift+Enter searches backward and Escape closes the bar. Cmd/Ctrl+L, R, T and W select the address, reload, open a tab and close a tab. The browser hosting Pi Roam may reserve shortcuts; use the pane controls instead.

### Streaming and high-density displays

The browser is hybrid because it can send the same Chromium page to the pane in two ways. By default, JPEG frames travel over Pi’s existing connection. For a slower link, the owner can configure [adaptive video](#remote-video) and select **Video**. If video stops, the pane returns to JPEG without reloading the page. Input and permissions stay on Pi’s connection either way.

[SSH routing](#choose-the-browser-network) is a separate choice. For example, Chromium on your Mac can open a development server on an SSH host while you view the page as JPEGs. No browser installation is needed on that host.

The pane requests the latest JPEG one at a time. If nothing changed, the server waits for a new frame or up to 200 ms before refreshing access, layout and page information. Input doesn't wait for a frame. Animated pages can use more bandwidth than the timer-based stream.

The pane keeps the last complete frame visible while it decodes the next one. If frames arrive faster than it can draw them, it skips ahead to the newest waiting frame. Browsers without bitmap or canvas support use an image element instead.

Set `PI_BROWSER_DEVICE_SCALE=2` when starting the Pi server to opt into 2× capture. This changes the device pixel ratio seen by sites in **all** new background browser profiles on that instance, including shared and SSH browsers. It does not change the CSS viewport, input coordinates or agent screenshot dimensions. More pixels can cost bandwidth and reduce frame rate. Leave it unset for 1×. There is no live profile switch.

### Use a trusted extension action

Actions are off by default. To enable **one** reviewed, unpacked Chromium action for the server owner, set `PI_BROWSER_ACTION` to its absolute directory in the Pi Roam server environment and restart Pi Roam. Keep that directory outside working folders, writable only by trusted administrators. The server snapshots the files at startup. Restart after changes or unset the variable and restart to disable it. The pane and Pi tools cannot install extensions or choose a path.

1. In an owner-only session on **This device**, open an HTTP(S) page. Stop video and browser sharing in **every session in this project** first.
2. Select **Action** beside the address. Check the name, version and site before choosing **Pause Pi and open action**. This always pauses Pi across the project, even in collaborative mode.
3. Click or type simple text in the popup. Escape or click outside to dismiss. Check the page before **Resume**. Changes made to the page or account can outlive dismissal and may be visible to Pi.

**Trust the code, not just its permissions.** The action can access the signed-in page, enumerate and manage tabs across project conversations and transmit information. Separate Chromium windows help route the action; they are not a security boundary. Do not use unreviewed extensions. See [supported files and tab routing](CONTRIBUTING.md#private-action-contract). This is not a Web Store installer, general extension manager or desktop toolbar.

### Remote video

When the pane and the Pi server are on different machines, the owner can choose **Video** for an adaptive H.264 stream over WebTransport (MoQ transport draft 22). Only the page pixels travel over UDP. The pane still uses Pi for access, navigation, input, takeover, annotations and diagnostics. Select **Video** again to switch back to JPEG. Closing the pane, switching tabs or losing video also ends the stream.

This is optional and off by default. On the Pi server, provision a trusted [moq-relay 0.22.4](https://github.com/moq-dev/moq/releases) binary for your OS and set all three variables before starting Pi:

- `PI_BROWSER_MOQ_RELAY`: absolute path to the executable, not a URL.
- `PI_BROWSER_MOQ_ADDRESS`: one local IPv4 address reachable directly from the viewer, preferably on a trusted private network. Use `127.0.0.1` for a same-machine test. Wildcard binds are rejected.
- `PI_BROWSER_MOQ_PORT`: unused UDP port from 1024 through 65535 on that address.

Do not start a relay yourself. Choosing Video launches a temporary relay and a separate sandboxed Chromium encoder on that server. Both ends pin the generated certificate. A reverse proxy or Pi’s HTTPS tunnel alone does not provide UDP reachability. If the viewer lacks WebTransport or WebCodecs, keep using JPEG.

One private owner pane per server can stream video at a time. Shared sessions and SSH browsers use JPEG. The encoder converts the existing JPEG capture to video; it needs extra CPU or GPU resources and may soften text. It prefers hardware encoding where available. Keep the capture at or below 1920 × 1080 pixels, including the device scale. The bitrate target starts at 2.5 Mbps and adapts between 0.5 and 6 Mbps based on changes in delivery delay; this is not a hard bandwidth cap.

### Test a responsive layout

Drag the divider to change the page's actual viewport. Click the dimensions for mobile, tablet, desktop, custom sizes or rotation. A fixed viewport scales to fit the pane. Choose **Fit pane** to return to automatic sizing. Resizing pauses while you annotate.

<img src="docs/browser.png" width="800" alt="The Mobile preset shows a 390 by 844 CSS pixel viewport beside the agent's layout review.">

### Choose the browser network

Chromium always runs on the Pi Roam server. **Follow session** uses the session machine’s network. For folders on **This device**, that’s the server itself. For an **SSH host**, only the owner can approve access, in an owner-only session.

1. Open **+ → Browser**. Stop any previous local sharing and check the SSH host name.
2. Under **Network**, keep **Follow session** to use the SSH host’s DNS, localhost, LAN and outbound connection, or choose **Local** to use the Pi server’s network instead. Pages and, after you resume, Pi can reach web services on **the entire selected network**, including private services.
3. Choose **Allow and connect**. A blank tab opens with Pi paused. Enter a URL such as `http://localhost:3000` and check the network shown above the tabs before choosing **Resume**.
4. **Disconnect** closes the tabs and discards the temporary profile. It does not resume Pi. Choose **Resume Pi** if needed, or approve a new network to start fresh. The browser never switches networks on failure. Reconnect after an idle timeout, location change or lost SSH connection.

For **Follow session** over SSH, the host needs Pi Roam’s remote process support and `node` on its PATH. No remote Chromium or listening port is needed. The web proxy supports multiple HTTP and HTTPS origins, redirects, and WebSockets (WS/WSS) for hot reload. Chromium enforces certificate trust on the Pi server and normal web restrictions such as CORS. This is not a VPN: don’t rely on it for arbitrary protocols, UDP or WebRTC.

Both SSH choices require a live SSH connection and use a temporary profile without project sign-ins. Sharing, browser file transfers, desktop sign-in, extension actions and service workers are unavailable. Annotations still send screenshots to the conversation.

## Before you sign in

**Manual sign-in** opens the plugin’s Chromium on the Pi Roam server’s desktop without connecting Playwright. It requires a graphical desktop you control. **Take over** alone keeps Playwright connected.

1. Go to the app you want to test, not a one-time sign-in link. Choose **Sign in**, check the displayed site and save your work. Confirming closes **all browser tabs in this project** to release its profile.
2. Sign in yourself in the desktop window. It opens the site’s home page, not the current path or query. Quit that Chromium instance when finished (Cmd+Q on Mac). The plugin doesn’t monitor desktop activity or apply its background idle timer to this window.
3. Choose **Return to pane**. The background browser reopens the site with the same project profile. Check the page and choose **Resume** only when Pi may use your signed-in permissions.

Only persistent site data carries over reliably. Some providers, including [Google](https://support.google.com/accounts/answer/7675428?hl=en), may still reject sign-in. Your regular browser’s session is separate.

**Use test accounts.** Conversations using the project profile have separate tabs but share sign-ins and site storage. The conversation picker switches between the main agent and its subagents. A session without a project has its own profile. After 30 minutes without interaction the background browser closes, discarding tabs but keeping site data in `rolandkakonyi.browser/` under Pi's data directory.

If Chromium crashes, open a new tab to restart it with the same profile. Previous tabs are not restored.

**Check the whole screen before sending.** Each comment includes a full viewport JPEG, the URL, coordinates and available DOM and style details. Previously sent messages can be seen if you share the session later.

Takeover pauses browser tools, not scripts already running or other tools such as the shell. Read the [security boundaries and private reporting instructions](SECURITY.md) before using authenticated sites.

## Agent tools

Pi Roam exposes `rolandkakonyi__browser__tools` through code mode. Use **Browser tools** in Settings to switch individual tools off. `evaluate` executes arbitrary JavaScript expressions, including promises, in the active page. It can read or change authenticated site data. Disabling it does not prevent other interactions with signed-in sites.

```js
await tools.rolandkakonyi__browser__tools__navigate({ url: 'http://localhost:3000' });
text(await tools.rolandkakonyi__browser__tools__read({}));
text(await tools.rolandkakonyi__browser__tools__diagnostics({ panel: 'errors' }));
image(await tools.rolandkakonyi__browser__tools__screenshot({}));
```

## Contribute

See [Contributing](CONTRIBUTING.md) for setup and tests. [Report a bug or suggest a feature](https://github.com/rolandkakonyi/pi-roam-browser/issues/new/choose). Report security concerns [privately](https://github.com/rolandkakonyi/pi-roam-browser/security/advisories/new).

## License

<img src="docs/icon.svg" width="32" align="left" alt="">

[MIT](LICENSE). Pi Roam Browser is an independent plugin for Pi Roam.

# brauser-mcp

Let any MCP client (Codex CLI, opencode, Cursor, Gemini CLI, Claude Code, …) drive your real browser with the same
tool set as Claude in Chrome:

`tabs_context`, `tabs_create`, `tabs_close`, `navigate`, `read_page`, `find`, `get_page_text`,
`computer` (click, type, keys, scroll, drag, hover, screenshot, zoom), `form_input`, `javascript_tool`,
`read_console_messages`, `read_network_requests`, `resize_window`, `file_upload`.

One dependency-free Node server (`server/index.js`, stdio MCP), three ways to reach a browser:

| Browser | How | Input | Default port |
|---|---|---|---|
| Chrome / Edge 116+ | extension `extension/` (uses the DevTools protocol through `chrome.debugger`) | real | 18765 |
| Tor Browser (or Firefox) | **WebDriver BiDi**, no extension | real | 18767 (server), 9227 (browser) |
| Firefox 128+ | extension `extension-firefox/` | synthetic DOM events | 18766 |

Tools only touch the tabs the server opened (in Chrome: the orange **MCP** tab group), unless a client passes a `tabId`.

Requires Node 22+.

## Chrome / Edge

1. Open `chrome://extensions` (Edge: `edge://extensions`) and turn on developer mode.
2. **Load unpacked** → select the `extension` folder.

The toolbar icon shows `off` while no MCP server runs. When a tab is first controlled, Chrome shows the
"brauser-mcp is debugging this browser" bar; clicks, screenshots, JavaScript and console capture go through it.

## Tor Browser (WebDriver BiDi)

Start Tor Browser with remote control on localhost:

```
tools\tor-mcp.cmd "D:\path\to\Tor Browser"
```

or add `--remote-debugging-port=9227` to a shortcut of `Browser\firefox.exe`. Close a normally started Tor Browser
first: starting it again only opens a window in the running instance, without remote control. While remote control is
on, Tor Browser shows a robot icon and a striped address bar.

Then register the server with `BRAUSER_MCP_BIDI=9227` (see below). The server connects to `ws://127.0.0.1:9227/session`
directly, so no extension, signing or proxy settings are needed. Everything runs over BiDi: real pointer and keyboard
input (`isTrusted` is true), file uploads from paths, screenshots without activating the tab, console log, network
requests with response bodies.

Any program on the machine can use an open remote-control port, the same as Chrome's `--remote-debugging-port`.

## Firefox extension (optional)

For a regular Firefox where remote control is not wanted:

1. `node tools/build-firefox.mjs` → `dist/brauser-mcp-firefox.xpi`
2. `about:config`: `xpinstall.signatures.required` = `false` (ESR and Developer Edition allow unsigned extensions)
3. `about:addons` → gear → **Install Add-on From File** → the `.xpi`

or load it temporarily from `about:debugging` → **Load Temporary Add-on** → `extension-firefox/manifest.json`.

Differences from Chrome: clicks, keys, scrolling and dragging are synthetic DOM events (`isTrusted` is false, a few
pages ignore them), network response bodies are not available, screenshots activate the tab.

In Tor Browser the extension also needs `network.proxy.allow_hijacking_localhost` = `false` (Tor Browser routes
127.0.0.1 through Tor and does not let extensions bypass it) and **Run in Private Windows** allowed. Prefer BiDi there.

## MCP client setup

The command is `node <path>/server/index.js` (stdio). Register one server per browser so the client can choose:

| Name | Environment |
|---|---|
| `brauser` (Chrome) | none |
| `tor` (Tor Browser over BiDi) | `BRAUSER_MCP_PORT=18767`, `BRAUSER_MCP_BIDI=9227` |
| `firefox` (Firefox extension) | `BRAUSER_MCP_PORT=18766` |

Claude Code:

```
claude mcp add --scope user brauser -- node C:/path/brauser-mcp/server/index.js
claude mcp add --scope user tor -e BRAUSER_MCP_PORT=18767 -e BRAUSER_MCP_BIDI=9227 -- node C:/path/brauser-mcp/server/index.js
```

Codex CLI, `~/.codex/config.toml`:

```toml
[mcp_servers.brauser]
command = "node"
args = ["C:/path/brauser-mcp/server/index.js"]

[mcp_servers.tor]
command = "node"
args = ["C:/path/brauser-mcp/server/index.js"]
env = { BRAUSER_MCP_PORT = "18767", BRAUSER_MCP_BIDI = "9227" }
```

opencode, `opencode.json`:

```json
{ "mcp": {
  "brauser": { "type": "local", "command": ["node", "C:/path/brauser-mcp/server/index.js"] },
  "tor": { "type": "local", "command": ["node", "C:/path/brauser-mcp/server/index.js"],
           "environment": { "BRAUSER_MCP_PORT": "18767", "BRAUSER_MCP_BIDI": "9227" } }
} }
```

Cursor / Claude Desktop / Gemini CLI (`mcpServers`):

```json
{ "mcpServers": {
  "brauser": { "command": "node", "args": ["C:/path/brauser-mcp/server/index.js"] },
  "tor": { "command": "node", "args": ["C:/path/brauser-mcp/server/index.js"],
           "env": { "BRAUSER_MCP_PORT": "18767", "BRAUSER_MCP_BIDI": "9227" } }
} }
```

Several clients at once are fine: the first server process takes the port and becomes the broker (and, with BiDi,
holds the single remote-control session); the others relay through it and take over if it exits. If two browsers
with the extension connect to one port, the first is used and the second waits. The extension port can be changed in
its popup.

## How it works

```
MCP client --stdio--> server/index.js (broker on 127.0.0.1:PORT, peers relay through it)
                        |-- ws --> Chrome extension: chrome.tabs/tabGroups, chrome.scripting, chrome.debugger (CDP)
                        |-- ws --> Firefox extension: browser.tabs, scripting, captureVisibleTab, webRequest
                        '-- ws --> Tor Browser / Firefox WebDriver BiDi (server/bidi.js)
```

`extension/page.js` builds the page tree with `ref_N` ids, finds elements, reads text, fills forms and (for the
Firefox extension) dispatches synthetic input. All three backends run this same function: Chrome via
`chrome.scripting`, Firefox via `browser.scripting`, BiDi via `script.callFunction` in a sandbox.
`extension-firefox/page.js` is a copy, refreshed by `node tools/build-firefox.mjs`.

The broker refuses WebSocket connections from web pages (any `http(s)` Origin).

## Tests

```
node server/test.mjs                                    # protocol, several clients, broker takeover
CHROME="C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" node server/e2e.mjs
TOR_BROWSER="D:/path/to/Tor Browser" node server/e2e-bidi.mjs
TOR_BROWSER="D:/path/to/Tor Browser" node server/e2e-firefox.mjs   # or FIREFOX=...\firefox.exe
```

The end-to-end tests start the browser headless with a temporary profile and their own ports (18796-18798, 9237), so
browsers you have open never connect to a test server. Google Chrome 137+ ignores `--load-extension`, so the Chrome
test uses Edge or Chrome for Testing.

# brauser-mcp

Chrome'i/Edge'i extension + MCP server. Iga MCP klient (Codex CLI, opencode, Cursor, Gemini CLI, Claude Code jne)
saab sellega juhtida sinu päris brauserit samade tööriistadega nagu Claude in Chrome:
tabs_context, tabs_create, tabs_close, navigate, read_page, find, get_page_text, computer
(klikid, trükkimine, klahvid, kerimine, lohistamine, ekraanipilt, suurendus), form_input, javascript_tool,
read_console_messages, read_network_requests, resize_window, file_upload.

Tööriistad toimivad tabigrupis **MCP** (oranž). Teisi tabe puudutatakse ainult siis, kui klient annab tabId.

Vaja: Node 22+, Chrome/Edge 116+.

## 1. Extension

1. Ava `chrome://extensions` (Edge: `edge://extensions`), lülita sisse arendaja režiim.
2. **Load unpacked** → vali kaust `C:\temp\brauser-mcp\extension`.

Ikoonil on silt `off`, kuni MCP server töötab. Esimesel tööriista kasutamisel tabis ilmub Chrome'i riba
"brauser-mcp is debugging this browser"; see käib klikkide, ekraanipiltide, JS-i ja konsooli juurde.

## 2. MCP kliendi seadistus

Käsk on alati `node C:/temp/brauser-mcp/server/index.js` (stdio).

Codex CLI, `~/.codex/config.toml`:

```toml
[mcp_servers.brauser]
command = "node"
args = ["C:/temp/brauser-mcp/server/index.js"]
```

opencode, `opencode.json`:

```json
{ "mcp": { "brauser": { "type": "local", "command": ["node", "C:/temp/brauser-mcp/server/index.js"] } } }
```

Cursor / Claude Desktop / Gemini CLI (`mcpServers`):

```json
{ "mcpServers": { "brauser": { "command": "node", "args": ["C:/temp/brauser-mcp/server/index.js"] } } }
```

Mitu klienti korraga sobib: esimene server võtab pordi 18765, teised saadavad päringud tema kaudu.
Teise pordi jaoks: keskkonnamuutuja `BRAUSER_MCP_PORT` ja sama number extensioni hüpikaknas.

## Testid

```
node server/test.mjs                    # protokoll, mitu klienti, ülevõtmine
CHROME="C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" node server/e2e.mjs
```

e2e käivitab peidetud Edge'i ajutise profiiliga. Tavaline Google Chrome 137+ ei luba käsurealt extensionit laadida,
seepärast Edge või Chrome for Testing.

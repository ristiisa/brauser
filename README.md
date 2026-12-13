# brauser-mcp

Brauseri extension + MCP server. Iga MCP klient (Codex CLI, opencode, Cursor, Gemini CLI, Claude Code jne)
saab sellega juhtida sinu päris brauserit samade tööriistadega nagu Claude in Chrome:
tabs_context, tabs_create, tabs_close, navigate, read_page, find, get_page_text, computer
(klikid, trükkimine, klahvid, kerimine, lohistamine, ekraanipilt, suurendus), form_input, javascript_tool,
read_console_messages, read_network_requests, resize_window, file_upload.

Kaks extensionit, sama server ja tööriistad:

| | Kaust | Vaikimisi port | MCP tabid |
|---|---|---|---|
| Chrome / Edge 116+ | `extension` | 18765 | tabigrupp **MCP** (oranž) |
| Tor Browser / Firefox 128+ | `extension-firefox` | 18766 | extensioni avatud tabid |

Teisi tabe puudutatakse ainult siis, kui klient annab tabId. Vaja: Node 22+.

## 1a. Chrome / Edge

1. Ava `chrome://extensions` (Edge: `edge://extensions`), lülita sisse arendaja režiim.
2. **Load unpacked** → vali kaust `extension`.

Ikoonil on silt `off`, kuni MCP server töötab. Esimesel tööriista kasutamisel tabis ilmub Chrome'i riba
"brauser-mcp is debugging this browser"; see käib klikkide, ekraanipiltide, JS-i ja konsooli juurde.

## 1b. Tor Browser / Firefox

1. `node tools/build-firefox.mjs` → `dist/brauser-mcp-firefox.xpi`
2. `about:config`:
   - `xpinstall.signatures.required` = `false` (allkirjastamata extension; ESR-il ja Tor Browseril lubatud)
   - `network.proxy.allow_hijacking_localhost` = `false` (Tor Browser saadab muidu ka `127.0.0.1` Tori kaudu ja
     ühendus serveriga ebaõnnestub; extensionid ei saa Tori proksist mööda minna). Selle seadega jõuavad ka
     veebilehtede päringud sinu masina localhosti teenusteni otse, nagu tavalises Firefoxis.
3. `about:addons` → hammasratas → **Install Add-on From File** → `dist/brauser-mcp-firefox.xpi`
4. Extensioni lehel **Run in Private Windows** → **Allow**. Tor Browser on alati privaatrežiimis; ilma selleta
   extension ei käivitu.

Ajutiselt (kuni taaskäivituseni) saab laadida ka `about:debugging` → **Load Temporary Add-on** → `extension-firefox/manifest.json`.

Erinevused Chrome'i versioonist (Firefoxis pole CDP-d):
- klikid, klahvid, kerimine ja lohistamine on sünteetilised DOM-sündmused (`isTrusted` = false); enamik lehti
  töötab, kuid mõni leht ignoreerib neid
- konsool kogutakse lehe laadimisest alates, võrgupäringutel pole vastuse sisu (`requestId` ei tööta)
- ekraanipilt teeb tabi aktiivseks

## 2. MCP kliendi seadistus

Käsk on `node <rada>/server/index.js` (stdio). Tor Browseri jaoks lisa keskkonnamuutuja `BRAUSER_MCP_PORT=18766`
ja registreeri eraldi nimega, nii et klient saab valida, kumba brauserit juhtida.

Codex CLI, `~/.codex/config.toml`:

```toml
[mcp_servers.brauser]
command = "node"
args = ["C:/temp/brauser-mcp/server/index.js"]

[mcp_servers.tor]
command = "node"
args = ["C:/temp/brauser-mcp/server/index.js"]
env = { BRAUSER_MCP_PORT = "18766" }
```

opencode, `opencode.json`:

```json
{ "mcp": {
  "brauser": { "type": "local", "command": ["node", "C:/temp/brauser-mcp/server/index.js"] },
  "tor": { "type": "local", "command": ["node", "C:/temp/brauser-mcp/server/index.js"], "environment": { "BRAUSER_MCP_PORT": "18766" } }
} }
```

Cursor / Claude Desktop / Gemini CLI (`mcpServers`):

```json
{ "mcpServers": {
  "brauser": { "command": "node", "args": ["C:/temp/brauser-mcp/server/index.js"] },
  "tor": { "command": "node", "args": ["C:/temp/brauser-mcp/server/index.js"], "env": { "BRAUSER_MCP_PORT": "18766" } }
} }
```

Claude Code: `claude mcp add --scope user tor -e BRAUSER_MCP_PORT=18766 -- node C:/temp/brauser-mcp/server/index.js`

Mitu klienti korraga sobib: esimene server võtab pordi, teised saadavad päringud tema kaudu.
Kui samale pordile ühendub mitu brauserit, kasutatakse esimest, teised ootavad. Porti saab muuta extensioni hüpikaknas.

## Testid

```
node server/test.mjs                                   # protokoll, mitu klienti, ülevõtmine
CHROME="C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" node server/e2e.mjs
TOR_BROWSER="D:/temp/tor" node server/e2e-firefox.mjs  # või FIREFOX=...\firefox.exe
```

e2e testid käivitavad brauseri peidetult ajutise profiiliga ja oma pordil (18798, 18797), et sinu avatud
brauserid testiserveriga ei ühenduks. Tavaline Google Chrome 137+ ei luba käsurealt extensionit laadida,
seepärast Edge või Chrome for Testing. `extension-firefox/page.js` on koopia failist `extension/page.js`
(`node tools/build-firefox.mjs` uuendab), e2e-firefox kontrollib, et need on samad.

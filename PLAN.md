# brauser-mcp

Chrome'i extension + MCP server, millega iga MCP klient (Codex CLI, opencode, Cursor, Claude Code jne)
saab juhtida kasutaja päris Chrome'i. Sama ülesehitus ja tööriistad nagu Claude in Chrome'il.

## Ülesehitus

```
MCP klient --stdio--> server/index.js --ws://127.0.0.1:18765--> extension (service worker)
                                                                   |-- chrome.tabs / tabGroups / windows
                                                                   |-- chrome.scripting (a11y puu, ref-id, tekst, form_input)
                                                                   '-- chrome.debugger (CDP: klikk, klahvid, ekraanipilt, JS, konsool, võrk)
```

- Iga MCP klient käivitab oma `server/index.js`. Esimene võtab pordi 18765 ja on vahendaja;
  järgmised ühenduvad vahendajaga kui "peer" ja nende päringud saadetakse sealt edasi.
  Kui vahendaja lõpetab, võtab üks peer pordi üle. Extension ühendub uuesti ise.
- Väliseid sõltuvusi pole (Node 22+: sisseehitatud WebSocket klient, WS server käsitsi).
- MCP protokoll käsitsi (JSON-RPC stdio): initialize, tools/list, tools/call, ping.
- Extension hoiab oma tabid gruppi "MCP" (nagu Claude in Chrome). Tööriistad toimivad
  ainult nende tabidega, välja arvatud kui antakse tabId.

## Tööriistad

tabs_context, tabs_create, tabs_close, navigate, read_page, find, get_page_text, computer
(left/right/double/triple_click, type, key, scroll, scroll_to, hover, left_click_drag, screenshot,
zoom, wait), form_input, javascript_tool, read_console_messages, read_network_requests,
resize_window, file_upload.

## Tor Browser / Firefox

Kaust `extension-firefox`: sama protokoll ja tööriistad, Firefoxi API-dega.
- MV2 püsiv taustaleht (WebSocket ei sure), `proxy.onRequest` saadab 127.0.0.1 otse, mitte Tori kaudu.
- Pole CDP-d: klikid/klahvid/kerimine sünteetiliste DOM-sündmustena (`page.js`, ühine Chrome'iga),
  ekraanipilt `tabs.captureVisibleTab`, JS `scripting` MAIN world, konsool MAIN world hookiga, võrk `webRequest`.
- Tabigruppe pole: extension jälgib enda avatud tabe.
- Vaikimisi port 18766, et Chrome (18765) ja Tor oleksid eraldi MCP serverid (`brauser` ja `tor`).

## Tor Browser BiDi kaudu (eelistatud Tori jaoks)

`server/bidi.js`: MCP server juhib Tori otse WebDriver BiDi kaudu (`ws://127.0.0.1:9227/session`), extensionit pole.
Tor käivitatakse lipuga `--remote-debugging-port=9227` (otsetee `tools/tor-mcp.cmd`).
- Keskkond: `BRAUSER_MCP_BIDI=9227` valib tagaosa, `BRAUSER_MCP_PORT=18767` on vahendaja port (üks BiDi sessioon,
  teised MCP kliendid käivad vahendaja kaudu nagu extensioni puhul).
- Sisend `input.performActions` (isTrusted=true), failid `input.setFiles`, ekraanipilt `captureScreenshot`,
  leht `script.callFunction` sandboxis sama `page.js`-iga, JS `script.evaluate`, konsool `log.entryAdded`,
  võrk `network.*` + `network.getData` vastuse sisuks.
- Tabid: BiDi kontekstid saavad numbrilised tabId-d; MCP tabid = need, mille server avas.
- Koordinaadid: ekraanipildi pikslites; kui ekraanipilt on suurem kui CSS vaade (dpr), jagatakse.

## Sammud

1. MCP server + WS vahendaja (server/index.js)
2. Extension: manifest, service worker, ws ühendus + keepalive, tööriistad
3. Test protokolli tasemel: initialize, tools/list, peer -> vahendaja edastus
4. README: extensioni laadimine, MCP seadistus Codexile/opencode'ile

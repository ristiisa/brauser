# TODO

- [x] MCP server + WS vahendaja
- [x] Extension: ühendus, tabigrupp, kõik tööriistad
- [x] Protokollitest (initialize, tools/list, peer edastus, ülevõtmine)
- [x] e2e peidetud Edge'is: kõik tööriistad peale resize_window, scroll, drag, zoom, file_upload, read_network_requests
- [x] README
- [ ] Läbi proovida kasutaja enda Chrome'is mõne päris kliendiga (Codex / opencode)
- [ ] e2e-sse: resize_window, scroll, left_click_drag, zoom, file_upload, read_network_requests
- [ ] gif_creator (Claude in Chrome'il on, siin pole)
- [ ] Mitu brauserit korraga: praegu kasutatakse esimesena ühendunut, teised ootavad. Vaja list_browsers/select_browser nagu Claude in Chrome'il
- [ ] find kasutab tekstivastet; Claude in Chrome'il valib elemendid mudel
- [ ] about:blank ja chrome:// lehti ei saa lugeda (Chromiumi piirang extensionitele)

## Tor Browser BiDi (server/bidi.js)

- [x] bidi.js: ühendus, sessioon, sündmused (log, network), andmekoguja
- [x] tabid (numbrilised id-d), navigate/back/forward
- [x] read_page/find/get_page_text/form_input/scroll_to sandboxis page.js-iga
- [x] computer: performActions, screenshot/zoom koos dpr-iga
- [x] javascript_tool: evaluate, top-level await
- [x] konsool, võrk + vastuse sisu, resize (setClientWindowState), file_upload (setFiles)
- [x] index.js: BRAUSER_MCP_BIDI valib tagaosa vahendajas; peerid nagu enne
- [x] e2e-bidi: Tor 153.9 headless, kõik tööriistad läbivad
- [x] tools/tor-mcp.cmd + otsetee D:/temp/tor/Tor Browser (MCP).lnk, MCP tor = BiDi, README inglise keeles
- [ ] Läbi proovida kasutaja enda Tor Browseris otsetee kaudu
- [ ] browsingContext.setViewport katkestas Tori BiDi ühenduse (põhjus uurimata; resize kasutab akna suurust)
- [ ] dpr != 1 (kõrge eraldusvõimega ekraan) koordinaatide teisendus pole päris ekraanil proovitud
- [ ] Brauseri dialoogid (alert/confirm) jäetakse lahti; tööriista nende sulgemiseks pole

## Tor Browser / Firefox (extension-firefox)

- [x] page.js: sünteetiline sisend (klikk, trükk, klahvid, kerimine, hover, lohistamine, failid), jagatud Chrome'iga
- [x] Firefoxi extension (MV2, püsiv taustaleht): ühendus, jälgitavad tabid grupi asemel, kõik tööriistad
- [x] Localhost: proxy.onRequest 'direct' Tor Browseris ei tööta; kasutaja seab network.proxy.allow_hijacking_localhost=false
- [x] Konsool: MAIN world hook lehe algusest; võrk: webRequest
- [x] Server: moz-extension Origin, file_upload baidid Firefoxile, port 18766, neutraalsed tekstid
- [x] Ehitus: .xpi pakk, page.js koopia kontroll
- [x] e2e Tor Browser 153.9 (D:/temp/tor), ajutine profiil, port 18797: kõik tööriistad peale resize_window
- [x] README, MCP `tor` seadistus
- [ ] Läbi proovida kasutaja enda Tor Browseris
- [ ] Võrguvastuse sisu (filterResponseData) puudub
- [ ] Sünteetiline sisend (isTrusted=false): mõni leht ignoreerib; päris sisend vaid Marionette kaudu
- [ ] Ekraanipilt teeb tabi aktiivseks (captureVisibleTab)

// End-to-end for the Firefox / Tor Browser extension: headless browser, temporary profile, own port.
// TOR_BROWSER=path\to\Tor Browser (folder with Browser\firefox.exe) or FIREFOX=path\to\firefox.exe
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { buildXpi } from '../tools/build-firefox.mjs';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'));
const PORT = 18797; // never 18765/18766: the user's own browsers connect there
const exe = process.env.FIREFOX || path.join(process.env.TOR_BROWSER || 'D:/temp/tor', 'Browser', 'firefox.exe');
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'bmcp-ff-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FAIL ') + m); if (!c) fails++; };
const step = (m) => process.env.STEPS && console.log('...  ' + m);

if (fs.readFileSync(path.join(here, '../extension/page.js'), 'utf8') !== fs.readFileSync(path.join(here, '../extension-firefox/page.js'), 'utf8'))
  ok(false, 'extension-firefox/page.js differs from extension/page.js: run node tools/build-firefox.mjs');

// profile: unsigned extension from the profile folder, test port patched in
fs.mkdirSync(path.join(prof, 'extensions'));
buildXpi(path.join(prof, 'extensions', 'brauser-mcp@localhost.xpi'),
  (name, data) => (name === 'background.js' ? Buffer.from(String(data).replace(/const DEFAULT_PORT = \d+;/, `const DEFAULT_PORT = ${PORT};`)) : data));
// Tor Browser is always in private mode: the extension needs 'Run in Private Windows'.
fs.writeFileSync(path.join(prof, 'extension-preferences.json'), JSON.stringify({ 'brauser-mcp@localhost': { permissions: ['internal:privateBrowsingAllowed'], origins: [] } }));
fs.writeFileSync(path.join(prof, 'user.js'), [
  'user_pref("network.proxy.allow_hijacking_localhost", false);',
  'user_pref("xpinstall.signatures.required", false);',
  'user_pref("extensions.autoDisableScopes", 0);',
  'user_pref("extensions.enabledScopes", 15);',
  'user_pref("app.update.enabled", false);',
  'user_pref("app.update.auto", false);',
  'user_pref("browser.shell.checkDefaultBrowser", false);',
  'user_pref("extensions.torlauncher.prompt_at_startup", false);',
].join('\n'));

const html = `<!doctype html><meta charset=utf-8><title>Test</title><h1>Pealkiri</h1>
<form id=f onsubmit="event.preventDefault();document.title='saadetud:'+i.value"><input id=i name=q placeholder="Nimi"></form>
<select id=s><option>a</option><option>b</option></select>
<label><input type=checkbox id=c> Nõus</label>
<button id=b onclick="document.title='klikitud:'+i.value;console.log('nupp')">Saada</button>
<div id=h onmouseover="this.textContent='hõljub'">hover</div>
<input type=file id=up onchange="document.title='fail:'+this.files[0].name+':'+this.files[0].size">
<a href="/teine">Link</a>
<div style="height:3000px"></div>`;
const web = http.createServer((q, s) => {
  s.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  s.end(q.url === '/teine' ? '<title>Teine</title>teine leht' : html);
});
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${web.address().port}/`;

const srv = spawn(process.execPath, [path.join(here, 'index.js')], { env: { ...process.env, BRAUSER_MCP_PORT: String(PORT) } });
let buf = ''; const waiters = new Map(); let n = 1;
srv.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiters.get(m.id)?.(m); } });
srv.stderr.on('data', (d) => process.stdout.write('   ' + d));
const call = (name, args = {}) => new Promise((res) => { const id = n++; waiters.set(id, (m) => res(m.result)); srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n'); });
const text = (r) => (r?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const title = async () => text(await call('javascript_tool', { text: 'document.title' }));

const ff = spawn(exe, ['--headless', '-no-remote', '-profile', prof, '--window-size=1000,800'],
  { stdio: 'ignore', env: { ...process.env, TOR_PROVIDER: 'none', MOZ_CRASHREPORTER_DISABLE: '1' } });

const upFile = path.join(prof, 'proov.txt');
fs.writeFileSync(upFile, 'tere maailm');

try {
  let r;
  for (let i = 0; i < 6; i++) { r = await call('tabs_context', { createIfEmpty: true }); if (!r.isError) break; await sleep(2000); }
  ok(!r.isError, 'tabs_context: ' + text(r).split('\n')[0]);
  r = await call('navigate', { url }); ok(!r.isError && text(r).includes('Test'), 'navigate: ' + text(r).split('\n')[0]);
  r = await call('read_page', { filter: 'interactive' }); const t = text(r);
  ok(/textbox "Nimi" \[ref_\d+\]/.test(t), 'read_page');
  const ref = (re) => t.match(re)?.[1];
  const inRef = ref(/textbox "Nimi" \[(ref_\d+)\]/), selRef = ref(/combobox[^\[]*\[(ref_\d+)\]/), cbRef = ref(/checkbox[^\[]*\[(ref_\d+)\]/),
    upRef = ref(/button[^\[]*\[(ref_\d+)\] type=file/) || ref(/\[(ref_\d+)\] type=file/);
  r = await call('find', { query: 'saada' }); const btnRef = text(r).match(/\[(ref_\d+)\]/)?.[1]; ok(!!btnRef, 'find: ' + text(r));
  r = await call('computer', { action: 'left_click', ref: inRef }); ok(!r.isError, 'click input');
  r = await call('computer', { action: 'type', text: 'Õie' }); ok(!r.isError, 'type');
  r = await call('form_input', { ref: selRef, value: 'b' }); ok(text(r).includes('"b"'), 'form_input ' + text(r));
  r = await call('computer', { action: 'left_click', ref: btnRef }); ok(!r.isError, 'click button');
  ok((await title()) === 'klikitud:Õie', 'button onclick saw typed text');
  r = await call('computer', { action: 'left_click', ref: cbRef });
  r = await call('javascript_tool', { text: 'c.checked' }); ok(text(r) === 'true', 'checkbox toggled once: ' + text(r));
  r = await call('computer', { action: 'left_click', ref: inRef });
  r = await call('computer', { action: 'key', text: 'ctrl+a Backspace' });
  r = await call('computer', { action: 'type', text: 'abc' });
  r = await call('computer', { action: 'key', text: 'Enter' });
  ok((await title()) === 'saadetud:abc', 'ctrl+a, Backspace, Enter submits form: ' + (await title()));
  r = await call('javascript_tool', { text: 'await new Promise(r => setTimeout(r, 50)); 1 + 1' }); ok(text(r) === '2', 'js top-level await: ' + text(r));
  r = await call('javascript_tool', { text: 'const o = { a: [1, 2] };\nawait 0;\nif (o) { o.b = "x;y" }\no' }); ok(JSON.parse(text(r)).b === 'x;y', 'js await, multi-line, last expression: ' + text(r).replace(/\s+/g, ' '));
  r = await call('read_console_messages', {}); ok(text(r).includes('nupp'), 'console: ' + text(r));
  r = await call('get_page_text', {}); ok(text(r).includes('Pealkiri'), 'get_page_text');
  step('hover'); const h = (await call('find', { query: 'hover' })); step('hover find: ' + text(h)); const hRef = text(h).match(/\[(ref_\d+)\]/)?.[1];
  if (hRef) { await call('computer', { action: 'hover', ref: hRef }); r = await call('javascript_tool', { text: 'h.textContent' }); ok(text(r) === 'hõljub', 'hover: ' + text(r)); }
  else { const p = text(await call('javascript_tool', { text: 'JSON.stringify((r=>[r.x+5,r.y+5])(h.getBoundingClientRect()))' })); await call('computer', { action: 'hover', coordinate: JSON.parse(p) }); r = await call('javascript_tool', { text: 'h.textContent' }); ok(text(r) === 'hõljub', 'hover by coordinate: ' + text(r)); }
  r = await call('computer', { action: 'scroll', scroll_direction: 'down', scroll_amount: 5 });
  r = await call('javascript_tool', { text: 'scrollY' }); ok(Number(text(r)) >= 400, 'scroll: scrollY=' + text(r));
  r = await call('computer', { action: 'screenshot' }); ok(r.content?.[0]?.type === 'image' && r.content[0].data.length > 1000, 'screenshot ' + text(r));
  r = await call('computer', { action: 'zoom', region: [0, 0, 200, 100] }); ok(r.content?.[0]?.mimeType === 'image/png', 'zoom');
  r = await call('file_upload', { ref: upRef, paths: [upFile] }); ok(!r.isError, 'file_upload ' + text(r));
  ok((await title()) === 'fail:proov.txt:11', 'file arrived in page: ' + (await title()));
  r = await call('read_network_requests', {}); ok(text(r).includes(url), 'network: ' + text(r).split('\n')[0]);
  const linkRef = text(await call('find', { query: 'Link' })).match(/link[^\[]*\[(ref_\d+)\]/)?.[1];
  r = await call('computer', { action: 'left_click', ref: linkRef }); await sleep(1500);
  r = await call('tabs_context', {}); ok(text(r).includes('Teine'), 'link click navigated: ' + text(r).split('\n')[1]);
  r = await call('navigate', { url: 'back' }); ok(text(r).trim().endsWith(url), 'navigate back: ' + text(r).replace(/\s+/g, ' '));
  r = await call('tabs_create', { url: 'about:blank' }); ok(!r.isError, 'tabs_create');
  const newId = Number(text(r).match(/tabId (\d+)/)?.[1]);
  r = await call('tabs_close', { tabId: newId }); ok(!r.isError, 'tabs_close');
} finally {
  srv.kill(); web.close();
  await new Promise((r) => spawn('powershell', ['-NoProfile', '-Command',
    `Get-CimInstance Win32_Process | ? { $_.CommandLine -like '*${path.basename(prof)}*' } | % { Stop-Process -Id $_.ProcessId -Force -EA SilentlyContinue }`], { stdio: 'ignore' }).on('close', r));
  await sleep(1500);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
}
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);

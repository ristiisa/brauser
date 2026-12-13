// End-to-end for the WebDriver BiDi backend: headless Tor Browser with --remote-debugging-port, temporary profile.
// TOR_BROWSER=path\to\Tor Browser (folder with Browser\firefox.exe) or FIREFOX=path\to\firefox.exe
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'));
const PORT = 18796, BIDI = 9237; // test ports: never the ones the user's own browsers use
const exe = process.env.FIREFOX || path.join(process.env.TOR_BROWSER || 'D:/temp/tor', 'Browser', 'firefox.exe');
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'bmcp-bidi-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FAIL ') + m); if (!c) fails++; };

// test pages are on 127.0.0.1: let them through without Tor (only this temporary profile)
fs.writeFileSync(path.join(prof, 'user.js'), 'user_pref("network.proxy.allow_hijacking_localhost", false);\nuser_pref("app.update.enabled", false);\n');

const html = `<!doctype html><meta charset=utf-8><title>Test</title><h1>Pealkiri</h1>
<form id=f onsubmit="event.preventDefault();document.title='saadetud:'+i.value"><input id=i name=q placeholder="Nimi"></form>
<select id=s><option>a</option><option>b</option></select>
<label><input type=checkbox id=c> Nõus</label>
<button id=b onclick="document.title='klikitud:'+i.value+':'+event.isTrusted;console.log('nupp')">Saada</button>
<div id=h style="width:200px;height:30px" onmouseover="this.textContent='hõljub:'+event.isTrusted">hover</div>
<input type=file id=up onchange="document.title='fail:'+this.files[0].name+':'+this.files[0].size">
<a href="/teine">Link</a>
<script>fetch('/data.json')</script>
<div style="height:3000px"></div>`;
const web = http.createServer((q, s) => {
  if (q.url === '/data.json') { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{"vastus":42}'); return; }
  s.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  s.end(q.url === '/teine' ? '<title>Teine</title>teine leht' : html);
});
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${web.address().port}/`;

const ff = spawn(exe, ['--headless', '-no-remote', '-profile', prof, `--remote-debugging-port=${BIDI}`, '--window-size=1000,800', 'about:blank'],
  { stdio: 'ignore', env: { ...process.env, TOR_PROVIDER: 'none', MOZ_CRASHREPORTER_DISABLE: '1' } });

const srv = spawn(process.execPath, [path.join(here, 'index.js')], { env: { ...process.env, BRAUSER_MCP_PORT: String(PORT), BRAUSER_MCP_BIDI: String(BIDI) } });
let buf = ''; const waiters = new Map(); let n = 1;
srv.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiters.get(m.id)?.(m); } });
srv.stderr.on('data', (d) => process.stdout.write('   ' + d));
const call = (name, args = {}) => new Promise((res) => { const id = n++; waiters.set(id, (m) => res(m.result)); srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n'); });
const text = (r) => (r?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const js = async (code) => text(await call('javascript_tool', { text: code }));

const upFile = path.join(prof, 'proov.txt');
fs.writeFileSync(upFile, 'tere maailm');

try {
  let r;
  for (let i = 0; i < 15; i++) { r = await call('tabs_context', { createIfEmpty: true }); if (!r.isError) break; await sleep(1000); }
  ok(!r.isError, 'tabs_context: ' + text(r).split('\n').slice(0, 2).join(' / '));
  r = await call('navigate', { url }); ok(!r.isError && text(r).includes('Test'), 'navigate: ' + text(r).split('\n')[0]);
  r = await call('read_page', { filter: 'interactive' }); const t = text(r);
  ok(/textbox "Nimi" \[ref_\d+\]/.test(t), 'read_page');
  const ref = (re) => t.match(re)?.[1];
  const inRef = ref(/textbox "Nimi" \[(ref_\d+)\]/), selRef = ref(/combobox[^\[]*\[(ref_\d+)\]/), cbRef = ref(/checkbox[^\[]*\[(ref_\d+)\]/),
    upRef = ref(/\[(ref_\d+)\] type=file/);
  r = await call('find', { query: 'saada' }); const btnRef = text(r).match(/\[(ref_\d+)\]/)?.[1]; ok(!!btnRef, 'find: ' + text(r));
  r = await call('computer', { action: 'left_click', ref: inRef }); ok(!r.isError, 'click input ' + text(r));
  r = await call('computer', { action: 'type', text: 'Õie' }); ok(!r.isError, 'type');
  r = await call('form_input', { ref: selRef, value: 'b' }); ok(text(r).includes('"b"'), 'form_input ' + text(r));
  r = await call('computer', { action: 'left_click', ref: btnRef }); ok(!r.isError, 'click button');
  ok((await js('document.title')) === 'klikitud:Õie:true', 'real click (isTrusted) saw typed text: ' + (await js('document.title')));
  await call('computer', { action: 'left_click', ref: cbRef });
  ok((await js('c.checked')) === 'true', 'checkbox');
  await call('computer', { action: 'triple_click', ref: inRef });
  await call('computer', { action: 'key', text: 'ctrl+a Backspace' });
  await call('computer', { action: 'type', text: 'abc' });
  await call('computer', { action: 'key', text: 'Enter' });
  ok((await js('document.title')) === 'saadetud:abc', 'ctrl+a, Backspace, Enter submits: ' + (await js('document.title')));
  ok((await js('await new Promise(r => setTimeout(r, 50)); 1 + 1')) === '2', 'js top-level await');
  r = await call('javascript_tool', { text: 'const o = { a: [1, 2] };\nawait 0;\nif (o) { o.b = "x;y" }\no' });
  ok(JSON.parse(text(r)).b === 'x;y', 'js multi-line: ' + text(r).replace(/\s+/g, ' '));
  ok((await js('({ n: 1, s: "t", l: [true, null] })')).replace(/\s+/g, '') === '{"n":1,"s":"t","l":[true,null]}', 'js object result');
  r = await call('read_console_messages', {}); ok(text(r).includes('nupp'), 'console: ' + text(r));
  r = await call('get_page_text', {}); ok(text(r).includes('Pealkiri'), 'get_page_text');
  const box = JSON.parse(await js('JSON.stringify((r => [r.x + 20, r.y + 10])(h.getBoundingClientRect()))'));
  await call('computer', { action: 'hover', coordinate: box });
  ok((await js('h.textContent')) === 'hõljub:true', 'hover (real): ' + (await js('h.textContent')));
  await call('computer', { action: 'scroll', scroll_direction: 'down', scroll_amount: 5 });
  ok(Number(await js('scrollY')) >= 300, 'scroll: scrollY=' + (await js('scrollY')));
  r = await call('computer', { action: 'screenshot' }); ok(r.content?.[0]?.type === 'image' && r.content[0].data.length > 1000, 'screenshot ' + text(r));
  r = await call('computer', { action: 'zoom', region: [0, 0, 200, 100] }); ok(r.content?.[0]?.mimeType === 'image/png', 'zoom');
  await call('computer', { action: 'scroll_to', ref: upRef });
  r = await call('file_upload', { ref: upRef, paths: [upFile] }); ok(!r.isError, 'file_upload ' + text(r));
  ok((await js('document.title')) === 'fail:proov.txt:11', 'file arrived: ' + (await js('document.title')));
  r = await call('read_network_requests', { urlPattern: 'data.json' }); const reqLine = text(r).split('\n')[0];
  ok(/ 200 /.test(reqLine), 'network: ' + reqLine);
  r = await call('read_network_requests', { requestId: reqLine.split(' ')[0] }); ok(text(r).includes('"vastus":42'), 'response body: ' + text(r).slice(0, 80));
  const w0 = Number(await js('outerWidth'));
  r = await call('resize_window', { width: 900, height: 700 }); ok(!r.isError && Number(await js('outerWidth')) !== w0, 'resize window: ' + text(r) + ', outerWidth ' + w0 + ' -> ' + (await js('outerWidth')));
  const linkRef = text(await call('find', { query: 'Link' })).match(/link[^\[]*\[(ref_\d+)\]/)?.[1];
  await call('computer', { action: 'left_click', ref: linkRef }); await sleep(1500);
  r = await call('tabs_context', {}); ok(text(r).includes('Teine'), 'link click navigated: ' + text(r).split('\n')[1]);
  r = await call('navigate', { url: 'back' }); ok(text(r).trim().endsWith(url), 'navigate back: ' + text(r).replace(/\s+/g, ' '));
  r = await call('tabs_create', { url: 'about:blank' }); ok(!r.isError, 'tabs_create ' + text(r).split('\n')[0]);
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

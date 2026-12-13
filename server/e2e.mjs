// End-to-end: headless Chrome with the extension loaded, MCP server over stdio.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'));
// Test port and a patched copy of the extension: the user's own browser (default port 18765) is never touched.
const PORT = 18798;
const extDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bmcp-ext-'));
fs.cpSync(path.resolve(here, '../extension'), extDir, { recursive: true });
const bg = path.join(extDir, 'background.js');
fs.writeFileSync(bg, fs.readFileSync(bg, 'utf8').replace(/const DEFAULT_PORT = \d+;/, `const DEFAULT_PORT = ${PORT};`));
if (!fs.readFileSync(bg, 'utf8').includes(`DEFAULT_PORT = ${PORT}`)) throw new Error('port patch failed');
const chrome = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'bmcp-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FAIL ') + m); if (!c) fails++; };

const srv = spawn(process.execPath, [path.join(here, 'index.js')], { env: { ...process.env, BRAUSER_MCP_PORT: String(PORT) } });
let buf = ''; const waiters = new Map(); let n = 1;
srv.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiters.get(m.id)?.(m); } });
srv.stderr.on('data', (d) => process.stdout.write('   ' + d));
const call = (name, args = {}) => new Promise((res) => { const id = n++; waiters.set(id, (m) => res(m.result)); srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n'); });
const text = (r) => (r?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');

const html = `<meta charset=utf-8><title>Test</title><h1>Pealkiri</h1><input id=i placeholder="Nimi"><select id=s><option>a</option><option>b</option></select><button onclick="document.title='klikitud:'+document.getElementById('i').value;console.log('nupp')">Saada</button><a href="https://example.com/x">Link</a>`;
const http = await import('node:http');
const web = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); s.end(html); });
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${web.address().port}/`;

const ch = spawn(chrome, [
  '--headless=new', `--user-data-dir=${prof}`, `--load-extension=${extDir}`, `--disable-extensions-except=${extDir}`,
  '--disable-features=DisableLoadExtensionCommandLineSwitch', '--no-first-run', '--no-default-browser-check', 'about:blank',
], { stdio: 'ignore' });

try {
  let r;
  for (let i = 0; i < 4; i++) { r = await call('tabs_context', { createIfEmpty: true }); if (!r.isError) break; await sleep(1000); }
  ok(!r.isError, 'tabs_context: ' + text(r).split('\n')[0]);
  r = await call('navigate', { url }); ok(!r.isError, 'navigate');
  r = await call('read_page', { filter: 'interactive' }); const t = text(r); ok(/textbox "Nimi" \[ref_\d+\]/.test(t), 'read_page:\n' + t);
  const inRef = t.match(/textbox "Nimi" \[(ref_\d+)\]/)?.[1];
  const selRef = t.match(/combobox[^\[]*\[(ref_\d+)\]/)?.[1];
  r = await call('find', { query: 'saada' }); const btnRef = text(r).match(/\[(ref_\d+)\]/)?.[1]; ok(!!btnRef, 'find: ' + text(r));
  r = await call('computer', { action: 'left_click', ref: inRef }); ok(!r.isError, 'click input ' + text(r));
  r = await call('computer', { action: 'type', text: 'Õie' }); ok(!r.isError, 'type');
  r = await call('form_input', { ref: selRef, value: 'b' }); ok(text(r).includes('"b"'), 'form_input ' + text(r));
  r = await call('computer', { action: 'left_click', ref: btnRef }); ok(!r.isError, 'click button');
  r = await call('javascript_tool', { text: 'document.title' }); ok(text(r) === 'klikitud:Õie', 'js: ' + text(r));
  r = await call('read_console_messages', {}); ok(text(r).includes('nupp'), 'console: ' + text(r));
  r = await call('get_page_text', {}); ok(text(r).includes('Pealkiri'), 'get_page_text');
  r = await call('computer', { action: 'key', text: 'ctrl+a Backspace' }); ok(!r.isError, 'key');
  r = await call('computer', { action: 'screenshot' }); ok(r.content?.[0]?.type === 'image' && r.content[0].data.length > 1000, 'screenshot ' + text(r));
  r = await call('tabs_create', { url: 'about:blank' }); ok(!r.isError, 'tabs_create ' + text(r));
  const newId = Number(text(r).match(/tabId (\d+)/)?.[1]);
  r = await call('tabs_close', { tabId: newId }); ok(!r.isError, 'tabs_close');
} finally {
  srv.kill(); web.close();
  if (process.platform === 'win32') await new Promise((r) => spawn('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | ? { $_.CommandLine -like '*${path.basename(prof)}*' } | % { Stop-Process -Id $_.ProcessId -Force -EA SilentlyContinue }`], { stdio: 'ignore' }).on('close', r)); else ch.kill();
  await sleep(1000);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(extDir, { recursive: true, force: true }); } catch {}
}
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);

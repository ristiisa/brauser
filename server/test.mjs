// Protocol test: two MCP servers (broker + peer), a fake extension, a web page origin that must be refused.
import { spawn } from 'node:child_process';
import path from 'node:path';

const PORT = 18799;
const idx = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), 'index.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FAIL ') + m); if (!c) fails++; };

function mcp() {
  const p = spawn(process.execPath, [idx], { env: { ...process.env, BRAUSER_MCP_PORT: String(PORT) } });
  let buf = ''; const waiters = new Map(); let n = 1;
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiters.get(m.id)?.(m); } });
  p.stderr.on('data', (d) => process.stdout.write('   ' + d));
  return { p, req: (method, params) => new Promise((res) => { const id = n++; waiters.set(id, res); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); }) };
}

const a = mcp();
await sleep(500);
const b = mcp();
await sleep(500);

const init = await a.req('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
ok(init.result?.serverInfo?.name === 'brauser-mcp', 'initialize');
const list = await b.req('tools/list');
ok(list.result?.tools?.length === 14, 'tools/list has 14 tools');

// web page origin must be refused
const bad = await new Promise((res) => {
  const w = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: 'https://evil.example' } });
  w.onopen = () => { res('open'); w.close(); }; w.onerror = () => res('refused');
});
ok(bad === 'refused', 'http(s) origin refused');
const moz = await new Promise((res) => {
  const w = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: 'moz-extension://abc' } });
  w.onopen = () => { res('open'); w.close(); }; w.onerror = () => res('refused');
});
ok(moz === 'open', 'moz-extension origin accepted');
await sleep(300);

// fake extension
const ext = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: 'chrome-extension://abc' } });
await new Promise((r) => (ext.onopen = r));
ext.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (!m.tool) return;
  if (m.tool === 'get_page_text') ext.send(JSON.stringify({ id: m.id, result: 'hello ' + m.args.x }));
  else ext.send(JSON.stringify({ id: m.id, error: 'boom' }));
};
await sleep(200);

const r1 = await a.req('tools/call', { name: 'get_page_text', arguments: { x: 'broker' } });
ok(r1.result?.content?.[0]?.text === '"hello broker"' || r1.result?.content?.[0]?.text === 'hello broker', 'broker call: ' + JSON.stringify(r1.result));
const r2 = await b.req('tools/call', { name: 'get_page_text', arguments: { x: 'peer' } });
ok(r2.result?.content?.[0]?.text?.includes('hello peer'), 'peer call relayed: ' + JSON.stringify(r2.result));
const r3 = await b.req('tools/call', { name: 'find', arguments: { query: 'q' } });
ok(r3.result?.isError && r3.result.content[0].text === 'boom', 'error relayed');

// a second browser waits as standby and takes over only when the first goes away
const extB = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: 'chrome-extension://abc' } });
await new Promise((r) => (extB.onopen = r));
extB.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.tool) extB.send(JSON.stringify({ id: m.id, result: 'from B' })); };
await sleep(200);
const s1 = await a.req('tools/call', { name: 'get_page_text', arguments: { x: 'first' } });
ok(s1.result?.content?.[0]?.text === 'hello first', 'first browser stays active: ' + s1.result?.content?.[0]?.text);
ok(ext.readyState === WebSocket.OPEN, 'first browser not kicked');
extB.close();
await sleep(200);

// broker dies -> peer takes over, extension reconnects
a.p.kill();
ext.close();
await sleep(1500);
const ext2 = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: 'chrome-extension://abc' } });
await new Promise((r, j) => { ext2.onopen = r; ext2.onerror = j; });
ext2.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.tool) ext2.send(JSON.stringify({ id: m.id, result: { content: [{ type: 'text', text: 'after takeover' }] } })); };
await sleep(200);
const r4 = await b.req('tools/call', { name: 'tabs_context', arguments: {} });
ok(r4.result?.content?.[0]?.text === 'after takeover', 'peer became broker');

ext2.close(); b.p.kill();
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);

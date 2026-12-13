#!/usr/bin/env node
// MCP stdio server. First instance owns ws://127.0.0.1:PORT (broker) that the Chrome extension connects to;
// further instances connect to the broker as peers and their calls are relayed.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { acceptUpgrade } from './ws.js';
import { TOOLS } from './tools.js';
import { Bidi } from './bidi.js';

const PORT = Number(process.env.BRAUSER_MCP_PORT || 18765);
const CALL_TIMEOUT = Number(process.env.BRAUSER_MCP_TIMEOUT || 120000);
// BRAUSER_MCP_BIDI=<port>: drive Tor Browser / Firefox over WebDriver BiDi instead of an extension (broker only).
const BIDI_PORT = process.env.BRAUSER_MCP_BIDI ? Number(process.env.BRAUSER_MCP_BIDI) : null;
const log = (...a) => process.stderr.write('[brauser-mcp] ' + a.join(' ') + '\n');

// ---------- transport to extension (broker or peer) ----------
let mode = null;          // 'broker' | 'peer'
let extension = null;     // WsConn of the extension (broker mode)
let peerWs = null;        // WebSocket to broker (peer mode)
let httpServer = null;
let nextId = 1;
const pending = new Map(); // id -> {resolve, reject, timer}
const extWaiters = [];

function settle(id, msg) {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  clearTimeout(p.timer);
  if (msg.error) p.reject(new Error(msg.error));
  else p.resolve(msg.result);
}

function failAll(reason) {
  for (const [id, p] of pending) { clearTimeout(p.timer); p.reject(new Error(reason)); pending.delete(id); }
}

function waitExtension(ms) {
  if (extension) return Promise.resolve(true);
  return new Promise((res) => {
    const t = setTimeout(() => { const i = extWaiters.indexOf(w); if (i >= 0) extWaiters.splice(i, 1); res(false); }, ms);
    const w = () => { clearTimeout(t); res(true); };
    extWaiters.push(w);
  });
}

// broker: relayed calls from peers, keyed by our own id
const relayed = new Map(); // ourId -> {conn, theirId}

function startBroker() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('brauser-mcp\n'); });
    srv.on('upgrade', (req, socket, head) => {
      const origin = req.headers.origin || '';
      // Web pages always send an http(s) Origin: refuse them. Extension = chrome-extension:// or moz-extension://, peers = no Origin.
      let role;
      if (!BIDI_PORT && (origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://'))) role = 'extension';
      else if (!origin) role = 'peer';
      else { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
      const conn = acceptUpgrade(req, socket, head);
      if (!conn) return;
      if (role === 'extension') attachExtension(conn);
      else attachPeer(conn);
    });
    srv.once('error', reject);
    srv.listen(PORT, '127.0.0.1', () => { srv.removeListener('error', reject); resolve(srv); });
  });
}

// The first connected browser is used. Others (a second browser or profile with the extension) wait as standby
// and take over only when the active one goes away, so two browsers never fight over the connection.
const standby = [];

// Chrome sets <input type=file> from paths through CDP; Firefox needs the bytes, read here on the broker.
function sendToExtension(id, tool, args) {
  if (tool === 'file_upload' && extension.browser && extension.browser !== 'chrome') args = { ...args, files: readFiles(args.paths) };
  extension.send(JSON.stringify({ id, tool, args }));
}

function activate(conn) {
  extension = conn;
  log('extension active');
  while (extWaiters.length) extWaiters.shift()();
}

function attachExtension(conn) {
  if (extension) { standby.push(conn); log('extension connected as standby'); }
  else activate(conn);
  conn.on('message', (text) => {
    let msg; try { msg = JSON.parse(text); } catch { return; }
    if (msg.type === 'ping') { conn.send('{"type":"pong"}'); return; }
    if (msg.type === 'hello') { conn.browser = msg.browser || 'chrome'; log(`hello from ${conn.browser} extension ${msg.instance}`); return; }
    if (msg.id == null) return;
    const r = relayed.get(msg.id);
    if (r) { relayed.delete(msg.id); r.conn.send(JSON.stringify({ ...msg, id: r.theirId })); return; }
    settle(msg.id, msg);
  });
  conn.on('close', (why) => {
    const i = standby.indexOf(conn);
    if (i >= 0) { standby.splice(i, 1); return; }
    if (extension !== conn) return;
    extension = null;
    log('extension disconnected: ' + why);
    failAll('Browser extension disconnected');
    for (const [id, r] of relayed) { r.conn.send(JSON.stringify({ id: r.theirId, error: 'Browser extension disconnected' })); relayed.delete(id); }
    if (standby.length) activate(standby.shift());
  });
}

function attachPeer(conn) {
  conn.on('message', async (text) => {
    let msg; try { msg = JSON.parse(text); } catch { return; }
    if (msg.id == null || !msg.tool) return;
    if (BIDI_PORT) {
      let reply;
      try { reply = { id: msg.id, result: await runBidi(msg.tool, msg.args || {}) }; }
      catch (e) { reply = { id: msg.id, error: String(e.message || e) }; }
      conn.send(JSON.stringify(reply));
      return;
    }
    if (!(await waitExtension(10000))) { conn.send(JSON.stringify({ id: msg.id, error: noExtensionMsg() })); return; }
    const ourId = 'r' + nextId++;
    relayed.set(ourId, { conn, theirId: msg.id });
    try { sendToExtension(ourId, msg.tool, msg.args); }
    catch (e) { relayed.delete(ourId); conn.send(JSON.stringify({ id: msg.id, error: String(e.message || e) })); }
  });
  conn.on('close', () => { for (const [id, r] of relayed) if (r.conn === conn) relayed.delete(id); });
}

function connectPeer() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error('peer connect failed'));
    ws.onmessage = (ev) => { let msg; try { msg = JSON.parse(ev.data); } catch { return; } if (msg.id != null) settle(msg.id, msg); };
    ws.onclose = () => {
      if (peerWs !== ws) return;
      peerWs = null;
      failAll('Lost connection to broker');
      setTimeout(ensureTransport, 200 + Math.random() * 500);
    };
  });
}

let ensuring = null;
function ensureTransport() {
  if (ensuring) return ensuring;
  ensuring = (async () => {
    for (let i = 0; i < 20; i++) {
      try { httpServer = await startBroker(); mode = 'broker'; log(`broker on 127.0.0.1:${PORT}`); return; }
      catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
      try { peerWs = await connectPeer(); mode = 'peer'; log('peer of existing broker'); return; }
      catch { await new Promise((r) => setTimeout(r, 300)); }
    }
    throw new Error('Could not start broker or connect to it on port ' + PORT);
  })().finally(() => { ensuring = null; });
  return ensuring;
}

function noExtensionMsg() {
  return `No browser is connected on port ${PORT}. Start the browser with the brauser-mcp extension (Chrome: port 18765, Tor Browser / Firefox: port 18766 by default; the port is set in the extension popup).`;
}

// Firefox cannot set file paths on an <input type=file>: send the bytes. Chrome uses the paths.
function readFiles(paths) {
  if (!Array.isArray(paths) || !paths.length) throw new Error('paths is required');
  const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf',
    txt: 'text/plain', csv: 'text/csv', json: 'application/json', html: 'text/html', zip: 'application/zip', mp4: 'video/mp4', mp3: 'audio/mpeg' };
  return paths.map((p) => {
    const st = fs.statSync(p);
    if (st.size > 50 * 1024 * 1024) throw new Error(`${p} is larger than 50 MB`);
    const name = path.basename(p);
    return { name, type: MIME[name.split('.').pop().toLowerCase()] || '', data: fs.readFileSync(p).toString('base64') };
  });
}

let bidi = null;
function runBidi(tool, args) {
  bidi ||= new Bidi(BIDI_PORT, log);
  return bidi.run(tool, args);
}

async function callExtension(tool, args) {
  if (!mode || (mode === 'peer' && !peerWs)) await ensureTransport();
  if (mode === 'broker' && BIDI_PORT) return runBidi(tool, args || {});
  if (mode === 'broker' && !(await waitExtension(10000))) throw new Error(noExtensionMsg());
  const id = nextId++;
  const timeout = CALL_TIMEOUT + (args?.duration ? args.duration * 1000 : 0);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Tool ${tool} timed out`)); }, timeout);
    pending.set(id, { resolve, reject, timer });
    try {
      if (mode === 'broker') sendToExtension(id, tool, args || {});
      else peerWs.send(JSON.stringify({ id, tool, args: args || {} }));
    } catch (e) { clearTimeout(timer); pending.delete(id); reject(e); }
  });
}

// ---------- MCP over stdio ----------
const out = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // notification
  try {
    let result;
    if (method === 'initialize') {
      result = {
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'brauser-mcp', version: '0.1.0' },
        instructions: 'Controls the user\'s real browser (Chrome, or Tor Browser / Firefox) through the brauser-mcp extension. Start with tabs_context. Tools act on the MCP tabs (in Chrome the "MCP" tab group).',
      };
    } else if (method === 'ping') {
      result = {};
    } else if (method === 'tools/list') {
      result = { tools: TOOLS };
    } else if (method === 'tools/call') {
      const name = params?.name;
      if (!TOOLS.find((t) => t.name === name)) throw Object.assign(new Error('Unknown tool ' + name), { code: -32602 });
      try {
        const args = params.arguments || {};
        const r = await callExtension(name, args);
        result = r && r.content ? r : { content: [{ type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r) }] };
      } catch (e) {
        result = { content: [{ type: 'text', text: String(e.message || e) }], isError: true };
      }
    } else if (method === 'resources/list') {
      result = { resources: [] };
    } else if (method === 'prompts/list') {
      result = { prompts: [] };
    } else {
      throw Object.assign(new Error('Method not found: ' + method), { code: -32601 });
    }
    out({ jsonrpc: '2.0', id, result });
  } catch (e) {
    out({ jsonrpc: '2.0', id, error: { code: e.code || -32603, message: String(e.message || e) } });
  }
}

let inBuf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  inBuf += chunk;
  let i;
  while ((i = inBuf.indexOf('\n')) >= 0) {
    const line = inBuf.slice(0, i).trim();
    inBuf = inBuf.slice(i + 1);
    if (!line) continue;
    let msg; try { msg = JSON.parse(line); } catch { out({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    if (Array.isArray(msg)) msg.forEach(handle); else handle(msg);
  }
});
process.stdin.on('end', () => process.exit(0));

ensureTransport().catch((e) => log(e.message));

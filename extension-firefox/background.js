// brauser-mcp for Firefox / Tor Browser. Same protocol and tools as the Chrome extension, without CDP.
import { pageTool } from './page.js';

const DEFAULT_PORT = 18766;
const INSTANCE = Math.random().toString(36).slice(2, 8);
let ws = null;
let connected = false;
let reconnectTimer = null;

// Tor Browser sends 127.0.0.1 through Tor too and refuses extensions that bypass it (proxy.onRequest 'direct' fails).
// The user sets network.proxy.allow_hijacking_localhost=false in about:config. See README.

// ---------------- connection to MCP server ----------------
async function port() {
  const { port } = await browser.storage.local.get('port');
  return port || DEFAULT_PORT;
}

async function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  clearTimeout(reconnectTimer);
  const p = await port();
  // Probe with fetch first so a missing server does not log a WebSocket error every 2 s.
  try { await fetch(`http://127.0.0.1:${p}/`, { cache: 'no-store' }); } catch { scheduleReconnect(); return; }
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  let sock;
  try { sock = new WebSocket(`ws://127.0.0.1:${p}`); } catch { scheduleReconnect(); return; }
  ws = sock;
  sock.onopen = () => { connected = true; setBadge(); sock.send(JSON.stringify({ type: 'hello', instance: INSTANCE, browser: 'firefox' })); };
  sock.onclose = () => { if (ws === sock) { ws = null; connected = false; setBadge(); scheduleReconnect(); } };
  sock.onerror = () => {};
  sock.onmessage = async (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.id == null || !msg.tool) return;
    let reply;
    try { reply = { id: msg.id, result: await runTool(msg.tool, msg.args || {}) }; }
    catch (e) { reply = { id: msg.id, error: String(e?.message || e) }; }
    if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(reply));
  };
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connect, 2000);
}

function setBadge() {
  browser.browserAction.setBadgeText({ text: connected ? '' : 'off' });
  browser.browserAction.setBadgeBackgroundColor({ color: '#888' });
}

setInterval(() => { if (ws && ws.readyState === WebSocket.OPEN) ws.send('{"type":"ping"}'); }, 20000);
browser.runtime.onMessage.addListener((m) => {
  if (m === 'status') return port().then((p) => ({ connected, port: p }));
  if (m === 'reconnect') { if (ws) ws.close(); ws = null; connect(); return Promise.resolve(true); }
});
setBadge();
connect();

// ---------------- console capture from page start ----------------
browser.scripting.registerContentScripts([{
  id: 'bmcp-console', matches: ['<all_urls>'], js: ['console-hook.js'], runAt: 'document_start', world: 'MAIN', persistAcrossSessions: false,
}]).catch(() => {});

// ---------------- network log ----------------
const net = new Map(); // tabId -> Map(requestId -> entry)
const netOf = (tabId) => { let m = net.get(tabId); if (!m) { m = new Map(); net.set(tabId, m); } return m; };
const F = { urls: ['<all_urls>'] };
browser.webRequest.onBeforeRequest.addListener((d) => {
  if (d.tabId < 0) return;
  const m = netOf(d.tabId);
  m.set(d.requestId, { requestId: d.requestId, method: d.method, url: d.url, type: d.type });
  if (m.size > 500) m.delete(m.keys().next().value);
}, F);
browser.webRequest.onCompleted.addListener((d) => { const r = net.get(d.tabId)?.get(d.requestId); if (r) r.status = d.statusCode; }, F);
browser.webRequest.onErrorOccurred.addListener((d) => { const r = net.get(d.tabId)?.get(d.requestId); if (r) r.error = d.error; }, F);

// ---------------- MCP tabs (Firefox has no tab groups: track the tabs we opened) ----------------
async function tracked() {
  const { tabs = [] } = await browser.storage.session.get('tabs');
  const alive = [];
  for (const id of tabs) { const t = await browser.tabs.get(id).catch(() => null); if (t) alive.push(t); }
  if (alive.length !== tabs.length) await browser.storage.session.set({ tabs: alive.map((t) => t.id) });
  return alive;
}
async function track(tabId) {
  const { tabs = [] } = await browser.storage.session.get('tabs');
  if (!tabs.includes(tabId)) await browser.storage.session.set({ tabs: [...tabs, tabId] });
  await browser.storage.session.set({ lastTab: tabId });
}
browser.tabs.onRemoved.addListener((id) => net.delete(id));

async function createTab(url) {
  const tabs = await tracked();
  const opts = { url: url ? normUrl(url) : 'about:blank', active: true };
  if (tabs.length) opts.windowId = tabs[0].windowId;
  const tab = await browser.tabs.create(opts);
  await track(tab.id);
  if (url) await waitLoad(tab.id, true);
  return tab;
}

async function resolveTab(tabId) {
  if (tabId != null) {
    const t = await browser.tabs.get(tabId).catch(() => null);
    if (!t) throw new Error(`Tab ${tabId} does not exist. Call tabs_context.`);
    await browser.storage.session.set({ lastTab: tabId });
    return t;
  }
  const tabs = await tracked();
  if (!tabs.length) throw new Error('No MCP tabs. Call tabs_context with createIfEmpty:true or tabs_create.');
  const { lastTab } = await browser.storage.session.get('lastTab');
  return tabs.find((t) => t.id === lastTab) || tabs.find((t) => t.active) || tabs[0];
}

function normUrl(u) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
  if (/^(localhost|127\.|\[::1\])/i.test(u)) return 'http://' + u;
  return 'https://' + u;
}

function waitLoad(tabId, checkNow = false, ms = 60000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; browser.tabs.onUpdated.removeListener(l); clearTimeout(t); setTimeout(resolve, 300); };
    const l = (id, info) => { if (id === tabId && info.status === 'complete') finish(); };
    const t = setTimeout(finish, ms);
    browser.tabs.onUpdated.addListener(l);
    browser.tabs.get(tabId).then((tab) => { if (checkNow && tab.status === 'complete') finish(); }).catch(finish);
  });
}

// ---------------- page script helper ----------------
async function inPage(tabId, op, args = {}) {
  let res;
  try {
    [res] = await browser.scripting.executeScript({ target: { tabId }, func: pageTool, args: [op, args] });
  } catch (e) {
    throw new Error('Cannot read this page: ' + e.message);
  }
  const r = res && res.result;
  if (!r) throw new Error(res?.error ? String(res.error.message || res.error) : 'No result from page (it may still be loading)');
  if (r.err) throw new Error(r.err);
  return r.v;
}

async function inMain(tabId, func, args = []) {
  const [res] = await browser.scripting.executeScript({ target: { tabId }, world: 'MAIN', func, args });
  if (res?.error) throw new Error(String(res.error.message || res.error));
  return res?.result;
}

// ---------------- keys ----------------
const MOD = { alt: 1, option: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, win: 4, windows: 4, super: 4, shift: 8 };
const modBits = (s) => (s ? s.toLowerCase().split('+').reduce((b, m) => b | (MOD[m.trim()] || 0), 0) : 0);
const KEYS = {
  enter: ['Enter', 'Enter', 13], return: ['Enter', 'Enter', 13], tab: ['Tab', 'Tab', 9], escape: ['Escape', 'Escape', 27], esc: ['Escape', 'Escape', 27],
  backspace: ['Backspace', 'Backspace', 8], delete: ['Delete', 'Delete', 46], del: ['Delete', 'Delete', 46], space: [' ', 'Space', 32],
  arrowup: ['ArrowUp', 'ArrowUp', 38], up: ['ArrowUp', 'ArrowUp', 38], arrowdown: ['ArrowDown', 'ArrowDown', 40], down: ['ArrowDown', 'ArrowDown', 40],
  arrowleft: ['ArrowLeft', 'ArrowLeft', 37], left: ['ArrowLeft', 'ArrowLeft', 37], arrowright: ['ArrowRight', 'ArrowRight', 39], right: ['ArrowRight', 'ArrowRight', 39],
  home: ['Home', 'Home', 36], end: ['End', 'End', 35], pageup: ['PageUp', 'PageUp', 33], pagedown: ['PageDown', 'PageDown', 34], insert: ['Insert', 'Insert', 45],
};
for (let i = 1; i <= 12; i++) KEYS['f' + i] = ['F' + i, 'F' + i, 111 + i];
function keyDef(name) {
  const k = KEYS[name.toLowerCase()];
  if (k) return { key: k[0], code: k[1], keyCode: k[2] };
  if (name.length === 1) {
    if (/[a-z]/i.test(name)) return { key: name, code: 'Key' + name.toUpperCase(), keyCode: name.toUpperCase().charCodeAt(0) };
    if (/[0-9]/.test(name)) return { key: name, code: 'Digit' + name, keyCode: name.charCodeAt(0) };
    return { key: name, code: '', keyCode: 0 };
  }
  throw new Error('Unknown key: ' + name);
}

// ---------------- computer ----------------
async function screenshot(tab, region) {
  const v = await inPage(tab.id, 'viewport').catch(() => ({ dpr: 1, sx: 0, sy: 0 }));
  if (!tab.active) { await browser.tabs.update(tab.id, { active: true }); await new Promise((r) => setTimeout(r, 300)); }
  const opts = { format: 'jpeg', quality: 80, scale: 1 / (v.dpr || 1) };
  let note = `Screenshot ${v.w}x${v.h} (CSS pixels; click coordinates use this frame)`;
  if (region) {
    const [x0, y0, x1, y1] = region;
    const w = x1 - x0, h = y1 - y0;
    Object.assign(opts, { format: 'png', rect: { x: x0 + v.sx, y: y0 + v.sy, width: w, height: h }, scale: Math.min(4, Math.max(1, 800 / Math.max(w, h))) });
    delete opts.quality;
    note = `Zoom of region [${region.join(', ')}]`;
  }
  const url = await browser.tabs.captureVisibleTab(tab.windowId, opts);
  const [head, data] = url.split(',');
  return { content: [{ type: 'image', data, mimeType: head.includes('png') ? 'image/png' : 'image/jpeg' }, { type: 'text', text: note }] };
}

async function point(tabId, a) {
  if (a.ref) return inPage(tabId, 'ref_point', { ref: a.ref });
  if (Array.isArray(a.coordinate) && a.coordinate.length === 2) return { x: a.coordinate[0], y: a.coordinate[1] };
  throw new Error('coordinate [x, y] or ref is required');
}

async function computer(tab, a) {
  const id = tab.id;
  const mods = modBits(a.modifiers);
  const synth = (args) => inPage(id, 'synth', { mods, ...args });
  switch (a.action) {
    case 'screenshot': return screenshot(tab);
    case 'zoom':
      if (!Array.isArray(a.region) || a.region.length !== 4) throw new Error('region [x0, y0, x1, y1] is required');
      return screenshot(tab, a.region);
    case 'left_click': case 'right_click': case 'double_click': case 'triple_click': {
      const p = await point(id, a);
      await synth({ kind: 'click', x: p.x, y: p.y, button: a.action === 'right_click' ? 'right' : 'left', count: { double_click: 2, triple_click: 3 }[a.action] || 1 });
      return `${a.action} at (${p.x}, ${p.y})`;
    }
    case 'hover': {
      const p = await point(id, a);
      await synth({ kind: 'hover', x: p.x, y: p.y });
      return `Hovered at (${p.x}, ${p.y})`;
    }
    case 'left_click_drag':
      if (!a.start_coordinate || !a.coordinate) throw new Error('start_coordinate and coordinate are required');
      await synth({ kind: 'drag', from: a.start_coordinate, to: a.coordinate });
      return `Dragged (${a.start_coordinate}) -> (${a.coordinate})`;
    case 'scroll': {
      const v = await inPage(id, 'viewport');
      const [x, y] = a.coordinate || [Math.round(v.w / 2), Math.round(v.h / 2)];
      const n = (a.scroll_amount || 3) * 100;
      const dir = a.scroll_direction || 'down';
      await synth({ kind: 'scroll', x, y, dx: dir === 'left' ? -n : dir === 'right' ? n : 0, dy: dir === 'up' ? -n : dir === 'down' ? n : 0 });
      return `Scrolled ${dir} by ${n}px at (${x}, ${y})`;
    }
    case 'scroll_to':
      if (!a.ref) throw new Error('ref is required');
      return inPage(id, 'scroll_to', { ref: a.ref });
    case 'type':
      if (a.text == null) throw new Error('text is required');
      await synth({ kind: 'type', text: String(a.text) });
      return `Typed ${String(a.text).length} characters`;
    case 'key': {
      if (!a.text) throw new Error('text is required (e.g. "Enter" or "ctrl+a")');
      const n = Math.min(100, Math.max(1, a.repeat || 1));
      for (let i = 0; i < n; i++) {
        for (const combo of a.text.trim().split(/\s+/)) {
          const parts = combo.split('+');
          const main = parts.pop() || '+';
          await inPage(id, 'synth', { kind: 'key', mods: mods | modBits(parts.join('+')), ...keyDef(main) });
        }
      }
      return `Pressed ${a.text}${n > 1 ? ' x' + n : ''}`;
    }
    case 'wait': {
      const s = Math.min(30, Math.max(0, a.duration ?? 1));
      await new Promise((r) => setTimeout(r, s * 1000));
      return `Waited ${s}s`;
    }
  }
  throw new Error('Unknown action ' + a.action);
}

// Runs in the page's own JS world. Last expression value; top-level await via async wrapper.
async function evalInPage(code) {
  try {
    let v;
    try { v = (0, eval)(code); }
    catch (e) {
      if (e instanceof SyntaxError && /\bawait\b/.test(code)) {
        // Split off the last top-level statement (outside brackets, strings, comments) and return its value.
        const src = code.trim().replace(/;+\s*$/, '');
        let cut = -1, depth = 0, q = null;
        for (let i = 0; i < src.length; i++) {
          const c = src[i];
          if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
          if (c === '"' || c === "'" || c === '`') q = c;
          else if (c === '/' && src[i + 1] === '/') { const n = src.indexOf('\n', i); i = n < 0 ? src.length : n; cut = i; }
          else if (c === '/' && src[i + 1] === '*') { const n = src.indexOf('*/', i + 2); i = n < 0 ? src.length : n + 1; }
          else if ('([{'.includes(c)) depth++;
          else if (')]}'.includes(c)) { depth--; if (depth === 0 && c === '}') cut = i; }
          else if (depth === 0 && (c === ';' || c === '\n')) cut = i;
        }
        const head = src.slice(0, cut + 1), last = src.slice(cut + 1).trim();
        const body = head + '\n' + (!last || /^(return|const|let|var|if|for|while|throw|function|class)\b/.test(last) ? last : 'return (' + last + ');');
        v = (0, eval)('(async () => {\n' + body + '\n})()');
      } else throw e;
    }
    v = await v;
    if (v === undefined) return { v: 'undefined' };
    if (typeof v === 'string') return { v };
    try { return { v: JSON.stringify(v, null, 2) ?? String(v) }; } catch { return { v: String(v) }; }
  } catch (e) {
    return { err: String((e && e.message) || e) + (e && e.stack ? '\n' + e.stack : '') };
  }
}

// ---------------- tools ----------------
function tabLine(t) { return `tabId ${t.id}${t.active ? ' (active)' : ''}: ${t.title || ''}\n  ${t.url || ''}`; }

async function runTool(name, a) {
  switch (name) {
    case 'tabs_context': {
      let tabs = await tracked();
      if (!tabs.length && a.createIfEmpty) { await createTab(); tabs = await tracked(); }
      if (!tabs.length) return 'No MCP tabs. Call tabs_context with createIfEmpty:true or tabs_create.';
      const { lastTab } = await browser.storage.session.get('lastTab');
      return `MCP tabs (default tab ${tabs.find((t) => t.id === lastTab)?.id ?? tabs[0].id}):\n` + tabs.map(tabLine).join('\n');
    }
    case 'tabs_create': {
      const t = await createTab(a.url);
      return 'Created ' + tabLine(await browser.tabs.get(t.id));
    }
    case 'tabs_close': {
      const tabs = await tracked();
      if (!tabs.find((t) => t.id === a.tabId)) throw new Error(`Tab ${a.tabId} is not an MCP tab`);
      await browser.tabs.remove(a.tabId);
      return `Closed tab ${a.tabId}`;
    }
    case 'navigate': {
      const tab = await resolveTab(a.tabId);
      if (a.url === 'back' || a.url === 'forward') {
        // History moves may come from bfcache without a fresh 'complete': wait until the URL changed and the tab is loaded.
        const before = tab.url;
        await (a.url === 'back' ? browser.tabs.goBack(tab.id) : browser.tabs.goForward(tab.id));
        for (let i = 0; i < 300; i++) {
          const t = await browser.tabs.get(tab.id);
          if (t.url !== before && t.status === 'complete') break;
          await new Promise((r) => setTimeout(r, 100));
        }
      } else {
        const p = waitLoad(tab.id);
        await browser.tabs.update(tab.id, { url: normUrl(a.url) });
        await p;
      }
      return 'Navigated: ' + tabLine(await browser.tabs.get(tab.id));
    }
    case 'read_page': return inPage((await resolveTab(a.tabId)).id, 'read_page', a);
    case 'find': return inPage((await resolveTab(a.tabId)).id, 'find', a);
    case 'get_page_text': return inPage((await resolveTab(a.tabId)).id, 'get_page_text', a);
    case 'form_input': return inPage((await resolveTab(a.tabId)).id, 'form_input', a);
    case 'computer': return computer(await resolveTab(a.tabId), a);
    case 'javascript_tool': {
      const tab = await resolveTab(a.tabId);
      let r;
      try { r = await inMain(tab.id, evalInPage, [a.text]); }
      catch (e) { throw new Error('Cannot run script in this page: ' + e.message); }
      if (r?.err && /CSP|Content Security Policy|eval/i.test(r.err)) {
        // Page CSP forbids eval in its own world: run in the extension's content-script world instead.
        const [res] = await browser.scripting.executeScript({ target: { tabId: tab.id }, func: evalInPage, args: [a.text] });
        r = res?.result;
        if (r && !r.err) r.v = '(page CSP blocks eval; ran in the extension content-script world)\n' + r.v;
      }
      if (!r) throw new Error('No result');
      if (r.err) throw new Error(r.err);
      return r.v;
    }
    case 'read_console_messages': {
      const tab = await resolveTab(a.tabId);
      let list = (await inMain(tab.id, (clear) => {
        const b = window.__bmcpConsole;
        if (!b) return null;
        const copy = b.slice();
        if (clear) b.length = 0;
        return copy;
      }, [!!a.clear])) || [];
      if (a.onlyErrors) list = list.filter((m) => m.level === 'error' || m.level === 'assert');
      if (a.pattern) list = list.filter((m) => (m.text || '').includes(a.pattern));
      list = list.slice(-(a.limit || 50));
      return list.length ? list.map((m) => `[${m.level}] ${m.text}${m.url ? `  (${m.url}${m.line ? ':' + m.line : ''})` : ''}`).join('\n')
        : 'No console messages since the page loaded.';
    }
    case 'read_network_requests': {
      const tab = await resolveTab(a.tabId);
      if (a.requestId) throw new Error('Response bodies are not available in the Firefox / Tor Browser extension.');
      const m = netOf(tab.id);
      let list = [...m.values()];
      if (a.urlPattern) list = list.filter((r) => r.url.includes(a.urlPattern));
      list = list.slice(-(a.limit || 50));
      if (a.clear) m.clear();
      return list.length ? list.map((r) => `${r.requestId} ${r.method} ${r.status ?? (r.error || 'pending')} ${r.type || ''} ${r.url}`).join('\n') : 'No requests recorded for this tab.';
    }
    case 'resize_window': {
      const tab = await resolveTab(a.tabId);
      await browser.windows.update(tab.windowId, { state: 'normal' });
      const w = await browser.windows.update(tab.windowId, { width: Math.round(a.width), height: Math.round(a.height) });
      return `Window ${w.width}x${w.height}`;
    }
    case 'file_upload': {
      const tab = await resolveTab(a.tabId);
      if (!Array.isArray(a.files) || !a.files.length) throw new Error('No file contents received from the MCP server');
      return inPage(tab.id, 'set_files', { ref: a.ref, files: a.files });
    }
  }
  throw new Error('Unknown tool ' + name);
}

import { pageTool } from './page.js';

const DEFAULT_PORT = 18765;
let ws = null;
let connected = false;
let reconnectTimer = null;
const INSTANCE = Math.random().toString(36).slice(2, 8);

// ---------------- connection to MCP server ----------------
async function port() {
  const { port } = await chrome.storage.local.get('port');
  return port || DEFAULT_PORT;
}

async function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  clearTimeout(reconnectTimer);
  const p = await port();
  // Probe with fetch first: a refused WebSocket is always logged as an extension error, a caught fetch is not.
  try { await fetch(`http://127.0.0.1:${p}/`, { cache: 'no-store' }); } catch { scheduleReconnect(); return; }
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  let sock;
  try { sock = new WebSocket(`ws://127.0.0.1:${p}`); } catch { scheduleReconnect(); return; }
  ws = sock;
  sock.onopen = async () => { connected = true; setBadge(); sock.send(JSON.stringify({ type: 'hello', instance: INSTANCE, session: Object.keys(await chrome.storage.session.get(null)) })); };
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
  chrome.action.setBadgeText({ text: connected ? '' : 'off' });
  chrome.action.setBadgeBackgroundColor({ color: '#888' });
}

// Keep the service worker alive while connected (WebSocket traffic extends its lifetime).
setInterval(() => { if (ws && ws.readyState === WebSocket.OPEN) ws.send('{"type":"ping"}'); }, 20000);
chrome.alarms.create('reconnect', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => connect());
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
chrome.runtime.onMessage.addListener((m, _s, reply) => {
  if (m === 'status') { port().then((p) => reply({ connected, port: p })); return true; }
  if (m === 'reconnect') { if (ws) ws.close(); ws = null; connect(); reply(true); }
});
connect();

// ---------------- MCP tab group ----------------
async function state() {
  return (await chrome.storage.session.get(['groupId', 'lastTab'])) || {};
}

async function groupTabs() {
  let { groupId } = await state();
  if (groupId != null) { try { await chrome.tabGroups.get(groupId); } catch { groupId = null; } }
  if (groupId == null) {
    // Session storage is cleared when the extension reloads: find our group again by its title.
    const g = (await chrome.tabGroups.query({ title: 'MCP' }))[0];
    if (!g) { await chrome.storage.session.remove('groupId'); return []; }
    groupId = g.id;
    await chrome.storage.session.set({ groupId });
  }
  return chrome.tabs.query({ groupId });
}

async function addToGroup(tabId) {
  const { groupId } = await state();
  try {
    if (groupId != null) { await chrome.tabGroups.get(groupId); await chrome.tabs.group({ tabIds: [tabId], groupId }); return; }
  } catch { /* group gone */ }
  const g = await chrome.tabs.group({ tabIds: [tabId] });
  await chrome.tabGroups.update(g, { title: 'MCP', color: 'orange' });
  await chrome.storage.session.set({ groupId: g });
}

async function createTab(url) {
  const tabs = await groupTabs();
  const opts = { url: url ? normUrl(url) : 'about:blank', active: true };
  if (tabs.length) opts.windowId = tabs[0].windowId;
  const tab = await chrome.tabs.create(opts);
  await addToGroup(tab.id);
  await chrome.storage.session.set({ lastTab: tab.id });
  if (url) await waitLoad(tab.id, true);
  return tab;
}

async function resolveTab(tabId) {
  if (tabId != null) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) throw new Error(`Tab ${tabId} does not exist. Call tabs_context.`);
    await chrome.storage.session.set({ lastTab: tabId });
    return t;
  }
  const tabs = await groupTabs();
  if (!tabs.length) throw new Error('No tabs in the MCP group. Call tabs_context with createIfEmpty:true or tabs_create.');
  const { lastTab } = await state();
  return tabs.find((t) => t.id === lastTab) || tabs.find((t) => t.active) || tabs[0];
}

function normUrl(u) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
  if (/^(localhost|127\.|\[::1\])/i.test(u)) return 'http://' + u;
  return 'https://' + u;
}

function waitLoad(tabId, checkNow = false, ms = 30000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; chrome.tabs.onUpdated.removeListener(l); clearTimeout(t); setTimeout(resolve, 300); };
    const l = (id, info) => { if (id === tabId && info.status === 'complete') finish(); };
    const t = setTimeout(finish, ms);
    chrome.tabs.onUpdated.addListener(l);
    chrome.tabs.get(tabId).then((tab) => { if (checkNow && tab.status === 'complete') finish(); }).catch(finish);
  });
}

// ---------------- CDP (chrome.debugger) ----------------
const dbg = new Map(); // tabId -> {console:[], net: Map}

async function attach(tabId) {
  if (dbg.has(tabId)) return dbg.get(tabId);
  const target = { tabId };
  try { await chrome.debugger.attach(target, '1.3'); }
  catch (e) {
    if (!/already attached/i.test(e.message)) throw new Error('Cannot control this tab: ' + e.message);
  }
  const d = { console: [], net: new Map() };
  dbg.set(tabId, d);
  await Promise.all(['Runtime.enable', 'Log.enable', 'Network.enable', 'Page.enable']
    .map((m) => chrome.debugger.sendCommand(target, m).catch(() => {})));
  return d;
}

const cdp = async (tabId, method, params = {}) => { await attach(tabId); return chrome.debugger.sendCommand({ tabId }, method, params); };

chrome.debugger.onDetach.addListener((src) => dbg.delete(src.tabId));
chrome.tabs.onRemoved.addListener((id) => dbg.delete(id));

chrome.debugger.onEvent.addListener((src, method, p) => {
  const d = dbg.get(src.tabId);
  if (!d) return;
  const pushC = (e) => { d.console.push(e); if (d.console.length > 1000) d.console.shift(); };
  if (method === 'Runtime.consoleAPICalled') {
    pushC({ level: p.type, text: p.args.map((a) => a.value !== undefined ? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)) : a.description || a.type).join(' '),
      url: p.stackTrace?.callFrames?.[0]?.url, line: p.stackTrace?.callFrames?.[0]?.lineNumber, ts: p.timestamp });
  } else if (method === 'Runtime.exceptionThrown') {
    const x = p.exceptionDetails;
    pushC({ level: 'error', text: x.exception?.description || x.text, url: x.url, line: x.lineNumber, ts: p.timestamp });
  } else if (method === 'Log.entryAdded') {
    pushC({ level: p.entry.level, text: p.entry.text, url: p.entry.url, line: p.entry.lineNumber, ts: p.entry.timestamp });
  } else if (method === 'Network.requestWillBeSent') {
    d.net.set(p.requestId, { requestId: p.requestId, method: p.request.method, url: p.request.url, type: p.type });
    if (d.net.size > 500) d.net.delete(d.net.keys().next().value);
  } else if (method === 'Network.responseReceived') {
    const r = d.net.get(p.requestId); if (r) { r.status = p.response.status; r.mimeType = p.response.mimeType; }
  } else if (method === 'Network.loadingFailed') {
    const r = d.net.get(p.requestId); if (r) r.error = p.errorText;
  } else if (method === 'Page.frameNavigated' && !p.frame.parentId) {
    // keep logs across navigations, like a DevTools session with "preserve log"
  }
});

// ---------------- page script helper ----------------
async function inPage(tabId, op, args = {}) {
  let res;
  try {
    [res] = await chrome.scripting.executeScript({ target: { tabId }, func: pageTool, args: [op, args] });
  } catch (e) {
    // Pages where content scripts are not allowed (about:blank, some error pages): run through CDP instead.
    try {
      const ev = await cdp(tabId, 'Runtime.evaluate', {
        expression: `(${pageTool.toString()})(${JSON.stringify(op)}, ${JSON.stringify(args)})`, returnByValue: true,
      });
      res = { result: ev.result?.value };
    } catch {
      throw new Error('Cannot read this page: ' + e.message);
    }
  }
  const r = res && res.result;
  if (!r) throw new Error('No result from page (it may still be loading)');
  if (r.err) throw new Error(r.err);
  return r.v;
}

// ---------------- input ----------------
const MOD = { alt: 1, option: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, win: 4, windows: 4, super: 4, shift: 8 };
const modBits = (s) => (s ? s.toLowerCase().split('+').reduce((b, m) => b | (MOD[m.trim()] || 0), 0) : 0);

const KEYS = {
  enter: ['Enter', 'Enter', 13, '\r'], return: ['Enter', 'Enter', 13, '\r'], tab: ['Tab', 'Tab', 9],
  escape: ['Escape', 'Escape', 27], esc: ['Escape', 'Escape', 27], backspace: ['Backspace', 'Backspace', 8],
  delete: ['Delete', 'Delete', 46], del: ['Delete', 'Delete', 46], space: [' ', 'Space', 32, ' '],
  arrowup: ['ArrowUp', 'ArrowUp', 38], up: ['ArrowUp', 'ArrowUp', 38], arrowdown: ['ArrowDown', 'ArrowDown', 40], down: ['ArrowDown', 'ArrowDown', 40],
  arrowleft: ['ArrowLeft', 'ArrowLeft', 37], left: ['ArrowLeft', 'ArrowLeft', 37], arrowright: ['ArrowRight', 'ArrowRight', 39], right: ['ArrowRight', 'ArrowRight', 39],
  home: ['Home', 'Home', 36], end: ['End', 'End', 35], pageup: ['PageUp', 'PageUp', 33], pagedown: ['PageDown', 'PageDown', 34],
  insert: ['Insert', 'Insert', 45],
};
for (let i = 1; i <= 12; i++) KEYS['f' + i] = ['F' + i, 'F' + i, 111 + i];
const PUNCT = { '-': ['Minus', 189], '=': ['Equal', 187], '[': ['BracketLeft', 219], ']': ['BracketRight', 221], ';': ['Semicolon', 186],
  "'": ['Quote', 222], ',': ['Comma', 188], '.': ['Period', 190], '/': ['Slash', 191], '\\': ['Backslash', 220], '`': ['Backquote', 192] };

function keyDef(name) {
  const k = KEYS[name.toLowerCase()];
  if (k) return { key: k[0], code: k[1], keyCode: k[2], text: k[3] };
  if (name.length === 1) {
    const c = name;
    if (/[a-z]/i.test(c)) return { key: c, code: 'Key' + c.toUpperCase(), keyCode: c.toUpperCase().charCodeAt(0), text: c };
    if (/[0-9]/.test(c)) return { key: c, code: 'Digit' + c, keyCode: c.charCodeAt(0), text: c };
    if (PUNCT[c]) return { key: c, code: PUNCT[c][0], keyCode: PUNCT[c][1], text: c };
    return { key: c, code: '', keyCode: 0, text: c };
  }
  throw new Error('Unknown key: ' + name);
}

async function pressCombo(tabId, combo) {
  const parts = combo.split('+');
  const main = parts.pop();
  const mods = modBits(parts.join('+'));
  const k = keyDef(main === '' ? '+' : main);
  let text = k.text;
  if (text && (mods & 8) && /^[a-z]$/.test(text)) text = text.toUpperCase();
  if (mods & (1 | 2 | 4)) text = undefined;
  const base = { modifiers: mods, key: text && text.length === 1 && text !== k.key ? text : k.key, code: k.code,
    windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode };
  await cdp(tabId, 'Input.dispatchKeyEvent', { ...base, type: text ? 'keyDown' : 'rawKeyDown', text, unmodifiedText: text });
  await cdp(tabId, 'Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
}

async function mouse(tabId, type, x, y, extra = {}) {
  return cdp(tabId, 'Input.dispatchMouseEvent', { type, x, y, button: 'none', ...extra });
}

async function click(tabId, x, y, button, count, modifiers) {
  await mouse(tabId, 'mouseMoved', x, y, { modifiers });
  for (let i = 1; i <= count; i++) {
    await mouse(tabId, 'mousePressed', x, y, { button, clickCount: i, modifiers, buttons: button === 'right' ? 2 : 1 });
    await mouse(tabId, 'mouseReleased', x, y, { button, clickCount: i, modifiers });
  }
}

async function screenshot(tabId, region) {
  const v = await inPage(tabId, 'viewport').catch(() => null);
  const dpr = v?.dpr || 1;
  const params = { format: 'jpeg', quality: 80 };
  let w = v?.w, h = v?.h;
  if (region) {
    const [x0, y0, x1, y1] = region;
    w = x1 - x0; h = y1 - y0;
    params.clip = { x: x0 + (v?.sx || 0), y: y0 + (v?.sy || 0), width: w, height: h, scale: Math.min(4, Math.max(1, 800 / Math.max(w, h))) };
    params.format = 'png'; delete params.quality;
  } else if (v && dpr !== 1) {
    params.clip = { x: v.sx, y: v.sy, width: v.w, height: v.h, scale: 1 / dpr };
  }
  const { data } = await cdp(tabId, 'Page.captureScreenshot', params);
  return {
    content: [
      { type: 'image', data, mimeType: params.format === 'png' ? 'image/png' : 'image/jpeg' },
      { type: 'text', text: region ? `Zoom of region [${region.join(', ')}]` : `Screenshot ${w}x${h} (CSS pixels; click coordinates use this frame)` },
    ],
  };
}

async function point(tabId, a) {
  if (a.ref) return inPage(tabId, 'ref_point', { ref: a.ref });
  if (Array.isArray(a.coordinate) && a.coordinate.length === 2) return { x: a.coordinate[0], y: a.coordinate[1] };
  throw new Error('coordinate [x, y] or ref is required');
}

async function computer(tab, a) {
  const id = tab.id;
  const mods = modBits(a.modifiers);
  switch (a.action) {
    case 'screenshot': return screenshot(id);
    case 'zoom':
      if (!Array.isArray(a.region) || a.region.length !== 4) throw new Error('region [x0, y0, x1, y1] is required');
      return screenshot(id, a.region);
    case 'left_click': case 'right_click': case 'double_click': case 'triple_click': {
      const p = await point(id, a);
      const count = { double_click: 2, triple_click: 3 }[a.action] || 1;
      await click(id, p.x, p.y, a.action === 'right_click' ? 'right' : 'left', count, mods);
      return `${a.action} at (${p.x}, ${p.y})`;
    }
    case 'hover': {
      const p = await point(id, a);
      await mouse(id, 'mouseMoved', p.x, p.y, { modifiers: mods });
      return `Hovered at (${p.x}, ${p.y})`;
    }
    case 'left_click_drag': {
      if (!a.start_coordinate || !a.coordinate) throw new Error('start_coordinate and coordinate are required');
      const [x0, y0] = a.start_coordinate, [x1, y1] = a.coordinate;
      await mouse(id, 'mouseMoved', x0, y0);
      await mouse(id, 'mousePressed', x0, y0, { button: 'left', clickCount: 1, buttons: 1 });
      for (let i = 1; i <= 10; i++) await mouse(id, 'mouseMoved', x0 + (x1 - x0) * i / 10, y0 + (y1 - y0) * i / 10, { button: 'left', buttons: 1 });
      await mouse(id, 'mouseReleased', x1, y1, { button: 'left', clickCount: 1 });
      return `Dragged (${x0}, ${y0}) -> (${x1}, ${y1})`;
    }
    case 'scroll': {
      const v = await inPage(id, 'viewport').catch(() => ({ w: 800, h: 600 }));
      const [x, y] = a.coordinate || [Math.round(v.w / 2), Math.round(v.h / 2)];
      const n = (a.scroll_amount || 3) * 100;
      const dir = a.scroll_direction || 'down';
      const dx = dir === 'left' ? -n : dir === 'right' ? n : 0, dy = dir === 'up' ? -n : dir === 'down' ? n : 0;
      await mouse(id, 'mouseWheel', x, y, { deltaX: dx, deltaY: dy, modifiers: mods });
      await new Promise((r) => setTimeout(r, 300));
      return `Scrolled ${dir} by ${n}px at (${x}, ${y})`;
    }
    case 'scroll_to':
      if (!a.ref) throw new Error('ref is required');
      return inPage(id, 'scroll_to', { ref: a.ref });
    case 'type':
      if (a.text == null) throw new Error('text is required');
      await cdp(id, 'Input.insertText', { text: String(a.text) });
      return `Typed ${String(a.text).length} characters`;
    case 'key': {
      if (!a.text) throw new Error('text is required (e.g. "Enter" or "ctrl+a")');
      const n = Math.min(100, Math.max(1, a.repeat || 1));
      for (let i = 0; i < n; i++) for (const combo of a.text.trim().split(/\s+/)) await pressCombo(id, combo);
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

// ---------------- tools ----------------
function tabLine(t) { return `tabId ${t.id}${t.active ? ' (active)' : ''}: ${t.title || ''}\n  ${t.url || t.pendingUrl || ''}`; }

async function runTool(name, a) {
  switch (name) {
    case 'tabs_context': {
      let tabs = await groupTabs();
      if (!tabs.length && a.createIfEmpty) { await createTab(); tabs = await groupTabs(); }
      if (!tabs.length) return 'MCP tab group is empty. Call tabs_context with createIfEmpty:true or tabs_create.';
      const { lastTab } = await state();
      return `MCP group tabs (default tab ${tabs.find((t) => t.id === lastTab)?.id ?? tabs[0].id}):\n` + tabs.map(tabLine).join('\n');
    }
    case 'tabs_create': {
      const t = await createTab(a.url);
      const now = await chrome.tabs.get(t.id);
      return 'Created ' + tabLine(now);
    }
    case 'tabs_close': {
      const tabs = await groupTabs();
      if (!tabs.find((t) => t.id === a.tabId)) throw new Error(`Tab ${a.tabId} is not in the MCP group`);
      await chrome.tabs.remove(a.tabId);
      return `Closed tab ${a.tabId}`;
    }
    case 'navigate': {
      const tab = await resolveTab(a.tabId);
      const p = waitLoad(tab.id);
      if (a.url === 'back') await chrome.tabs.goBack(tab.id);
      else if (a.url === 'forward') await chrome.tabs.goForward(tab.id);
      else await chrome.tabs.update(tab.id, { url: normUrl(a.url) });
      await p;
      return 'Navigated: ' + tabLine(await chrome.tabs.get(tab.id));
    }
    case 'read_page': return inPage((await resolveTab(a.tabId)).id, 'read_page', a);
    case 'find': return inPage((await resolveTab(a.tabId)).id, 'find', a);
    case 'get_page_text': return inPage((await resolveTab(a.tabId)).id, 'get_page_text', a);
    case 'form_input': return inPage((await resolveTab(a.tabId)).id, 'form_input', a);
    case 'computer': return computer(await resolveTab(a.tabId), a);
    case 'javascript_tool': {
      const tab = await resolveTab(a.tabId);
      const r = await cdp(tab.id, 'Runtime.evaluate', { expression: a.text, awaitPromise: true, returnByValue: true, replMode: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      const v = r.result;
      if (v.type === 'undefined') return 'undefined';
      if ('value' in v) return typeof v.value === 'string' ? v.value : JSON.stringify(v.value, null, 2);
      return v.description || v.type;
    }
    case 'read_console_messages': {
      const tab = await resolveTab(a.tabId);
      const d = await attach(tab.id);
      let list = d.console;
      if (a.onlyErrors) list = list.filter((m) => m.level === 'error' || m.level === 'assert');
      if (a.pattern) list = list.filter((m) => (m.text || '').includes(a.pattern));
      list = list.slice(-(a.limit || 50));
      if (a.clear) d.console = [];
      return list.length ? list.map((m) => `[${m.level}] ${m.text}${m.url ? `  (${m.url}:${m.line ?? ''})` : ''}`).join('\n')
        : 'No console messages (collected since this tab was first used by the MCP server).';
    }
    case 'read_network_requests': {
      const tab = await resolveTab(a.tabId);
      const d = await attach(tab.id);
      if (a.requestId) {
        const b = await cdp(tab.id, 'Network.getResponseBody', { requestId: a.requestId });
        const body = b.base64Encoded ? `(base64, ${b.body.length} chars)\n${b.body.slice(0, 20000)}` : b.body;
        return body.length > 50000 ? body.slice(0, 50000) + '\n… truncated' : body;
      }
      let list = [...d.net.values()];
      if (a.urlPattern) list = list.filter((r) => r.url.includes(a.urlPattern));
      list = list.slice(-(a.limit || 50));
      if (a.clear) d.net.clear();
      return list.length ? list.map((r) => `${r.requestId} ${r.method} ${r.status ?? (r.error || 'pending')} ${r.type || ''} ${r.url}`).join('\n')
        : 'No requests (collected since this tab was first used by the MCP server).';
    }
    case 'resize_window': {
      const tab = await resolveTab(a.tabId);
      await chrome.windows.update(tab.windowId, { state: 'normal' });
      const w = await chrome.windows.update(tab.windowId, { width: Math.round(a.width), height: Math.round(a.height) });
      return `Window ${w.width}x${w.height}`;
    }
    case 'file_upload': {
      const tab = await resolveTab(a.tabId);
      const token = Math.random().toString(36).slice(2);
      await inPage(tab.id, 'mark_file_input', { ref: a.ref, token });
      try {
        const { root } = await cdp(tab.id, 'DOM.getDocument', { depth: -1, pierce: true });
        const { nodeId } = await cdp(tab.id, 'DOM.querySelector', { nodeId: root.nodeId, selector: `[data-bmcp-upload="${token}"]` });
        if (!nodeId) throw new Error('File input not found');
        await cdp(tab.id, 'DOM.setFileInputFiles', { nodeId, files: a.paths });
      } finally {
        await inPage(tab.id, 'unmark_file_input', { token }).catch(() => {});
      }
      return `Set ${a.paths.length} file(s)`;
    }
  }
  throw new Error('Unknown tool ' + name);
}

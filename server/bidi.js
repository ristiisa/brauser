// WebDriver BiDi backend: drives Tor Browser / Firefox started with --remote-debugging-port, no extension.
// Same tools and result format as the extensions. Input is real (isTrusted=true).
import { pageTool } from '../extension/page.js';

const PAGE_FN = `(op, argsJson) => JSON.stringify((${pageTool.toString()})(op, JSON.parse(argsJson)))`;
const SANDBOX = 'brauser-mcp';

export class Bidi {
  constructor(port, log) {
    this.port = port;
    this.log = log;
    this.ws = null;
    this.n = 1;
    this.wait = new Map();
    this.tabs = new Map();   // tabId (number) -> context id
    this.ids = new Map();    // context id -> tabId
    this.nextTab = 1;
    this.lastTab = null;
    this.console = new Map(); // context -> [{level, text, url, line}]
    this.net = new Map();     // context -> Map(requestId -> entry)
    this.dpr = new Map();     // context -> screenshot px per CSS px
    this.collector = false;
    this.connecting = null;
  }

  // ---------- connection ----------
  async ensure() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;
    if (this.connecting) return this.connecting;
    this.connecting = this._connect().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  async _connect() {
    const ws = new WebSocket(`ws://127.0.0.1:${this.port}/session`);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = () => rej(new Error(
        `Tor Browser is not reachable for remote control on port ${this.port}. Start it with --remote-debugging-port=${this.port} ` +
        '(tools/tor-mcp.cmd). A normally started Tor Browser cannot be attached to.'));
    });
    ws.onmessage = (e) => this._onMessage(JSON.parse(e.data));
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.log('BiDi connection closed');
      for (const [, w] of this.wait) w.reject(new Error('Tor Browser closed the remote-control connection'));
      this.wait.clear();
    };
    this.ws = ws;
    const s = await this.send('session.new', { capabilities: { alwaysMatch: { unhandledPromptBehavior: { default: 'ignore' } } } }).catch(async (e) => {
      if (/session/i.test(e.message)) throw new Error('Tor Browser already has a remote-control session (another program holds it): ' + e.message);
      throw e;
    });
    this.log(`BiDi session: ${s.capabilities.browserName} ${s.capabilities.browserVersion}`);
    await this.send('session.subscribe', { events: ['log.entryAdded', 'network.beforeRequestSent', 'network.responseCompleted', 'network.fetchError', 'browsingContext.contextDestroyed'] });
    try { await this.send('network.addDataCollector', { dataTypes: ['response'], maxEncodedDataSize: 20 * 1024 * 1024 }); this.collector = true; }
    catch { this.collector = false; }
  }

  send(method, params = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Not connected to Tor Browser'));
    const id = this.n++;
    return new Promise((resolve, reject) => {
      this.wait.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  _onMessage(m) {
    if (m.id != null) {
      const w = this.wait.get(m.id);
      if (!w) return;
      this.wait.delete(m.id);
      if (m.type === 'error') w.reject(new Error(`${m.error}: ${m.message}`));
      else w.resolve(m.result);
      return;
    }
    const p = m.params || {};
    switch (m.method) {
      case 'log.entryAdded': {
        const ctx = p.source?.context;
        if (!ctx) return;
        let list = this.console.get(ctx);
        if (!list) this.console.set(ctx, (list = []));
        const frame = p.stackTrace?.callFrames?.[0];
        list.push({ level: p.type === 'javascript' ? 'error' : p.level, text: p.text, url: frame?.url, line: frame?.lineNumber });
        if (list.length > 1000) list.shift();
        return;
      }
      case 'network.beforeRequestSent': {
        if (!p.context) return;
        let map = this.net.get(p.context);
        if (!map) this.net.set(p.context, (map = new Map()));
        map.set(p.request.request, { requestId: p.request.request, method: p.request.method, url: p.request.url, type: p.initiator?.type || '' });
        if (map.size > 500) map.delete(map.keys().next().value);
        return;
      }
      case 'network.responseCompleted': {
        const r = this.net.get(p.context)?.get(p.request.request);
        if (r) { r.status = p.response.status; r.mimeType = p.response.mimeType; }
        return;
      }
      case 'network.fetchError': {
        const r = this.net.get(p.context)?.get(p.request.request);
        if (r) r.error = p.errorText;
        return;
      }
      case 'browsingContext.contextDestroyed': {
        const id = this.ids.get(p.context);
        if (id != null) { this.ids.delete(p.context); this.tabs.delete(id); }
        this.console.delete(p.context); this.net.delete(p.context); this.dpr.delete(p.context);
      }
    }
  }

  // ---------- tabs ----------
  async topContexts() {
    const { contexts } = await this.send('browsingContext.getTree', { maxDepth: 0 });
    return contexts;
  }

  tabIdOf(ctx) {
    let id = this.ids.get(ctx);
    if (id == null) { id = this.nextTab++; this.ids.set(ctx, id); this.tabs.set(id, ctx); }
    return id;
  }

  async mcpTabs() {
    const alive = new Set((await this.topContexts()).map((c) => c.context));
    for (const [id, ctx] of this.tabs) if (!alive.has(ctx)) { this.tabs.delete(id); this.ids.delete(ctx); }
    return [...this.tabs.entries()].map(([id, ctx]) => ({ id, ctx }));
  }

  async describe(id, ctx) {
    const tree = await this.topContexts();
    const c = tree.find((x) => x.context === ctx);
    let title = '';
    try { title = await this.evalValue(ctx, 'document.title'); } catch {}
    return `tabId ${id}${id === this.lastTab ? ' (default)' : ''}: ${title}\n  ${c?.url || ''}`;
  }

  async createTab(url) {
    const { context } = await this.send('browsingContext.create', { type: 'tab', background: false });
    const id = this.tabIdOf(context);
    this.lastTab = id;
    if (url) await this.send('browsingContext.navigate', { context, url: normUrl(url), wait: 'complete' });
    return { id, ctx: context };
  }

  async resolve(tabId) {
    if (tabId != null) {
      const ctx = this.tabs.get(tabId);
      if (!ctx) throw new Error(`Tab ${tabId} is not an MCP tab. Call tabs_context.`);
      this.lastTab = tabId;
      return { id: tabId, ctx };
    }
    const tabs = await this.mcpTabs();
    if (!tabs.length) throw new Error('No MCP tabs. Call tabs_context with createIfEmpty:true or tabs_create.');
    return tabs.find((t) => t.id === this.lastTab) || tabs[tabs.length - 1];
  }

  // ---------- page helpers ----------
  async page(ctx, op, args = {}) {
    const r = await this.send('script.callFunction', {
      functionDeclaration: PAGE_FN, awaitPromise: false, target: { context: ctx, sandbox: SANDBOX },
      arguments: [{ type: 'string', value: op }, { type: 'string', value: JSON.stringify(args) }], resultOwnership: 'none',
    });
    if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
    const out = JSON.parse(r.result.value);
    if (out.err) throw new Error(out.err);
    return out.v;
  }

  async evalValue(ctx, expression) {
    const r = await this.send('script.evaluate', { expression, target: { context: ctx }, awaitPromise: true, resultOwnership: 'none' });
    if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
    return deserialize(r.result);
  }

  async waitReady(ctx, ms = 30000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try { if ((await this.evalValue(ctx, 'document.readyState')) === 'complete') return; } catch {}
      await sleep(100);
    }
  }

  // screenshot pixels -> CSS pixels
  toCss(ctx, [x, y]) {
    const d = this.dpr.get(ctx) || 1;
    return [Math.round(x / d), Math.round(y / d)];
  }

  async point(ctx, a) {
    if (a.ref) { const p = await this.page(ctx, 'ref_point', { ref: a.ref }); return [p.x, p.y]; }
    if (Array.isArray(a.coordinate) && a.coordinate.length === 2) return this.toCss(ctx, a.coordinate);
    throw new Error('coordinate [x, y] or ref is required');
  }

  async actions(ctx, sources) {
    await this.send('input.performActions', { context: ctx, actions: sources });
    await this.send('input.releaseActions', { context: ctx });
  }

  // Pointer actions with modifier keys held around them.
  async pointer(ctx, pointerActions, modifiers) {
    const mods = modKeys(modifiers);
    const sources = [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [...mods.map(() => ({ type: 'pause' })), ...pointerActions] }];
    if (mods.length) {
      sources.push({ type: 'key', id: 'kbd', actions: [...mods.map((k) => ({ type: 'keyDown', value: k })), ...pointerActions.map(() => ({ type: 'pause' })), ...mods.map((k) => ({ type: 'keyUp', value: k }))] });
      sources[0].actions.push(...mods.map(() => ({ type: 'pause' })));
    }
    await this.actions(ctx, sources);
  }

  async screenshot(ctx, region) {
    const v = await this.page(ctx, 'viewport');
    const params = { context: ctx, origin: 'viewport', format: { type: 'image/jpeg', quality: 0.8 } };
    if (region) {
      const [x0, y0] = this.toCss(ctx, region.slice(0, 2)), [x1, y1] = this.toCss(ctx, region.slice(2));
      params.clip = { type: 'box', x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
      params.format = { type: 'image/png' };
    }
    const { data } = await this.send('browsingContext.captureScreenshot', params);
    if (region) return { content: [{ type: 'image', data, mimeType: 'image/png' }, { type: 'text', text: `Zoom of region [${region.join(', ')}]` }] };
    const [w, h] = jpegSize(Buffer.from(data, 'base64')) || [v.w, v.h];
    const d = w / v.w;
    this.dpr.set(ctx, Math.abs(d - 1) < 0.02 ? 1 : d);
    return { content: [{ type: 'image', data, mimeType: 'image/jpeg' },
      { type: 'text', text: `Screenshot ${w}x${h}; click coordinates use this frame${this.dpr.get(ctx) !== 1 ? ` (${d.toFixed(2)} px per CSS px)` : ''}` }] };
  }

  // ---------- tools ----------
  async run(name, a) {
    await this.ensure();
    switch (name) {
      case 'tabs_context': {
        let tabs = await this.mcpTabs();
        if (!tabs.length && a.createIfEmpty) { await this.createTab(); tabs = await this.mcpTabs(); }
        if (!tabs.length) return 'No MCP tabs. Call tabs_context with createIfEmpty:true or tabs_create.';
        if (!tabs.find((t) => t.id === this.lastTab)) this.lastTab = tabs[tabs.length - 1].id;
        return 'MCP tabs:\n' + (await Promise.all(tabs.map((t) => this.describe(t.id, t.ctx)))).join('\n');
      }
      case 'tabs_create': {
        const t = await this.createTab(a.url);
        return 'Created ' + (await this.describe(t.id, t.ctx));
      }
      case 'tabs_close': {
        const ctx = this.tabs.get(a.tabId);
        if (!ctx) throw new Error(`Tab ${a.tabId} is not an MCP tab`);
        await this.send('browsingContext.close', { context: ctx });
        this.tabs.delete(a.tabId); this.ids.delete(ctx);
        return `Closed tab ${a.tabId}`;
      }
      case 'navigate': {
        const t = await this.resolve(a.tabId);
        if (a.url === 'back' || a.url === 'forward') {
          await this.send('browsingContext.traverseHistory', { context: t.ctx, delta: a.url === 'back' ? -1 : 1 });
          await sleep(200);
          await this.waitReady(t.ctx);
        } else {
          await this.send('browsingContext.navigate', { context: t.ctx, url: normUrl(a.url), wait: 'complete' });
        }
        return 'Navigated: ' + (await this.describe(t.id, t.ctx));
      }
      case 'read_page': case 'find': case 'get_page_text': case 'form_input':
        return this.page((await this.resolve(a.tabId)).ctx, name, a);
      case 'computer': return this.computer(await this.resolve(a.tabId), a);
      case 'javascript_tool': {
        const t = await this.resolve(a.tabId);
        const expression = /\bawait\b/.test(a.text) ? asyncWrap(a.text) : a.text;
        const r = await this.send('script.evaluate', {
          expression, target: { context: t.ctx }, awaitPromise: true, resultOwnership: 'none', serializationOptions: { maxObjectDepth: 6, maxDomDepth: 0 },
        });
        if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
        const v = deserialize(r.result);
        if (v === undefined) return 'undefined';
        return typeof v === 'string' ? v : JSON.stringify(v, null, 2);
      }
      case 'read_console_messages': {
        const t = await this.resolve(a.tabId);
        let list = this.console.get(t.ctx) || [];
        if (a.onlyErrors) list = list.filter((m) => m.level === 'error' || m.level === 'assert');
        if (a.pattern) list = list.filter((m) => (m.text || '').includes(a.pattern));
        list = list.slice(-(a.limit || 50));
        if (a.clear) this.console.set(t.ctx, []);
        return list.length ? list.map((m) => `[${m.level}] ${m.text}${m.url ? `  (${m.url}:${m.line ?? ''})` : ''}`).join('\n')
          : 'No console messages (collected since the MCP server connected to Tor Browser).';
      }
      case 'read_network_requests': {
        const t = await this.resolve(a.tabId);
        if (a.requestId) {
          if (!this.collector) throw new Error('This browser version does not keep response bodies (network.addDataCollector missing).');
          const { bytes } = await this.send('network.getData', { dataType: 'response', request: a.requestId });
          const body = bytes.type === 'base64' ? `(base64, ${bytes.value.length} chars)\n${bytes.value.slice(0, 20000)}` : bytes.value;
          return body.length > 50000 ? body.slice(0, 50000) + '\n… truncated' : body;
        }
        const map = this.net.get(t.ctx) || new Map();
        let list = [...map.values()];
        if (a.urlPattern) list = list.filter((r) => r.url.includes(a.urlPattern));
        list = list.slice(-(a.limit || 50));
        if (a.clear) map.clear();
        return list.length ? list.map((r) => `${r.requestId} ${r.method} ${r.status ?? (r.error || 'pending')} ${r.type} ${r.url}`).join('\n')
          : 'No requests (collected since the MCP server connected to Tor Browser).';
      }
      case 'resize_window': {
        // Resize the window (like the Chrome extension). browsingContext.setViewport made Tor Browser drop the connection.
        const t = await this.resolve(a.tabId);
        const c = (await this.topContexts()).find((x) => x.context === t.ctx);
        if (!c?.clientWindow) throw new Error('This browser does not report its window for the tab');
        const w = await this.send('browser.setClientWindowState', { clientWindow: c.clientWindow, state: 'normal', width: Math.round(a.width), height: Math.round(a.height) });
        await sleep(500); // the page sees the new size a moment later
        return `Window ${w.width}x${w.height}`;
      }
      case 'file_upload': {
        const t = await this.resolve(a.tabId);
        const r = await this.send('script.callFunction', {
          functionDeclaration: '(ref) => { const w = globalThis.__bmcp?.byRef.get(ref); const el = w && w.deref(); if (!el || !el.isConnected) throw new Error(ref + " not found, call read_page again"); return el; }',
          target: { context: t.ctx, sandbox: SANDBOX }, arguments: [{ type: 'string', value: a.ref }], awaitPromise: false, resultOwnership: 'root',
        });
        if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
        await this.send('input.setFiles', { context: t.ctx, element: { sharedId: r.result.sharedId }, files: a.paths });
        return `Set ${a.paths.length} file(s)`;
      }
    }
    throw new Error('Unknown tool ' + name);
  }

  async computer(t, a) {
    const ctx = t.ctx;
    switch (a.action) {
      case 'screenshot': return this.screenshot(ctx);
      case 'zoom':
        if (!Array.isArray(a.region) || a.region.length !== 4) throw new Error('region [x0, y0, x1, y1] is required');
        return this.screenshot(ctx, a.region);
      case 'left_click': case 'right_click': case 'double_click': case 'triple_click': {
        const [x, y] = await this.point(ctx, a);
        const button = a.action === 'right_click' ? 2 : 0;
        const n = { double_click: 2, triple_click: 3 }[a.action] || 1;
        const acts = [{ type: 'pointerMove', x, y }];
        for (let i = 0; i < n; i++) acts.push({ type: 'pointerDown', button }, { type: 'pointerUp', button });
        await this.pointer(ctx, acts, a.modifiers);
        return `${a.action} at (${x}, ${y}) CSS px`;
      }
      case 'hover': {
        const [x, y] = await this.point(ctx, a);
        await this.pointer(ctx, [{ type: 'pointerMove', x, y }], a.modifiers);
        return `Hovered at (${x}, ${y}) CSS px`;
      }
      case 'left_click_drag': {
        if (!a.start_coordinate || !a.coordinate) throw new Error('start_coordinate and coordinate are required');
        const [x0, y0] = this.toCss(ctx, a.start_coordinate), [x1, y1] = this.toCss(ctx, a.coordinate);
        await this.pointer(ctx, [{ type: 'pointerMove', x: x0, y: y0 }, { type: 'pointerDown', button: 0 },
          { type: 'pointerMove', x: x1, y: y1, duration: 300 }, { type: 'pointerUp', button: 0 }], a.modifiers);
        return `Dragged (${x0}, ${y0}) -> (${x1}, ${y1}) CSS px`;
      }
      case 'scroll': {
        const v = await this.page(ctx, 'viewport');
        const [x, y] = a.coordinate ? this.toCss(ctx, a.coordinate) : [Math.round(v.w / 2), Math.round(v.h / 2)];
        const n = (a.scroll_amount || 3) * 100;
        const dir = a.scroll_direction || 'down';
        await this.actions(ctx, [{ type: 'wheel', id: 'wheel', actions: [{ type: 'scroll', x, y,
          deltaX: dir === 'left' ? -n : dir === 'right' ? n : 0, deltaY: dir === 'up' ? -n : dir === 'down' ? n : 0 }] }]);
        await sleep(300);
        return `Scrolled ${dir} by ${n}px at (${x}, ${y}) CSS px`;
      }
      case 'scroll_to':
        if (!a.ref) throw new Error('ref is required');
        return this.page(ctx, 'scroll_to', { ref: a.ref });
      case 'type': {
        if (a.text == null) throw new Error('text is required');
        const acts = [];
        for (const ch of String(a.text)) { const k = ch === '\n' ? KEY.enter : ch; acts.push({ type: 'keyDown', value: k }, { type: 'keyUp', value: k }); }
        await this.actions(ctx, [{ type: 'key', id: 'kbd', actions: acts }]);
        return `Typed ${String(a.text).length} characters`;
      }
      case 'key': {
        if (!a.text) throw new Error('text is required (e.g. "Enter" or "ctrl+a")');
        const n = Math.min(100, Math.max(1, a.repeat || 1));
        const acts = [];
        for (let i = 0; i < n; i++) {
          for (const combo of a.text.trim().split(/\s+/)) {
            const parts = combo.split('+');
            const main = parts.pop() || '+';
            const mods = [...modKeys(a.modifiers), ...modKeys(parts.join('+'))];
            const k = keyValue(main);
            acts.push(...mods.map((m) => ({ type: 'keyDown', value: m })), { type: 'keyDown', value: k }, { type: 'keyUp', value: k },
              ...mods.reverse().map((m) => ({ type: 'keyUp', value: m })));
          }
        }
        await this.actions(ctx, [{ type: 'key', id: 'kbd', actions: acts }]);
        return `Pressed ${a.text}${n > 1 ? ' x' + n : ''}`;
      }
      case 'wait': {
        const s = Math.min(30, Math.max(0, a.duration ?? 1));
        await sleep(s * 1000);
        return `Waited ${s}s`;
      }
    }
    throw new Error('Unknown action ' + a.action);
  }
}

// ---------- helpers ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function normUrl(u) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
  if (/^(localhost|127\.|\[::1\])/i.test(u)) return 'http://' + u;
  return 'https://' + u;
}

// WebDriver key values
const KEY = {
  enter: '', return: '', tab: '', escape: '', esc: '', backspace: '', delete: '', del: '',
  space: ' ', arrowup: '', up: '', arrowdown: '', down: '', arrowleft: '', left: '',
  arrowright: '', right: '', home: '', end: '', pageup: '', pagedown: '', insert: '',
  shift: '', ctrl: '', control: '', alt: '', option: '', meta: '', cmd: '', command: '',
  win: '', windows: '', super: '',
};
for (let i = 1; i <= 12; i++) KEY['f' + i] = String.fromCharCode(0xe031 + i - 1);

function keyValue(name) {
  const k = KEY[name.toLowerCase()];
  if (k) return k;
  if ([...name].length === 1) return name;
  throw new Error('Unknown key: ' + name);
}

function modKeys(s) {
  if (!s) return [];
  return s.split('+').map((m) => m.trim().toLowerCase()).filter(Boolean).map((m) => {
    const k = { shift: KEY.shift, ctrl: KEY.ctrl, control: KEY.ctrl, alt: KEY.alt, option: KEY.alt, meta: KEY.meta, cmd: KEY.meta, command: KEY.meta, win: KEY.meta, windows: KEY.meta, super: KEY.meta }[m];
    if (!k) throw new Error('Unknown modifier: ' + m);
    return k;
  });
}

function jpegSize(b) {
  let i = 2;
  while (i < b.length - 9) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xc3) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

function deserialize(v) {
  if (!v) return undefined;
  switch (v.type) {
    case 'undefined': return undefined;
    case 'null': return null;
    case 'string': case 'boolean': return v.value;
    case 'number': return v.value; // may be "NaN", "Infinity", "-0"
    case 'bigint': return v.value + 'n';
    case 'array': case 'set': case 'nodelist': case 'htmlcollection': return v.value ? v.value.map(deserialize) : `[${v.type}]`;
    case 'object': case 'map':
      return v.value ? Object.fromEntries(v.value.map(([k, x]) => [typeof k === 'string' ? k : JSON.stringify(deserialize(k)), deserialize(x)])) : `[${v.type}]`;
    case 'date': return v.value;
    case 'regexp': return `/${v.value.pattern}/${v.value.flags || ''}`;
    case 'node': return `<${v.value?.localName || v.value?.nodeName || 'node'}>`;
    default: return `[${v.type}]`;
  }
}

// Top-level await: wrap in an async function and return the value of the last top-level statement.
export function asyncWrap(code) {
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
  return '(async () => {\n' + body + '\n})()';
}

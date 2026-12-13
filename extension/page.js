// Runs inside the page (extension isolated world) via chrome.scripting.executeScript.
// Must be self-contained: it is serialized. State persists in the isolated world between calls.
export function pageTool(op, args) {
  try { return { v: inner(op, args) }; } catch (e) { return { err: String((e && e.message) || e) }; }
  function inner(op, args) {
  const S = (globalThis.__bmcp ||= { next: 1, byEl: new WeakMap(), byRef: new Map() });

  const refOf = (el) => {
    let r = S.byEl.get(el);
    if (!r) { r = 'ref_' + S.next++; S.byEl.set(el, r); S.byRef.set(r, new WeakRef(el)); }
    return r;
  };
  const elOf = (ref) => {
    const w = S.byRef.get(ref);
    const el = w && w.deref();
    if (!el || !el.isConnected) throw new Error(`${ref} not found on the page (it changed). Call read_page or find again.`);
    return el;
  };

  const IMPLICIT = {
    A: (e) => (e.hasAttribute('href') ? 'link' : null), BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox',
    H1: 'heading', H2: 'heading', H3: 'heading', H4: 'heading', H5: 'heading', H6: 'heading',
    IMG: 'img', NAV: 'navigation', MAIN: 'main', HEADER: 'banner', FOOTER: 'contentinfo', ASIDE: 'complementary',
    FORM: 'form', TABLE: 'table', TR: 'row', TD: 'cell', TH: 'columnheader', UL: 'list', OL: 'list', LI: 'listitem',
    DIALOG: 'dialog', SUMMARY: 'button', LABEL: 'label', ARTICLE: 'article', SECTION: null, OPTION: 'option',
    IFRAME: 'iframe', VIDEO: 'video', AUDIO: 'audio', P: 'paragraph',
    INPUT: (e) => {
      const t = (e.type || 'text').toLowerCase();
      return ({ checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button', reset: 'button', image: 'button',
        range: 'slider', search: 'searchbox', file: 'button', hidden: null })[t] ?? 'textbox';
    },
  };
  const roleOf = (e) => {
    const r = e.getAttribute('role');
    if (r) return r.split(' ')[0];
    const i = IMPLICIT[e.tagName];
    return typeof i === 'function' ? i(e) : i ?? null;
  };
  const INTERACTIVE_ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'textbox', 'searchbox', 'combobox', 'slider',
    'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'switch', 'option', 'spinbutton', 'listbox', 'treeitem']);
  const isInteractive = (e, role) =>
    INTERACTIVE_ROLES.has(role) || e.isContentEditable && e.getAttribute('contenteditable') !== null ||
    e.hasAttribute('onclick') || (e.hasAttribute('tabindex') && e.tabIndex >= 0) || e.tagName === 'SUMMARY';

  const clean = (s, n = 120) => { s = (s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
  const nameOf = (e, role) => {
    let n = e.getAttribute('aria-label');
    if (n) return clean(n);
    const lb = e.getAttribute('aria-labelledby');
    if (lb) { n = lb.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' '); if (n.trim()) return clean(n); }
    if (e.labels && e.labels.length) return clean(e.labels[0].textContent);
    n = e.getAttribute('alt') || e.getAttribute('title') || e.getAttribute('placeholder');
    if (n) return clean(n);
    if (e.tagName === 'INPUT' && ['submit', 'button', 'reset'].includes(e.type)) return clean(e.value);
    if (['button', 'link', 'heading', 'tab', 'menuitem', 'option', 'cell', 'columnheader', 'listitem', 'label', 'treeitem'].includes(role))
      return clean(e.innerText || e.textContent);
    return '';
  };
  const visible = (e) => {
    if (e.getAttribute('aria-hidden') === 'true') return false;
    const cs = getComputedStyle(e);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    if (e.offsetParent === null && cs.position !== 'fixed' && e.tagName !== 'BODY' && e.getClientRects().length === 0) return false;
    return true;
  };
  const extras = (e, role) => {
    const x = [];
    if (role === 'link') { const h = e.getAttribute('href'); if (h && !h.startsWith('javascript:')) x.push('href="' + clean(h, 150) + '"'); }
    if (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA') {
      if (e.type && !['text', 'checkbox', 'radio', 'submit', 'button'].includes(e.type)) x.push('type=' + e.type);
      if (['checkbox', 'radio'].includes(e.type)) x.push(e.checked ? 'checked' : 'unchecked');
      else if (e.type !== 'password' && e.value) x.push('value="' + clean(e.value, 80) + '"');
    }
    if (e.tagName === 'SELECT') x.push('value="' + clean(e.selectedOptions[0]?.textContent || '', 80) + '"');
    if (e.disabled) x.push('disabled');
    if (e.getAttribute('aria-expanded')) x.push('expanded=' + e.getAttribute('aria-expanded'));
    if (/^H[1-6]$/.test(e.tagName)) x.push('level=' + e.tagName[1]);
    return x.length ? ' ' + x.join(' ') : '';
  };

  function tree(root, { filter = 'all', depth = 15 } = {}) {
    const lines = [];
    const walk = (node, d, ind) => {
      if (d > depth) return;
      const kids = node.shadowRoot ? [...node.shadowRoot.childNodes, ...node.childNodes] : node.childNodes;
      for (const c of kids) {
        if (c.nodeType === 3) {
          if (filter !== 'all') continue;
          const p = c.parentElement;
          if (p && (['button', 'link', 'heading', 'option', 'label'].includes(roleOf(p)))) continue;
          const t = clean(c.textContent, 200);
          if (t) lines.push(ind + 'text "' + t + '"');
          continue;
        }
        if (c.nodeType !== 1) continue;
        if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'svg', 'HEAD', 'META', 'LINK'].includes(c.tagName)) continue;
        if (!visible(c)) continue;
        const role = roleOf(c);
        const inter = isInteractive(c, role);
        const name = role || inter ? nameOf(c, role) : '';
        const emit = filter === 'interactive' ? inter : !!(role || inter);
        if (emit) {
          lines.push(`${ind}${role || c.tagName.toLowerCase()}${name ? ' "' + name + '"' : ''} [${refOf(c)}]${extras(c, role)}`);
          if (['button', 'link', 'option'].includes(role) || c.tagName === 'SELECT') continue;
          walk(c, d + 1, filter === 'interactive' ? ind : ind + '  ');
        } else {
          walk(c, d + 1, ind);
        }
      }
    };
    walk(root, 0, '');
    return lines;
  }

  const realSetter = (el, v) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
  };
  const fire = (el, ...types) => types.forEach((t) => el.dispatchEvent(new Event(t, { bubbles: true })));

  switch (op) {
    case 'read_page': {
      const root = args.ref_id ? elOf(args.ref_id) : document.body || document.documentElement;
      const lines = tree(root, args);
      let s = `Page: ${document.title}\nURL: ${location.href}\nViewport: ${innerWidth}x${innerHeight}, scroll ${Math.round(scrollX)},${Math.round(scrollY)} of ${document.documentElement.scrollWidth}x${document.documentElement.scrollHeight}\n\n` + lines.join('\n');
      const max = args.max_chars || 50000;
      if (s.length > max) s = s.slice(0, max) + `\n… truncated (${s.length} chars). Use ref_id, depth or filter:"interactive" to narrow.`;
      return s;
    }
    case 'find': {
      const q = String(args.query || '').toLowerCase();
      const words = q.split(/\s+/).filter(Boolean);
      const lines = tree(document.body || document.documentElement, { filter: 'all', depth: 60 })
        .map((l) => l.trim()).filter((l) => /\[ref_\d+\]/.test(l));
      const hits = lines.filter((l) => l.toLowerCase().includes(q));
      const res = hits.length ? hits : lines.filter((l) => words.every((w) => l.toLowerCase().includes(w)));
      return res.length ? res.slice(0, 20).join('\n') + (res.length > 20 ? `\n… ${res.length - 20} more` : '') : 'No matches for "' + args.query + '"';
    }
    case 'get_page_text': {
      const el = document.querySelector('article') || document.querySelector('main, [role=main]') || document.body;
      let t = `Title: ${document.title}\nURL: ${location.href}\n\n` + (el?.innerText || '');
      const max = args.max_chars || 50000;
      if (t.length > max) t = t.slice(0, max) + `\n… truncated (${t.length} chars)`;
      return t;
    }
    case 'ref_point': {
      const el = elOf(args.ref);
      let r = el.getBoundingClientRect();
      if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) {
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        r = el.getBoundingClientRect();
      }
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    }
    case 'scroll_to': {
      elOf(args.ref).scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      return `Scrolled ${args.ref} into view`;
    }
    case 'form_input': {
      const el = elOf(args.ref);
      const v = args.value;
      if (el.tagName === 'SELECT') {
        const o = [...el.options].find((o) => o.value === String(v)) || [...el.options].find((o) => o.textContent.trim() === String(v)) ||
          [...el.options].find((o) => o.textContent.trim().toLowerCase().includes(String(v).toLowerCase()));
        if (!o) throw new Error('No option ' + v + '. Options: ' + [...el.options].map((o) => o.textContent.trim()).join(', '));
        el.value = o.value; fire(el, 'input', 'change');
        return `Selected "${o.textContent.trim()}"`;
      }
      if (el.tagName === 'INPUT' && ['checkbox', 'radio'].includes(el.type)) {
        const want = typeof v === 'boolean' ? v : !['false', '0', ''].includes(String(v).toLowerCase());
        if (el.checked !== want) el.click();
        return `${el.type} ${el.checked ? 'checked' : 'unchecked'}`;
      }
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
        el.focus(); realSetter(el, String(v)); fire(el, 'input', 'change');
        return 'Value set';
      }
      if (el.isContentEditable) {
        el.focus(); el.textContent = String(v); fire(el, 'input');
        return 'Content set';
      }
      throw new Error(`${args.ref} is not a form field (${el.tagName.toLowerCase()})`);
    }
    case 'mark_file_input': {
      const el = elOf(args.ref);
      if (el.tagName !== 'INPUT' || el.type !== 'file') throw new Error(`${args.ref} is not <input type=file>`);
      el.setAttribute('data-bmcp-upload', args.token);
      return true;
    }
    case 'unmark_file_input': {
      document.querySelector(`[data-bmcp-upload="${args.token}"]`)?.removeAttribute('data-bmcp-upload');
      return true;
    }
    case 'viewport':
      return { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, sx: scrollX, sy: scrollY };
  }
  throw new Error('unknown op ' + op);
}
}

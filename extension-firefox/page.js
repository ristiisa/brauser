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

    // ---- synthetic input, for browsers without CDP (Firefox / Tor Browser). Events have isTrusted=false. ----
    case 'set_files': {
      const el = elOf(args.ref);
      if (el.tagName !== 'INPUT' || el.type !== 'file') throw new Error(`${args.ref} is not <input type=file>`);
      const dt = new DataTransfer();
      for (const f of args.files) {
        const bin = atob(f.data);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        dt.items.add(new File([bytes], f.name, { type: f.type || '' }));
      }
      el.files = dt.files;
      fire(el, 'input', 'change');
      return `Set ${args.files.length} file(s)`;
    }
    case 'synth': {
      const k = args.kind;
      const mods = args.mods || 0; // alt=1 ctrl=2 meta=4 shift=8
      const modInit = { altKey: !!(mods & 1), ctrlKey: !!(mods & 2), metaKey: !!(mods & 4), shiftKey: !!(mods & 8) };
      const at = (x, y) => {
        let el = document.elementFromPoint(x, y);
        while (el && el.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner; }
        if (!el) throw new Error(`Nothing at (${x}, ${y}); the point is outside the viewport`);
        return el;
      };
      const mouse = (el, type, x, y, extra = {}) => {
        const init = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y, ...modInit, ...extra };
        const ev = type.startsWith('pointer') ? new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', isPrimary: true, ...init })
          : new MouseEvent(type, init);
        return el.dispatchEvent(ev);
      };
      const focusable = (el) => el.closest('input, textarea, select, button, a[href], [tabindex], [contenteditable=""], [contenteditable="true"], summary');
      const active = () => {
        let a = document.activeElement;
        while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
        return a && a !== document.body ? a : null;
      };
      const isText = (el) => el && ((el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'range', 'color'].includes(el.type)) || el.tagName === 'TEXTAREA' || el.isContentEditable);
      const insert = (el, text) => {
        if (document.execCommand('insertText', false, text)) return;
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
          const s = el.selectionStart ?? el.value.length, e = el.selectionEnd ?? el.value.length;
          el.setRangeText(text, s, e, 'end');
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        }
      };

      if (k === 'click') {
        const { x, y, button = 'left', count = 1 } = args;
        const el = at(x, y);
        const b = button === 'right' ? 2 : button === 'middle' ? 1 : 0;
        mouse(el, 'pointerover', x, y); mouse(el, 'mouseover', x, y); mouse(el, 'pointermove', x, y); mouse(el, 'mousemove', x, y);
        for (let i = 1; i <= count; i++) {
          const down = mouse(el, 'pointerdown', x, y, { button: b, buttons: 1 << b, detail: i }) && mouse(el, 'mousedown', x, y, { button: b, buttons: 1 << b, detail: i });
          if (down && b === 0) { const f = focusable(el); if (f) f.focus(); else if (active()) active().blur(); }
          mouse(el, 'pointerup', x, y, { button: b, detail: i }); mouse(el, 'mouseup', x, y, { button: b, detail: i });
          if (b === 0) {
            // Dispatching a click MouseEvent runs activation behaviour (links, checkboxes, submit, labels) per the DOM spec.
            mouse(el, 'click', x, y, { button: 0, detail: i });
            if (i === 2) mouse(el, 'dblclick', x, y, { detail: 2 });
            if (i === 3 && isText(el) && el.select) el.select();
          } else if (b === 2) mouse(el, 'contextmenu', x, y, { button: 2 });
        }
        return true;
      }
      if (k === 'hover') {
        const el = at(args.x, args.y);
        for (const t of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove']) mouse(el, t, args.x, args.y, t.endsWith('enter') ? { bubbles: false } : {});
        return true;
      }
      if (k === 'drag') {
        const [x0, y0] = args.from, [x1, y1] = args.to;
        const src = at(x0, y0);
        mouse(src, 'pointerdown', x0, y0, { buttons: 1 }); mouse(src, 'mousedown', x0, y0, { buttons: 1 });
        const draggable = src.closest('[draggable="true"]');
        let dt = null;
        if (draggable) { dt = new DataTransfer(); draggable.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x0, clientY: y0 })); }
        for (let i = 1; i <= 10; i++) {
          const x = x0 + (x1 - x0) * i / 10, y = y0 + (y1 - y0) * i / 10;
          const el = at(x, y);
          mouse(el, 'pointermove', x, y, { buttons: 1 }); mouse(el, 'mousemove', x, y, { buttons: 1 });
          if (dt) el.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
        }
        const dst = at(x1, y1);
        if (dt) { dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x1, clientY: y1 })); draggable.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt })); }
        mouse(dst, 'pointerup', x1, y1); mouse(dst, 'mouseup', x1, y1);
        return true;
      }
      if (k === 'scroll') {
        const { x, y, dx, dy } = args;
        let el = at(x, y);
        el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: x, clientY: y, deltaX: dx, deltaY: dy, deltaMode: 0 }));
        for (; el && el !== document.documentElement; el = el.parentElement) {
          const cs = getComputedStyle(el);
          const canY = dy && /(auto|scroll|overlay)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight;
          const canX = dx && /(auto|scroll|overlay)/.test(cs.overflowX) && el.scrollWidth > el.clientWidth;
          if (canY || canX) { el.scrollBy({ left: dx, top: dy, behavior: 'instant' }); return true; }
        }
        window.scrollBy({ left: dx, top: dy, behavior: 'instant' });
        return true;
      }
      if (k === 'type') {
        const el = active();
        for (const ch of String(args.text)) {
          const t = el || document.body;
          const init = { key: ch, bubbles: true, cancelable: true, composed: true };
          const ok = t.dispatchEvent(new KeyboardEvent('keydown', init)) && t.dispatchEvent(new KeyboardEvent('keypress', { ...init, charCode: ch.charCodeAt(0) }));
          if (ok && isText(el)) insert(el, ch === '\n' && el.tagName === 'INPUT' ? '' : ch);
          t.dispatchEvent(new KeyboardEvent('keyup', init));
        }
        return true;
      }
      if (k === 'key') {
        const { key, code, keyCode } = args;
        const el = active();
        const t = el || document.body;
        const init = { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true, composed: true, ...modInit };
        let ok = t.dispatchEvent(new KeyboardEvent('keydown', init));
        if (ok && key.length === 1 && !(mods & 7)) ok = t.dispatchEvent(new KeyboardEvent('keypress', { ...init, charCode: key.charCodeAt(0) }));
        if (ok) {
          const ctrl = mods & 6;
          const text = isText(el);
          if (ctrl && key.toLowerCase() === 'a') { if (el && el.select) el.select(); else document.execCommand('selectAll'); }
          else if (ctrl && ['c', 'x', 'v', 'z', 'y'].includes(key.toLowerCase())) document.execCommand({ c: 'copy', x: 'cut', v: 'paste', z: 'undo', y: 'redo' }[key.toLowerCase()]);
          else if (key === 'Enter') {
            if (el && el.tagName === 'INPUT' && el.form) el.form.requestSubmit();
            else if (el && (el.tagName === 'TEXTAREA' || el.isContentEditable)) insert(el, '\n');
            else if (el && (el.tagName === 'A' || el.tagName === 'BUTTON')) el.click();
          }
          else if (key === 'Backspace' && text) document.execCommand('delete');
          else if (key === 'Delete' && text) document.execCommand('forwardDelete');
          else if (key === 'Tab') {
            const all = [...document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]')]
              .filter((e) => !e.disabled && e.offsetParent !== null);
            const i = all.indexOf(el);
            const next = all[(i + ((mods & 8) ? -1 : 1) + all.length) % all.length];
            if (next) next.focus();
          }
          else if (key === ' ' && el && (el.tagName === 'BUTTON' || (el.tagName === 'INPUT' && ['checkbox', 'radio', 'button', 'submit'].includes(el.type)))) el.click();
          else if (key.length === 1 && !ctrl && text) insert(el, key);
          else if (text && el.setSelectionRange && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) {
            const len = el.value.length; let p = el.selectionStart;
            p = key === 'Home' ? 0 : key === 'End' ? len : key === 'ArrowLeft' ? Math.max(0, p - 1) : Math.min(len, p + 1);
            el.setSelectionRange(p, p);
          }
          else if (!text) {
            const h = innerHeight * 0.85;
            const dy = { ArrowDown: 40, ArrowUp: -40, PageDown: h, PageUp: -h, ' ': (mods & 8) ? -h : h, End: 1e9, Home: -1e9 }[key];
            const dx = { ArrowRight: 40, ArrowLeft: -40 }[key];
            if (dy || dx) window.scrollBy({ top: dy || 0, left: dx || 0, behavior: 'instant' });
          }
        }
        t.dispatchEvent(new KeyboardEvent('keyup', init));
        return true;
      }
      throw new Error('unknown synth kind ' + k);
    }
  }
  throw new Error('unknown op ' + op);
}
}

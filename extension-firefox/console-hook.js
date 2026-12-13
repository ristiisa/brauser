// Runs in the page (MAIN world) at document_start: keeps console messages and uncaught errors for read_console_messages.
(() => {
  if (window.__bmcpConsole) return;
  const buf = [];
  Object.defineProperty(window, '__bmcpConsole', { value: buf, enumerable: false });
  const push = (level, args, url, line) => {
    let text;
    try {
      text = Array.from(args).map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.stack || String(a) : JSON.stringify(a) ?? String(a))).join(' ');
    } catch { text = Array.from(args).map(String).join(' '); }
    buf.push({ level, text, url: url || location.href, line, ts: Date.now() });
    if (buf.length > 1000) buf.shift();
  };
  for (const level of ['log', 'info', 'warn', 'error', 'debug', 'trace', 'assert']) {
    const orig = console[level];
    if (typeof orig !== 'function') continue;
    console[level] = function (...args) {
      if (level !== 'assert') push(level, args);
      else if (!args[0]) push('assert', args.slice(1));
      return orig.apply(this, args);
    };
  }
  addEventListener('error', (e) => { if (e.message) push('error', [e.message], e.filename, e.lineno); }, true);
  addEventListener('unhandledrejection', (e) => push('error', ['Unhandled rejection: ', e.reason]));
})();

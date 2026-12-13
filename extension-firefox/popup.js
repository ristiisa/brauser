const st = document.getElementById('st');
const portEl = document.getElementById('port');

async function refresh() {
  const s = await browser.runtime.sendMessage('status');
  st.textContent = s.connected ? 'MCP server ühendatud' : 'MCP server pole käivitatud';
  st.className = s.connected ? 'on' : 'off';
  if (document.activeElement !== portEl) portEl.value = s.port;
}

document.getElementById('save').onclick = async () => {
  const p = Number(portEl.value);
  if (p > 0 && p < 65536) await browser.storage.local.set({ port: p });
  await browser.runtime.sendMessage('reconnect');
  setTimeout(refresh, 500);
};

refresh();
setInterval(refresh, 1000);

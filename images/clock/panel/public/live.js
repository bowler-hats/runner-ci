'use strict';
// The live side: every state the server sends is drawn; a lost stream comes back by itself; a new version of the panel, or
// a new password, reloads the page. On the setup page, waits for the App to be installed.
(() => {
  let build = null, timer = null;
  // Why there is no news, in the screen's own time.
  const told = (t) => (t ? `${t.text}${t.until ? `, reprise à ${new Date(t.until).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}` : ''}` : '');
  const board = typeof render === 'function';
  async function ask() {
    clearTimeout(timer);
    try {
      const r = await fetch('/stage', { cache: 'no-store' });
      if (r.status === 401) return location.reload();
      if (r.ok) { const s = await r.json(); if (s.stage === 'ready' !== board) return location.reload(); if (board) return listen(); const w = document.getElementById('why'); if (w) w.textContent = told(s.trouble); }
    } catch { /* the panel or the network is away: the board says since when */ }
    timer = setTimeout(ask, 5000);
  }
  function listen() {
    const source = new EventSource('/events');
    source.onmessage = (e) => {
      const s = JSON.parse(e.data);
      if (build && s.build !== build) return location.reload();
      build = s.build;
      linked = true;
      if (!s.repos) return without(told(s.trouble)); // the panel is back, with nothing read yet
      render({ ...s, trouble: told(s.trouble) });
    };
    source.onerror = () => { linked = false; if (source.readyState === EventSource.CLOSED) { timer = setTimeout(ask, 5000); } };
  }
  if (board) listen(); else ask();
})();

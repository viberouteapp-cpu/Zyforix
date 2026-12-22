// Shared behaviour for the supporting pages: mobile menu, API helper with retry, live stat fill-ins.
(function () {
  const API = (function () { try { return localStorage.getItem('zyforix_api') || window.ZYFORIX_API; } catch (e) { return window.ZYFORIX_API; } })();

  /** GET an API path with a timeout and a couple of retries (the edge function can take a few seconds to wake). */
  async function api(path, { timeout = 15000, retries = 2 } = {}) {
    let last;
    for (let i = 0; i <= retries; i++) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeout);
      try {
        const r = await fetch(API + path, { signal: ctl.signal, cache: 'no-store' });
        clearTimeout(timer);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return await r.json();
      } catch (e) {
        clearTimeout(timer); last = e;
        if (i < retries) await new Promise((res) => setTimeout(res, 800 * (i + 1)));
      }
    }
    throw last;
  }

  const fmt = (n, dp) => {
    const v = Number(n || 0);
    if (dp !== undefined) return v.toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp });
    if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e4) return (v / 1e3).toFixed(1) + 'K';
    return v.toLocaleString('en-GB', { maximumFractionDigits: v < 10 ? 2 : 0 });
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dur = (s) => {
    s = Math.max(0, Math.floor(s));
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return d ? `${d}d ${h}h ${m}m` : `${h}h ${m}m ${String(s % 60).padStart(2, '0')}s`;
  };

  /** Elements with data-stat="totalPlayers" etc. are filled from /api/stats; they keep "—" if it can't be reached. */
  async function fillStats() {
    const els = document.querySelectorAll('[data-stat]');
    if (!els.length) return null;
    try {
      const s = await api('/api/stats');
      els.forEach((el) => {
        const v = s[el.dataset.stat];
        if (v !== undefined && v !== null) el.textContent = fmt(v, el.dataset.dp !== undefined ? Number(el.dataset.dp) : undefined);
      });
      return s;
    } catch (e) { return null; }
  }

  function menu() {
    const top = document.querySelector('.zp-top'), btn = document.querySelector('.zp-menu');
    if (!top || !btn) return;
    btn.addEventListener('click', () => { const o = top.classList.toggle('open'); btn.setAttribute('aria-expanded', o); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && top.classList.contains('open')) { top.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); btn.focus(); } });
    top.querySelectorAll('.zp-links a').forEach((a) => a.addEventListener('click', () => top.classList.remove('open')));
  }

  /** Content pages: the same account button as the game page. Signed in, it shows Coins and test $FORGE. */
  async function account() {
    const el = document.getElementById('zp-acct');
    if (!el) return;
    let sess = null;
    try { sess = JSON.parse(localStorage.getItem('zyforix_session') || 'null'); } catch (e) {}
    const addr = sess && /^0x[0-9a-f]{40}$/i.test(sess.address || '') ? sess.address : null;
    const guest = () => { el.textContent = '🔗 Connect wallet'; el.classList.add('guest'); el.title = ''; el.hidden = false; };
    if (!sess || !sess.token || !addr) return guest();
    el.textContent = '✓ ' + addr.slice(0, 6) + '…' + addr.slice(-4); el.classList.remove('guest'); el.hidden = false;
    try {
      const ctl = new AbortController(); setTimeout(() => ctl.abort(), 12000);
      const r = await fetch(API + '/api/me', { headers: { Authorization: 'Bearer ' + sess.token }, signal: ctl.signal, cache: 'no-store' });
      if (r.status === 401) return guest();
      if (!r.ok) return;
      const me = await r.json();
      const coins = Math.floor(Number(me.coins) || 0), forge = Number(me.balance) || 0;
      el.textContent = '🪙 ' + (coins >= 1e6 ? (coins / 1e6).toFixed(1) + 'M' : coins.toLocaleString()) + ' · 💎 ' + forge.toFixed(2);
      el.title = 'Wallet ' + addr.slice(0, 6) + '…' + addr.slice(-4) + ' · open your wallet';
    } catch (e) { /* keep the address */ }
  }

  window.ZP = { api, fmt, esc, dur, API };
  document.addEventListener('DOMContentLoaded', () => { menu(); fillStats(); account(); });
})();

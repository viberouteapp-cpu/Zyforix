// Seasonal look: Christmas and New Year, 24 December to 1 January (the player's own date). It only adds decoration:
// light snowfall, a hat on the logo, a festive badge and one dismissible greeting card. Nothing in the game changes.
// ?season=xmas shows it on any day (for checking), ?season=off hides it; the ❄ button turns snow off for good.
(function () {
  let force = null;
  try { force = new URLSearchParams(location.search).get('season'); } catch (_) {}
  const now = new Date(), m = now.getMonth(), d = now.getDate(), y = now.getFullYear();
  const inSeason = (m === 11 && d >= 24) || (m === 0 && d <= 1);
  if (force === 'off' || (!inSeason && force !== 'xmas')) return;
  const christmas = force === 'xmas' || (m === 11 && d <= 26);
  const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (_) { return null; } };
  const reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  const css = `
  .zy-hat{position:absolute;left:-7px;top:-13px;width:30px;height:24px;pointer-events:none;transform:rotate(-18deg);filter:drop-shadow(0 1px 2px rgba(0,0,0,.5))}
  .zp-brand{position:relative}
  .zy-snow{position:fixed;inset:0;pointer-events:none;z-index:900}
  .zy-xcard{position:fixed;left:12px;right:12px;bottom:calc(var(--bottom-nav,0px) + env(safe-area-inset-bottom,0px) + 12px);z-index:1150;max-width:420px;margin:0 auto;
    display:flex;gap:12px;align-items:center;padding:12px 14px;border-radius:14px;color:#fff;
    background:linear-gradient(135deg,#7a0f1c,#b3172b 55%,#145c32);border:1px solid rgba(255,255,255,.25);box-shadow:0 10px 30px rgba(0,0,0,.45);
    font:600 .82rem/1.35 var(--z-ui,system-ui,sans-serif);animation:zyXin .5s ease-out}
  .zy-xcard b{display:block;font-size:.92rem;margin-bottom:2px}
  .zy-xcard .zy-xgo{flex:none;background:#ffd34d;color:#3a1a00;border:0;border-radius:10px;padding:9px 12px;font:800 .75rem var(--z-ui,system-ui,sans-serif);cursor:pointer;text-decoration:none}
  .zy-xcard .zy-xx{flex:none;background:none;border:0;color:#fff;opacity:.8;font-size:1.1rem;cursor:pointer;padding:4px}
  .zy-xtree{font-size:1.8rem;flex:none}
  .zy-snowbtn{position:fixed;right:12px;top:calc(env(safe-area-inset-top,0px) + 74px);z-index:1100;width:34px;height:34px;border-radius:50%;border:1px solid rgba(255,255,255,.25);
    background:rgba(8,9,30,.7);color:#fff;font-size:1rem;cursor:pointer;opacity:.75}
  .zy-snowbtn.off{opacity:.4;text-decoration:line-through}
  .hero-badge.zy-xmas{background:rgba(255,60,80,.12);border-color:rgba(255,90,100,.45);color:#ffd9de}
  .zy-xcard.zy-hide,.zy-snowbtn.zy-hide{display:none}
  @keyframes zyXin{from{transform:translateY(20px);opacity:0}to{transform:none;opacity:1}}
  @media (min-width:900px){.zy-xcard{left:auto;right:20px;bottom:20px;margin:0}}`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  // A plain Santa hat over the logo mark.
  function hat() {
    document.querySelectorAll('.zp-brand').forEach((b) => {
      if (b.querySelector('.zy-hat')) return;
      b.insertAdjacentHTML('afterbegin', '<svg class="zy-hat" viewBox="0 0 30 24" aria-hidden="true"><path d="M3 19 C6 8 14 2 24 4 C21 8 22 12 25 15 Z" fill="#d81e30"/>' +
        '<rect x="1" y="17" width="25" height="6" rx="3" fill="#fff"/><circle cx="25.5" cy="14.5" r="3.5" fill="#fff"/></svg>');
    });
  }

  function badge() {
    const b = document.querySelector('.hero-badge');
    if (!b || b.classList.contains('zy-xmas')) return;
    b.classList.add('zy-xmas');
    const dot = b.querySelector('.live-dot');
    b.textContent = christmas ? '🎄 MERRY CHRISTMAS · 16 GAMES · TESTNET' : '🎆 HAPPY NEW YEAR · 16 GAMES · TESTNET';
    if (dot) b.prepend(dot);
  }

  // One greeting a day, closed with ✕.
  function card() {
    const key = 'zy_xcard_' + y + '_' + m + '_' + d;
    if (store(key) || document.querySelector('.zy-xcard')) return;
    const home = location.pathname === '/' || /index\.html$/.test(location.pathname);
    const el = document.createElement('div');
    el.className = 'zy-xcard'; el.setAttribute('role', 'status');
    el.innerHTML = `<span class="zy-xtree" aria-hidden="true">${christmas ? '🎄' : '🎆'}</span><div style="flex:1"><b>${christmas ? 'Merry Christmas from Zyforix!' : 'Happy New Year from Zyforix!'}</b>` +
      `${christmas ? 'Challenge family and friends to a 1v1 chess or draughts match this Christmas.' : 'Start the year at the top: play today\'s Arena and challenge a friend.'}</div>` +
      `<a class="zy-xgo" href="${home ? '#' : '/?tab=arena'}">Play 1v1</a><button class="zy-xx" aria-label="Close">✕</button>`;
    document.body.appendChild(el);
    const close = () => { store(key, '1'); el.remove(); };
    el.querySelector('.zy-xx').onclick = close;
    el.querySelector('.zy-xgo').onclick = (e) => {
      close();
      if (!home) return;
      e.preventDefault();
      const btn = document.querySelector('.pvp-card button, [data-tab="arena"]');
      if (btn) btn.click(); else location.href = '/?tab=arena';
    };
  }

  // Light snowfall, drawn at low cost: paused when the tab is hidden, while a game is full screen or being played,
  // and never shown to people who ask for less motion.
  function snow() {
    if (reduced) return;
    const btn = document.createElement('button');
    btn.className = 'zy-snowbtn'; btn.title = 'Snow on/off'; btn.setAttribute('aria-label', 'Turn snow on or off'); btn.textContent = '❄';
    document.body.appendChild(btn);
    let on = store('zy_snow') !== 'off';
    const cv = document.createElement('canvas'); cv.className = 'zy-snow'; cv.setAttribute('aria-hidden', 'true');
    document.body.appendChild(cv);
    const ctx = cv.getContext('2d');
    let W = 0, H = 0, flakes = [], raf = 0;
    function size() {
      const r = Math.min(window.devicePixelRatio || 1, 2);
      W = innerWidth; H = innerHeight; cv.width = W * r; cv.height = H * r; cv.style.width = W + 'px'; cv.style.height = H + 'px';
      ctx.setTransform(r, 0, 0, r, 0, 0);
      const n = Math.round(Math.min(70, W * H / 16000));
      flakes = Array.from({ length: n }, () => ({ x: Math.random() * W, y: Math.random() * H, r: 0.8 + Math.random() * 2.2, s: 0.3 + Math.random() * 0.9, w: Math.random() * 6.28 }));
    }
    function busy() {
      return document.hidden || playing();   // no snow over a game being played
    }
    function frame() {
      raf = 0;
      if (!on) { ctx.clearRect(0, 0, W, H); return; }
      if (busy()) { ctx.clearRect(0, 0, W, H); raf = setTimeout(() => { raf = requestAnimationFrame(frame); }, 500); return; }
      ctx.clearRect(0, 0, W, H); ctx.fillStyle = 'rgba(255,255,255,.8)';
      for (const f of flakes) {
        f.y += f.s; f.w += 0.01; f.x += Math.sin(f.w) * 0.3;
        if (f.y > H + 4) { f.y = -4; f.x = Math.random() * W; }
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 6.283); ctx.fill();
      }
      raf = requestAnimationFrame(frame);
    }
    function set(v) { on = v; store('zy_snow', v ? 'on' : 'off'); btn.classList.toggle('off', !v); if (v && !raf) frame(); }
    btn.onclick = () => set(!on);
    addEventListener('resize', size);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && on && !raf) frame(); });
    size(); set(on);
  }

  function playing() {
    if (document.querySelector('.game-shell.is-fullscreen')) return true;
    const g = document.querySelector('.game-shell');
    if (!g) return false;
    const r = g.getBoundingClientRect(), H = innerHeight;
    return r.top < H * 0.6 && r.bottom > H * 0.4;
  }
  // Card and ❄ button step aside while a game is on screen, so they never cover the board or the controls.
  function watch() {
    const t = () => { const p = playing(); document.querySelectorAll('.zy-xcard,.zy-snowbtn').forEach((e) => e.classList.toggle('zy-hide', p)); };
    addEventListener('scroll', t, { passive: true }); addEventListener('resize', t); setInterval(t, 700); t();
  }
  function start() { hat(); badge(); card(); snow(); watch(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

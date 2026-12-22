/* Zyforix app shell: hero scene, game icons, navigation (top + bottom), Telegram Mini App
 * integration, PWA install, sound toggle, and the player profile / missions / achievements UI.
 * Purely presentational: every balance, reward and score is decided by the server.
 */
'use strict';

// ── extra pixel icons (original art) ─────────────────────────────────
FX.define('tetromino', ['aaa.', '.a..', '....', 'bbcc', 'bbcc'], { a: '#9b5cff', b: '#2ef2ff', c: '#ffc94a' });
FX.define('paddle', ['a.......', 'a....b..', 'a...bbb.', 'a....b..', 'a.......', 'a......c', '.......c', '.......c'], { a: '#ffc94a', b: '#ffffff', c: '#2ef2ff' });
FX.define('bricks', ['aaabbbccc', 'aaabbbccc', '.........', 'dddaaabbb', 'dddaaabbb', '.........', '....e....', '..fffff..'], { a: '#ff3fb4', b: '#2ef2ff', c: '#3dffa8', d: '#ffc94a', e: '#ffffff', f: '#9b5cff' });
FX.define('mine', ['...a...', '.a.a.a.', '..bbb..', 'abbcbba', '..bbb..', '.a.a.a.', '...a...'], { a: '#ff4d6d', b: '#3a3f66', c: '#ffffff' });
FX.define('knight', ['..aaa...', '.aaaaa..', 'aabaaaa.', 'aaaa.aa.', '...aaa..', '..aaaa..', '.aaaaaa.', 'cccccccc'], { a: '#e8e2ff', b: '#1b1f55', c: '#3dffa8' });
FX.define('checker', ['..aaaa..', '.abbbba.', 'abbccbba', 'abcbbcba', 'abbccbba', '.abbbba.', '..aaaa..', '........'], { a: '#ff3fb4', b: '#7a1d58', c: '#ffc94a' });
FX.define('card', ['aaaaaa', 'abbbba', 'abccba', 'abccba', 'abbbba', 'aaaaaa'], { a: '#9b5cff', b: '#1b1f55', c: '#2ef2ff' });
FX.define('letter', ['.aaaaaa.', 'aaabbaaa', 'aabaabaa', 'aabaabaa', 'aabbbbaa', 'aabaabaa', 'aabaabaa', '.cccccc.'], { a: '#ffc94a', b: '#1a1200', c: '#a86c00' });
FX.define('die', ['.aaaaaaa.', 'aaaaaaaaa', 'aabaaabaa', 'aaaaaaaaa', 'aaaabaaaa', 'aaaaaaaaa', 'aabaaabaa', 'aaaaaaaaa', '.ccccccc.'], { a: '#eef0ff', b: '#11143a', c: '#9aa0c8' });
FX.define('question', ['.aaaa.', 'a....a', '....a.', '...a..', '...a..', '......', '...a..'], { a: '#2ef2ff' });
FX.define('quads', ['aaa.bbb', 'aaa.bbb', 'aaa.bbb', '.......', 'ccc.ddd', 'ccc.ddd', 'ccc.ddd'], { a: '#3dffa8', b: '#ff4d6d', c: '#ffc94a', d: '#3d7bff' });
FX.define('plus', ['..a..', '..a..', 'aaaaa', '..a..', '..a..', '.....', 'bbbbb'], { a: '#ffc94a', b: '#2ef2ff' });
FX.define('home', ['...a...', '..aaa..', '.aaaaa.', 'aaaaaaa', '.ab.ba.', '.ab.ba.', '.aaaaa.'], { a: '#a9b0e0', b: '#06071a' });
FX.define('trophy', ['aaaaaaa', 'a.aaa.a', '.aaaaa.', '..aaa..', '...a...', '..bbb..', '.bbbbb.'], { a: '#ffc94a', b: '#c98a12' });
FX.define('user', ['..aaa..', '.aaaaa.', '.aaaaa.', '..aaa..', '.......', '.aaaaa.', 'aaaaaaa'], { a: '#a9b0e0' });
FX.define('pad', ['.aaaaa.', 'aaaaaaa', 'ab.a.ca', 'abbacca', 'ab.a.ca', 'aaaaaaa', '.a...a.'], { a: '#a9b0e0', b: '#2ef2ff', c: '#ff3fb4' });

const ICON_FOR = { snake: 'apple', tetris: 'tetromino', shooter: 'ship', mining: 'pick', pong: 'paddle', breakout: 'bricks', minesweeper: 'mine',
                   memory: 'card', reaction: 'bolt', scramble: 'letter', dice: 'die', numguess: 'question', simon: 'quads', mathblitz: 'plus', chess: 'knight', draughts: 'checker' };

function paintIcon(cv, name) {
  const sprite = FX.sprite(ICON_FOR[name] || name, 8);
  if (!sprite) return;
  const ctx = cv.getContext('2d'); ctx.imageSmoothingEnabled = false; ctx.clearRect(0, 0, cv.width, cv.height);
  const k = Math.min(cv.width / sprite.width, cv.height / sprite.height) * 0.86, w = sprite.width * k, h = sprite.height * k;
  ctx.drawImage(sprite, (cv.width - w) / 2, (cv.height - h) / 2, w, h);
}
function paintIcons(root) { (root || document).querySelectorAll('canvas.gc-icon[data-icon]').forEach(c => paintIcon(c, c.dataset.icon)); }
function iconCanvas(name, px) { const c = document.createElement('canvas'); c.width = c.height = px || 64; paintIcon(c, name); return c; }

// ── navigation helpers used by buttons across the page ───────────────
function openGame(tab) {
  const sec = document.getElementById('game-section');
  const btn = [...document.querySelectorAll('.tab-btn')].find(b => (b.getAttribute('onclick') || '').includes(`'${tab}'`));
  if (typeof switchTab === 'function') switchTab(tab, btn);
  if (btn) btn.scrollIntoView({ block: 'nearest', inline: 'center', behavior: FX.reduced ? 'auto' : 'smooth' });
  // Phones and Telegram: bring the game itself to the top (tabs strip just above it) instead of the section heading
  const strip = btn && btn.parentElement;
  if (strip && (innerWidth < 820 || document.body.classList.contains('tg'))) {
    const bar = document.querySelector('.zp-bar'); const off = (bar ? bar.getBoundingClientRect().height : 60) + 6;
    scrollTo({ top: strip.getBoundingClientRect().top + scrollY - off, behavior: FX.reduced ? 'auto' : 'smooth' });
  } else if (sec) sec.scrollIntoView({ behavior: FX.reduced ? 'auto' : 'smooth', block: 'start' });
  setBottom('arena');
}
function playArena(game) {
  openGame('arena');
  // signed in → straight into today's level; guests get a practice run they can try instantly
  setTimeout(() => { if (typeof Arena !== 'undefined') Arena.start(game, Net.token ? 'daily' : 'practice'); }, 450);
}

// ── hero: a living arcade attract-mode scene ──────────────────────────
const Hero = (() => {
  let cv, ctx, W, H, fx, stars, inv = [], shots = [], ship = { x: 0, dir: 1 }, t = 0, stop = null, items = [];
  function size() {
    W = cv.clientWidth; H = cv.clientHeight;
    ctx = FX.hiDPI(cv, W, H, true); stars = FX.starfield(W, H, Math.min(140, W / 8));
    const cols = Math.max(5, Math.min(10, Math.floor(W / 90))), sx = (W - (cols - 1) * 54) / 2;
    inv = []; const top = W < 700 ? 64 : 58, rows = ['squid', 'crab'];
    rows.forEach((k, r) => { for (let c = 0; c < cols; c++) inv.push({ k, x: sx + c * 54, y: top + r * 40, alive: true, r }); });
    ship.x = W / 2; items = Array.from({ length: 8 }, () => spawnItem(true));
  }
  function spawnItem(anywhere) { return { k: ['coin', 'gem', 'star', 'tetromino'][Math.floor(Math.random() * 4)], x: Math.random() * W, y: anywhere ? Math.random() * H : -20, v: 0.3 + Math.random() * 0.6, rot: Math.random() * 6 }; }
  function frame(dt) {
    t++;
    fx.begin(ctx);
    FX.backdrop(ctx, W, H, { top: '#0b0a2a', bottom: '#06071a', grid: false });
    stars.draw(ctx, 0.6);
    // perspective floor grid
    ctx.strokeStyle = 'rgba(155,92,255,.22)'; ctx.lineWidth = 1; ctx.beginPath();
    const hz = H * 0.72;
    for (let i = -12; i <= 12; i++) { ctx.moveTo(W / 2 + i * 20, hz); ctx.lineTo(W / 2 + i * 140, H); }
    for (let j = 0; j < 9; j++) { const y = hz + Math.pow(j / 8, 2) * (H - hz) + ((t * 0.6) % 12) * (j / 8); ctx.moveTo(0, y); ctx.lineTo(W, y); }
    ctx.stroke();
    // drifting collectibles
    items.forEach((it, i) => { it.y += it.v; if (it.y > H + 20) items[i] = spawnItem(false); FX.draw(ctx, it.k, it.x, it.y, 3, { alpha: 0.5 }); });
    // invaders march
    const sway = Math.sin(t / 90) * 40, f = (t >> 4) & 1;
    const ia = W < 700 ? 0.45 : 0.75;
    inv.forEach(e => { if (!e.alive) return; FX.draw(ctx, e.k, e.x + sway, e.y + Math.sin(t / 30 + e.r) * 3, e.k === 'saucer' ? 2 : 3, { frame: f, glow: ['#3dffa8', '#2ef2ff', '#ff3fb4'][e.r], blur: 10, alpha: ia }); });
    // ship patrols and fires
    ship.x += ship.dir * 1.6; if (ship.x < W * 0.15 || ship.x > W * 0.85) ship.dir *= -1;
    const sy = H - 70;
    if (t % 26 === 0) shots.push({ x: ship.x, y: sy - 20 });
    FX.glow(ctx, '#2ef2ff', 8); ctx.fillStyle = '#2ef2ff';
    shots = shots.filter(s => {
      s.y -= 6; ctx.fillRect(s.x - 2, s.y, 4, 12);
      const hit = inv.find(e => e.alive && Math.abs(e.x + sway - s.x) < 18 && Math.abs(e.y - s.y) < 16);
      if (hit) { hit.alive = false; fx.burst(hit.x + sway, hit.y, ['#ffc94a', '#ff3fb4', '#fff'], 18, 2.8); setTimeout(() => { hit.alive = true; }, 4000); return false; }
      return s.y > 0;
    });
    FX.noGlow(ctx);
    FX.draw(ctx, 'ship', ship.x, sy, 3, { glow: '#2ef2ff', blur: 14 });
    ctx.fillStyle = (t & 2) ? '#ffc94a' : '#ff7a3d'; ctx.fillRect(ship.x - 3, sy + 20, 6, 4 + (t & 3));
    fx.end(ctx, W, H);
  }
  function init() {
    cv = document.getElementById('hero-canvas'); if (!cv) return;
    fx = FX.world(); size();
    addEventListener('resize', () => { clearTimeout(init._r); init._r = setTimeout(size, 150); });
    if (FX.reduced) { frame(16); return; }
    // only animate while the hero is on screen
    new IntersectionObserver(([e]) => { if (e.isIntersecting) { if (!stop) stop = FX.loop(frame); } else if (stop) { stop(); stop = null; } }).observe(cv);
  }
  return { init };
})();

// ── bottom navigation (phones + Telegram) and nav extras ─────────────
function setBottom(key) { document.querySelectorAll('.bottom-nav button').forEach(b => b.classList.toggle('on', b.dataset.k === key)); }
function buildChrome() {
  const bn = document.createElement('div'); bn.className = 'bottom-nav'; bn.setAttribute('role', 'navigation'); bn.setAttribute('aria-label', 'Main');
  [['home', 'home', 'Home', () => scrollTo({ top: 0, behavior: FX.reduced ? 'auto' : 'smooth' })],
   ['games', 'pad', 'Games', () => document.getElementById('games').scrollIntoView({ behavior: FX.reduced ? 'auto' : 'smooth' })],
   ['arena', 'trophy', 'Arena', () => openGame('arena')],
   ['daily', 'star', 'Daily', () => DailyArcade.open()],
   ['profile', 'user', 'Profile', () => Progress.open()]].forEach(([k, ic, label, fn]) => {
    const b = document.createElement('button'); b.type = 'button'; b.dataset.k = k; b.setAttribute('aria-label', label);
    b.appendChild(iconCanvas(ic, 44)); b.appendChild(Object.assign(document.createElement('span'), { textContent: label }));
    b.onclick = () => { setBottom(k); FX.haptic('light'); fn(); }; bn.appendChild(b);
  });
  document.body.appendChild(bn); setBottom('home');

  // top bar: sound toggle + profile avatar
  const right = document.querySelector('.nav-right');
  if (right) {
    const mute = document.createElement('button'); mute.className = 'nav-icon-btn'; mute.type = 'button';
    const paint = () => { mute.textContent = FX.muted ? '🔇' : '🔊'; mute.setAttribute('aria-label', FX.muted ? 'Turn sound on' : 'Turn sound off'); };
    mute.onclick = () => { FX.setMuted(!FX.muted); paint(); if (!FX.muted) FX.sfx('coin'); }; paint();
    const av = document.createElement('button'); av.className = 'nav-avatar'; av.type = 'button'; av.id = 'nav-avatar'; av.setAttribute('aria-label', 'Open profile');
    av.appendChild(iconCanvas((typeof S !== 'undefined' && S.avatar) || 'ship', 56)); av.onclick = () => Progress.open();
    right.insertBefore(mute, right.firstChild); right.insertBefore(av, right.querySelector('.connect-btn'));
  }
  // highlight bottom tab while scrolling
  const map = [['home', 'home'], ['games', 'games'], ['game-section', 'arena']];
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { const m = map.find(x => x[0] === e.target.id); if (m) setBottom(m[1]); } }), { threshold: 0.4 });
  map.forEach(([id]) => { const el = document.getElementById(id); if (el) io.observe(el); });
}

// ── Telegram Mini App ─────────────────────────────────────────────────
const TG = (() => {
  const tg = window.Telegram && window.Telegram.WebApp;
  const inside = !!(tg && tg.initData);
  function init() {
    if (!inside) return;
    document.body.classList.add('tg');
    try {
      tg.ready(); tg.expand();
      if (tg.setHeaderColor) tg.setHeaderColor('#06071a');
      if (tg.setBackgroundColor) tg.setBackgroundColor('#06071a');
      if (tg.disableVerticalSwipes) tg.disableVerticalSwipes();   // games use swipes; don't close the app by accident
      if (tg.enableClosingConfirmation) tg.enableClosingConfirmation();
    } catch (e) {}
    const setVh = () => document.documentElement.style.setProperty('--tg-vh', (tg.viewportStableHeight || innerHeight) + 'px');
    setVh(); tg.onEvent && tg.onEvent('viewportChanged', setVh);
    const banner = document.getElementById('tg-banner'); if (banner) banner.remove();
    // Back button: close overlays first, then return to the top of the app
    tg.BackButton.onClick(() => {
      if (Progress.isOpen()) return Progress.close();
      if (DailyArcade.isOpen()) return DailyArcade.close();
      const ao = document.getElementById('arena-overlay'); if (ao && ao.style.display !== 'none' && ao.offsetParent && typeof Arena !== 'undefined') return Arena.close();
      scrollTo({ top: 0, behavior: 'smooth' }); setBottom('home');
    });
    const update = () => { const deep = scrollY > 300 || Progress.isOpen() || DailyArcade.isOpen(); deep ? tg.BackButton.show() : tg.BackButton.hide(); };
    addEventListener('scroll', update, { passive: true }); document.addEventListener('zy-drawer', update); update();
  }
  return { init, inside };
})();

// ── PWA: service worker + install prompt ─────────────────────────────
const Install = (() => {
  let deferred = null;
  function bar() {
    let b = document.getElementById('install-bar');
    if (b) return b;
    b = document.createElement('div'); b.id = 'install-bar'; b.className = 'install-bar'; b.setAttribute('role', 'dialog'); b.setAttribute('aria-label', 'Install Zyforix');
    b.appendChild(iconCanvas('ship', 40));
    b.insertAdjacentHTML('beforeend', '<div style="flex:1"><b style="display:block">Install Zyforix</b><small style="color:var(--z-text2)">Play full-screen from your home screen.</small></div>');
    const yes = Object.assign(document.createElement('button'), { className: 'btn-primary', textContent: 'Install', type: 'button' }); yes.style.padding = '0 14px';
    const no = Object.assign(document.createElement('button'), { className: 'nav-icon-btn', textContent: '✕', type: 'button' }); no.setAttribute('aria-label', 'Not now');
    yes.onclick = async () => { b.classList.remove('show'); if (deferred) { deferred.prompt(); await deferred.userChoice.catch(() => {}); deferred = null; } };
    no.onclick = () => { b.classList.remove('show'); try { localStorage.setItem('zy_install_dismissed', Date.now()); } catch (e) {} };
    b.append(yes, no); document.body.appendChild(b); return b;
  }
  function init() {
    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      navigator.serviceWorker.register('/sw.js').then(reg => {
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing; if (!nw) return;
          nw.addEventListener('statechange', () => { if (nw.state === 'installed' && navigator.serviceWorker.controller && typeof toast === 'function') toast('✨ Zyforix was updated. Reload to get the latest version.', 'info'); });
        });
      }).catch(() => {});
    }
    if (TG.inside) return;
    addEventListener('beforeinstallprompt', e => {
      e.preventDefault(); deferred = e;
      let dismissed = 0; try { dismissed = +localStorage.getItem('zy_install_dismissed') || 0; } catch (er) {}
      if (Date.now() - dismissed < 7 * 864e5) return;
      setTimeout(() => bar().classList.add('show'), 25000);   // offer once they've had a look around
    });
  }
  return { init };
})();

// ── Player profile, missions, achievements, streak ───────────────────
const Progress = (() => {
  let data = null, el = null, loading = false, lastFetch = 0;
  const STATIC = [['First Game', 'Play your first game', 'star'], ['Arcade Explorer', 'Play 8 different games', 'gem'], ['Snake Master', 'Score 600+ in a verified Snake run', 'apple'],
    ['Starfighter Ace', 'Score 1,500+ in a verified Shooter run', 'ship'], ['Daily Challenger', 'Play the daily challenge on 7 days', 'star'], ['Podium Hunter', 'Finish a day in the top 10', 'coin'],
    ['League Climber', 'Get promoted out of Bronze', 'gem'], ['Duel Victor', 'Win a duel', 'ship']];
  const esc2 = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtT = s => { s = Math.max(0, s | 0); const d = s / 86400 | 0, h = (s % 86400) / 3600 | 0, m = (s % 3600) / 60 | 0; return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`; };

  function achCard(a) {
    const d = document.createElement('div'); d.className = 'ach' + (a.unlocked ? ' on' : '');
    d.appendChild(iconCanvas(a.icon, 48));
    const pct = a.goal ? Math.round(a.progress / a.goal * 100) : 0;
    d.insertAdjacentHTML('beforeend', `<div style="min-width:0"><b>${esc2(a.title)}</b><small>${esc2(a.desc)}</small>
      ${a.unlocked ? `<small style="color:var(--z-gold)">✓ Unlocked${a.coins ? ` · +${a.coins} Coins` : ''}</small>` : `<div class="ach-bar"><i style="width:${pct}%"></i></div>`}</div>`);
    return d;
  }
  function renderPreview() {
    const box = document.getElementById('rewards-preview'); if (!box) return;
    box.innerHTML = '';
    const list = data ? data.achievements.slice(0, 8) : STATIC.map(([title, desc, icon]) => ({ title, desc, icon, unlocked: false, progress: 0, goal: 1 }));
    list.forEach(a => box.appendChild(achCard(a)));
  }
  function mission(m) {
    const pct = Math.round(m.progress / m.goal * 100), d = document.createElement('div');
    d.className = 'mission' + (m.claimed ? ' claimed' : '');
    d.innerHTML = `<div class="m-body"><b>${esc2(m.title)}</b><small>${esc2(m.desc)} · ${m.progress.toLocaleString()}/${m.goal.toLocaleString()}</small><div class="m-bar"><i style="width:${pct}%"></i></div></div>`;
    const b = document.createElement('button'); b.type = 'button'; b.className = 'm-btn' + (m.done && !m.claimed ? ' ready' : '');
    b.textContent = m.claimed ? '✓ Done' : m.done ? `Claim 🪙${m.coins}` : `🪙${m.coins}`;
    b.disabled = m.claimed || !m.done;
    b.onclick = () => claim(m.id, b);
    d.appendChild(b); return d;
  }
  function render(section) {
    if (!el) return;
    const p = el.querySelector('.drawer-body');
    if (!Net.token) {
      p.innerHTML = `<div class="pf-head"><div class="pf-av"></div><div><div class="pf-name">Guest</div><div class="pf-title">Sign in to save progress</div></div></div>
        <p style="color:var(--z-text2);margin:10px 0 16px">Missions, streaks, achievements and your Arena record are saved to your account. Connect a wallet or open Zyforix in Telegram.</p>`;
      p.querySelector('.pf-av').appendChild(iconCanvas('ship', 64));
      const b = Object.assign(document.createElement('button'), { className: 'btn-primary btn-xl', textContent: '🔗 Sign in', type: 'button' });
      b.onclick = () => { close(); if (typeof switchToWalletTab === 'function') switchToWalletTab(); }; p.appendChild(b);
      const h = Object.assign(document.createElement('div'), { className: 'pf-h', textContent: 'ACHIEVEMENTS' }); p.appendChild(h);
      const g = document.createElement('div'); g.className = 'ach-grid'; STATIC.forEach(([title, desc, icon]) => g.appendChild(achCard({ title, desc, icon, progress: 0, goal: 1 }))); p.appendChild(g);
      return;
    }
    if (!data) { p.innerHTML = '<p style="color:var(--z-text2)">Loading your profile…</p>'; return; }
    const pr = data.profile, st = data.stats, sk = data.streak, xpPct = Math.min(100, Math.round(pr.xp / pr.xp_next * 100));
    p.innerHTML = `
      <div class="pf-head"><div class="pf-av"></div><div style="min-width:0"><div class="pf-name">${esc2(pr.username || 'Player')} ${Premium.badge(pr.membership && pr.membership.tier, pr.staff)}</div>
        <div class="pf-title">${pr.title ? '« ' + esc2(pr.title) + ' »' : '<span style="color:var(--z-text3)">No title yet</span>'}</div>
        <div style="font-size:.8rem;color:var(--z-text2)">Level ${pr.level} · <span class="tier t${pr.league_tier}">${esc2(pr.league_name)}</span></div></div></div>
      <div class="pf-xp" role="progressbar" aria-valuenow="${pr.xp}" aria-valuemax="${pr.xp_next}"><i style="width:${xpPct}%"></i></div>
      <small style="color:var(--z-text3)">${pr.xp} / ${pr.xp_next} XP to level ${pr.level + 1}</small>
      <div class="pf-stats">
        <div class="pf-stat"><b>${(+pr.coins).toLocaleString()}</b><small>Coins</small></div>
        <div class="pf-stat"><b>${(+pr.forge).toFixed(2)}</b><small>Test $FORGE</small></div>
        <div class="pf-stat"><b>${st.plays}</b><small>Games played</small></div>
        <div class="pf-stat"><b>${st.best.snake || '—'}</b><small>Best Snake</small></div>
        <div class="pf-stat"><b>${st.best.tetris || '—'}</b><small>Best Tetris</small></div>
        <div class="pf-stat"><b>${st.best.shooter || '—'}</b><small>Best Shooter</small></div>
      </div>
      <div class="streak"><span class="fire">🔥</span><div><b>${sk.current}-DAY STREAK</b>
        <small>${sk.played_today ? 'You played today. Come back tomorrow to keep it going.' : sk.current ? 'Play any game today to extend it.' : 'Play today to start a streak.'} Best: ${sk.best}. One missed day per week of streak is forgiven.</small></div></div>
      <button type="button" class="btn-primary btn-xl pf-da" style="width:100%;margin-top:14px">▶ Open the Daily Arcade</button>
      <div class="pf-h" id="pf-missions">DAILY QUESTS <small>resets in ${fmtT(data.missions.daily_resets_in)}</small></div><div class="m-daily"></div>
      <div class="pf-h">WEEKLY QUESTS <small>resets in ${fmtT(data.missions.weekly_resets_in)}</small></div><div class="m-weekly"></div>
      <div class="pf-h">ACHIEVEMENTS <small>${data.achievements.filter(a => a.unlocked).length}/${data.achievements.length}</small></div><div class="ach-grid m-ach"></div>
      <div class="pf-h">AVATAR</div><div class="av-pick"></div>
      <div class="pf-theme"></div>
      <div class="pf-h">TITLE</div><select class="pf-select" aria-label="Choose a title"></select>
      <div class="pf-h">EARLY PLAYER PROGRAMME <small>proposed</small></div><div class="pf-early"><small class="da-note">Loading…</small></div>
      <div class="pf-h">MY STATS HISTORY</div><div class="pf-stats-box"><button type="button" class="btn-ghost pf-stats-btn">📈 Show my stats</button></div>
      <div class="pf-h">RECENT ARENA RUNS</div><div class="m-recent"></div>`;
    p.querySelector('.pf-av').appendChild(iconCanvas(pr.avatar, 64));
    p.querySelector('.pf-av').classList.toggle('vip', !!(pr.membership && pr.membership.tier === 'vip'));
    p.querySelector('.pf-da').onclick = () => { close(); DailyArcade.open(); };
    data.missions.daily.forEach(m => p.querySelector('.m-daily').appendChild(mission(m)));
    data.missions.weekly.forEach(m => p.querySelector('.m-weekly').appendChild(mission(m)));
    data.achievements.forEach(a => p.querySelector('.m-ach').appendChild(achCard(a)));
    const av = p.querySelector('.av-pick');
    pr.avatars.forEach(k => { const b = document.createElement('button'); b.type = 'button'; b.className = k === pr.avatar ? 'on' : ''; b.setAttribute('aria-label', 'Avatar ' + k); b.appendChild(iconCanvas(k, 48)); b.onclick = () => save({ avatar: k }); av.appendChild(b); });
    (pr.premium_avatars || []).forEach(a => { const b = document.createElement('button'); b.type = 'button'; b.className = (a.id === pr.avatar ? 'on ' : '') + (a.unlocked ? 'prem' : 'locked');
      b.setAttribute('aria-label', `Avatar ${a.id}${a.unlocked ? '' : ' (' + (a.tier === 'vip' ? 'VIP' : 'Arcade Plus') + ')'}`); b.appendChild(iconCanvas(a.id, 48));
      if (!a.unlocked) b.insertAdjacentHTML('beforeend', `<i>${a.tier === 'vip' ? '👑' : '✦'}</i>`);
      b.onclick = () => a.unlocked ? save({ avatar: a.id }) : (close(), openGame('premium')); av.appendChild(b); });
    const th = p.querySelector('.pf-theme');
    (pr.themes || []).forEach(x => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn-ghost';
      b.textContent = x.unlocked ? (pr.theme === x.id ? '✓ Synthwave Sunset theme (on)' : 'Synthwave Sunset theme') : '🔒 Synthwave Sunset theme · VIP';
      b.onclick = () => x.unlocked ? save({ theme: pr.theme === x.id ? null : x.id }) : (close(), openGame('premium')); th.appendChild(b); });
    p.querySelector('.pf-stats-btn').onclick = () => Premium.stats(p.querySelector('.pf-stats-box'), 7);
    Net.get('/api/migration/me').then(m => {
      const e = p.querySelector('.pf-early'); if (!e) return;
      e.innerHTML = `<div class="streak" style="background:rgba(124,92,255,.12);border-color:rgba(124,92,255,.4)"><span class="fire">💎</span><div><b>${(+m.eligible).toLocaleString('en-US', { maximumFractionDigits: 2 })} ELIGIBLE TEST $FORGE</b>
        <small>Earned through verified play under the proposed rules (${(+m.excluded).toLocaleString('en-US', { maximumFractionDigits: 2 })} excluded). ${m.ratio ? 'Terms approved.' : 'Not a guaranteed entitlement; terms not yet approved.'}${m.wallet_needed ? ' Link a wallet to be eligible.' : ''}</small>
        <small><a href="/early-players.html" target="_blank" rel="noopener">How the programme works →</a></small></div></div>`;
    }).catch(() => { const e = p.querySelector('.pf-early'); if (e) e.innerHTML = ''; });
    const sel = p.querySelector('.pf-select');
    sel.innerHTML = '<option value="">No title</option>' + data.achievements.filter(a => a.unlocked).map(a => `<option ${a.title === pr.title ? 'selected' : ''}>${esc2(a.title)}</option>`).join('');
    sel.onchange = () => save({ title: sel.value || null });
    const rec = p.querySelector('.m-recent');
    rec.innerHTML = data.recent.length ? data.recent.map(r => `<div class="mission"><div class="m-body"><b>${esc2(r.game)} · ${r.score.toLocaleString()}</b><small>${esc2(r.mode)} · ${esc2(r.day)}</small></div></div>`).join('')
      : '<small style="color:var(--z-text3)">No verified runs yet. Today\'s challenge is waiting.</small>';
    if (section === 'missions') setTimeout(() => { const m = p.querySelector('#pf-missions'); if (m) m.scrollIntoView({ block: 'start' }); }, 60);
  }
  function celebrate(ids) {
    if (!data || !ids || !ids.length) return;
    ids.forEach((id, i) => {
      const a = data.achievements.find(x => x.id === id); if (!a) return;
      setTimeout(() => reward('ACHIEVEMENT UNLOCKED', `${a.title}${a.coins ? ` · +${a.coins} Coins` : ''} · +${a.xp} XP`, a.icon), i * 2600);
    });
  }
  function reward(head, text, icon) {
    const d = document.createElement('div'); d.className = 'reward-pop'; d.setAttribute('role', 'status');
    d.appendChild(iconCanvas(icon || 'star', 48)); d.insertAdjacentHTML('beforeend', `<div><b>${esc2(head)}</b><span>${esc2(text)}</span></div>`);
    document.body.appendChild(d); FX.confetti(); FX.sfx('win'); FX.haptic('success');
    setTimeout(() => { d.style.transition = 'opacity .4s'; d.style.opacity = '0'; setTimeout(() => d.remove(), 450); }, 2400);
  }
  async function load(force) {
    if (!Net.token || loading) return;
    if (!force && Date.now() - lastFetch < 15000) return;
    loading = true;
    try {
      const prevLevel = data && data.profile.level;
      data = await Net.get('/api/progress'); lastFetch = Date.now();
      celebrate(data.unlocked_now);
      if (prevLevel && data.profile.level > prevLevel) reward('LEVEL UP!', `You reached level ${data.profile.level}`, 'star');
      const ready = data.missions.daily.concat(data.missions.weekly).filter(m => m.done && !m.claimed).length;
      document.querySelectorAll('.bottom-nav button[data-k="daily"]').forEach(b => b.classList.toggle('dot', ready > 0));
      renderPreview(); if (isOpen()) render();
      const nav = document.getElementById('nav-avatar'); if (nav) { nav.innerHTML = ''; nav.appendChild(iconCanvas(data.profile.avatar, 56)); }
    } catch (e) { console.warn('progress', e); }
    loading = false;
  }
  async function claim(id, btn) {
    btn.disabled = true;
    try {
      const r = await Net.post('/api/quests/claim', { id });
      FX.burstAt(btn, null, ['#ffc94a', '#3dffa8', '#fff'], 24, 3.5); FX.sfx('coin'); FX.haptic('success');
      if (typeof toast === 'function') toast(`🎯 Mission complete: +${r.reward.coins} Coins, +${r.reward.xp} XP`, 'success');
      if (typeof S !== 'undefined') { S.coins = Number(r.coins) + (Net.pendingCoins || 0); S.level = r.level; S.xp = r.xp; if (typeof updateUI === 'function') updateUI(); }
      await load(true);
    } catch (e) { btn.disabled = false; if (typeof toast === 'function') toast('❌ ' + e.message, 'err'); }
  }
  async function save(body) {
    try { await Net.post('/api/profile', body); if (typeof S !== 'undefined') Object.assign(S, body); if (typeof applyTheme === 'function') applyTheme(); await load(true); FX.sfx('tick'); }
    catch (e) { if (typeof toast === 'function') toast('❌ ' + e.message, 'err'); }
  }
  function ensure() {
    if (el) return el;
    el = document.createElement('div'); el.className = 'drawer'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Player profile');
    el.innerHTML = '<div class="drawer-bg"></div><div class="drawer-panel"><button type="button" class="nav-icon-btn drawer-close" aria-label="Close">✕</button><div class="drawer-body"></div></div>';
    el.querySelector('.drawer-bg').onclick = close; el.querySelector('.drawer-close').onclick = close;
    addEventListener('keydown', e => { if (e.key === 'Escape' && isOpen()) close(); });
    document.body.appendChild(el); return el;
  }
  function open(section) { ensure(); el.classList.add('open'); render(section); load(true); document.dispatchEvent(new Event('zy-drawer')); setTimeout(() => { const c = el.querySelector('.drawer-close'); if (c) c.focus(); }, 50); }
  function close() { if (!el) return; el.classList.remove('open'); document.dispatchEvent(new Event('zy-drawer')); }
  function isOpen() { return !!(el && el.classList.contains('open')); }
  return { open, close, isOpen, load, renderPreview, reward };
})();
function progressOnState() { Progress.load(); }

// ── live hub numbers (reset countdown, league, verified runs) ─────────
async function loadDailyTeaser() {
  try {
    const g = (await fetch(API_URL + '/api/community').then(r => r.json())).find(x => x.status === 'active');
    if (!g) return;
    const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    set('da-home-goal', g.title); set('da-home-pct', g.pct + '%');
    set('da-home-goal-sub', `${g.progress.toLocaleString()} / ${g.target.toLocaleString()} ${g.metric_label.toLowerCase()} · ${g.participants} players`);
    const b = document.getElementById('da-home-bar'); if (b) b.style.width = g.pct + '%';
  } catch (e) {}
}
async function loadHub() {
  try {
    const d = await fetch(API_URL + '/api/daily-challenge').then(r => r.json());
    let left = d.ends_in;
    const tick = () => { const h = left / 3600 | 0, m = (left % 3600) / 60 | 0, txt = `${h}h ${m}m`; ['stat-reset', 'hub-reset'].forEach(id => { const e = document.getElementById(id); if (e) e.textContent = txt; }); left = Math.max(0, left - 30); };
    tick(); setInterval(tick, 30000);
  } catch (e) {}
  try {
    const s = await fetch(API_URL + '/api/stats').then(r => r.json());
    const e = document.getElementById('stat-runs'); if (e) e.textContent = (s.verifiedRuns || 0).toLocaleString();
  } catch (e) {}
}
function hubLeague() { const e = document.getElementById('hub-league'); if (e && typeof S !== 'undefined' && Net.token) e.textContent = S.leagueName || 'Bronze'; }

// refresh progression after verified Arena runs and arcade game ends
(function hookProgress() {
  const orig = Net.post;
  Net.post = async function (path, body) {
    const r = await orig(path, body);
    if (path === '/api/run/finish' || path === '/api/score') setTimeout(() => Progress.load(true), 600);
    return r;
  };
})();

/** Open a game tab (arena, premium, wallet, …) or the Daily Arcade, from a link or ?tab=. */
function openTab(name, delay) {
  setTimeout(() => {
    if (name === 'daily') { DailyArcade.open(); return; }
    const btn = document.getElementById('tab-' + name) && document.querySelector(`.tab-btn[onclick*="switchTab('${name}'"]`);
    if (btn) { btn.click(); document.getElementById('game-section')?.scrollIntoView({ behavior: FX.reduced ? 'auto' : 'smooth' }); }
  }, delay || 0);
}

document.addEventListener('DOMContentLoaded', () => {
  paintIcons(); buildChrome(); Hero.init(); TG.init(); Install.init(); Progress.renderPreview(); loadHub(); loadDailyTeaser(); Premium.campaigns();
  const m = /[?&]tab=([a-z]+)\b/.exec(location.search);
  if (location.hash === '#daily-arcade') openTab('daily', 400);
  else if (m) openTab(m[1], 300);
  // Header links like /?tab=arena work in place here instead of reloading the page.
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href^="/?tab="]');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
    const t = new URL(a.href, location.href).searchParams.get('tab');
    if (!t) return;
    e.preventDefault();
    history.replaceState(null, '', '/?tab=' + t);
    openTab(t, 0);
  });
  if (Net.ready) Net.ready.then(() => { hubLeague(); Progress.load(true); if (Net.token) DailyArcade.load(); });
  setInterval(hubLeague, 5000);
});

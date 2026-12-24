/* Zyforix FX — shared visual engine for every game (render-only: never touches scoring).
 *   FX.hiDPI(canvas, w, h)      crisp canvas on high-density screens; returns ctx in CSS pixels
 *   FX.sprite(name, scale, pal)  original pixel-art sprites (cached offscreen canvases)
 *   FX.world()                   particles + floating text + screen shake for one canvas
 *   FX.starfield(w, h)           parallax stars
 *   FX.sfx(name) / FX.haptic()   tiny WebAudio sounds (muteable) and Telegram/phone haptics
 * Respects prefers-reduced-motion: fewer particles, no shake, no flashing.
 */
(function () {
  'use strict';
  const mq = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  const FX = { reduced: !!(mq && mq.matches) };
  if (mq && mq.addEventListener) mq.addEventListener('change', e => { FX.reduced = e.matches; });

  FX.C = { bg: '#070a1a', bg2: '#0d1230', grid: 'rgba(91,108,255,.14)', cyan: '#2ef2ff', blue: '#3d7bff',
           purple: '#9b5cff', magenta: '#ff3fb4', gold: '#ffc94a', green: '#3dffa8', red: '#ff4d6d', white: '#eef2ff' };

  // ── canvas helpers ────────────────────────────────────────────────
  FX.hiDPI = function (cv, w, h, keepCss, scale) {
    // scale > 1 draws a fixed-size game (e.g. 480×300) at a bigger on-screen size without blurring
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5) * (scale > 0 ? Math.min(scale, 3) : 1);
    if (!keepCss) { cv.style.width = w + 'px'; cv.style.height = h + 'px'; }
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    cv._cssW = w; cv._cssH = h;
    return ctx;
  };
  FX.rr = function (ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  };
  FX.glow = function (ctx, color, blur) { ctx.shadowColor = color; ctx.shadowBlur = FX.reduced ? 0 : blur; };
  FX.noGlow = function (ctx) { ctx.shadowBlur = 0; };
  /** Arcade backdrop: vertical gradient + perspective-free neon grid + vignette. */
  FX.backdrop = function (ctx, w, h, opt) {
    opt = opt || {};
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, opt.top || '#0a0d24'); g.addColorStop(1, opt.bottom || '#05060f');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    if (opt.grid !== false) {
      const s = opt.cell || 20, off = opt.scroll ? (opt.scroll % s) : 0;
      ctx.strokeStyle = opt.gridColor || FX.C.grid; ctx.lineWidth = 1; ctx.beginPath();
      for (let x = 0.5; x < w; x += s) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
      for (let y = 0.5 + off; y < h; y += s) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
      ctx.stroke();
    }
  };
  FX.vignette = function (ctx, w, h) {
    const v = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.75);
    v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,.45)');
    ctx.fillStyle = v; ctx.fillRect(0, 0, w, h);
  };
  FX.text = function (ctx, str, x, y, o) {
    o = o || {};
    ctx.font = o.font || '700 14px "Press Start 2P", Orbitron, monospace';
    ctx.textAlign = o.align || 'center'; ctx.textBaseline = o.base || 'middle';
    if (o.shadow !== false) { ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillText(str, x + 2, y + 2); }
    if (o.glow) FX.glow(ctx, o.glow, 12);
    ctx.fillStyle = o.color || FX.C.white; ctx.fillText(str, x, y); FX.noGlow(ctx);
  };
  /** Full-canvas overlay card for pause / game over. */
  FX.panel = function (ctx, w, h, title, lines, color) {
    ctx.fillStyle = 'rgba(5,6,18,.78)'; ctx.fillRect(0, 0, w, h);
    const pw = Math.min(w - 32, 300), ph = 56 + (lines ? lines.length : 0) * 22, px = (w - pw) / 2, py = (h - ph) / 2;
    FX.rr(ctx, px, py, pw, ph, 12); ctx.fillStyle = 'rgba(16,20,48,.95)'; ctx.fill();
    ctx.strokeStyle = color || FX.C.purple; ctx.lineWidth = 2; FX.glow(ctx, color || FX.C.purple, 16); ctx.stroke(); FX.noGlow(ctx);
    FX.text(ctx, title, w / 2, py + 26, { color: color || FX.C.gold, font: '700 15px "Press Start 2P", Orbitron, monospace', glow: color || FX.C.gold });
    (lines || []).forEach((l, i) => FX.text(ctx, l, w / 2, py + 56 + i * 22, { font: '600 13px Rajdhani, sans-serif', color: '#c7cdf5', shadow: false }));
  };

  // ── original pixel sprites ────────────────────────────────────────
  // Each sprite: rows of characters; '.' = transparent, other chars index the palette.
  const SPR = {
    ship: ['......a......', '.....aba.....', '.....aba.....', '....aabaa....', '...aacccaa...', '..aaacccaaa..',
           '.aaaaacaaaaa.', 'aadaaaaaaadaa', 'aad.aaaaa.daa', 'ad...eee...da', '.....efe.....', '......f......'],
    squid: [['...aa...', '..aaaa..', '.aaaaaa.', 'aa.aa.aa', 'aaaaaaaa', '..a..a..', '.a.aa.a.', 'a.a..a.a'],
            ['...aa...', '..aaaa..', '.aaaaaa.', 'aa.aa.aa', 'aaaaaaaa', '.a.aa.a.', 'a......a', '.a....a.']],
    crab: [['..a.....a..', '...a...a...', '..aaaaaaa..', '.aa.aaa.aa.', 'aaaaaaaaaaa', 'a.aaaaaaa.a', 'a.a.....a.a', '...aa.aa...'],
           ['..a.....a..', 'a..a...a..a', 'a.aaaaaaa.a', 'aaa.aaa.aaa', 'aaaaaaaaaaa', '.aaaaaaaaa.', '..a.....a..', '.a.......a.']],
    saucer: [['.....aaaaaa.....', '...aaaaaaaaaa...', '..aaaaaaaaaaaa..', '.aa.aa.aa.aa.aa.', 'aaaaaaaaaaaaaaaa', '..aaa..aa..aaa..', '...a........a...'],
             ['.....aaaaaa.....', '...aaaaaaaaaa...', '..aaaaaaaaaaaa..', '.a.aa.aa.aa.aa.a', 'aaaaaaaaaaaaaaaa', '..aaa..aa..aaa..', '..a..........a..']],
    tank: ['..aaaaaaaa..', '.aabbbbbbaa.', 'aabbccccbbaa', 'abbcc..ccbba', 'abbcc..ccbba', 'aabbccccbbaa', '.aabbbbbbaa.', '..aaaaaaaa..', '...a....a...'],
    heart: ['.aa.aa.', 'abbaaaa', 'abaaaaa', 'aaaaaaa', '.aaaaa.', '..aaa..', '...a...'],
    coin: ['..aaaa..', '.abbbba.', 'abbaabba', 'abbaabba', 'abbaabba', 'abbaabba', '.abbbba.', '..aaaa..'],
    gem: ['..aaaa..', '.abbbba.', 'abbccbba', '.abccba.', '..abba..', '...aa...'],
    pick: ['.aaaa...', 'a....a..', '.....aa.', '....ab..', '...b....', '..b.....', '.b......', 'b.......'],
    apple: ['....b...', '...b....', '.aaaaaa.', 'aacaaaaa', 'acaaaaaa', 'aaaaaaaa', '.aaaaaa.', '..aaaa..'],
    star: ['...a...', '...a...', '..aaa..', 'aaaaaaa', '.aaaaa.', '.aa.aa.', 'a.....a'],
    bolt: ['...aa', '..aa.', '.aaaa', '..aa.', '.aa..', 'aa...'],
    rock: ['...aaaa...', '.aabbbbaa.', 'abbbcbbbba', 'abbcccbbba', 'abbbcbbcba', 'abbbbbbcba', '.abbbbbba.', '..aaaaaa..'],
  };
  const PAL = {
    ship: { a: '#dfe6ff', b: '#2ef2ff', c: '#9b5cff', d: '#ff3fb4', e: '#ffc94a', f: '#ff7a3d' },
    squid: { a: '#3dffa8' }, crab: { a: '#2ef2ff' }, saucer: { a: '#ff3fb4' },
    tank: { a: '#6b4cff', b: '#9b5cff', c: '#ffc94a' },
    heart: { a: '#ff4d6d', b: '#ffd1dc' }, coin: { a: '#c98a12', b: '#ffc94a' }, gem: { a: '#1f7bff', b: '#2ef2ff', c: '#eaffff' },
    pick: { a: '#c9d3ff', b: '#a8743c' }, apple: { a: '#ff4d6d', b: '#3dffa8', c: '#ffd1dc' }, star: { a: '#ffc94a' }, bolt: { a: '#ffc94a' },
    rock: { a: '#3a3f66', b: '#5b6194', c: '#ffc94a' },
  };
  const cache = new Map();
  FX.sprite = function (name, scale, palette, frame) {
    scale = scale || 2; frame = frame || 0;
    const key = name + '|' + scale + '|' + frame + '|' + (palette ? JSON.stringify(palette) : '');
    let c = cache.get(key);
    if (c) return c;
    let rows = SPR[name]; if (!rows) return null;
    if (Array.isArray(rows[0])) rows = rows[frame % rows.length];
    const pal = Object.assign({}, PAL[name] || {}, palette || {});
    c = document.createElement('canvas'); c.width = rows[0].length * scale; c.height = rows.length * scale;
    const x = c.getContext('2d');
    rows.forEach((r, j) => { for (let i = 0; i < r.length; i++) { const ch = r[i]; if (ch !== '.' && pal[ch]) { x.fillStyle = pal[ch]; x.fillRect(i * scale, j * scale, scale, scale); } } });
    cache.set(key, c); return c;
  };
  /** Register an extra sprite (rows of palette chars) at runtime. */
  FX.define = function (name, rows, pal) { SPR[name] = rows; PAL[name] = pal || {}; };
  FX.frames = function (name) { const s = SPR[name]; return s && Array.isArray(s[0]) ? s.length : 1; };
  /** Draw a sprite centred at (x, y), optionally glowing. */
  FX.draw = function (ctx, name, x, y, scale, o) {
    o = o || {};
    const s = FX.sprite(name, scale, o.pal, o.frame); if (!s) return;
    if (o.glow) FX.glow(ctx, o.glow, o.blur || 10);
    if (o.alpha != null) ctx.globalAlpha = o.alpha;
    ctx.drawImage(s, Math.round(x - s.width / 2), Math.round(y - s.height / 2));
    ctx.globalAlpha = 1; if (o.glow) FX.noGlow(ctx);
  };

  // ── particles, floating text, shake (pooled) ──────────────────────
  FX.world = function () {
    const P = [], T = [], pool = [];
    let shakeMag = 0, flash = 0, flashColor = '#fff';
    const W = {
      burst(x, y, color, n, speed, o) {
        o = o || {};
        n = FX.reduced ? Math.ceil((n || 12) / 3) : (n || 12);
        for (let i = 0; i < n; i++) {
          const p = pool.pop() || {};
          const a = o.angle != null ? o.angle + (Math.random() - .5) * (o.spread || 1) : Math.random() * Math.PI * 2;
          const v = (speed || 2.5) * (0.4 + Math.random() * 0.8);
          p.x = x; p.y = y; p.vx = Math.cos(a) * v; p.vy = Math.sin(a) * v; p.life = p.max = (o.life || 32) * (0.6 + Math.random() * 0.6);
          p.size = o.size || (1.5 + Math.random() * 2.5); p.color = Array.isArray(color) ? color[i % color.length] : color;
          p.g = o.gravity || 0; p.drag = o.drag || 0.96; p.square = o.square !== false;
          P.push(p);
        }
      },
      spark(x, y, color) { W.burst(x, y, color, 6, 1.6, { life: 16, size: 1.5 }); },
      pop(x, y, str, color, o) {
        o = o || {};
        T.push({ x, y, str, color: color || FX.C.gold, life: o.life || 46, max: o.life || 46, size: o.size || 12, vy: o.vy || -0.7 });
      },
      shake(m) { if (!FX.reduced) shakeMag = Math.max(shakeMag, m); },
      flash(color, a) { if (!FX.reduced) { flash = a || 0.35; flashColor = color || '#fff'; } },
      /** Call before drawing the scene; returns so you can ctx.restore() after. */
      begin(ctx) {
        ctx.save();
        if (shakeMag > 0.2) { ctx.translate((Math.random() - .5) * shakeMag, (Math.random() - .5) * shakeMag); shakeMag *= 0.86; } else shakeMag = 0;
      },
      end(ctx, w, h) {
        for (let i = P.length - 1; i >= 0; i--) {
          const p = P[i]; p.x += p.vx; p.y += p.vy; p.vx *= p.drag; p.vy = p.vy * p.drag + p.g; p.life--;
          if (p.life <= 0) { pool.push(P[i]); P.splice(i, 1); continue; }
          ctx.globalAlpha = Math.max(0, p.life / p.max); ctx.fillStyle = p.color;
          const s = p.size * (0.5 + 0.5 * p.life / p.max);
          if (p.square) ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s); else { ctx.beginPath(); ctx.arc(p.x, p.y, s / 2, 0, 6.283); ctx.fill(); }
        }
        ctx.globalAlpha = 1;
        for (let i = T.length - 1; i >= 0; i--) {
          const t = T[i]; t.y += t.vy; t.life--;
          if (t.life <= 0) { T.splice(i, 1); continue; }
          ctx.globalAlpha = Math.min(1, t.life / (t.max * 0.4));
          FX.text(ctx, t.str, t.x, t.y, { color: t.color, font: `700 ${t.size}px "Press Start 2P", Orbitron, monospace`, glow: t.color });
        }
        ctx.globalAlpha = 1;
        ctx.restore();
        if (flash > 0.01 && w) { ctx.globalAlpha = flash; ctx.fillStyle = flashColor; ctx.fillRect(0, 0, w, h); ctx.globalAlpha = 1; flash *= 0.8; }
      },
      clear() { P.length = 0; T.length = 0; shakeMag = 0; flash = 0; },
      get count() { return P.length; },
    };
    return W;
  };

  FX.starfield = function (w, h, n) {
    const layers = [0.25, 0.6, 1.2].map((sp, li) => Array.from({ length: Math.round((n || 70) / 3) }, () =>
      ({ x: Math.random() * w, y: Math.random() * h, s: li + 1, sp, tw: Math.random() * 6.28 })));
    return {
      draw(ctx, speed) {
        speed = speed == null ? 1 : speed;
        layers.forEach((L, li) => L.forEach(st => {
          st.y += st.sp * speed; st.tw += 0.05; if (st.y > h) { st.y = -2; st.x = Math.random() * w; }
          ctx.globalAlpha = 0.35 + 0.25 * li + (FX.reduced ? 0 : 0.15 * Math.sin(st.tw));
          ctx.fillStyle = li === 2 ? '#cfe3ff' : li === 1 ? '#8fa8ff' : '#5865b8';
          ctx.fillRect(st.x, st.y, st.s, st.s * (speed > 2 && li === 2 ? 3 : 1));
        }));
        ctx.globalAlpha = 1;
      },
    };
  };

  // ── sound + haptics ───────────────────────────────────────────────
  let actx = null;
  FX.muted = (function () { try { return localStorage.getItem('zy_muted') === '1'; } catch (e) { return false; } })();
  FX.setMuted = function (m) { FX.muted = !!m; try { localStorage.setItem('zy_muted', m ? '1' : '0'); } catch (e) {} document.dispatchEvent(new CustomEvent('zy-mute', { detail: FX.muted })); };
  const SFX = { shoot: [880, 0.04, 'square', -400], hit: [180, 0.12, 'sawtooth', -120], boom: [90, 0.25, 'sawtooth', -60],
                coin: [988, 0.08, 'square', 660], power: [440, 0.2, 'triangle', 880], over: [220, 0.5, 'triangle', -180],
                tick: [660, 0.03, 'square', 0], line: [523, 0.18, 'triangle', 523], win: [660, 0.35, 'square', 660], bad: [140, 0.2, 'square', -40] };
  FX.sfx = function (name) {
    if (FX.muted) return;
    const d = SFX[name]; if (!d) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      const t = actx.currentTime, o = actx.createOscillator(), g = actx.createGain();
      o.type = d[2]; o.frequency.setValueAtTime(d[0], t); o.frequency.linearRampToValueAtTime(Math.max(40, d[0] + d[3]), t + d[1]);
      g.gain.setValueAtTime(0.06, t); g.gain.exponentialRampToValueAtTime(0.0001, t + d[1]);
      o.connect(g); g.connect(actx.destination); o.start(t); o.stop(t + d[1] + 0.02);
    } catch (e) { /* audio unavailable */ }
  };
  FX.haptic = function (kind) {
    const tg = window.Telegram && window.Telegram.WebApp;
    try {
      if (tg && tg.HapticFeedback && tg.initData) {
        if (kind === 'success' || kind === 'error' || kind === 'warning') tg.HapticFeedback.notificationOccurred(kind);
        else tg.HapticFeedback.impactOccurred(kind || 'light');
      } else if (navigator.vibrate && !FX.reduced) navigator.vibrate(kind === 'heavy' || kind === 'error' ? 30 : 10);
    } catch (e) {}
  };

  /** requestAnimationFrame loop that pauses when the tab is hidden. Returns stop(). */
  FX.loop = function (fn) {
    let id = 0, last = performance.now(), live = true;
    function step(now) { if (!live) return; const dt = Math.min(50, now - last); last = now; if (!document.hidden) fn(dt, now); id = requestAnimationFrame(step); }
    id = requestAnimationFrame(step);
    return function stop() { live = false; cancelAnimationFrame(id); };
  };

  // ── screen overlay for DOM games (cards, tiles, buttons) ─────────
  // One fixed full-screen canvas; its loop only runs while effects are alive.
  let ov = null, ovCtx = null, ovW = null, ovStop = null, ovIdle = 0;
  function overlay() {
    if (!ov) {
      ov = document.createElement('canvas'); ov.setAttribute('aria-hidden', 'true');
      ov.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:9998';
      document.body.appendChild(ov); ovW = FX.world();
    }
    if (!ovStop) {
      ovCtx = FX.hiDPI(ov, innerWidth, innerHeight); ovIdle = 0;
      ovStop = FX.loop(() => {
        ovCtx.clearRect(0, 0, innerWidth, innerHeight); ovW.begin(ovCtx); ovW.end(ovCtx);
        if (ovW.count === 0 && ++ovIdle > 90) { ovStop(); ovStop = null; ovCtx.clearRect(0, 0, innerWidth, innerHeight); }
      });
    }
    return ovW;
  }
  /** Particle burst centred on a DOM element (or at viewport x, y). */
  FX.burstAt = function (elOrX, y, colors, n, speed) {
    let x = elOrX;
    if (typeof elOrX === 'object' && elOrX) { const r = elOrX.getBoundingClientRect(); x = r.left + r.width / 2; y = r.top + r.height / 2; }
    overlay().burst(x, y, colors || [FX.C.cyan, FX.C.gold, FX.C.magenta], n || 18, speed || 3, { gravity: 0.06 });
  };
  FX.popAt = function (el, str, color) {
    const r = el.getBoundingClientRect(); overlay().pop(r.left + r.width / 2, r.top, str, color || FX.C.gold);
  };
  /** Celebration: confetti from the top of the viewport. */
  FX.confetti = function () {
    const w = overlay(), cols = [FX.C.cyan, FX.C.gold, FX.C.magenta, FX.C.purple, FX.C.green];
    for (let i = 0; i < (FX.reduced ? 3 : 10); i++) w.burst(innerWidth * (0.1 + 0.8 * Math.random()), -10, cols, 8, 3, { angle: Math.PI / 2, spread: 1.2, gravity: 0.08, life: 90, size: 4 });
  };
  addEventListener('resize', () => { if (ov && ovStop) ovCtx = FX.hiDPI(ov, innerWidth, innerHeight); });

  window.FX = FX;
})();
/* Musical tone (Simon Says etc.) on the shared audio context. */
FX.tone = function (freq, dur) {
  if (FX.muted) return;
  try {
    const A = FX._ac || (FX._ac = new (window.AudioContext || window.webkitAudioContext)());
    if (A.state === 'suspended') A.resume();
    const t = A.currentTime, o = A.createOscillator(), g = A.createGain();
    o.type = 'triangle'; o.frequency.value = freq; g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.0001, t + (dur || 0.3));
    o.connect(g); g.connect(A.destination); o.start(t); o.stop(t + (dur || 0.3) + 0.02);
  } catch (e) {}
};

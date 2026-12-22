/* Zyforix board games: chess and 10×10 international draughts against the computer.
 * Rules: chess.js (window.ZyChess) and js/engines/zy-draughts.js. The computer thinks in js/board-worker.js.
 * Tap a piece, then tap where it goes (legal squares are marked). Games are saved on this device. */
const BoardGames = (() => {
  const LEVELS = [null, 'Easy', 'Medium', 'Hard'];
  // Coins for beating the computer (a draw pays half). The server caps arcade Coins per game and per day.
  const WIN_COINS = [0, 100, 300, 800];
  const G = {};          // per game: { el, st, side, level, sel, targets, last, busy, over, hist }
  let worker = null, reqId = 0; const pending = new Map();
  const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const $ = (id) => document.getElementById(id);

  function think(game, fen, level) {
    return new Promise((resolve) => {
      const done = (move) => resolve(move);
      try {
        if (!worker) { worker = new Worker('/js/board-worker.js'); worker.onmessage = (e) => { const p = pending.get(e.data.id); if (p) { pending.delete(e.data.id); p(e.data.move); } }; }
        const id = ++reqId; pending.set(id, done); worker.postMessage({ id, game, fen, level });
      } catch (e) {
        // no worker support: think on the page instead
        setTimeout(() => {
          if (game === 'chess') done(ZyChessAI.bestMove(new ZyChess(fen), level));
          else { const m = ZyDraughts.bestMove(ZyDraughts.fromFen(fen), level); done(m && m.path); }
        }, 30);
      }
    });
  }

  // ── chess adapter ──────────────────────────────────────────────────
  const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
  const chessA = {
    n: 8, name: 'Chess', store: 'zy_bg_chess',
    fresh: () => new ZyChess(),
    load(saved) { const c = new ZyChess(); try { if (saved.pgn) c.loadPgn(saved.pgn); } catch (e) {} return c; },
    save: (c) => ({ pgn: c.pgn() }),
    fen: (c) => c.fen(),
    turnIsWhite: (c) => c.turn() === 'w',
    // board cell at screen row/col (row 0 = top for White's view)
    sq: (r, c) => 'abcdefgh'[c] + (8 - r),
    playable: () => true,
    piece(c, sq) { const p = c.get(sq); return p ? { white: p.color === 'w', html: GLYPH[p.type] + '\uFE0E', cls: 'cp' } : null; },
    mine: (c, sq, white) => { const p = c.get(sq); return p && (p.color === 'w') === white; },
    targets: (c, sq) => c.moves({ square: sq, verbose: true }).map(m => ({ to: m.to, m })),
    async apply(c, ms) {
      let m = ms[0].m;
      if (ms.length > 1 || m.promotion) {            // promotion: ask which piece
        const pick = await choose('Promote to', [['q', '♛ Queen'], ['r', '♜ Rook'], ['b', '♝ Bishop'], ['n', '♞ Knight']]);
        if (!pick) return null;
        m = ms.find(x => x.m.promotion === pick).m;
      }
      return c.move({ from: m.from, to: m.to, promotion: m.promotion });
    },
    applyAI: (c, san) => c.move(san),
    lastOf: (mv) => mv ? [mv.from, mv.to] : [],
    checkSq(c) { if (!c.inCheck()) return null; const t = c.turn(); for (const row of c.board()) for (const p of row) if (p && p.type === 'k' && p.color === t) return p.square; return null; },
    result(c) {
      if (c.isCheckmate()) return c.turn() === 'w' ? 'black' : 'white';
      if (c.isDraw() || c.isStalemate() || c.isThreefoldRepetition() || c.isInsufficientMaterial()) return 'draw';
      return null;
    },
    undo(c) { c.undo(); },
    history: (c) => c.history(),
    status(c) { return c.inCheck() ? 'Check!' : ''; },
  };

  // ── draughts adapter ───────────────────────────────────────────────
  const D = () => window.ZyDraughts;
  const draughtsA = {
    n: 10, name: 'Draughts', store: 'zy_bg_draughts',
    fresh: () => ({ st: D().init(), moves: [] }),
    load(saved) { let g = { st: D().init(), moves: [] }; for (const p of saved.moves || []) { const m = D().find(g.st, { from: p[0], to: p[p.length - 1], path: p }); if (!m) break; g = { st: D().play(g.st, m), moves: g.moves.concat([m]) }; } return g; },
    save: (g) => ({ moves: g.moves.map(m => m.path) }),
    fen: (g) => D().toFen(g.st),
    turnIsWhite: (g) => g.st.turn === 1,
    sq: (r, c) => D().SQ(r, c),
    playable: (sq) => !!sq,
    piece(g, sq) { const v = g.st.b[sq]; return v ? { white: v > 0, html: Math.abs(v) === 2 ? '♛\uFE0E' : '', cls: 'dp' + (Math.abs(v) === 2 ? ' king' : '') } : null; },
    mine: (g, sq, white) => { const v = g.st.b[sq]; return !!v && (v > 0) === white; },
    targets(g, sq) { return D().moves(g.st).filter(m => m.from === sq).map(m => ({ to: m.to, m })); },
    async apply(g, ms) {
      let m = ms[0].m;
      if (ms.length > 1) {                          // two capture routes end on the same square: ask which
        const pick = await choose('Which capture?', ms.map((x, i) => [String(i), x.m.path.join(' × ')]));
        if (pick === null) return null;
        m = ms[Number(pick)].m;
      }
      g.st = D().play(g.st, m); g.moves.push(m); return m;
    },
    applyAI(g, path) { const m = D().find(g.st, { from: path[0], to: path[path.length - 1], path }); if (!m) return null; g.st = D().play(g.st, m); g.moves.push(m); return m; },
    lastOf: (m) => m ? m.path : [],
    checkSq: () => null,
    result: (g) => D().result(g.st),
    undo(g) { const ms = g.moves.slice(0, -1); const r = draughtsA.load({ moves: ms.map(m => m.path) }); g.st = r.st; g.moves = r.moves; },
    history: (g) => g.moves.map(m => m.notation),
    status(g) { const ms = D().moves(g.st); return ms.length && ms[0].caps.length ? `Capture is compulsory${ms[0].caps.length > 1 ? ` — take ${ms[0].caps.length}` : ''}` : ''; },
  };
  const ADAPT = { chess: chessA, draughts: draughtsA };

  function choose(title, opts) {
    return new Promise((resolve) => {
      const el = document.createElement('div'); el.className = 'share-sheet'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
      el.innerHTML = `<div class="ss-bg"></div><div class="ss-panel"><div class="ss-head"><b>${esc(title)}</b><button type="button" class="nav-icon-btn" data-x aria-label="Close">✕</button></div>
        <div class="bg-choose">${opts.map(([v, l]) => `<button type="button" class="action-btn secondary" data-v="${esc(v)}">${esc(l)}</button>`).join('')}</div></div>`;
      document.body.appendChild(el);
      const close = (v) => { el.remove(); resolve(v); };
      el.querySelector('[data-x]').onclick = () => close(null); el.querySelector('.ss-bg').onclick = () => close(null);
      el.querySelectorAll('[data-v]').forEach(b => b.onclick = () => close(b.dataset.v));
    });
  }

  // ── shared board UI ────────────────────────────────────────────────
  function mount(game) {
    const A = ADAPT[game], root = $('bg-' + game); if (!root || G[game]) return;
    let saved = null; try { saved = JSON.parse(localStorage.getItem(A.store) || 'null'); } catch (e) {}
    const g = G[game] = { A, root, st: saved ? A.load(saved) : A.fresh(), side: saved && saved.side === 'b' ? 'b' : 'w', level: (saved && saved.level) || 1,
                          sel: null, targets: [], last: [], busy: false, over: null, paid: !!(saved && saved.paid) };
    root.innerHTML = `
      <div class="bg-controls">
        <div class="bg-chips" role="radiogroup" aria-label="Computer level">${[1, 2, 3].map(l => `<button type="button" class="bg-chip" data-level="${l}">${LEVELS[l]}</button>`).join('')}</div>
        <div class="bg-chips" role="radiogroup" aria-label="Your side"><button type="button" class="bg-chip" data-side="w">Play White</button><button type="button" class="bg-chip" data-side="b">Play Black</button></div>
      </div>
      <div class="bg-status" aria-live="polite"></div>
      <div class="bg-board n${A.n}" role="grid" aria-label="${A.name} board"></div>
      <div class="bg-actions"><button type="button" class="action-btn" data-act="new">♻ New game</button><button type="button" class="action-btn secondary" data-act="undo">↶ Undo</button></div>
      <div class="bg-moves"></div>
      <small class="bg-note">Win against the computer for 🪙 ${WIN_COINS[1]} (Easy), ${WIN_COINS[2]} (Medium) or ${WIN_COINS[3]} (Hard). A draw pays half. Changing level or side starts a new game.</small>`;
    root.querySelectorAll('[data-level]').forEach(b => b.onclick = () => { if (Number(b.dataset.level) !== g.level) { g.level = Number(b.dataset.level); newGame(game); } });
    root.querySelectorAll('[data-side]').forEach(b => b.onclick = () => { if (b.dataset.side !== g.side) { g.side = b.dataset.side; newGame(game); } });
    root.querySelector('[data-act=new]').onclick = () => newGame(game);
    root.querySelector('[data-act=undo]').onclick = () => undo(game);
    g.over = A.result(g.st);
    render(game); maybeAI(game);
  }
  function persist(game) {
    const g = G[game];
    try { localStorage.setItem(g.A.store, JSON.stringify({ ...g.A.save(g.st), side: g.side, level: g.level, paid: g.paid })); } catch (e) {}
  }
  function newGame(game) {
    const g = G[game]; g.st = g.A.fresh(); g.sel = null; g.targets = []; g.last = []; g.over = null; g.paid = false; g.busy = false;
    persist(game); render(game); maybeAI(game);
  }
  function undo(game) {
    const g = G[game]; if (g.busy) return;
    const white = g.side === 'w';
    if (!g.A.history(g.st).length) return;
    // take back the computer's reply and your move, so it's your turn again
    g.A.undo(g.st); if (g.A.turnIsWhite(g.st) !== white && g.A.history(g.st).length) g.A.undo(g.st);
    g.over = null; g.sel = null; g.targets = []; g.last = []; persist(game); render(game); maybeAI(game);
  }
  async function maybeAI(game) {
    const g = G[game], A = g.A;
    if (g.over || g.busy || A.turnIsWhite(g.st) === (g.side === 'w')) return;
    g.busy = true; render(game);
    const fen = A.fen(g.st), lvl = g.level;
    const [move] = await Promise.all([think(game, fen, lvl), new Promise(r => setTimeout(r, 350))]);
    if (G[game] !== g || A.fen(g.st) !== fen) { g.busy = false; return; }   // board changed meanwhile (new game / undo)
    g.busy = false;
    if (!move) { render(game); return; }
    const mv = A.applyAI(g.st, move); g.last = A.lastOf(mv);
    if (typeof FX !== 'undefined' && FX.sfx) FX.sfx('click');
    afterMove(game);
  }
  function afterMove(game) {
    const g = G[game]; g.over = g.A.result(g.st); persist(game); render(game);
    if (g.over) finish(game); else maybeAI(game);
  }
  function finish(game) {
    const g = G[game], youWhite = g.side === 'w';
    const won = (g.over === 'white') === youWhite && g.over !== 'draw', draw = g.over === 'draw';
    if (!g.paid && (won || draw) && typeof earn === 'function') {
      const coins = won ? WIN_COINS[g.level] : WIN_COINS[g.level] / 2;
      earn(coins / 10000, `${g.A.name} ${won ? 'Win' : 'Draw'} (${LEVELS[g.level]})`, won ? 40 : 15);
      g.paid = true; persist(game);
    }
    if (typeof FX !== 'undefined' && FX.sfx) FX.sfx(won ? 'power' : draw ? 'click' : 'hit');
    if (typeof toast === 'function') toast(won ? `🏆 You beat the computer (${LEVELS[g.level]})!` : draw ? '🤝 Draw' : '💀 The computer won — try again', won ? 'success' : 'info');
  }
  async function tap(game, sq) {
    const g = G[game], A = g.A, white = g.side === 'w';
    if (g.busy || g.over || A.turnIsWhite(g.st) !== white || !A.playable(sq)) return;
    const hit = g.targets.filter(t => t.to === sq);
    if (g.sel !== null && hit.length) {
      g.busy = true; const mv = await A.apply(g.st, hit); g.busy = false;
      if (!mv) return;
      g.last = A.lastOf(mv); g.sel = null; g.targets = [];
      if (typeof FX !== 'undefined' && FX.sfx) FX.sfx('click');
      afterMove(game); return;
    }
    if (A.mine(g.st, sq, white)) { g.sel = sq; g.targets = A.targets(g.st, sq); if (!g.targets.length && game === 'draughts' && A.status(g.st)) toast('Capture is compulsory — pick a piece that can capture', 'info'); }
    else { g.sel = null; g.targets = []; }
    render(game);
  }
  function render(game) {
    const g = G[game], A = g.A, root = g.root, n = A.n, flip = g.side === 'b';
    root.querySelectorAll('[data-level]').forEach(b => b.classList.toggle('on', Number(b.dataset.level) === g.level));
    root.querySelectorAll('[data-side]').forEach(b => b.classList.toggle('on', b.dataset.side === g.side));
    const board = root.querySelector('.bg-board'), tset = new Set(g.targets.map(t => String(t.to))), last = new Set(g.last.map(String)), chk = A.checkSq(g.st);
    let html = '';
    for (let vr = 0; vr < n; vr++) for (let vc = 0; vc < n; vc++) {
      const r = flip ? n - 1 - vr : vr, c = flip ? n - 1 - vc : vc;
      const dark = (r + c) % 2 === 1, sq = A.sq(r, c), play = A.playable(sq);
      const p = play ? A.piece(g.st, sq) : null, k = String(sq);
      const cls = ['bg-sq', dark ? 'd' : 'l', g.sel !== null && String(g.sel) === k ? 'sel' : '', tset.has(k) ? 'tgt' : '', last.has(k) ? 'last' : '', chk === sq ? 'chk' : ''].filter(Boolean).join(' ');
      const label = game === 'draughts' && play ? `<i class="bg-num">${sq}</i>` : '';
      html += `<button type="button" class="${cls}" data-sq="${k}" ${play ? '' : 'tabindex="-1" aria-hidden="true"'} aria-label="${esc(String(sq))}">${label}${p ? `<span class="${p.cls} ${p.white ? 'w' : 'b'}">${p.html}</span>` : ''}${tset.has(k) ? '<em class="dot"></em>' : ''}</button>`;
    }
    board.innerHTML = html;
    board.querySelectorAll('.bg-sq').forEach(b => b.onclick = () => tap(game, game === 'draughts' ? Number(b.dataset.sq) : b.dataset.sq));
    const youWhite = g.side === 'w', yourTurn = A.turnIsWhite(g.st) === youWhite;
    const st = root.querySelector('.bg-status');
    st.textContent = g.over ? (g.over === 'draw' ? '🤝 Draw' : ((g.over === 'white') === youWhite ? '🏆 You won!' : '💀 Computer won'))
      : g.busy && !yourTurn ? `🤖 Computer (${LEVELS[g.level]}) is thinking…` : `${yourTurn ? '▶ Your move' : '…'}${A.status(g.st) ? ' · ' + A.status(g.st) : ''}`;
    st.className = 'bg-status' + (g.over ? ' over' : yourTurn ? ' you' : '');
    const h = A.history(g.st);
    root.querySelector('.bg-moves').innerHTML = h.length ? h.slice(-16).map((m, i) => { const idx = h.length - Math.min(16, h.length) + i; return (idx % 2 === 0 ? `<b>${idx / 2 + 1}.</b>` : '') + esc(m); }).join(' ') : '<span>Moves appear here.</span>';
  }
  function open(game) { mount(game); if (G[game]) { render(game); maybeAI(game); } }
  return { open, think, ADAPT, _G: G };
})();

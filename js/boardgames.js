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
      <div class="bg-modes" role="tablist"><button type="button" class="bg-chip on" data-mode="cpu">🤖 vs Computer</button><button type="button" class="bg-chip" data-mode="online">🌍 Online</button></div>
      <div class="bg-online" hidden></div>
      <div class="bg-cpu">
      <div class="bg-controls">
        <div class="bg-chips" role="radiogroup" aria-label="Computer level">${[1, 2, 3].map(l => `<button type="button" class="bg-chip" data-level="${l}">${LEVELS[l]}</button>`).join('')}</div>
        <div class="bg-chips" role="radiogroup" aria-label="Your side"><button type="button" class="bg-chip" data-side="w">Play White</button><button type="button" class="bg-chip" data-side="b">Play Black</button></div>
      </div>
      <div class="bg-status" aria-live="polite"></div>
      <div class="bg-board n${A.n}" role="grid" aria-label="${A.name} board"></div>
      <div class="bg-actions"><button type="button" class="action-btn" data-act="new">♻ New game</button><button type="button" class="action-btn secondary" data-act="undo">↶ Undo</button><button type="button" class="action-btn secondary" data-act="puzzle">🧩 Daily puzzle</button></div>
      <div class="bg-moves"></div>
      <small class="bg-note bg-cpu-note">Win against the computer for 🪙 ${WIN_COINS[1]} (Easy), ${WIN_COINS[2]} (Medium) or ${WIN_COINS[3]} (Hard). A draw pays half. Changing level or side starts a new game.</small></div>`;
    root.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => setMode(game, b.dataset.mode));
    root.querySelectorAll('[data-level]').forEach(b => b.onclick = () => { if (Number(b.dataset.level) !== g.level) { g.level = Number(b.dataset.level); newGame(game); } });
    root.querySelectorAll('[data-side]').forEach(b => b.onclick = () => { if (b.dataset.side !== g.side) { g.side = b.dataset.side; newGame(game); } });
    root.querySelector('[data-act=new]').onclick = () => newGame(game);
    root.querySelector('[data-act=undo]').onclick = () => undo(game);
    root.querySelector('[data-act=puzzle]').onclick = () => openPuzzle(game);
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

  // ── online matches (turn-based, against people) ───────────────────
  const ON = {};   // per game: { view: 'list'|'match', match, st, sel, targets, last, poll, busy }
  const STAKES = [0, 100, 250, 500, 1000];
  function setMode(game, mode) {
    const root = $('bg-' + game); if (!root) return;
    root.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
    root.querySelector('.bg-cpu').hidden = mode !== 'cpu'; root.querySelector('.bg-online').hidden = mode !== 'online';
    if (mode === 'online') onlineList(game); else stopPoll(game);
  }
  const stopPoll = (game) => { const o = ON[game]; if (o && o.poll) { clearTimeout(o.poll); o.poll = 0; } };
  const left = (iso) => { const s = Math.max(0, (new Date(iso) - Date.now()) / 1000 | 0), h = s / 3600 | 0, m = (s % 3600) / 60 | 0; return h ? `${h}h ${m}m` : `${m}m`; };
  const fc = (n) => Number(n || 0).toLocaleString('en-US');
  async function onlineList(game) {
    const o = ON[game] = ON[game] || {}; stopPoll(game); o.view = 'list';
    const box = $('bg-' + game).querySelector('.bg-online'), A = ADAPT[game];
    box.innerHTML = `<div class="bg-on-new">
        <b>Play a person · 24 hours per move</b>
        <div class="cc-stakes bg-on-stakes" role="radiogroup" aria-label="Coins bet">${STAKES.map(v => `<label class="cc-s"><input type="radio" name="on-${game}-s" value="${v}" ${v === 0 ? 'checked' : ''}><span>${v ? '🪙 ' + fc(v) : 'Free'}</span></label>`).join('')}</div>
        <div class="bg-actions"><button type="button" class="btn-primary" data-on="random">🎲 Random opponent</button><button type="button" class="action-btn secondary" data-on="friend">⚔️ Challenge a friend</button></div>
        <small class="bg-note">Winner takes the pot. A draw, or a challenge nobody accepts, gives the Coins back. Run out of time and you lose.</small></div>
      <div class="bg-on-list"><div class="arena-note">Loading your matches…</div></div>`;
    const stake = () => Number(box.querySelector(`input[name=on-${game}-s]:checked`).value);
    box.querySelector('[data-on=random]').onclick = () => create(game, 'random', stake());
    box.querySelector('[data-on=friend]').onclick = () => create(game, 'friend', stake());
    if (!Net.token) { box.querySelector('.bg-on-list').innerHTML = '<div class="arena-note">Sign in to play people online.</div>'; return; }
    try {
      const list = (await Net.get('/api/matches')).filter(m => m.game === game);
      const el = box.querySelector('.bg-on-list');
      if (!list.length) { el.innerHTML = `<div class="arena-note">No ${A.name.toLowerCase()} matches yet.</div>`; return; }
      el.innerHTML = list.map(m => {
        const opp = m.you === 'white' ? m.black : m.white;
        const st = m.status === 'open' ? (m.kind === 'random' ? '🔎 Finding an opponent' : '📨 Waiting for your friend') : m.status === 'active' ? (m.your_turn ? '▶ Your move' : '⏳ Their move') :
          m.status === 'done' ? (m.result === 'draw' ? '🤝 Draw' : m.you_won ? '🏆 Won' : '💀 Lost') : m.status === 'cancelled' ? 'Cancelled' : '⌛ Expired';
        return `<button type="button" class="duel-row bg-on-row${m.your_turn ? ' hot' : ''}" data-id="${esc(m.id)}"><span>${m.kind === 'random' ? '🎲 ' : ''}vs ${esc(opp || '…')}</span>${m.stake ? `<small class="duel-pot">💰 ${fc(m.pot)}</small>` : ''}<span>${st}</span></button>`;
      }).join('');
      el.querySelectorAll('[data-id]').forEach(b => b.onclick = () => openMatch(game, b.dataset.id));
    } catch (e) { box.querySelector('.bg-on-list').innerHTML = `<div class="arena-note">Couldn't load matches: ${esc(e.message)}</div>`; }
  }
  async function create(game, kind, stake) {
    if (!Net.requireLogin()) return;
    if (stake && typeof S !== 'undefined' && S.coins < stake) return toast(`Not enough Coins — you have ${fc(Math.floor(S.coins))}`, 'err');
    try {
      const r = await Net.post('/api/match', { game, kind, stake });
      if (stake && Net.refresh) Net.refresh();
      if (kind === 'random') toast(r.matched ? '🎲 Opponent found — game on!' : '🔎 Waiting for an opponent. We\'ll pair you with the next player.', 'info');
      if (kind === 'friend') shareMatch(r.match);
      openMatch(game, r.match.id);
    } catch (e) { toast('❌ ' + e.message, 'err'); }
  }
  function shareMatch(m) {
    if (typeof ShareKit === 'undefined') return;
    const url = (ShareKit.inTg() && m.link_telegram) || m.link_web, name = m.game === 'chess' ? 'chess' : 'draughts';
    ShareKit.sheet({ what: 'duel', ref: m.id, title: '⚔️ Send your challenge', url,
      text: `♟ Play me at ${name} on Zyforix! 24 hours per move.${m.stake ? ` 💰 ${fc(m.stake)} Coins says I win.` : ''}`,
      cardOpts: { kind: 'challenge', game: m.game, username: m.white || m.black, opponent: 'You?', sub: m.stake ? `💰 ${fc(m.stake)} COINS ON IT · 24H PER MOVE` : '24 HOURS PER MOVE' } });
  }
  function rebuild(game, moves) {
    if (game === 'chess') { const c = new ZyChess(); for (const mv of moves) c.move(mv); return c; }
    return draughtsA.load({ moves });
  }
  async function openMatch(game, id) {
    const o = ON[game] = ON[game] || {}; stopPoll(game);
    let m; try { m = await Net.get('/api/match/' + encodeURIComponent(id)); } catch (e) { return toast('❌ ' + e.message, 'err'); }
    o.view = 'match'; o.match = m; o.sel = null; o.targets = []; o.st = rebuild(game, m.moves);
    const A = ADAPT[game]; o.last = m.moves.length ? (game === 'chess' ? (() => { const h = o.st.history({ verbose: true }); const l = h[h.length - 1]; return [l.from, l.to]; })() : m.moves[m.moves.length - 1]) : [];
    renderMatch(game);
    if (m.status === 'active' && !m.your_turn || m.status === 'open') o.poll = setTimeout(() => o.view === 'match' && o.match.id === id && openMatch(game, id), 4000);
    void A;
  }
  function renderMatch(game) {
    const o = ON[game], m = o.match, A = ADAPT[game], box = $('bg-' + game).querySelector('.bg-online');
    const flip = m.you === 'black', top = flip ? 'white' : 'black', bottom = flip ? 'black' : 'white';
    const name = (c) => esc(m[c] || (m.status === 'open' ? 'waiting…' : '?')) + (m.you === c ? ' (you)' : '');
    let status;
    if (m.status === 'open') status = m.you ? (m.kind === 'random' ? '🔎 Finding an opponent…' : '📨 Send the link to a friend — the game starts when they join.') : `⚔️ ${esc(m.white || m.black)} challenged you${m.stake ? ` · 💰 ${fc(m.stake)} Coins to match` : ''}`;
    else if (m.status === 'active') status = (m.your_turn ? '▶ Your move' : '⏳ Waiting for their move') + ` · ${left(m.turn_deadline)} left` + (m.draw_offer === 'them' ? ' · 🤝 They offer a draw' : m.draw_offer === 'you' ? ' · draw offered' : '');
    else if (m.status === 'done') status = (m.result === 'draw' ? '🤝 Draw' : m.you ? (m.you_won ? '🏆 You won' : '💀 You lost') : `${m.result === 'white' ? 'White' : 'Black'} won`) + ` (${esc(m.reason)})` + (m.stake && m.you_won ? ` · +${fc(m.stake * 2)} Coins` : '');
    else status = m.status === 'cancelled' ? 'Cancelled' : '⌛ Nobody accepted — stake returned';
    box.innerHTML = `<div class="bg-on-head"><button type="button" class="action-btn secondary" data-a="back">← Matches</button>${m.stake ? `<span class="duel-pot">💰 Pot ${fc(m.pot)}</span>` : ''}</div>
      <div class="bg-player">⬤ ${name(top)}</div>
      <div class="bg-board n${A.n}"></div>
      <div class="bg-player">◯ ${name(bottom)}</div>
      <div class="bg-status ${m.your_turn ? 'you' : m.status === 'done' ? 'over' : ''}" aria-live="polite">${status}</div>
      <div class="bg-actions bg-on-acts"></div>`;
    const acts = box.querySelector('.bg-on-acts'), add = (label, fn, cls) => { const b = document.createElement('button'); b.type = 'button'; b.className = cls || 'action-btn secondary'; b.innerHTML = label; b.onclick = fn; acts.appendChild(b); };
    box.querySelector('[data-a=back]').onclick = () => onlineList(game);
    if (m.status === 'open' && !m.you) add(m.stake ? `Match ${fc(m.stake)} Coins &amp; play` : 'Accept &amp; play', () => join(game, m), 'btn-primary');
    if (m.status === 'open' && m.creator) { if (m.kind === 'friend') add('📨 Send link', () => shareMatch(m)); add('Cancel', () => act(game, 'cancel')); }
    if (m.status === 'active' && m.you) {
      if (m.draw_offer === 'them') { add('🤝 Accept draw', () => act(game, 'draw'), 'btn-primary'); add('Decline', () => act(game, 'decline')); }
      else if (!m.draw_offer) add('🤝 Offer draw', () => act(game, 'draw'));
      add('🏳 Resign', () => { if (confirm('Resign this game?')) act(game, 'resign'); });
    }
    if (m.status === 'done') add('♻ New match', () => onlineList(game));
    if (m.status === 'open' && !m.you) {           // an invite: the offer and the Accept button go above the board
      const head = box.querySelector('.bg-on-head'); head.after(box.querySelector('.bg-on-acts')); head.after(box.querySelector('.bg-status'));
    }
    drawBoard(box.querySelector('.bg-board'), A, o.st, { flip, sel: o.sel, targets: o.targets, last: o.last, chk: A.checkSq(o.st), numbers: game === 'draughts', onTap: (sq) => tapOnline(game, sq) });
  }
  async function join(game, m) {
    if (!Net.requireLogin()) return;
    if (m.stake && typeof S !== 'undefined' && S.coins < m.stake) return toast(`You need ${fc(m.stake)} Coins to accept`, 'err');
    try { await Net.post(`/api/match/${m.id}/join`, { accept_stake: m.stake > 0 }); if (m.stake && Net.refresh) Net.refresh(); openMatch(game, m.id); }
    catch (e) { toast('❌ ' + e.message, 'err'); }
  }
  async function act(game, action) {
    const o = ON[game];
    try { o.match = await Net.post(`/api/match/${o.match.id}/${action}`, {}); if (Net.refresh && (action === 'cancel' || action === 'resign')) Net.refresh(); openMatch(game, o.match.id); }
    catch (e) { toast('❌ ' + e.message, 'err'); }
  }
  async function tapOnline(game, sq) {
    const o = ON[game], m = o.match, A = ADAPT[game]; if (!m || !m.your_turn || o.busy) return;
    const white = m.you === 'white', hit = o.targets.filter(t => t.to === sq);
    if (o.sel !== null && hit.length) {
      o.busy = true; const ply = m.moves.length; const mv = await A.apply(o.st, hit);
      if (!mv) { o.busy = false; return; }
      o.last = A.lastOf(mv); o.sel = null; o.targets = [];
      m.your_turn = false; renderMatch(game);
      try { o.match = await Net.post(`/api/match/${m.id}/move`, { move: game === 'chess' ? mv.san : mv.path, ply }); if (o.match.status === 'done' && Net.refresh) Net.refresh(); }
      catch (e) { toast('❌ ' + e.message, 'err'); }
      o.busy = false; openMatch(game, m.id); return;
    }
    if (A.mine(o.st, sq, white)) { o.sel = sq; o.targets = A.targets(o.st, sq); } else { o.sel = null; o.targets = []; }
    renderMatch(game);
  }
  /** Open a match from a link (?match=ID): find which game it is and show it in that tab. */
  async function openLink(id) {
    let m; try { m = await Net.get('/api/match/' + encodeURIComponent(id)); } catch (e) { return toast('❌ ' + e.message, 'err'); }
    if (typeof openGame === 'function') openGame(m.game);
    setTimeout(() => { mount(m.game); setMode(m.game, 'online'); openMatch(m.game, id); }, 400);
  }

  // ── daily puzzles ──────────────────────────────────────────────────
  /** Draw a board into `box`: A adapter, st game state, o = { flip, sel, targets, last, chk, numbers, onTap }. */
  function drawBoard(box, A, st, o) {
    const n = A.n, tset = new Set((o.targets || []).map(t => String(t.to))), last = new Set((o.last || []).map(String));
    let html = '';
    for (let vr = 0; vr < n; vr++) for (let vc = 0; vc < n; vc++) {
      const r = o.flip ? n - 1 - vr : vr, c = o.flip ? n - 1 - vc : vc, sq = A.sq(r, c), play = A.playable(sq), k = String(sq);
      const p = play ? A.piece(st, sq) : null;
      const cls = ['bg-sq', (r + c) % 2 ? 'd' : 'l', o.sel !== null && o.sel !== undefined && String(o.sel) === k ? 'sel' : '', tset.has(k) ? 'tgt' : '', last.has(k) ? 'last' : '', o.chk === sq ? 'chk' : ''].filter(Boolean).join(' ');
      html += `<button type="button" class="${cls}" data-sq="${k}" ${play ? '' : 'tabindex="-1" aria-hidden="true"'}>${o.numbers && play ? `<i class="bg-num">${sq}</i>` : ''}${p ? `<span class="${p.cls} ${p.white ? 'w' : 'b'}">${p.html}</span>` : ''}${tset.has(k) ? '<em class="dot"></em>' : ''}</button>`;
    }
    box.innerHTML = html;
    box.querySelectorAll('.bg-sq').forEach(b => b.onclick = () => o.onTap && o.onTap(A.n === 10 ? Number(b.dataset.sq) : b.dataset.sq));
  }
  const Dcount = (st, s) => { let n = 0; for (let i = 1; i <= 50; i++) if (Math.sign(st.b[i]) === s) n += Math.abs(st.b[i]) === 2 ? 3 : 1; return n; };
  const Dgain = (st, s, base) => Dcount(st, s) - Dcount(st, -s) - base;

  /** Open today's puzzle in a sheet. p = the server's view of it ({ fen, side, goal, tries_left, solved, solution, ... }). */
  function puzzle(game, p, onChange) {
    const A = ADAPT[game], white = p.side === 'white';
    const el = document.createElement('div'); el.className = 'share-sheet bg-puzzle'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', `Daily ${A.name} puzzle`);
    el.innerHTML = `<div class="ss-bg"></div><div class="ss-panel"><div class="ss-head"><b>🧩 Daily ${A.name} puzzle</b><button type="button" class="nav-icon-btn" data-x aria-label="Close">✕</button></div>
      <div class="bgp-goal"><b>${white ? 'White' : 'Black'} to play · ${esc(p.goal)}</b><small></small></div>
      <div class="bg-board n${A.n}"></div><div class="bg-status" aria-live="polite"></div>
      <div class="bg-actions"><button type="button" class="action-btn secondary" data-act="reset">↺ Start again</button></div></div>`;
    document.body.appendChild(el);
    const close = () => { el.remove(); clearTimeout(timer); };
    el.querySelector('[data-x]').onclick = close; el.querySelector('.ss-bg').onclick = close;
    const board = el.querySelector('.bg-board'), status = el.querySelector('.bg-status'), sub = el.querySelector('.bgp-goal small');
    let st, sel = null, targets = [], last = [], played = [], busy = false, over = p.solved || p.tries_left <= 0, timer = 0, base = 0;
    const info = () => { sub.textContent = p.solved ? `✓ Solved${p.coins ? ` · +${p.coins} Coins` : ''}` : p.tries_left <= 0 ? 'No tries left today' : `${p.tries_left} ${p.tries_left === 1 ? 'try' : 'tries'} left · 🪙 ${p.reward} if you solve it now${Net.token ? '' : ' (sign in to earn)'}`; };
    const reset = () => {
      st = game === 'chess' ? new ZyChess(p.fen) : { st: ZyDraughts.fromFen(p.fen), moves: [] };
      if (game === 'draughts') base = Dcount(st.st, st.st.turn) - Dcount(st.st, -st.st.turn);
      sel = null; targets = []; last = []; played = []; busy = false; draw();
      status.textContent = over ? '' : (game === 'chess' ? 'Find the move that forces mate next turn.' : 'Every reply is forced. Find the shot.');
    };
    const draw = () => drawBoard(board, A, st, { flip: !white, sel, targets, last, chk: A.checkSq(st), numbers: game === 'draughts', onTap: tap });
    async function submit(moves, localOk) {
      busy = true;
      if (!Net.token) {
        status.innerHTML = localOk ? '🎉 Correct! <b>Sign in</b> to earn Coins for daily puzzles.' : '❌ Not quite. Try again.';
        busy = false; if (!localOk) timer = setTimeout(reset, 1400); return;
      }
      try {
        const r = await Net.post('/api/puzzles/solve', { game, moves });
        Object.assign(p, r); info(); over = r.solved || r.tries_left <= 0;
        if (r.correct) { status.innerHTML = `🎉 Correct! +${r.coins} Coins`; if (typeof FX !== 'undefined') FX.sfx('power'); if (Net.refresh) Net.refresh(); }
        else if (!over) { status.textContent = `❌ Not quite — ${r.tries_left} ${r.tries_left === 1 ? 'try' : 'tries'} left`; timer = setTimeout(reset, 1400); }
        else showSolution();
        if (onChange) onChange(p);
      } catch (e) { status.textContent = '❌ ' + e.message; timer = setTimeout(reset, 1400); }
      busy = false;
    }
    function showSolution() {
      reset(); over = true;
      if (game === 'chess') { status.innerHTML = `The answer: <b>${esc(p.solution)}</b>, then mate next move.`; const mv = st.move(p.solution); last = A.lastOf(mv); draw(); }
      else {
        const line = p.solution || []; status.innerHTML = `The answer: <b>${line.map(x => x.join(x.length > 2 || Math.abs(x[0] - x[1]) > 6 ? 'x' : '-')).join(', ')}</b>`;
        let i = 0; const step = () => { if (i >= line.length || !el.isConnected) return; const path = line[i++]; const mv = A.applyAI(st, path); last = A.lastOf(mv); draw(); timer = setTimeout(step, 900); }; step();
      }
    }
    async function tap(sq) {
      if (busy || over || A.turnIsWhite(st) !== white) return;
      const hit = targets.filter(t => t.to === sq);
      if (sel !== null && hit.length) {
        busy = true; const mv = await A.apply(st, hit); busy = false; if (!mv) return;
        last = A.lastOf(mv); sel = null; targets = []; played.push(game === 'chess' ? mv.san : mv.path); draw();
        if (game === 'chess') {
          if (played.length === 1) {
            if (st.isCheckmate()) return submit([played[0], '', ''], false);     // mate in 1 isn't the puzzle's answer
            busy = true; status.textContent = '🤖 Defending…';
            const reply = await think('chess', st.fen(), 3); busy = false;
            if (!reply) return submit(played, false);
            const rm = st.move(reply); played.push(rm.san); last = A.lastOf(rm); draw();
            if (!st.moves().some(m => m.endsWith('#'))) return submit(played.concat(st.moves()[0] || ''), false);   // no mate left: the first move was wrong
            status.textContent = 'Now finish it — checkmate!';
          } else return submit(played, st.isCheckmate());
        } else {
          const s = white ? 1 : -1, ds = st.st, mine = played.length;
          let g = Dgain(ds, s, base); const reps = ZyDraughts.moves(ds);
          if (reps.length && reps[0].caps.length) g = Math.min(...reps.map(x => Dgain(ZyDraughts.play(ds, x), s, base)));
          if (g >= p.gain) return submit(played, true);
          if (reps.length !== 1 || mine >= (p.moves || 3)) return submit(played, false);
          await new Promise(r => setTimeout(r, 450));
          const rm = A.applyAI(st, reps[0].path); last = A.lastOf(rm); draw();
        }
        return;
      }
      if (A.mine(st, sq, white)) { sel = sq; targets = A.targets(st, sq); } else { sel = null; targets = []; }
      draw();
    }
    el.querySelector('[data-act=reset]').onclick = () => { if (!busy) { clearTimeout(timer); if (over) showSolution(); else reset(); } };
    info(); reset(); if (over && p.solution) showSolution();
  }
  async function openPuzzle(game) {
    try { const v = await Net.get('/api/puzzles'); puzzle(game, v[game]); }
    catch (e) { if (typeof toast === 'function') toast('❌ ' + e.message, 'err'); }
  }
  /** Jump straight to a board's Online mode (from the home screen and Arena "1v1 for Coins" buttons). */
  function openOnline(game) {
    if (typeof openGame === 'function') openGame(game);
    setTimeout(() => { mount(game); setMode(game, 'online'); }, 350);
  }
  /** "Your move" counters on the 1v1 buttons. */
  async function refreshTurns() {
    const badges = document.querySelectorAll('.pvp-turns'); if (!badges.length) return;
    let list = [];
    if (Net.token) { try { list = await Net.get('/api/matches'); } catch (e) { list = []; } }
    badges.forEach(b => { const n = list.filter(m => m.game === b.dataset.game && m.your_turn).length; b.hidden = !n; b.textContent = n; b.title = `${n} game${n === 1 ? '' : 's'} waiting for your move`; });
  }
  setTimeout(refreshTurns, 2500); setInterval(() => { if (!document.hidden) refreshTurns(); }, 60000);
  return { open, think, ADAPT, puzzle, openPuzzle, openLink, openOnline, refreshTurns, _G: G };
})();

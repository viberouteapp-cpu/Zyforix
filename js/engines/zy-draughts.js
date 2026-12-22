/* Zyforix draughts — international rules on a 10×10 board (the game played across Nigeria and West Africa).
 *
 * The SAME file runs in the browser (to play) and on the server (to check puzzle answers and match moves).
 *   - 50 dark squares, numbered 1–50 in standard notation; Black starts on 1–20, White on 31–50, White moves first.
 *   - Men move one square diagonally forward and capture forwards and backwards.
 *   - Capturing is compulsory and you must take the most pieces possible (men and kings count the same).
 *   - Captured pieces come off only when the move ends, and no piece can be jumped twice.
 *   - Kings fly: they move and capture along a whole diagonal.
 *   - A man becomes a king only if its move ends on the far row.
 *   - You lose when you have no legal move. Draw by threefold repetition or 25 moves each with only kings
 *     moving and nothing captured.
 * Board: array of 51 (index 0 unused). 1 white man, 2 white king, -1 black man, -2 black king, 0 empty.
 */
(function (root) {
  'use strict';
  const W = 1, B = -1;
  // square n (1..50) → row r (0 top) and column c; and back
  const RC = [null];
  for (let n = 1; n <= 50; n++) { const r = Math.floor((n - 1) / 5), i = (n - 1) % 5; RC.push([r, r % 2 === 0 ? 2 * i + 1 : 2 * i]); }
  const SQ = (r, c) => (r < 0 || r > 9 || c < 0 || c > 9 || (r + c) % 2 === 0) ? 0 : r * 5 + Math.floor(c / 2) + 1;
  const DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  // RAY[n][d] = squares along direction d from n
  const RAY = [null];
  for (let n = 1; n <= 50; n++) RAY.push(DIRS.map(([dr, dc]) => { const out = []; let [r, c] = RC[n]; for (;;) { r += dr; c += dc; const s = SQ(r, c); if (!s) break; out.push(s); } return out; }));

  function init() {
    const b = new Array(51).fill(0);
    for (let n = 1; n <= 20; n++) b[n] = -1;
    for (let n = 31; n <= 50; n++) b[n] = 1;
    return { b, turn: W, quiet: 0, hist: [], ply: 0 };
  }
  const clone = (st) => ({ b: st.b.slice(), turn: st.turn, quiet: st.quiet, hist: st.hist.slice(), ply: st.ply });
  const key = (st) => st.turn + ':' + st.b.slice(1).join(',');

  // ── capture search ─────────────────────────────────────────────────
  function captures(b, from, side) {
    const piece = b[from], king = Math.abs(piece) === 2, out = [];
    const taken = new Set();
    b[from] = 0;   // the moving piece leaves its square for the duration of the search
    (function dfs(at, path, caps) {
      let extended = false;
      for (let d = 0; d < 4; d++) {
        const ray = RAY[at][d];
        if (king) {
          let k = 0;
          while (k < ray.length && b[ray[k]] === 0) k++;
          if (k >= ray.length) continue;
          const v = ray[k];
          if (Math.sign(b[v]) !== -side || taken.has(v)) continue;
          let j = k + 1;
          if (j >= ray.length || b[ray[j]] !== 0) continue;
          taken.add(v);
          for (; j < ray.length && b[ray[j]] === 0; j++) { extended = true; dfs(ray[j], path.concat(ray[j]), caps.concat(v)); }
          taken.delete(v);
        } else {
          if (ray.length < 2) continue;
          const v = ray[0], l = ray[1];
          if (Math.sign(b[v]) !== -side || taken.has(v) || b[l] !== 0) continue;
          taken.add(v); extended = true; dfs(l, path.concat(l), caps.concat(v)); taken.delete(v);
        }
      }
      if (!extended && caps.length) out.push({ from, to: at, path, caps });
    })(from, [from], []);
    b[from] = piece;
    return out;
  }

  function moves(st) {
    const b = st.b, side = st.turn;
    let caps = [], best = 0;
    for (let n = 1; n <= 50; n++) {
      if (Math.sign(b[n]) !== side) continue;
      for (const m of captures(b, n, side)) {
        if (m.caps.length > best) { best = m.caps.length; caps = [m]; } else if (m.caps.length === best) caps.push(m);
      }
    }
    if (best) {
      // the same capture can be found along different paths; keep one per (from, to, captured set)
      const seen = new Set(), uniq = [];
      for (const m of caps) { const k = m.from + '>' + m.to + ':' + m.caps.slice().sort((x, y) => x - y).join(','); if (!seen.has(k)) { seen.add(k); uniq.push(m); } }
      return uniq.map(m => ({ ...m, notation: notate(m, uniq) }));
    }
    const out = [];
    for (let n = 1; n <= 50; n++) {
      const p = b[n]; if (Math.sign(p) !== side) continue;
      for (let d = 0; d < 4; d++) {
        const ray = RAY[n][d];
        if (Math.abs(p) === 2) { for (const s of ray) { if (b[s] !== 0) break; out.push({ from: n, to: s, path: [n, s], caps: [] }); } }
        else { const fwd = side === W ? d < 2 : d >= 2; if (fwd && ray.length && b[ray[0]] === 0) out.push({ from: n, to: ray[0], path: [n, ray[0]], caps: [] }); }
      }
    }
    return out.map(m => ({ ...m, notation: m.from + '-' + m.to }));
  }
  // "28x19" normally; the full path "28x19x8" only when two captures share the same start and end
  function notate(m, all) {
    const amb = all.filter(o => o.from === m.from && o.to === m.to).length > 1;
    return amb ? m.path.join('x') : m.from + 'x' + m.to;
  }

  function play(st, m) {
    const n = clone(st), b = n.b, p = b[m.from];
    b[m.from] = 0;
    for (const c of m.caps) b[c] = 0;
    const lastRow = st.turn === W ? RC[m.to][0] === 0 : RC[m.to][0] === 9;
    b[m.to] = Math.abs(p) === 1 && lastRow ? 2 * st.turn : p;
    n.quiet = (m.caps.length || Math.abs(p) === 1) ? 0 : n.quiet + 1;
    n.turn = -st.turn; n.ply = st.ply + 1;
    n.hist.push(key(n));
    if (n.hist.length > 120) n.hist.shift();
    return n;
  }
  /** Find a legal move from what a player typed or tapped: notation ("32-28", "28x19", "28x19x8") or {from,to}. */
  function find(st, want) {
    const ms = moves(st);
    if (typeof want === 'string') {
      const w = want.trim();
      const exact = ms.find(m => m.notation === w || m.path.join('x') === w);
      if (exact) return exact;
      const parts = w.split(/[-x]/).map(Number);
      const c = ms.filter(m => m.from === parts[0] && m.to === parts[parts.length - 1]);
      return c.length === 1 ? c[0] : null;
    }
    if (want && want.from) {
      const c = ms.filter(m => m.from === want.from && m.to === want.to && (!want.path || want.path.join(',') === m.path.join(',')));
      return c.length === 1 ? c[0] : null;
    }
    return null;
  }
  /** 'white' | 'black' (the winner) | 'draw' | null while the game goes on. */
  function result(st, ms) {
    if (!(ms || moves(st)).length) return st.turn === W ? 'black' : 'white';
    if (st.quiet >= 50) return 'draw';
    const k = key(st); if (st.hist.filter(h => h === k).length >= 3) return 'draw';
    return null;
  }

  // ── FEN (PDN style): "W:W31,32,K45:B1,2,K7" ────────────────────────
  function toFen(st) {
    const list = (s) => { const o = []; for (let n = 1; n <= 50; n++) if (Math.sign(st.b[n]) === s) o.push((Math.abs(st.b[n]) === 2 ? 'K' : '') + n); return o.join(','); };
    return (st.turn === W ? 'W' : 'B') + ':W' + list(W) + ':B' + list(B);
  }
  function fromFen(fen) {
    const b = new Array(51).fill(0), parts = String(fen).trim().split(':');
    const turn = parts[0] === 'B' ? B : W;
    for (const part of parts.slice(1)) {
      const side = part[0] === 'W' ? W : B;
      for (const tok of part.slice(1).split(',').filter(Boolean)) { const k = tok[0] === 'K', n = Number(k ? tok.slice(1) : tok); if (n >= 1 && n <= 50) b[n] = side * (k ? 2 : 1); }
    }
    const st = { b, turn, quiet: 0, hist: [], ply: 0 }; st.hist.push(key(st)); return st;
  }

  // ── computer player: alpha-beta with a simple positional score ─────
  const ADV = [null]; for (let n = 1; n <= 50; n++) ADV.push(RC[n][0]);   // row from the top
  function evaluate(b) {
    let s = 0;
    for (let n = 1; n <= 50; n++) {
      const p = b[n]; if (!p) continue;
      const [r, c] = RC[n], centre = (c >= 3 && c <= 6) ? 4 : 0;
      if (p === 1) s += 100 + (9 - r) * 3 + centre + (r === 9 ? 6 : 0);
      else if (p === -1) s -= 100 + r * 3 + centre + (r === 0 ? 6 : 0);
      else s += p > 0 ? 330 : -330;
    }
    return s;
  }
  function search(st, depth, alpha, beta, deadline, stats) {
    stats.n++;
    const ms = moves(st);
    if (!ms.length) return -100000 + st.ply;          // side to move has lost
    if (depth <= 0 && !ms[0].caps.length) return st.turn * evaluate(st.b);
    if (stats.n % 2048 === 0 && Date.now() > deadline) stats.stop = true;
    if (stats.stop) return 0;
    ms.sort((a, b) => b.caps.length - a.caps.length);
    let best = -Infinity;
    for (const m of ms) {
      const v = -search(play(st, m), depth - (m.caps.length && depth <= 0 ? 0 : 1), -beta, -alpha, deadline, stats);
      if (v > best) best = v;
      if (v > alpha) alpha = v;
      if (alpha >= beta || stats.stop) break;
    }
    return best;
  }
  /** level 1 (easy) … 3 (hard). Easy makes mistakes on purpose; hard thinks deeper and longer. */
  function bestMove(st, level = 2, rand = Math.random) {
    const ms = moves(st); if (!ms.length) return null;
    if (ms.length === 1) return ms[0];
    const cfg = [null, { depth: 2, ms: 250, slip: 0.3 }, { depth: 4, ms: 700, slip: 0.08 }, { depth: 8, ms: 1500, slip: 0 }][level] || { depth: 4, ms: 700, slip: 0.08 };
    if (rand() < cfg.slip) return ms[Math.floor(rand() * ms.length)];
    const deadline = Date.now() + cfg.ms;
    let choice = ms[0], scored = ms.map(m => ({ m, v: 0 }));
    for (let d = 1; d <= cfg.depth; d++) {
      const stats = { n: 0, stop: false }, round = [];
      let alpha = -Infinity;
      for (const { m } of scored) {
        const v = -search(play(st, m), d - 1, -Infinity, -alpha, deadline, stats);
        if (stats.stop) break;
        round.push({ m, v }); if (v > alpha) alpha = v;
      }
      if (stats.stop) break;
      round.sort((a, b) => b.v - a.v); scored = round;
      // among equally good moves pick one at random so games don't repeat
      const tol = Math.abs(round[0].v) > 50000 ? 0 : (level === 3 ? 0 : 4);   // a forced win is taken the fastest way
      const top = round.filter(x => x.v >= round[0].v - tol);
      choice = top[Math.floor(rand() * top.length)].m;
    }
    return choice;
  }
  function perft(st, depth) { if (depth === 0) return 1; let n = 0; for (const m of moves(st)) n += perft(play(st, m), depth - 1); return n; }

  root.ZyDraughts = { init, moves, play, find, result, toFen, fromFen, bestMove, evaluate, perft, RC, SQ, W, B };
})(typeof globalThis !== 'undefined' ? globalThis : this);

// Generates the daily puzzle sets: supabase/functions/api/puzzles.json
//   chess:    "mate in 2": exactly one first move forces mate next move against every defence, and no mate in 1 exists.
//   draughts: "shots" (international 10×10): a line where every reply is forced (one legal move) and you finish
//             with at least 2 pieces more than you started; the first move is the only one that does it.
// Positions come from computer self-play. Run: node tools/gen_puzzles.js [count]
global.window = global;
require('../js/vendor/chess.js'); require('../js/engines/zy-chess-ai.js'); require('../js/engines/zy-draughts.js');
const fs = require('fs');
const WANT = Number(process.argv[2] || 400), MODE = process.argv[4] || 'both', OUT = process.argv[5] || (__dirname + '/../supabase/functions/api/puzzles.json');
let seed = Number(process.argv[3] || 12345); const rand = () => { seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9) | 0; seed ^= seed >>> 13; return (seed >>> 0) / 4294967296; };

// ── chess ────────────────────────────────────────────────────────────
const C = global.ZyChess, AI = global.ZyChessAI;
function mateIn1(c) { return c.moves().filter(m => m.endsWith('#')); }
function forcesMate(c, m1) {
  c.move(m1);
  const replies = c.moves();
  let ok = replies.length > 0;               // stalemate or mate-in-1 are not mate-in-2 keys
  for (const r of replies) { c.move(r); const has = c.moves().some(m => m.endsWith('#')); c.undo(); if (!has) { ok = false; break; } }
  c.undo(); return ok;
}
function material(c) { const v = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 }; let s = 0; for (const row of c.board()) for (const p of row) if (p) s += (p.color === 'w' ? 1 : -1) * v[p.type]; return s; }
function chessPuzzles(n) {
  const out = [], seen = new Set();
  for (let game = 0; out.length < n && game < 6000; game++) {
    const c = new C();
    for (let ply = 0; ply < 140 && !c.isGameOver(); ply++) {
      const m = rand() < 0.3 ? c.moves()[Math.floor(rand() * c.moves().length)] : AI.bestMove(c, 1, rand);   // quick, varied games
      c.move(m);
      if (ply < 12 || c.isGameOver() || c.inCheck()) continue;
      const fen = c.fen(), key = fen.split(' ').slice(0, 2).join(' ');
      if (seen.has(key) || mateIn1(c).length) continue;
      const side = c.turn() === 'w' ? 1 : -1, mat = material(c) * side;
      if (mat > 12) continue;                // skip positions that are already hopelessly lopsided
      const keys = c.moves().filter(m1 => forcesMate(c, m1));
      if (keys.length === 1) {
        seen.add(key);
        out.push({ fen, key: keys[0], side: c.turn() === 'w' ? 'white' : 'black' });
        if (out.length % 5 === 0) { console.error('chess', out.length); if (process.env.PARTIAL) fs.writeFileSync(process.env.PARTIAL, JSON.stringify(out)); }
        break;                                // one puzzle per game keeps them varied
      }
    }
  }
  return out;
}

// ── draughts ─────────────────────────────────────────────────────────
const D = global.ZyDraughts;
const count = (st, s) => { let n = 0; for (let i = 1; i <= 50; i++) if (Math.sign(st.b[i]) === s) n += Math.abs(st.b[i]) === 2 ? 3 : 1; return n; };
const diff = (st, s) => count(st, s) - count(st, -s);
/** Best forced gain for side s from st within `left` own moves where every opponent reply is forced. */
function shot(st, s, left, base) {
  let best = { gain: diff(st, s) - base, line: [] };
  if (left === 0) return best;
  for (const m of D.moves(st)) {
    let after = D.play(st, m);
    const res = D.result(after);
    if (res) { const g = res === (s === 1 ? 'white' : 'black') ? 99 : -99; if (g > best.gain) best = { gain: g, line: [m.path] }; continue; }
    const rep = D.moves(after);
    if (rep.length !== 1) { const g = diff(after, s) - base; if (left === 1 && g > best.gain && m.caps.length) best = { gain: g, line: [m.path] }; continue; }
    const back = D.play(after, rep[0]);
    const sub = shot(back, s, left - 1, base);
    if (sub.gain > best.gain) best = { gain: sub.gain, line: [m.path, rep[0].path, ...sub.line] };
  }
  return best;
}
function draughtsPuzzles(n) {
  const out = [], seen = new Set();
  for (let game = 0; out.length < n && game < 20000; game++) {
    let st = D.init();
    for (let ply = 0; ply < 120; ply++) {
      const ms = D.moves(st); if (!ms.length || D.result(st)) break;
      const m = rand() < 0.35 ? ms[Math.floor(rand() * ms.length)] : D.bestMove(st, 1, rand);
      st = D.play(st, m);
      if (ply < 10) continue;
      const fen = D.toFen(st);
      if (seen.has(fen)) continue;
      const s = st.turn, base = diff(st, s), first = D.moves(st);
      if (first.length < 3 || first[0].caps.length) continue;          // the puzzle starts with a quiet (sacrificial) move
      const results = first.map(m => {
        const after = D.play(st, m), rep = D.moves(after);
        if (rep.length !== 1) return { m, gain: -9 };
        const r = shot(D.play(after, rep[0]), s, 2, base);
        return { m, gain: r.gain, line: [m.path, rep[0].path, ...r.line] };
      });
      // a win that the opponent captures straight back doesn't count: look one reply past the end of the line
      for (const r of results) {
        if (r.gain < 2 || r.gain >= 99) continue;
        let end = st; for (const path of r.line) end = D.play(end, D.find(end, { from: path[0], to: path[path.length - 1], path }));
        const reps = D.moves(end);
        if (reps.length && reps[0].caps.length) r.gain = Math.min(...reps.map(x => diff(D.play(end, x), s) - base));
      }
      results.sort((a, b) => b.gain - a.gain);
      if (results[0].gain >= 2 && results[0].gain < 99 && results[1].gain < 1 && results[0].line.length >= 3) {
        seen.add(fen);
        out.push({ fen, line: results[0].line, gain: results[0].gain, side: s === 1 ? 'white' : 'black' });
        if (out.length % 5 === 0) { console.error('draughts', out.length); if (process.env.PARTIAL) fs.writeFileSync(process.env.PARTIAL, JSON.stringify(out)); }
        break;
      }
    }
  }
  return out;
}

const t = Date.now();
const draughts = MODE === 'chess' ? [] : draughtsPuzzles(WANT); console.error('draughts done', draughts.length, Math.round((Date.now() - t) / 1000) + 's');
const chess = MODE === 'draughts' ? [] : chessPuzzles(WANT); console.error('chess done', chess.length, Math.round((Date.now() - t) / 1000) + 's');
fs.writeFileSync(OUT, JSON.stringify({ version: 1, chess, draughts }));

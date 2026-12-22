// Re-checks every daily puzzle in supabase/functions/api/puzzles.json. Run: node tools/check_puzzles.js
//   chess:    the key is the ONLY move that forces mate next turn against every reply, and there's no mate in 1.
//   draughts: the stored line is legal, every reply in it is forced, and it ends >= gain pieces up after any recapture.
global.window = global;
require('../js/vendor/chess.js'); require('../js/engines/zy-draughts.js');
const P = require('../supabase/functions/api/puzzles.json'), C = global.ZyChess, D = global.ZyDraughts;
let bad = 0;
for (const [i, p] of P.chess.entries()) {
  const c = new C(p.fen);
  const forces = (m) => { c.move(m); const reps = c.moves(); let ok = reps.length > 0; for (const r of reps) { c.move(r); if (!c.moves().some(x => x.endsWith('#'))) ok = false; c.undo(); if (!ok) break; } c.undo(); return ok; };
  const keys = c.moves().filter(forces);
  if (c.moves().some(m => m.endsWith('#')) || keys.length !== 1 || keys[0] !== p.key || (c.turn() === 'w') !== (p.side === 'white')) { bad++; console.log('chess', i, 'BAD', p.fen, keys); }
}
const cnt = (st, s) => { let n = 0; for (let i = 1; i <= 50; i++) if (Math.sign(st.b[i]) === s) n += Math.abs(st.b[i]) === 2 ? 3 : 1; return n; };
for (const [i, p] of P.draughts.entries()) {
  let st = D.fromFen(p.fen); const s = st.turn, base = cnt(st, s) - cnt(st, -s); let ok = (s === 1) === (p.side === 'white');
  p.line.forEach((path, k) => {
    if (!ok) return;
    if (k % 2 === 1 && D.moves(st).length !== 1) ok = false;
    const m = D.find(st, { from: path[0], to: path[path.length - 1], path }); if (!m) { ok = false; return; }
    st = D.play(st, m);
  });
  if (ok) { let g = cnt(st, s) - cnt(st, -s) - base; const reps = D.moves(st); if (reps.length && reps[0].caps.length) g = Math.min(...reps.map(x => { const a = D.play(st, x); return cnt(a, s) - cnt(a, -s) - base; })); ok = g >= p.gain; }
  if (!ok) { bad++; console.log('draughts', i, 'BAD', p.fen); }
}
console.log(`chess ${P.chess.length}, draughts ${P.draughts.length}, bad ${bad}`);
process.exit(bad ? 1 : 0);

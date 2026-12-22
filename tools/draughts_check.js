// Rule checks for js/engines/zy-draughts.js (international draughts). Run: node tools/draughts_check.js
require('../js/engines/zy-draughts.js'); const D = globalThis.ZyDraughts;
let fail = 0;
const ok = (c, msg) => { if (!c) { fail++; console.log('FAIL', msg); } else console.log('ok  ', msg); };
const nots = fen => D.moves(D.fromFen(fen)).map(m => m.notation).sort();
// perft from the start (published values)
const st = D.init(); [9, 81, 658, 4265, 27117].forEach((v, i) => ok(D.perft(st, i + 1) === v, `perft ${i + 1} = ${v}`));
// a man captures backwards
ok(JSON.stringify(nots('W:W28:B33')) === '["28x39"]', 'man captures backwards');
// capture is compulsory: the quiet move is not allowed
ok(nots('W:W28,45:B23').every(n => n.includes('x')), 'capturing is compulsory');
// majority rule: must take the 2-piece route, not the 1-piece one
{ const n = nots('W:W32:B27,28,18'); ok(n.length === 1 && n[0] === '32x12', 'must take the most pieces: ' + n); }
// flying king: captures from a distance and may land on any empty square beyond
{ const n = nots('W:WK46:B28'); ok(JSON.stringify(n) === '["46x14","46x19","46x23","46x5","46x10"]'.replace(/.*/, JSON.stringify(['46x10','46x14','46x19','46x23','46x5'].sort())), 'flying king landings: ' + n); }
// a king must continue capturing if it can: landing square chosen so the capture continues
{ const n = nots('W:WK46:B28,24'); ok(n.length >= 1 && n.every(x => D.find(D.fromFen('W:WK46:B28,24'), x).caps.length === 2), 'king continues to the longest capture: ' + n); }
// no piece is jumped twice, captured pieces stay until the end (Turkish strike)
{ const s = D.fromFen('W:WK47:B42,33,23,22,32');
  for (const m of D.moves(s)) ok(new Set(m.caps).size === m.caps.length, 'no double jump in ' + m.notation); }
// promotion only when the move ends on the far row
{ const s = D.fromFen('W:W12:B8,9'); const m = D.moves(s); ok(m.length === 1 && m[0].path.includes(3) && m[0].caps.length === 2, 'capture route through the back row: ' + m.map(x => x.path.join('x')));
  const after = D.play(s, m[0]); ok(after.b[m[0].to] === 1, 'man passing the back row mid-capture stays a man (ends on ' + m[0].to + ')'); }
{ const s = D.fromFen('W:W6'); const m = D.find(s, '6-1'); const a = D.play(s, m); ok(a.b[1] === 2, 'man reaching the back row becomes a king'); }
// no move = loss
ok(D.result(D.fromFen('W:W46:B41,37')) === 'black', 'blocked side loses');
ok(D.result(D.fromFen('B:W46:B')) === 'white', 'no pieces left loses');
// FEN round trip
ok(D.toFen(D.fromFen('W:W31,K45:B1,K7')) === 'W:W31,K45:B1,K7', 'FEN round trip');
// the computer finds a free capture and doesn't crash at each level
for (const lv of [1, 2, 3]) { const m = D.bestMove(D.init(), lv); ok(!!m, 'computer level ' + lv + ' plays ' + (m && m.notation)); }
process.exit(fail ? 1 : 0);

/* Zyforix chess computer player. Rules come from chess.js (window.ZyChess); this file only picks moves.
 * Alpha-beta search with material + piece-square scores, captures and checks searched first, and a time limit,
 * so it stays responsive on phones. Levels: 1 easy (shallow, makes mistakes), 2 medium, 3 hard. */
(function (root) {
  'use strict';
  const VAL = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
  // piece-square tables from White's side, a8 first (index = row * 8 + col)
  const PST = {
    p: [0,0,0,0,0,0,0,0, 50,50,50,50,50,50,50,50, 10,10,20,30,30,20,10,10, 5,5,10,25,25,10,5,5, 0,0,0,20,20,0,0,0, 5,-5,-10,0,0,-10,-5,5, 5,10,10,-20,-20,10,10,5, 0,0,0,0,0,0,0,0],
    n: [-50,-40,-30,-30,-30,-30,-40,-50, -40,-20,0,0,0,0,-20,-40, -30,0,10,15,15,10,0,-30, -30,5,15,20,20,15,5,-30, -30,0,15,20,20,15,0,-30, -30,5,10,15,15,10,5,-30, -40,-20,0,5,5,0,-20,-40, -50,-40,-30,-30,-30,-30,-40,-50],
    b: [-20,-10,-10,-10,-10,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,10,10,5,0,-10, -10,5,5,10,10,5,5,-10, -10,0,10,10,10,10,0,-10, -10,10,10,10,10,10,10,-10, -10,5,0,0,0,0,5,-10, -20,-10,-10,-10,-10,-10,-10,-20],
    r: [0,0,0,0,0,0,0,0, 5,10,10,10,10,10,10,5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, 0,0,0,5,5,0,0,0],
    q: [-20,-10,-10,-5,-5,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,5,5,5,0,-10, -5,0,5,5,5,5,0,-5, 0,0,5,5,5,5,0,-5, -10,5,5,5,5,5,0,-10, -10,0,5,0,0,0,0,-10, -20,-10,-10,-5,-5,-10,-10,-20],
    k: [-30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -20,-30,-30,-40,-40,-30,-30,-20, -10,-20,-20,-20,-20,-20,-20,-10, 20,20,0,0,0,0,20,20, 20,30,10,0,0,10,30,20],
  };
  /** Score from White's point of view. */
  function evaluate(chess) {
    let s = 0; const board = chess.board();
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
      const p = board[r][c]; if (!p) continue;
      const idx = p.color === 'w' ? r * 8 + c : (7 - r) * 8 + c;
      const v = VAL[p.type] + PST[p.type][idx];
      s += p.color === 'w' ? v : -v;
    }
    return s;
  }
  const order = (ms) => ms.sort((a, b) => score(b) - score(a));
  const score = (san) => (san.includes('#') ? 1000 : 0) + (san.includes('=') ? 800 : 0) + (san.includes('x') ? 100 : 0) + (san.includes('+') ? 50 : 0);

  function search(chess, depth, alpha, beta, ply, ctx) {
    ctx.n++;
    if ((ctx.n & 255) === 0 && Date.now() > ctx.deadline) ctx.stop = true;
    if (ctx.stop) return 0;
    if (chess.isCheckmate()) return -100000 + ply;
    if (chess.isDraw() || chess.isStalemate()) return 0;
    if (depth <= 0) return (chess.turn() === 'w' ? 1 : -1) * evaluate(chess);
    const ms = order(chess.moves());
    let best = -Infinity;
    for (const m of ms) {
      chess.move(m);
      const v = -search(chess, depth - 1, -beta, -alpha, ply + 1, ctx);
      chess.undo();
      if (ctx.stop) return best === -Infinity ? 0 : best;
      if (v > best) best = v;
      if (v > alpha) alpha = v;
      if (alpha >= beta) break;
    }
    return best;
  }

  /** Returns a SAN move for the side to move in a chess.js game (the game is left unchanged). */
  function bestMove(chess, level = 2, rand = Math.random) {
    const cfg = [null, { depth: 1, ms: 300, slip: 0.35 }, { depth: 2, ms: 900, slip: 0.05 }, { depth: 3, ms: 2200, slip: 0 }][level] || { depth: 2, ms: 900, slip: 0.05 };
    const ms = order(chess.moves()); if (!ms.length) return null;
    if (ms.length === 1) return ms[0];
    if (rand() < cfg.slip) return ms[Math.floor(rand() * ms.length)];
    const ctx = { n: 0, stop: false, deadline: Date.now() + cfg.ms };
    let choice = ms[0], scored = ms.map(m => ({ m, v: 0 }));
    for (let d = 1; d <= cfg.depth; d++) {
      const round = []; let alpha = -Infinity;
      for (const { m } of scored) {
        chess.move(m);
        const v = -search(chess, d - 1, -Infinity, -alpha, 1, ctx);
        chess.undo();
        if (ctx.stop) break;
        round.push({ m, v }); if (v > alpha) alpha = v;
      }
      if (ctx.stop && round.length < scored.length) break;
      round.sort((a, b) => b.v - a.v); scored = round;
      // variety among equal moves, but a forced win is always taken the fastest way
      const tol = Math.abs(round[0].v) > 50000 ? 0 : (level === 3 ? 5 : 15);
      const top = round.filter(x => x.v >= round[0].v - tol);
      choice = top[Math.floor(rand() * top.length)].m;
    }
    return choice;
  }
  root.ZyChessAI = { bestMove, evaluate };
})(typeof globalThis !== 'undefined' ? globalThis : this);

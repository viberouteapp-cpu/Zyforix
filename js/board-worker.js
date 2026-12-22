/* Thinks for the computer player off the main thread, so the board stays responsive while it searches. */
self.window = self;
importScripts('/js/vendor/chess.js', '/js/engines/zy-chess-ai.js', '/js/engines/zy-draughts.js');
self.onmessage = (e) => {
  const { id, game, fen, level } = e.data || {};
  let move = null;
  try {
    if (game === 'chess') { const c = new self.ZyChess(fen); move = self.ZyChessAI.bestMove(c, level); }
    else { const st = self.ZyDraughts.fromFen(fen); const m = self.ZyDraughts.bestMove(st, level); move = m && m.path; }
  } catch (err) { move = null; }
  self.postMessage({ id, move });
};

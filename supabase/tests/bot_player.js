// Simple bots that play the engines and return a recorded run (used by tests).
function play(game, seed, style, opts) {
  const Z = ZyEngines, IN = Z.IN, E = Z.games[game], st = E.init(seed >>> 0, opts), inputs = [];
  let r = (seed ^ 0x9e3779b9) >>> 0; const rnd = () => (r = (Math.imul(r, 1664525) + 1013904223) >>> 0) / 4294967296;
  while (!st.over && st.tick < E.MAX_TICKS && inputs.length < 4000) {
    let v = 0;
    if (game === 'snake' && st.wait === 1) {
      const h = st.body[0], f = st.food;
      const dirs = [[0,-1,IN.UP],[1,0,IN.RIGHT],[0,1,IN.DOWN],[-1,0,IN.LEFT]];
      const ok = d => { const x = h[0]+d[0], y = h[1]+d[1];
        return x>=0 && y>=0 && x<20 && y<20 && !st.body.slice(0,-1).some(p=>p[0]===x&&p[1]===y) && !st.walls.some(p=>p[0]===x&&p[1]===y); };
      const o = dirs.filter(ok).sort((a,b)=>(Math.abs(h[0]+a[0]-f[0])+Math.abs(h[1]+a[1]-f[1]))-(Math.abs(h[0]+b[0]-f[0])+Math.abs(h[1]+b[1]-f[1])));
      v = o.length ? o[style % o.length][2] : 0;
    } else if (game === 'tetris') { const x = rnd(); v = x<.05?IN.LEFT:x<.1?IN.RIGHT:x<.13?IN.ROTATE:x<.15?IN.DROP:0; }
    else if (game === 'shooter' && st.pk && st.drops.some(d => d.kind !== 2)) {   // chase helpful pickups
      const d = st.drops.filter(d => d.kind !== 2).sort((a, b) => b.y - a.y)[0]; v = Math.abs(d.x - st.px) < 5 ? 0 : d.x > st.px ? IN.RIGHT : IN.LEFT;
    }
    else if (game === 'shooter') { const x = rnd(); v = x<.45?IN.LEFT:x<.9?IN.RIGHT:0; }
    inputs.push(v); E.step(st, v);
  }
  return JSON.stringify({ rle: Z.encode(inputs), score: st.score, ticks: st.tick });
}

/* Zyforix Arena engines — deterministic, tick-based, integer-only game logic.
 *
 * The SAME file runs in the browser (to play) and on the server (to verify):
 * the server replays the recorded inputs from the same seed and must reach the
 * same score, otherwise the run is rejected. Rules for keeping it deterministic:
 *   - no Math.random, Date, or floats in game state (integers only)
 *   - no Math.sin/cos/sqrt etc. (they can differ between JS engines)
 *   - all randomness comes from the seeded PRNG in the state
 * Rendering lives elsewhere (js/arena.js) and only reads state.
 */
(function (root) {
  'use strict';

  // ── seeded PRNG (mulberry32) ───────────────────────────────────────
  function rngNext(st) {
    let t = (st.rng = (st.rng + 0x6D2B79F5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0);
  }
  function rngInt(st, n) { return rngNext(st) % n; }          // 0..n-1 (n small, bias negligible)

  // Input bits shared by all games
  const IN = { LEFT: 1, RIGHT: 2, UP: 4, DOWN: 8, ROTATE: 16, DROP: 32 };

  // ── SNAKE ──────────────────────────────────────────────────────────
  // 20×20 grid. Moves every `speed` ticks (starts 6 = 300 ms, min 2 = 100 ms).
  // Every 4th food spawns a wall block; golden food every 7th (+50).
  const snake = {
    TICK_MS: 50, MAX_TICKS: 6000, W: 20, H: 20, version: 1,
    init(seed) {
      const st = { rng: seed >>> 0, tick: 0, score: 0, over: false, dir: 1, nextDir: 1,
        body: [[10, 10], [9, 10], [8, 10]], walls: [], food: null, golden: false,
        eaten: 0, speed: 6, wait: 6 };
      snake._food(st);
      return st;
    },
    _free(st, x, y) {
      if (st.body.some(p => p[0] === x && p[1] === y)) return false;
      if (st.walls.some(p => p[0] === x && p[1] === y)) return false;
      if (st.food && st.food[0] === x && st.food[1] === y) return false;
      return true;
    },
    _cell(st) {
      for (let i = 0; i < 400; i++) {
        const x = rngInt(st, snake.W), y = rngInt(st, snake.H);
        if (snake._free(st, x, y)) return [x, y];
      }
      for (let y = 0; y < snake.H; y++) for (let x = 0; x < snake.W; x++) if (snake._free(st, x, y)) return [x, y];
      return null;
    },
    _food(st) {
      st.food = null;
      st.food = snake._cell(st);
      st.golden = st.eaten > 0 && (st.eaten + 1) % 7 === 0;
      if (!st.food) st.over = true;
    },
    // dir: 0 up, 1 right, 2 down, 3 left
    step(st, input) {
      if (st.over) return st;
      st.tick++;
      const want = input & IN.UP ? 0 : input & IN.RIGHT ? 1 : input & IN.DOWN ? 2 : input & IN.LEFT ? 3 : -1;
      if (want >= 0 && want !== (st.dir + 2) % 4) st.nextDir = want;
      if (--st.wait > 0) { if (st.tick >= snake.MAX_TICKS) st.over = true; return st; }
      st.wait = st.speed;
      st.dir = st.nextDir;
      const h = st.body[0];
      const nx = h[0] + [0, 1, 0, -1][st.dir], ny = h[1] + [-1, 0, 1, 0][st.dir];
      const eating = st.food && nx === st.food[0] && ny === st.food[1];
      const tailFree = !eating;   // tail moves away this step unless we grow
      const hitsBody = st.body.some((p, i) => p[0] === nx && p[1] === ny && !(tailFree && i === st.body.length - 1));
      if (nx < 0 || ny < 0 || nx >= snake.W || ny >= snake.H || hitsBody ||
          st.walls.some(p => p[0] === nx && p[1] === ny)) { st.over = true; return st; }
      st.body.unshift([nx, ny]);
      if (eating) {
        st.eaten++;
        st.score += st.golden ? 50 : 10 + Math.min(20, st.body.length >> 2);
        if (st.eaten % 3 === 0 && st.speed > 2) st.speed--;
        if (st.eaten % 4 === 0) { const w = snake._cell(st); if (w) st.walls.push(w); }
        snake._food(st);
      } else st.body.pop();
      if (st.tick >= snake.MAX_TICKS) st.over = true;
      return st;
    },
  };

  // ── TETRIS ─────────────────────────────────────────────────────────
  // 10×20, 7-bag, simple wall kicks, lock delay, gravity speeds up per 10 lines.
  const SHAPES = {
    I: [[0, 1], [1, 1], [2, 1], [3, 1]], O: [[1, 0], [2, 0], [1, 1], [2, 1]],
    T: [[1, 0], [0, 1], [1, 1], [2, 1]], S: [[1, 0], [2, 0], [0, 1], [1, 1]],
    Z: [[0, 0], [1, 0], [1, 1], [2, 1]], J: [[0, 0], [0, 1], [1, 1], [2, 1]],
    L: [[2, 0], [0, 1], [1, 1], [2, 1]],
  };
  const KINDS = ['I', 'O', 'T', 'S', 'Z', 'J', 'L'];
  function rot(cells, kind) {
    if (kind === 'O') return cells.map(c => [c[0], c[1]]);
    const n = kind === 'I' ? 4 : 3;
    return cells.map(c => [n - 1 - c[1], c[0]]);   // rotate clockwise inside an n×n box
  }
  const tetris = {
    TICK_MS: 50, MAX_TICKS: 24000, W: 10, H: 20, version: 1,
    init(seed) {
      const st = { rng: seed >>> 0, tick: 0, score: 0, over: false, lines: 0, level: 0,
        grid: [], bag: [], next: null, cur: null, gravity: 0, lockT: 0, resets: 0, pieces: 0 };
      for (let y = 0; y < 20; y++) st.grid.push(new Array(10).fill(0));
      st.next = tetris._draw(st);
      tetris._spawn(st);
      return st;
    },
    _draw(st) {
      if (!st.bag.length) {
        st.bag = KINDS.slice();
        for (let i = st.bag.length - 1; i > 0; i--) { const j = rngInt(st, i + 1); const t = st.bag[i]; st.bag[i] = st.bag[j]; st.bag[j] = t; }
      }
      return st.bag.pop();
    },
    _spawn(st) {
      const kind = st.next;
      st.next = tetris._draw(st);
      st.cur = { kind, cells: SHAPES[kind].map(c => [c[0], c[1]]), x: 3, y: 0 };
      st.lockT = 0; st.resets = 0; st.pieces++;
      if (!tetris._fits(st, st.cur.cells, st.cur.x, st.cur.y)) st.over = true;
    },
    _fits(st, cells, x, y) {
      for (const c of cells) {
        const gx = x + c[0], gy = y + c[1];
        if (gx < 0 || gx >= 10 || gy >= 20) return false;
        if (gy >= 0 && st.grid[gy][gx]) return false;
      }
      return true;
    },
    _gravityTicks(st) { return Math.max(2, 16 - st.level * 2); },
    _lock(st) {
      const id = KINDS.indexOf(st.cur.kind) + 1;
      for (const c of st.cur.cells) { const gy = st.cur.y + c[1]; if (gy < 0) { st.over = true; return; } st.grid[gy][st.cur.x + c[0]] = id; }
      let cleared = 0;
      for (let y = 19; y >= 0; y--) {
        if (st.grid[y].every(v => v)) { st.grid.splice(y, 1); st.grid.unshift(new Array(10).fill(0)); cleared++; y++; }
      }
      if (cleared) {
        st.score += [0, 100, 300, 500, 800][cleared] * (st.level + 1);
        st.lines += cleared;
        st.level = Math.floor(st.lines / 10);
      }
      tetris._spawn(st);
    },
    _grounded(st) { return !tetris._fits(st, st.cur.cells, st.cur.x, st.cur.y + 1); },
    _moved(st) { if (tetris._grounded(st) && st.resets < 15) { st.lockT = 0; st.resets++; } },
    step(st, input) {
      if (st.over) return st;
      st.tick++;
      const c = st.cur;
      if (input & IN.LEFT && tetris._fits(st, c.cells, c.x - 1, c.y)) { c.x--; tetris._moved(st); }
      if (input & IN.RIGHT && tetris._fits(st, c.cells, c.x + 1, c.y)) { c.x++; tetris._moved(st); }
      if (input & IN.ROTATE) {
        const r = rot(c.cells, c.kind);
        for (const k of [0, -1, 1, -2, 2]) {
          if (tetris._fits(st, r, c.x + k, c.y)) { c.cells = r; c.x += k; tetris._moved(st); break; }
        }
      }
      if (input & IN.DROP) {
        let d = 0;
        while (tetris._fits(st, c.cells, c.x, c.y + 1)) { c.y++; d++; }
        st.score += d * 2;
        tetris._lock(st);
        if (st.tick >= tetris.MAX_TICKS) st.over = true;
        return st;
      }
      if (input & IN.DOWN && tetris._fits(st, c.cells, c.x, c.y + 1)) { c.y++; st.score += 1; st.gravity = 0; }
      if (++st.gravity >= tetris._gravityTicks(st)) {
        st.gravity = 0;
        if (tetris._fits(st, c.cells, c.x, c.y + 1)) c.y++;
      }
      if (tetris._grounded(st)) { if (++st.lockT >= 10) tetris._lock(st); } else st.lockT = 0;
      if (st.tick >= tetris.MAX_TICKS) st.over = true;
      return st;
    },
  };

  // ── SHOOTER ────────────────────────────────────────────────────────
  // 360×480 field, auto-fire. Waves of basic / zig-zag / tank enemies; from wave 3
  // some enemies shoot. 3 lives with a short shield after each hit.
  // With opts.pickups (see rulesFor): power-ups fall. One is guaranteed at the start of every even wave (a weapon on
  // waves 2, 6, 10…, a shield on 4, 8, 12…), and 5% of kills drop one at random: shield 30%, weapon 30%, NO AMMO 40%.
  //   shield  → 3 s bubble            weapon → gun level +1 (single, double, spread, rapid), +25 points; a hit costs one level
  //   NO AMMO → guns jammed for 5 s (a trap: dodge it)
  // Without opts the engine is exactly version 1: no extra random draws, so old runs replay unchanged.
  const shooter = {
    TICK_MS: 20, MAX_TICKS: 30000, W: 360, H: 480, version: 1,
    init(seed, opts) {
      const st = { rng: seed >>> 0, tick: 0, score: 0, over: false, lives: 3, shield: 0,
        px: 180, bullets: [], foes: [], shots: [], wave: 0, toSpawn: 0, spawnT: 0, cool: 0, kills: 0, pause: 60,
        pk: !!(opts && opts.pickups), gun: 0, jam: 0, bubble: 0, drops: [], picks: 0 };
      return st;
    },
    _newWave(st) {
      st.wave++; st.toSpawn = 5 + st.wave * 2; st.spawnT = 0;
      if (st.pk && st.wave >= 2 && st.wave % 2 === 0) shooter._drop(st, 40 + rngInt(st, shooter.W - 80), -16, st.wave % 4 === 2 ? 1 : 0);
    },
    _drop(st, x, y, kind) { st.drops.push({ x, y, kind }); },
    _spawnFoe(st) {
      const r = rngInt(st, 100);
      const tankP = Math.min(30, st.wave * 4), zigP = Math.min(40, 10 + st.wave * 4);
      const type = r < tankP ? 2 : r < tankP + zigP ? 1 : 0;
      const w = type === 2 ? 34 : 24;
      st.foes.push({ type, x: 10 + rngInt(st, shooter.W - 20 - w), y: -w, w, h: w,
        hp: type === 2 ? 3 : 1, vx: type === 1 ? (rngInt(st, 2) ? 2 : -2) : 0,
        vy: type === 2 ? 1 : 2 + (st.wave > 4 ? 1 : 0), fire: 40 + rngInt(st, 80) });
    },
    step(st, input) {
      if (st.over) return st;
      st.tick++;
      // player
      if (input & IN.LEFT) st.px = Math.max(16, st.px - 6);
      if (input & IN.RIGHT) st.px = Math.min(shooter.W - 16, st.px + 6);
      if (st.shield > 0) st.shield--;
      if (st.bubble > 0) st.bubble--;
      if (st.jam > 0) { st.jam--; if (st.cool > 0) st.cool--; }
      else if (--st.cool <= 0) {
        const y = shooter.H - 56;
        if (st.gun === 0) { st.cool = 8; st.bullets.push({ x: st.px - 2, y }); }
        else if (st.gun === 1) { st.cool = 8; st.bullets.push({ x: st.px - 9, y }, { x: st.px + 5, y }); }
        else { st.cool = st.gun >= 3 ? 6 : 8; st.bullets.push({ x: st.px - 2, y }, { x: st.px - 8, y, vx: -2 }, { x: st.px + 4, y, vx: 2 }); }
      }
      for (const b of st.bullets) { b.y -= 10; if (b.vx) b.x += b.vx; }
      st.bullets = st.bullets.filter(b => b.y > -12);
      // waves
      if (st.pause > 0) { st.pause--; if (st.pause === 0) shooter._newWave(st); }
      else if (st.toSpawn > 0 && ++st.spawnT >= Math.max(12, 40 - st.wave * 3)) { st.spawnT = 0; st.toSpawn--; shooter._spawnFoe(st); }
      else if (st.toSpawn === 0 && st.foes.length === 0) { st.score += 50 * st.wave; st.pause = 90; }
      // enemies
      const pyTop = shooter.H - 52, pyBot = shooter.H - 20;
      for (const f of st.foes) {
        f.y += f.vy; f.x += f.vx;
        if (f.x < 4 || f.x + f.w > shooter.W - 4) f.vx = -f.vx;
        if (st.wave >= 3 && f.type !== 1 && --f.fire <= 0) { f.fire = 90 + rngInt(st, 90); st.shots.push({ x: f.x + (f.w >> 1) - 2, y: f.y + f.h }); }
      }
      for (const s of st.shots) s.y += 5;
      st.shots = st.shots.filter(s => s.y < shooter.H + 10);
      // bullets vs enemies
      for (const b of st.bullets) {
        for (const f of st.foes) {
          if (f.hp > 0 && b.y < f.y + f.h && b.y + 10 > f.y && b.x + 4 > f.x && b.x < f.x + f.w) {
            f.hp--; b.y = -100;
            if (f.hp === 0) {
              st.score += [10, 15, 30][f.type]; st.kills++;
              if (st.pk && rngInt(st, 100) < 5) { const k = rngInt(st, 100); shooter._drop(st, f.x + (f.w >> 1), f.y + (f.h >> 1), k < 30 ? 0 : k < 60 ? 1 : 2); }
            }
            break;
          }
        }
      }
      // falling pickups
      if (st.pk && st.drops.length) {
        for (const d of st.drops) {
          d.y += 2;
          if (d.y + 10 > pyTop && d.y - 10 < pyBot && Math.abs(d.x - st.px) < 22) {
            d.y = shooter.H + 100; st.picks++;
            if (d.kind === 0) { st.bubble = 150; st.shield = Math.max(st.shield, 150); }
            else if (d.kind === 1) { st.gun = Math.min(3, st.gun + 1); st.score += 25; }
            else { st.jam = 250; }
          }
        }
        st.drops = st.drops.filter(d => d.y < shooter.H + 20);
      }
      // hits on player
      let hit = false;
      for (const f of st.foes) {
        if (f.hp > 0 && f.y + f.h > pyTop && f.y < pyBot && f.x < st.px + 14 && f.x + f.w > st.px - 14) { hit = true; f.hp = 0; }
        if (f.hp > 0 && f.y > shooter.H) { f.hp = 0; st.score = Math.max(0, st.score - 5); }   // leaked
      }
      for (const s of st.shots) {
        if (s.y + 8 > pyTop && s.y < pyBot && s.x + 4 > st.px - 12 && s.x < st.px + 12) { hit = true; s.y = shooter.H + 100; }
      }
      st.foes = st.foes.filter(f => f.hp > 0);
      if (hit && st.shield === 0) { st.lives--; st.shield = 75; if (st.pk) st.gun = Math.max(0, st.gun - 1); if (st.lives <= 0) st.over = true; }
      if (st.tick >= shooter.MAX_TICKS) st.over = true;
      return st;
    },
  };

  const games = { snake, tetris, shooter };

  // ── input recording (run-length encoded) ──────────────────────────
  function encode(perTick) {
    const out = [];
    for (const v of perTick) {
      const last = out[out.length - 1];
      if (last && last[0] === v) last[1]++; else out.push([v, 1]);
    }
    return out;
  }

  /** Replay a recorded run. Returns null if the input is malformed. */
  function replay(name, seed, rle, opts) {
    const E = games[name];
    if (!E || !Array.isArray(rle)) return null;
    let total = 0;
    for (const p of rle) {
      if (!Array.isArray(p) || p.length !== 2) return null;
      const v = p[0], n = p[1];
      if (!Number.isInteger(v) || v < 0 || v > 127 || !Number.isInteger(n) || n < 1) return null;
      total += n;
      if (total > E.MAX_TICKS) return null;
    }
    const st = E.init(seed >>> 0, opts);
    for (const p of rle) for (let i = 0; i < p[1] && !st.over; i++) E.step(st, p[0]);
    return { score: st.score, ticks: st.tick, over: st.over, version: E.version,
      extra: { lines: st.lines, wave: st.wave, eaten: st.eaten } };
  }

  /** Rule set for a game on a given day (YYYY-MM-DD, UTC). The same answer in the browser and on the server, so a run
   *  is always replayed under the rules it was played with. Arena Shooter pickups start with the 2026-12-23 level. */
  const PICKUPS_FROM = '2026-12-23';
  function rulesFor(game, day) {
    return game === 'shooter' && String(day || '').slice(0, 10) >= PICKUPS_FROM ? { pickups: true } : undefined;
  }

  /** FNV-1a 32-bit: stable string → seed (same in browser and server). */
  function hashSeed(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return h >>> 0;
  }

  root.ZyEngines = { games, IN, replay, encode, hashSeed, rngNext, rulesFor };
})(typeof globalThis !== 'undefined' ? globalThis : this);

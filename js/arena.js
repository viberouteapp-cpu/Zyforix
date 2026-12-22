/* Zyforix Arena — daily challenge, leagues, duels, replays, skins.
 * Plays the deterministic engines in js/engines/zy-engines.js, records one input per
 * tick and sends them to the server, which replays them to verify the score.
 */
'use strict';

const Arena = (() => {
  const Z = window.ZyEngines, IN = Z.IN;
  const GAMES = {
    snake:   { name: 'Snake',   icon: '🐍', how: 'Swipe or arrow keys. Eat, grow, avoid walls — they multiply.' },
    tetris:  { name: 'Tetris',  icon: '🟦', how: '◀ ▶ move · ⟳ rotate · ▼ soft drop · ⤓ hard drop (keys: arrows, Space).' },
    shooter: { name: 'Shooter', icon: '🎯', how: 'Auto-fire. Drag or ◀ ▶ to move. Grab S shields and W weapon upgrades, dodge the red ✕ (no ammo).' },
  };
  const SKIN = {
    snake_classic: { bg: '#05090f', grid: '#0b1622', head: '#00ff9d', body: ['#00e08a', '#00995e'], food: '#ff4466', gold: '#f5c842', wall: '#4a5568' },
    snake_neon:    { bg: '#07020f', grid: '#160a26', head: '#ff4fd8', body: ['#b44fff', '#4f7bff'], food: '#00e5ff', gold: '#f5c842', wall: '#3b2a55' },
    snake_gold:    { bg: '#0d0a02', grid: '#1d1606', head: '#fff1a8', body: ['#f5c842', '#a8790a'], food: '#ff6b35', gold: '#ffffff', wall: '#5a4a20' },
    snake_pixel:   { bg: '#020a0f', grid: '#0a1a22', head: '#ffffff', body: 'rainbow', food: '#ff4466', gold: '#f5c842', wall: '#2f4f5f' },
    ship_classic:  { bg: '#03060b', ship: '#00e5ff', trim: '#ffffff', bullet: '#00e5ff', star: '#1c2a3a' },
    ship_crimson:  { bg: '#0b0305', ship: '#ff4466', trim: '#ffd0d8', bullet: '#ff8c00', star: '#2a1218' },
    ship_stealth:  { bg: '#050505', ship: '#4a5568', trim: '#00ff9d', bullet: '#00ff9d', star: '#161a1f' },
    ship_aurora:   { bg: '#020812', ship: '#b44fff', trim: '#00ff9d', bullet: '#f5c842', star: '#16203a' },
    tetris_classic: { bg: '#05090f', grid: '#0d1520', cells: ['#00e5ff', '#f5c842', '#b44fff', '#00ff9d', '#ff4466', '#4f7bff', '#ff8c00'] },
    tetris_pastel:  { bg: '#0d0b12', grid: '#1a1724', cells: ['#9ad7ff', '#ffe59a', '#d4a5ff', '#a5ffcf', '#ffa5b8', '#a5b8ff', '#ffc89a'] },
    tetris_retro:   { bg: '#0f380f', grid: '#1e4d1e', cells: ['#9bbc0f', '#8bac0f', '#9bbc0f', '#8bac0f', '#9bbc0f', '#8bac0f', '#9bbc0f'] },
    tetris_galaxy:  { bg: '#030212', grid: '#0f0c2a', cells: ['#7df9ff', '#fff27d', '#c77dff', '#7dffb0', '#ff7da8', '#7d9dff', '#ffb37d'] },
    snake_plasma:  { bg: '#020414', grid: '#0a1030', head: '#7df9ff', body: ['#2ef2ff', '#7c5cff'], food: '#ff3fb4', gold: '#ffc94a', wall: '#26306a' },
    snake_royal:   { bg: '#0b0516', grid: '#1a0c2c', head: '#ffd76a', body: ['#b44fff', '#ffc94a'], food: '#3dffa8', gold: '#ffffff', wall: '#4a2a66' },
    ship_nova:     { bg: '#02030f', ship: '#7df9ff', trim: '#ffffff', bullet: '#c77dff', star: '#1a1f44' },
    ship_phoenix:  { bg: '#0f0402', ship: '#ff8a3d', trim: '#ffd76a', bullet: '#ff3fb4', star: '#2a1408' },
    tetris_neon:   { bg: '#04020c', grid: '#120a26', cells: ['#2ef2ff', '#ff3fb4', '#3dffa8', '#ffc94a', '#7c5cff', '#ff8a3d', '#7df9ff'] },
    tetris_sunset: { bg: '#120418', grid: '#24092e', cells: ['#ff6b9a', '#ffb86b', '#ffe66b', '#c77dff', '#ff8a3d', '#ff3fb4', '#7c5cff'] },
  };
  const DEFAULT_SKIN = { snake: 'snake_classic', shooter: 'ship_classic', tetris: 'tetris_classic' };

  let daily = null, league = null, duels = [], cfg = null;
  let cur = null;            // active run or replay
  let tab = 'snake';         // leaderboard tab

  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTime = (s) => { s = Math.max(0, s | 0); const h = s / 3600 | 0, m = (s % 3600) / 60 | 0; return h ? `${h}h ${m}m` : `${m}m ${s % 60}s`; };
  const inTg = () => !!(window.Telegram && Telegram.WebApp && Telegram.WebApp.initData);
  const skinFor = (game) => SKIN[(S.equipped || {})[game]] || SKIN[DEFAULT_SKIN[game]];

  // ── data ───────────────────────────────────────────────────────────
  async function refresh() {
    try {
      daily = await api('/api/daily-challenge', { auth: !!Net.token });
      if (Net.token) {
        [league, duels] = await Promise.all([api('/api/league'), api('/api/duels')]);
      } else { league = null; duels = []; }
      if (!cfg) cfg = Net.cfg || await api('/api/config', { auth: false });
    } catch (e) { console.warn('arena refresh', e); }
    render();
  }

  // ── render panels ──────────────────────────────────────────────────
  function render() {
    renderCards(); renderBoard(); renderLeague(); renderDuels(); renderSkins(); renderStore();
    const ends = $('arena-ends'); if (ends && daily) ends.textContent = fmtTime(daily.ends_in);
  }

  function renderCards() {
    const box = $('arena-cards'); if (!box) return;
    box.innerHTML = '';
    for (const [g, meta] of Object.entries(GAMES)) {
      const d = (daily && daily.games[g]) || {};
      const left = d.attempts_left ?? (daily ? daily.attempts : 3);
      const card = document.createElement('div');
      card.className = 'arena-card';
      card.innerHTML = `
        <div class="ac-top"><span class="ac-icon">${meta.icon}</span><span class="ac-name">${meta.name}</span>
          <span class="ac-players">${d.players || 0} playing</span></div>
        <div class="ac-stats">
          <div><span>BEST</span><b>${d.best ?? '—'}</b></div>
          <div><span>RANK</span><b>${d.rank ? '#' + d.rank : '—'}</b></div>
          <div><span>TRIES</span><b>${Net.token ? left + '/' + (daily ? daily.attempts : 3) : '—'}</b></div>
        </div>
        <div class="ac-how">${esc(meta.how)}</div>`;
      const play = document.createElement('button');
      play.className = 'action-btn'; play.style.width = '100%';
      play.textContent = left > 0 ? `▶ Play today's ${meta.name}` : '✓ Done for today';
      play.disabled = !!Net.token && left <= 0;
      play.onclick = () => start(g, 'daily');
      const row = document.createElement('div'); row.className = 'ac-row';
      const prac = document.createElement('button'); prac.className = 'action-btn secondary'; prac.textContent = Net.token ? '🎯 Practice' : '🎯 Try it';
      prac.onclick = () => start(g, 'practice');
      const duel = document.createElement('button'); duel.className = 'action-btn secondary'; duel.textContent = '⚔️ Duel';
      duel.onclick = () => createDuel(g);
      row.append(prac, duel);
      card.append(play, row);
      box.appendChild(card);
    }
  }

  function renderBoard() {
    const box = $('arena-board'); if (!box || !daily) return;
    const tabs = Object.entries(GAMES).map(([g, m]) =>
      `<button class="lb-tab ${g === tab ? 'on' : ''}" data-g="${g}">${m.icon} ${m.name}</button>`).join('');
    const rows = (daily.games[tab].top || []).map((r, i) => `
      <tr class="${r.me ? 'me' : ''}"><td>${['🥇', '🥈', '🥉'][i] || '#' + (i + 1)}</td>
        <td>${esc(r.username)} ${typeof Premium !== "undefined" ? Premium.badge(r.tier, r.staff) : ""}</td><td class="sc">${r.score.toLocaleString()}</td>
        <td class="pz">${daily.prizes[i] ? daily.prizes[i] + ' 💎' : ''}</td>
        <td><button class="watch" data-run="${esc(r.run_id)}">▶ watch</button></td></tr>`).join('');
    box.innerHTML = `<div class="lb-tabs">${tabs}</div>
      <table class="arena-table"><thead><tr><th>#</th><th>Player</th><th>Score</th><th>Prize</th><th></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="5" class="empty">No verified scores yet today — be first!</td></tr>'}</tbody></table>
      <div class="arena-note">Top 10 per game win test $FORGE when the day ends (needs ≥ ${daily.min_players} players). Every score here was replayed and verified by the server.</div>`;
    box.querySelectorAll('.lb-tab').forEach(b => b.onclick = () => { tab = b.dataset.g; renderBoard(); });
    box.querySelectorAll('.watch').forEach(b => b.onclick = () => watch(b.dataset.run));
  }

  function renderLeague() {
    const box = $('arena-league'); if (!box) return;
    if (!Net.token) { box.innerHTML = '<div class="arena-note">Sign in to join a weekly league.</div>'; return; }
    if (!league) return;
    const tiers = league.tiers.map((t, i) => `<span class="tier ${i === league.tier ? 'on' : ''}">${t}</span>`).join('<span class="tarrow">›</span>');
    let body;
    if (!league.joined) body = '<div class="arena-note">Play any daily challenge to join this week\'s group of 30.</div>';
    else {
      const n = league.standings.length;
      body = '<table class="arena-table"><tbody>' + league.standings.map(r => {
        const zone = r.rank <= league.promote && r.points > 0 ? 'up' : (league.demote && n >= 10 && r.rank > n - league.demote ? 'down' : '');
        return `<tr class="${r.me ? 'me' : ''} ${zone}"><td>${r.rank}</td><td>${esc(r.username)}</td>
          <td class="sc">${r.points.toLocaleString()} pts</td><td class="pz">${league.prizes[r.rank - 1] ? league.prizes[r.rank - 1] + ' 💎' : ''}</td></tr>`;
      }).join('') + '</tbody></table>';
    }
    box.innerHTML = `<div class="tiers">${tiers}</div>
      <div class="arena-note">Ends in <b>${fmtTime(league.ends_in)}</b> · top ${league.promote} move up${league.demote ? ' · bottom ' + league.demote + ' move down' : ''} ·
      points = your best daily score per game per day (up to 1,000 each)</div>${body}`;
  }

  function renderDuels() {
    const box = $('arena-duels'); if (!box) return;
    if (!Net.token) { box.innerHTML = ''; return; }
    if (!duels.length) { box.innerHTML = '<div class="arena-note">No duels yet. Press ⚔️ Duel on any game and send the link to a friend.</div>'; return; }
    const w = duels.filter(d => d.status === 'done' && d.you_won).length, l = duels.filter(d => d.status === 'done' && d.you_won === false && d.winner).length,
          t = duels.filter(d => d.status === 'done' && !d.winner).length;
    box.innerHTML = `<div class="arena-note">Record: <b>${w}W · ${l}L · ${t}T</b> (last ${duels.length})</div>` + duels.map(d => {
      const g = GAMES[d.game];
      const vs = d.you === 'creator' ? (d.opponent || (d.kind === 'random' ? 'finding an opponent…' : 'waiting for a friend…')) : d.creator;
      let status = d.status === 'done' ? (d.you_won ? '🏆 You won' : d.winner ? '💀 You lost' : '🤝 Tie')
        : d.status === 'expired' ? '⌛ Expired' : (d[d.you + '_score'] == null ? '▶ Your turn' : '⏳ Their turn');
      const mine = d[d.you + '_score'], theirs = d[(d.you === 'creator' ? 'opponent' : 'creator') + '_score'];
      const pot = d.stake ? `<small class="duel-pot">💰 ${(d.stake * 2).toLocaleString('en-US')}</small>` : '';
      return `<div class="duel-row" data-id="${esc(d.id)}"><span>${d.kind === 'random' ? '🎲' : ''}${g.icon} vs ${esc(vs)} ${pot}</span>
        <span class="sc">${mine ?? '–'} : ${theirs === 'played' ? '?' : theirs ?? '–'}</span><span>${status}</span>
        ${d.views ? `<small>${d.views} 👀</small>` : ''}${d.kind === 'random' && d.status === 'open' ? '' : `<button class="share">${d.status === 'open' ? 'Send' : 'Share'}</button>`}</div>`;
    }).join('');
    box.querySelectorAll('.duel-row').forEach(row => {
      const d = duels.find(x => x.id === row.dataset.id);
      row.onclick = (e) => { if (e.target.classList.contains('share')) shareDuel(d); else if (d.status === 'open' && d[d.you + '_score'] == null) start(d.game, 'duel', d.id); };
    });
  }

  function renderSkins() {
    const box = $('arena-skins'); if (!box || !cfg) return;
    const owned = new Set(S.skinsOwned || []), eq = S.equipped || {};
    box.innerHTML = Object.entries(cfg.skins).map(([sku, s]) => {
      const pal = SKIN[sku] || {};
      const sw = s.game === 'snake' ? [pal.head, ...(Array.isArray(pal.body) ? pal.body : ['#f00', '#0f0'])]
        : s.game === 'shooter' ? [pal.ship, pal.trim, pal.bullet] : (pal.cells || []).slice(0, 4);
      const swatch = sw.map(c => `<i style="background:${c}"></i>`).join('');
      let btn;
      if (eq[s.game] === sku || (!eq[s.game] && sku === DEFAULT_SKIN[s.game])) btn = '<span class="sk-eq">✓ Equipped</span>';
      else if (owned.has(sku)) btn = `<button data-act="equip" data-sku="${sku}">Equip</button>`;
      else if (s.coins) btn = `<button data-act="buy" data-sku="${sku}">🪙 ${s.coins.toLocaleString()}</button>`;
      else if (s.stars) btn = inTg() ? `<button data-act="stars" data-sku="skin:${sku}">⭐ ${s.stars}</button>` : '<span class="sk-lock">⭐ in Telegram</span>';
      else if (s.tier) btn = `<button data-act="tier" data-sku="${sku}">${s.tier === 'vip' ? '👑 VIP' : '✦ Plus'}</button>`;
      else btn = '<span class="sk-lock">⭐ Forge Pass</span>';
      return `<div class="skin"><div class="sw">${swatch}</div><div class="sk-name">${GAMES[s.game].icon} ${esc(s.name)}</div>${btn}</div>`;
    }).join('');
    box.querySelectorAll('button').forEach(b => b.onclick = () => b.dataset.act === 'tier' ? (typeof openGame === 'function' && openGame('premium')) : skinAction(b.dataset.act, b.dataset.sku));
  }

  function renderStore() {
    const box = $('arena-store'); if (!box || !cfg) return;
    if (!inTg()) {
      box.innerHTML = '<div class="arena-note">⭐ Memberships, Coin packs and skins can also be bought with Telegram Stars — open Zyforix in <a href="https://t.me/ZyforixGameBot" target="_blank" rel="noopener">@ZyforixGameBot</a>.</div>';
      return;
    }
    const prods = Object.entries(cfg.star_products).filter(([k]) => !k.startsWith('skin:'));
    box.innerHTML = prods.map(([k, p]) => `<div class="store-item"><b>${esc(p.title)}</b><span>${esc(p.description)}</span>
      <button data-sku="${k}">⭐ ${p.stars}</button></div>`).join('') +
      (S.passUntil > Date.now() ? `<div class="arena-note">⭐ Membership active until ${new Date(S.passUntil).toLocaleDateString()}</div>` : '');
    box.querySelectorAll('button').forEach(b => b.onclick = () => buyStars(b.dataset.sku));
  }

  async function skinAction(act, sku) {
    if (!Net.requireLogin()) return;
    try {
      if (act === 'buy') { applyServerState(await Net.post('/api/cosmetics/buy', { sku })); toast('🎨 Skin unlocked & equipped!', 'success'); }
      else if (act === 'equip') { const r = await Net.post('/api/cosmetics/equip', { sku }); S.equipped = r.equipped; toast('🎨 Equipped', 'success'); }
      else if (act === 'stars') return buyStars(sku);
      renderSkins();
    } catch (e) { toast('❌ ' + e.message, 'err'); }
  }

  async function buyStars(sku) {
    if (!Net.requireLogin()) return;
    try {
      const { link } = await Net.post('/api/stars/invoice', { sku });
      Telegram.WebApp.openInvoice(link, (status) => {
        if (status === 'paid') { toast('⭐ Thank you! Delivering…', 'success'); setTimeout(() => Net.refresh(), 2500); }
        else if (status === 'failed') toast('Payment failed', 'err');
      });
    } catch (e) { toast('❌ ' + e.message, 'err'); }
  }

  // ── playing ────────────────────────────────────────────────────────
  async function start(game, mode, duelId, acceptStake) {
    if (cur) return;
    let meta;
    if (!Net.token) {
      if (mode !== 'practice') { Net.requireLogin(); return; }
      // Guests can try practice locally; nothing is submitted or saved.
      meta = { run_id: null, game, mode, seed: (Math.random() * 4294967296) >>> 0, guest: true,
               engine_opts: Z.rulesFor(game, new Date().toISOString().slice(0, 10)) || null };
    } else {
      try { meta = await Net.post('/api/run/start', { game, mode, duel_id: duelId || null, accept_stake: !!acceptStake }); if (acceptStake && Net.refresh) Net.refresh(); }
      catch (e) { return toast('❌ ' + e.message, 'err'); }
    }
    openOverlay();
    const E = Z.games[game];
    cur = { kind: 'run', meta, game, E, st: E.init(meta.seed, meta.engine_opts || undefined), inputs: [], queue: [], held: 0, acc: 0, last: 0,
            raf: 0, countdown: 3, dasDir: 0, dasT: 0, pointerX: null, done: false };
    setHud(); drawFrame();
    const label = mode === 'daily' ? `TODAY'S ${GAMES[game].name.toUpperCase()}` + (meta.attempts_left != null ? ` · ${meta.attempts_left} tries left after this` : '')
      : mode === 'duel' ? 'DUEL · same level as your opponent' : meta.guest ? 'PRACTICE · guest (not saved)' : 'PRACTICE · random level';
    $('ao-mode').textContent = label;
    $('ao-controls').className = 'ao-controls ' + game;
    for (let i = 3; i > 0; i--) { showBanner(String(i)); await sleep(600); if (!cur) return; }
    showBanner('');
    cur.last = performance.now();
    cur.raf = requestAnimationFrame(loop);
  }

  function takeInput() {
    const g = cur.game;
    if (g === 'snake') return cur.queue.shift() || 0;
    if (g === 'tetris') {
      let v = cur.queue.shift() || 0;
      if (cur.held & IN.DOWN) v |= IN.DOWN;
      if (cur.dasDir && ++cur.dasT > 4 && cur.dasT % 2 === 0) v |= cur.dasDir;   // auto-repeat when holding
      return v;
    }
    // shooter: held keys, or steer toward the finger
    let v = cur.held & (IN.LEFT | IN.RIGHT);
    if (cur.pointerX != null) {
      const px = cur.st.px;
      if (cur.pointerX < px - 6) v = IN.LEFT; else if (cur.pointerX > px + 6) v = IN.RIGHT; else v = 0;
    }
    return v;
  }

  function loop(now) {
    if (!cur || cur.done) return;
    const tick = cur.E.TICK_MS;
    cur.acc += Math.min(250, now - cur.last);
    cur.last = now;
    while (cur.acc >= tick && !cur.st.over) {
      if (cur.kind === 'replay' && cur.replayDone()) break;
      const v = cur.kind === 'replay' ? cur.replayNext() : takeInput();
      if (cur.kind === 'run') cur.inputs.push(v);
      cur.E.step(cur.st, v);
      cur.acc -= tick;
      if (cur.st.tick >= cur.E.MAX_TICKS) break;
    }
    drawFrame(); setHud();
    if (cur.st.over || (cur.kind === 'replay' && cur.replayDone())) return finish();
    cur.raf = requestAnimationFrame(loop);
  }

  document.addEventListener('visibilitychange', () => { if (cur) cur.last = performance.now(); });   // pause, don't fast-forward

  async function finish(quit) {
    if (!cur || cur.done) return;
    cur.done = true;
    cancelAnimationFrame(cur.raf);
    // let explosions / particles play out for ~1s after the run ends
    { const me = cur; let n = 0; const tail = () => { if (cur !== me || n++ > 60) return; drawFrame(); requestAnimationFrame(tail); }; requestAnimationFrame(tail); }
    if (cur.kind === 'replay') { showBanner('REPLAY END'); return; }
    showBanner(quit ? 'ENDED' : 'GAME OVER');
    const { meta, st } = cur;
    if (meta.guest) {
      $('ao-result').style.display = 'block';
      $('ao-result').innerHTML = `<div class="res-score">${st.score.toLocaleString()}</div>
        <div class="res-sub">Practice as a guest — not saved</div>
        <p>Connect a wallet or open in Telegram to play today's challenge, climb a league and win test $FORGE.</p>
        <div class="res-btns"><button class="action-btn" onclick="Arena.close();switchToWalletTab()">🔗 Sign in</button>
        <button class="action-btn secondary" onclick="Arena.close()">✕ Close</button></div>`;
      return;
    }
    $('ao-result').innerHTML = '<div class="res-wait">⏳ Verifying your run…</div>';
    $('ao-result').style.display = 'block';
    let r;
    try {
      r = await Net.post('/api/run/finish', { run_id: meta.run_id, score: st.score, inputs: Z.encode(cur.inputs) });
    } catch (e) {
      $('ao-result').innerHTML = `<div class="res-bad">⚠️ ${esc(e.message)}</div><button class="action-btn" onclick="Arena.close()">Close</button>`;
      return;
    }
    showResult(r);
    if (r.status === 'verified') { S.coins = Number(r.total_coins) + Net.pendingCoins; S.balance = Number(r.balance); if (typeof updateUI === 'function') updateUI(); }
    refresh();
  }

  function showResult(r) {
    const g = GAMES[cur.game], el = $('ao-result');
    if (r.status !== 'verified') {
      el.innerHTML = `<div class="res-bad">❌ Not verified (${esc(r.reason)})</div><p>${esc(r.message || '')}</p>
        <button class="action-btn" onclick="Arena.close()">Close</button>`;
      return;
    }
    const lines = [`<div class="res-score">${r.score.toLocaleString()}</div><div class="res-sub">${g.icon} ${g.name} · ✅ verified</div>`];
    const chips = [`+${Number(r.coins).toLocaleString()} 🪙`];
    if (r.daily) { chips.push(r.daily.new_best ? '🆕 personal best' : `best ${r.daily.best}`); chips.push(`rank #${r.daily.rank} of ${r.daily.players}`); }
    if (r.league && r.league.gained) chips.push(`+${r.league.gained} league pts`);
    if (r.duel) {
      const st = r.duel.stake || 0, fc = n => n.toLocaleString('en-US');
      chips.push(r.duel.status === 'done' ? (r.duel.you_won ? '🏆 Duel won!' + (st ? ` +${fc(st * 2)} Coins pot` : '') : r.duel.winner ? '💀 Duel lost' + (st ? ` −${fc(st)} Coins` : '') : '🤝 Duel tied' + (st ? ' · stakes returned' : ''))
        : '⏳ waiting for opponent' + (st ? ` · 💰 ${fc(st)} on it` : ''));
      if (r.duel.status === 'done' && st && Net.refresh) Net.refresh();
    }
    lines.push(`<div class="res-chips">${chips.map(c => `<span>${c}</span>`).join('')}</div>`);
    el.innerHTML = lines.join('') + `<div class="res-btns">
      <button class="action-btn" id="res-share">📣 Share</button>
      ${r.mode === 'duel' ? '' : '<button class="action-btn secondary" id="res-duel">⚔️ Challenge a friend</button>'}
      <button class="action-btn secondary" id="res-again">${r.mode === 'daily' ? '🔁 Again' : '🎯 Practice again'}</button>
      <button class="action-btn secondary" onclick="Arena.close()">✕ Close</button></div>`;
    const game = cur.game, mode = r.mode;
    if (r.mode === 'duel' && r.duel) {
      const d = r.duel, waiting = d.status !== 'done';
      $('res-share').textContent = waiting ? (d.you === 'creator' ? '📣 Send challenge' : '📣 Share') : d.you_won ? '🏆 Share your win' : '📣 Share result';
      $('res-share').onclick = () => ShareKit.shareDuel(d, r.score);
      if (d.status === 'done' && d.you_won) { FX.confetti(); FX.sfx('win'); FX.haptic('success'); }
      if (waiting && d.you === 'creator') setTimeout(() => ShareKit.shareDuel(d, r.score), 700);
    } else $('res-share').onclick = () => shareScore(game, r);
    if ($('res-duel')) $('res-duel').onclick = () => { close(); createDuel(game); };
    $('res-again').onclick = () => { close(); start(game, mode === 'daily' ? 'daily' : 'practice'); };
  }

  // ── replays ────────────────────────────────────────────────────────
  async function watch(runId) {
    if (cur) return;
    let rep;
    try { rep = await api('/api/replay/' + encodeURIComponent(runId), { auth: false }); }
    catch (e) { return toast('❌ ' + e.message, 'err'); }
    openOverlay();
    const E = Z.games[rep.game];
    let i = 0, n = 0;
    const inputs = rep.inputs;
    cur = { kind: 'replay', game: rep.game, E, st: E.init(rep.seed, rep.engine_opts || undefined), acc: 0, last: performance.now(), done: false,
      replayNext() { while (i < inputs.length && n >= inputs[i][1]) { i++; n = 0; } if (i >= inputs.length) return 0; n++; return inputs[i][0]; },
      replayDone() { return i >= inputs.length || (i === inputs.length - 1 && n >= inputs[i][1]); } };
    $('ao-mode').textContent = `REPLAY · ${rep.username} · ${rep.score.toLocaleString()} · ${rep.day}`;
    $('ao-controls').className = 'ao-controls hidden';
    cur.raf = requestAnimationFrame(loop);
  }

  // ── duels ──────────────────────────────────────────────────────────
  async function quickMatch() {
    if (!Net.requireLogin()) return;
    const game = document.querySelector('input[name=qm-g]:checked').value, stake = Number(document.querySelector('input[name=qm-s]:checked').value);
    if (stake && typeof S !== 'undefined' && S.coins < stake) return toast(`Not enough Coins — you have ${Math.floor(S.coins).toLocaleString('en-US')}`, 'err');
    const btn = $('qm-go'); btn.disabled = true;
    try {
      const r = await Net.post('/api/quickmatch', { game, stake });
      if (stake && Net.refresh) Net.refresh();
      toast(r.matched ? `🎲 Matched with ${r.duel.creator}! Their score is hidden — beat it.` : '🎲 Set your score — the next player who picks this game and bet plays against it.', 'info');
      start(r.duel.game, 'duel', r.duel.id);
    } catch (e) { toast('❌ ' + e.message, 'err'); }
    finally { btn.disabled = false; }
  }
  if ($('qm-go')) $('qm-go').onclick = quickMatch;

  async function createDuel(game) {
    if (!Net.requireLogin()) return;
    ShareKit.composer(game, d => { toast('⚔️ Challenge created — set your score, then send it!', 'info'); start(d.game, 'duel', d.id); });
  }

  async function shareDuel(d) { ShareKit.shareDuel(d); }

  async function openDuel(id) {
    let d;
    try { d = await api('/api/duel/' + encodeURIComponent(id), { auth: !!Net.token }); }
    catch (e) { return toast('❌ ' + e.message, 'err'); }
    if (typeof switchToArena === 'function') switchToArena();
    const g = GAMES[d.game];
    const box = $('arena-invite');
    if (!box) return;
    box.style.display = 'block';
    if (d.status !== 'open' || d.you === 'creator' && d.creator_score != null || d.you === 'opponent' && d.opponent_score != null) {
      box.innerHTML = `<b>${g.icon} Duel ${esc(d.creator)} vs ${esc(d.opponent || '…')}</b> — ${d.status === 'done' ? `${d.creator_score} : ${d.opponent_score}` : d.status}`;
      return;
    }
    const st = d.stake || 0, fc = n => Number(n).toLocaleString('en-US'), mustMatch = st > 0 && d.you !== 'creator' && d.you !== 'opponent';
    box.innerHTML = `<b>⚔️ ${esc(d.creator)} challenged you to ${g.icon} ${g.name}!</b> ${d.message ? `<i>“${esc(d.message)}”</i> ` : ''}Same level, one attempt each. Their score stays hidden until you play.
      ${st ? `<div class="duel-wager">💰 <b>${fc(st)} Coins</b> on the line. Match it to play, winner takes <b>${fc(st * 2)}</b>. A tie gives both stakes back.</div>` : ''}
      <button class="action-btn" id="accept-duel">${mustMatch ? `Match ${fc(st)} Coins &amp; play` : 'Accept duel'}</button>`;
    $('accept-duel').onclick = () => {
      if (mustMatch && Net.token && typeof S !== 'undefined' && S.coins < st) return toast(`You need ${fc(st)} Coins to accept — you have ${fc(Math.floor(S.coins))}`, 'err');
      box.style.display = 'none'; start(d.game, 'duel', d.id, mustMatch);
    };
  }

  // ── sharing ────────────────────────────────────────────────────────
  async function shareScore(game, r) {
    const g = GAMES[game];
    const rank = r.daily ? ` (rank #${r.daily.rank} of ${r.daily.players})` : '';
    const what = r.mode === 'daily' ? `today's Zyforix ${g.name} challenge` : `Zyforix ${g.name}`;
    await share(`${g.icon} I scored ${r.score.toLocaleString()} on ${what}${rank}. Same level for everyone — beat me!`,
      inTg() ? 'https://t.me/ZyforixGameBot?start=arena' : location.origin + '/?tab=arena');
  }

  async function share(text, url) {
    try {
      if (inTg() && Telegram.WebApp.openTelegramLink) {
        Telegram.WebApp.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`);
      } else if (navigator.share) {
        await navigator.share({ text, url });
      } else {
        await navigator.clipboard.writeText(`${text} ${url}`);
        toast('📋 Copied — paste it to a friend!', 'success');
      }
    } catch (e) { /* user cancelled */ }
  }

  // ── overlay & controls ─────────────────────────────────────────────
  function openOverlay() {
    const o = $('arena-overlay');
    o.style.display = 'flex';
    $('ao-result').style.display = 'none';
    document.body.style.overflow = 'hidden';
    if (inTg()) try { Telegram.WebApp.disableVerticalSwipes && Telegram.WebApp.disableVerticalSwipes(); } catch (e) {}
  }
  function close() {
    if (cur && !cur.done && cur.kind === 'run') {
      if (!confirm('End this run? It still counts as an attempt.')) return;
      finish(true); return;
    }
    if (cur) cancelAnimationFrame(cur.raf);
    cur = null;
    $('arena-overlay').style.display = 'none';
    document.body.style.overflow = '';
    if (inTg()) try { Telegram.WebApp.enableVerticalSwipes && Telegram.WebApp.enableVerticalSwipes(); } catch (e) {}
  }
  function showBanner(t) { const b = $('ao-banner'); b.textContent = t; b.style.display = t ? 'flex' : 'none'; }
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  function press(bit) {
    if (!cur || cur.done || cur.kind !== 'run') return;
    if (cur.game === 'snake') { if (cur.queue.length < 3) cur.queue.push(bit); }
    else if (cur.game === 'tetris') { if (bit !== IN.DOWN && cur.queue.length < 4) cur.queue.push(bit); }
  }
  function hold(bit, on) {
    if (!cur || cur.kind !== 'run') return;
    cur.held = on ? (cur.held | bit) : (cur.held & ~bit);
    if (cur.game === 'tetris' && (bit === IN.LEFT || bit === IN.RIGHT)) { cur.dasDir = on ? bit : 0; cur.dasT = 0; }
  }
  const KEYS = { ArrowLeft: IN.LEFT, a: IN.LEFT, ArrowRight: IN.RIGHT, d: IN.RIGHT, ArrowUp: IN.UP, w: IN.UP, ArrowDown: IN.DOWN, s: IN.DOWN, ' ': IN.DROP, x: IN.ROTATE };
  document.addEventListener('keydown', (e) => {
    if (!cur || cur.kind !== 'run' || cur.done) return;
    let bit = KEYS[e.key];
    if (bit == null) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (cur.game === 'tetris' && bit === IN.UP) bit = IN.ROTATE;
    if (e.repeat) return;
    press(bit); hold(bit, true);
  }, true);
  document.addEventListener('keyup', (e) => {
    if (!cur || cur.kind !== 'run') return;
    let bit = KEYS[e.key]; if (bit == null) return;
    if (cur.game === 'tetris' && bit === IN.UP) bit = IN.ROTATE;
    hold(bit, false);
  }, true);

  function wireControls() {
    document.querySelectorAll('#ao-controls [data-in]').forEach(b => {
      const bit = IN[b.dataset.in];
      const down = (e) => { e.preventDefault(); press(bit); hold(bit, true); };
      const up = (e) => { e.preventDefault(); hold(bit, false); };
      b.addEventListener('pointerdown', down); b.addEventListener('pointerup', up);
      b.addEventListener('pointerleave', up); b.addEventListener('pointercancel', up);
    });
    const cv = $('ao-canvas');
    let sx = 0, sy = 0;
    cv.addEventListener('pointerdown', (e) => {
      sx = e.clientX; sy = e.clientY;
      if (cur && cur.game === 'shooter') cur.pointerX = toGameX(e);
    });
    cv.addEventListener('pointermove', (e) => { if (cur && cur.game === 'shooter' && e.buttons) cur.pointerX = toGameX(e); });
    cv.addEventListener('pointerup', (e) => {
      if (!cur) return;
      if (cur.game === 'shooter') { cur.pointerX = null; return; }
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) { if (cur.game === 'tetris') press(IN.ROTATE); return; }
      if (cur.game === 'snake') press(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? IN.RIGHT : IN.LEFT) : (dy > 0 ? IN.DOWN : IN.UP));
      if (cur.game === 'tetris') press(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? IN.RIGHT : IN.LEFT) : (dy > 0 ? IN.DROP : IN.ROTATE));
    });
    cv.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
  }
  function toGameX(e) { const r = $('ao-canvas').getBoundingClientRect(); return (e.clientX - r.left) / r.width * Z.games.shooter.W; }

  // ── drawing ────────────────────────────────────────────────────────
  const GUNS = ['SINGLE', 'DOUBLE', 'SPREAD', 'RAPID'];
  // pickup look: shield (cyan S), weapon (gold W), NO AMMO trap (red ✕)
  const DROP = [{ c: '#2ef2ff', l: 'S' }, { c: '#ffc94a', l: 'W' }, { c: '#ff4d6d', l: '✕' }];
  function drawDrops(ctx, st, t) {
    st.drops.forEach(d => {
      const k = DROP[d.kind], r = 11 + (FX.reduced ? 0 : Math.sin((t + d.x) / 5) * 1.2);
      FX.glow(ctx, k.c, 14);
      ctx.fillStyle = 'rgba(6,7,26,.85)'; ctx.beginPath(); ctx.arc(d.x, d.y, r, 0, 6.283); ctx.fill();
      ctx.lineWidth = 2.5; ctx.strokeStyle = k.c;
      if (d.kind === 2) ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.arc(d.x, d.y, r, 0, 6.283); ctx.stroke(); ctx.setLineDash([]);
      FX.noGlow(ctx);
      ctx.fillStyle = k.c; ctx.font = '11px "Press Start 2P", monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(k.l, d.x + 0.5, d.y + 1); ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';
    });
  }
  function setHud() {
    if (!cur) return;
    const st = cur.st, h = $('ao-hud');
    const extra = cur.game === 'snake' ? `LENGTH ${st.body.length}` : cur.game === 'tetris' ? `LINES ${st.lines} · LV ${st.level}` :
      `WAVE ${st.wave} · ${'♥'.repeat(Math.max(0, st.lives))}` +
      (st.pk ? (st.jam > 0 ? ' · <b style="color:#ff4d6d">NO AMMO</b>' : ` · ${GUNS[st.gun]}`) : '');
    const secs = Math.floor(st.tick * cur.E.TICK_MS / 1000);
    h.innerHTML = `<span>SCORE <b>${st.score.toLocaleString()}</b></span><span>${extra}</span><span>${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}</span>`;
  }

  // Render-only: reads engine state, never changes it. Effects are triggered by diffing
  // the state between frames (score, food eaten, lines, lives), so verification is untouched.
  function drawFrame() {
    const cv = $('ao-canvas'), st = cur.st, sk = skinFor(cur.game), g = cur.game;
    const dims = g === 'snake' ? [400, 400] : g === 'tetris' ? [300, 400] : [360, 480];
    if (!cur.ctx || cur.dims !== dims.join()) { cur.ctx = FX.hiDPI(cv, dims[0], dims[1], true); cur.dims = dims.join(); cur.fx = FX.world(); cur.prev = null; cur.sf = FX.starfield(360, 480, 90); }
    const ctx = cur.ctx, fx = cur.fx, W = dims[0], H = dims[1], prev = cur.prev, t = st.tick;
    fx.begin(ctx);
    if (g === 'snake') {
      const c = 20;
      FX.backdrop(ctx, W, H, { top: sk.bg, bottom: '#000', cell: c, gridColor: sk.grid });
      st.walls.forEach(w => { FX.rr(ctx, w[0] * c + 1, w[1] * c + 1, c - 2, c - 2, 3); ctx.fillStyle = sk.wall; ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.fillRect(w[0] * c + 3, w[1] * c + 3, c - 6, 3); });
      if (st.food) {
        const fxp = st.food[0] * c + c / 2, fyp = st.food[1] * c + c / 2, pulse = FX.reduced ? 0 : Math.sin(t / 3) * 1.5;
        if (st.golden) FX.draw(ctx, 'star', fxp, fyp, 2 + (pulse > 0 ? 1 : 0), { glow: sk.gold, blur: 16 });
        else FX.draw(ctx, 'apple', fxp, fyp + pulse * .3, 2, { glow: sk.food, blur: 12, pal: { a: sk.food } });
      }
      const n = st.body.length;
      for (let i = n - 1; i >= 0; i--) {
        const p = st.body[i], col = i === 0 ? sk.head : sk.body === 'rainbow' ? `hsl(${(i * 24 + t * 4) % 360},90%,60%)` : mix(sk.body[0], sk.body[1], i / Math.max(1, n - 1));
        const inset = i === 0 ? 1 : 2 + Math.min(3, i / n * 4);
        if (i === 0) FX.glow(ctx, sk.head, 14);
        FX.rr(ctx, p[0] * c + inset, p[1] * c + inset, c - inset * 2, c - inset * 2, i === 0 ? 6 : 5); ctx.fillStyle = col; ctx.fill(); FX.noGlow(ctx);
        if (i === 0) {   // eyes look where the snake is heading
          const dx = [0, 1, 0, -1][st.dir], dy = [-1, 0, 1, 0][st.dir], cx = p[0] * c + c / 2, cy = p[1] * c + c / 2;
          ctx.fillStyle = '#05060f';
          [[-1, 1]].forEach(() => { ctx.fillRect(cx + dx * 4 - dy * 4 - 2, cy + dy * 4 - dx * 4 - 2, 4, 4); ctx.fillRect(cx + dx * 4 + dy * 4 - 2, cy + dy * 4 + dx * 4 - 2, 4, 4); });
        }
      }
      if (prev && st.eaten > prev.eaten && prev.food) {
        const x = prev.food[0] * c + c / 2, y = prev.food[1] * c + c / 2, gain = st.score - prev.score;
        fx.burst(x, y, prev.golden ? [sk.gold, '#fff'] : [sk.food, sk.head], prev.golden ? 26 : 14, 2.6);
        fx.pop(x, y - 8, '+' + gain, prev.golden ? sk.gold : '#fff'); FX.sfx(prev.golden ? 'power' : 'coin'); FX.haptic('light');
        if (prev.golden) fx.flash(sk.gold, .18);
      }
      if (st.over && prev && !prev.over) { const h = st.body[0]; fx.burst(h[0] * c + c / 2, h[1] * c + c / 2, [sk.head, '#fff', FX.C.red], 40, 3.5); fx.shake(10); FX.sfx('over'); FX.haptic('error'); }
    } else if (g === 'tetris') {
      const c = 20;
      FX.backdrop(ctx, W, H, { top: sk.bg, bottom: '#000', grid: false });
      ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(0, 0, 200, 400);
      ctx.strokeStyle = sk.grid; ctx.lineWidth = 1;
      for (let y = 0; y < 20; y++) for (let x = 0; x < 10; x++) ctx.strokeRect(x * c + .5, y * c + .5, c - 1, c - 1);
      st.grid.forEach((row, y) => row.forEach((v, x) => { if (v) block(ctx, x * c, y * c, c, sk.cells[v - 1]); }));
      if (st.cur && !st.over) {
        const k = 'IOTSZJL'.indexOf(st.cur.kind);
        let gy = st.cur.y; while (Z.games.tetris._fits(st, st.cur.cells, st.cur.x, gy + 1)) gy++;
        ctx.strokeStyle = sk.cells[k]; ctx.globalAlpha = .55; ctx.setLineDash([3, 3]);
        st.cur.cells.forEach(p => ctx.strokeRect((st.cur.x + p[0]) * c + 2.5, (gy + p[1]) * c + 2.5, c - 5, c - 5));
        ctx.setLineDash([]); ctx.globalAlpha = 1;
        FX.glow(ctx, sk.cells[k], 10);
        st.cur.cells.forEach(p => { if (st.cur.y + p[1] >= 0) block(ctx, (st.cur.x + p[0]) * c, (st.cur.y + p[1]) * c, c, sk.cells[k]); });
        FX.noGlow(ctx);
      }
      ctx.strokeStyle = 'rgba(155,92,255,.6)'; ctx.lineWidth = 2; ctx.strokeRect(1, 1, 198, 398);
      const lab = (txt, y) => FX.text(ctx, txt, 250, y, { font: '700 9px "Press Start 2P", monospace', color: '#8b93c9', shadow: false });
      const val = (txt, y, col) => FX.text(ctx, txt, 250, y, { font: '700 14px "Press Start 2P", monospace', color: col || '#fff', glow: col });
      lab('NEXT', 22);
      FX.rr(ctx, 214, 34, 72, 52, 8); ctx.fillStyle = 'rgba(255,255,255,.04)'; ctx.fill();
      const nk = 'IOTSZJL'.indexOf(st.next);
      const shapes = { I: [[0, 1], [1, 1], [2, 1], [3, 1]], O: [[1, 0], [2, 0], [1, 1], [2, 1]], T: [[1, 0], [0, 1], [1, 1], [2, 1]],
        S: [[1, 0], [2, 0], [0, 1], [1, 1]], Z: [[0, 0], [1, 0], [1, 1], [2, 1]], J: [[0, 0], [0, 1], [1, 1], [2, 1]], L: [[2, 0], [0, 1], [1, 1], [2, 1]] };
      shapes[st.next].forEach(p => block(ctx, 220 + p[0] * 14, 44 + p[1] * 14, 14, sk.cells[nk]));
      lab('LINES', 112); val(String(st.lines), 132);
      lab('LEVEL', 166); val(String(st.level), 186, FX.C.cyan);
      lab('SCORE', 220); val(st.score.toLocaleString(), 240, FX.C.gold);
      if (prev && st.lines > prev.lines) {
        const n = st.lines - prev.lines, words = ['', 'SINGLE', 'DOUBLE', 'TRIPLE', 'ZYFORIX!'];
        for (let y = 0; y < 20; y++) if (!prev.grid[y].every(v => v) && prev.grid[y].filter(v => v).length >= 7) fx.burst(100, y * c + c / 2, sk.cells, 10, 3, { life: 24 });
        fx.burst(100, 200, sk.cells, 12 * n, 4); fx.pop(100, 180, words[n] || 'LINES!', n >= 4 ? FX.C.gold : FX.C.cyan, { size: n >= 4 ? 16 : 12 });
        fx.pop(100, 206, '+' + (st.score - prev.score), '#fff'); fx.shake(3 + n * 2); fx.flash('#fff', .08 * n);
        FX.sfx(n >= 4 ? 'win' : 'line'); FX.haptic(n >= 4 ? 'heavy' : 'medium');
      } else if (prev && st.pieces > prev.pieces) { FX.sfx('tick'); }
      if (prev && st.level > prev.level) fx.pop(100, 120, 'LEVEL ' + st.level, FX.C.magenta, { size: 14, life: 70 });
      if (st.over && prev && !prev.over) { fx.shake(8); fx.flash(FX.C.red, .25); FX.sfx('over'); FX.haptic('error'); }
    } else {
      ctx.fillStyle = sk.bg; ctx.fillRect(0, 0, W, H);
      cur.sf.draw(ctx, 1 + Math.min(2, st.wave * 0.2));
      // player bullets with trails
      FX.glow(ctx, sk.bullet, 8); ctx.fillStyle = sk.bullet;
      st.bullets.forEach(b => { ctx.fillRect(b.x, b.y, 4, 10); ctx.globalAlpha = .35; ctx.fillRect(b.x + 1, b.y + 10, 2, 8); ctx.globalAlpha = 1; });
      FX.glow(ctx, FX.C.red, 8); ctx.fillStyle = FX.C.red;
      st.shots.forEach(s => { FX.rr(ctx, s.x, s.y, 4, 8, 2); ctx.fill(); });
      FX.noGlow(ctx);
      const spr = ['squid', 'crab', 'saucer'], frame = (t >> 4) & 1;
      st.foes.forEach(f => {
        const sc = f.type === 2 ? 2 : 3, cx = f.x + f.w / 2, cy = f.y + f.h / 2;
        FX.draw(ctx, f.type === 2 ? 'tank' : spr[f.type], cx, cy, f.type === 2 ? 3 : sc, { frame, glow: ['#3dffa8', '#2ef2ff', '#9b5cff'][f.type], blur: 8 });
        if (f.type === 2) { ctx.fillStyle = 'rgba(0,0,0,.5)'; ctx.fillRect(f.x, f.y - 6, f.w, 3); ctx.fillStyle = f.hp > 1 ? FX.C.green : FX.C.red; ctx.fillRect(f.x, f.y - 6, f.w * f.hp / 3, 3); }
      });
      if (st.pk) drawDrops(ctx, st, t);
      const x = st.px, y = H - 40;
      if (!(st.shield > 0 && !(st.bubble > 0) && (t >> 2) % 2)) {
        FX.draw(ctx, 'ship', x, y, 2, { glow: sk.ship, blur: 12, pal: { a: sk.ship === '#4a5568' ? '#7b8aa8' : '#dfe6ff', b: sk.trim, c: sk.ship } });
        if (!FX.reduced) { ctx.fillStyle = (t & 2) ? '#ffc94a' : '#ff7a3d'; ctx.fillRect(x - 2, y + 13, 4, 3 + (t & 3)); }
      }
      if (st.bubble > 0 && !(st.bubble < 45 && (t >> 2) % 2)) {   // pickup shield: a solid bubble that blinks as it runs out
        FX.glow(ctx, '#2ef2ff', 18); ctx.fillStyle = 'rgba(46,242,255,.12)'; ctx.strokeStyle = 'rgba(46,242,255,.9)'; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(x, y, 27, 0, 6.283); ctx.fill(); ctx.stroke(); FX.noGlow(ctx);
      } else if (st.shield > 0 && !(st.bubble > 0)) { ctx.strokeStyle = `rgba(46,242,255,${0.2 + 0.3 * Math.sin(t / 3)})`; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, 22, 0, 6.283); ctx.stroke(); }
      if (st.pk && st.jam > 0) {
        ctx.fillStyle = (t >> 3) % 2 ? '#ff4d6d' : '#ffb3c1'; ctx.font = '8px "Press Start 2P", monospace'; ctx.textAlign = 'center';
        ctx.fillText('NO AMMO', x, y - 30); ctx.textAlign = 'start';
      }
      if (prev) {
        const killed = st.kills - prev.kills;
        if (killed > 0) {
          // find foes that vanished since last frame and explode them where they were
          // foes have no ids: a previous foe "survived" if a same-type foe is still close by
          const gone = prev.foes.filter(f => f.y < H - 30 && !st.foes.some(o => o.type === f.type && Math.abs(o.x - f.x) <= 14 && o.y - f.y >= -1 && o.y - f.y <= 14));
          gone.slice(0, 4).forEach(f => {
            const cx = f.x + f.w / 2, cy = f.y + f.h / 2, col = ['#3dffa8', '#2ef2ff', '#9b5cff'][f.type];
            fx.burst(cx, cy, [col, '#fff', FX.C.gold], f.type === 2 ? 30 : 16, f.type === 2 ? 3.5 : 2.6); fx.pop(cx, cy - 6, '+' + [10, 15, 30][f.type], col);
          });
          if (!cur.combo || t - cur.comboT > 40) cur.combo = 0;
          cur.combo += killed; cur.comboT = t;
          if (cur.combo >= 4 && cur.combo % 4 < killed) fx.pop(W / 2, 90, 'COMBO x' + cur.combo, FX.C.magenta, { size: 14 });
          FX.sfx('boom'); FX.haptic('light'); fx.shake(2);
        }
        if (st.lives < prev.lives) { fx.burst(x, y, [FX.C.red, '#fff', FX.C.gold], 30, 3.5); fx.shake(12); fx.flash(FX.C.red, .3); FX.sfx('hit'); FX.haptic('error'); }
        if (st.wave > prev.wave) { fx.pop(W / 2, H / 2 - 40, 'WAVE ' + st.wave, FX.C.cyan, { size: 18, life: 80, vy: -0.2 }); FX.sfx('power'); }
        if (st.pk && st.picks > prev.picks) {
          if (st.jam > prev.jam) { fx.pop(x, y - 40, 'NO AMMO!', '#ff4d6d', { size: 12 }); fx.flash('#ff4d6d', .18); FX.sfx('hit'); FX.haptic('error'); }
          else if (st.gun > prev.gun) { fx.pop(x, y - 40, GUNS[st.gun] + ' SHOT!', FX.C.gold, { size: 12 }); fx.burst(x, y, [FX.C.gold, '#fff'], 18, 2.4); FX.sfx('power'); FX.haptic('medium'); }
          else { fx.pop(x, y - 40, st.bubble > prev.bubble ? 'SHIELD!' : '+25', FX.C.cyan, { size: 12 }); fx.burst(x, y, [FX.C.cyan, '#fff'], 18, 2.4); FX.sfx('power'); FX.haptic('medium'); }
        }
        if (st.pk && st.gun < prev.gun) fx.pop(x, y - 40, GUNS[st.gun], '#ff9aa8', { size: 10 });
        if (st.over && !prev.over) { fx.burst(x, y, [FX.C.red, FX.C.gold, '#fff'], 60, 4.5); fx.shake(14); FX.sfx('over'); }
      }
    }
    fx.end(ctx, W, H);
    if (g !== 'tetris') FX.vignette(ctx, W, H);
    // snapshot what the effects need for the next frame (cheap: no deep copy of the grid unless tetris)
    cur.prev = { score: st.score, eaten: st.eaten, food: st.food && st.food.slice(), golden: st.golden, over: st.over, lines: st.lines, level: st.level,
                 pieces: st.pieces, grid: g === 'tetris' ? st.grid.map(r => r.slice()) : null, kills: st.kills, lives: st.lives, wave: st.wave,
                 picks: st.picks, gun: st.gun, jam: st.jam, bubble: st.bubble,
                 foes: g === 'shooter' ? st.foes.map(f => ({ x: f.x, y: f.y, w: f.w, h: f.h, type: f.type })) : null };
  }
  function block(ctx, x, y, c, color) {
    FX.rr(ctx, x + 1, y + 1, c - 2, c - 2, 3); ctx.fillStyle = color; ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.32)'; ctx.fillRect(x + 3, y + 2, c - 6, 2);
    ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.fillRect(x + 2, y + c - 4, c - 4, 2);
  }
  function roundRect(ctx, x, y, w, h, r) { FX.rr(ctx, x, y, w, h, r); ctx.fill(); }
  function mix(a, b, t) {
    const p = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
    const A = p(a), B = p(b);
    return `rgb(${A.map((v, i) => Math.round(v + (B[i] - v) * t)).join(',')})`;
  }

  // keep the countdown timers ticking
  setInterval(() => { if (daily) { daily.ends_in--; const e = $('arena-ends'); if (e) e.textContent = fmtTime(daily.ends_in); } }, 1000);

  document.addEventListener('DOMContentLoaded', wireControls);
  if (document.readyState !== 'loading') wireControls();

  return { refresh, start, watch, openDuel, createDuel, close, render, onState: () => { renderSkins(); renderStore(); renderCards(); } };
})();

// Start once login has settled (net.js boots before this file loads).
Net.ready.then(() => {
  const qs = new URLSearchParams(location.search);
  const tg = (window.Telegram && Telegram.WebApp && Telegram.WebApp.initDataUnsafe && Telegram.WebApp.initDataUnsafe.start_param) || '';
  const duel = qs.get('duel') || (tg.startsWith('duel_') ? tg.slice(5) : '');
  Arena.refresh();
  if (duel) Arena.openDuel(duel);
  const match = qs.get('match') || (tg.startsWith('match_') ? tg.slice(6) : '');
  if (match && typeof BoardGames !== 'undefined') setTimeout(() => BoardGames.openLink(match), 600);
  // Inside Telegram (or from a share link) go straight to the Arena instead of the marketing page.
  if (duel || qs.get('tab') === 'arena' || (window.Telegram && Telegram.WebApp && Telegram.WebApp.initData)) {
    const shell = document.getElementById('tab-arena');
    if (shell) setTimeout(() => shell.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
  }
});

function arenaOnState() { if (typeof Arena !== 'undefined') Arena.onState(); }
function switchToArena() {
  const b = [...document.querySelectorAll('.tab-btn')].find(x => x.textContent.includes('Arena'));
  if (b) b.click();
}

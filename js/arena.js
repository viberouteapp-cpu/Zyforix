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
    shooter: { name: 'Shooter', icon: '🎯', how: 'Auto-fire. Drag or ◀ ▶ to move. Survive the waves.' },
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
        <td>${esc(r.username)}</td><td class="sc">${r.score.toLocaleString()}</td>
        <td class="pz">${daily.prizes[i] ? daily.prizes[i] + ' 💎' : ''}</td>
        <td><button class="watch" data-run="${esc(r.run_id)}">▶ watch</button></td></tr>`).join('');
    box.innerHTML = `<div class="lb-tabs">${tabs}</div>
      <table class="arena-table"><thead><tr><th>#</th><th>Player</th><th>Score</th><th>Prize</th><th></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="5" class="empty">No verified scores yet today — be first!</td></tr>'}</tbody></table>
      <div class="arena-note">Top 10 per game win $FORGE when the day ends (needs ≥ ${daily.min_players} players). Every score here was replayed and verified by the server.</div>`;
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
    box.innerHTML = duels.map(d => {
      const g = GAMES[d.game];
      const vs = d.you === 'creator' ? (d.opponent || 'waiting for a friend…') : d.creator;
      let status = d.status === 'done' ? (d.you_won ? '🏆 You won' : d.winner ? '💀 You lost' : '🤝 Tie')
        : d.status === 'expired' ? '⌛ Expired' : (d[d.you + '_score'] == null ? '▶ Your turn' : '⏳ Their turn');
      const mine = d[d.you + '_score'], theirs = d[(d.you === 'creator' ? 'opponent' : 'creator') + '_score'];
      return `<div class="duel-row" data-id="${esc(d.id)}"><span>${g.icon} vs ${esc(vs)}</span>
        <span class="sc">${mine ?? '–'} : ${theirs === 'played' ? '?' : theirs ?? '–'}</span><span>${status}</span>
        ${d.status === 'open' ? '<button class="share">Share</button>' : ''}</div>`;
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
      else btn = '<span class="sk-lock">⭐ Forge Pass</span>';
      return `<div class="skin"><div class="sw">${swatch}</div><div class="sk-name">${GAMES[s.game].icon} ${esc(s.name)}</div>${btn}</div>`;
    }).join('');
    box.querySelectorAll('button').forEach(b => b.onclick = () => skinAction(b.dataset.act, b.dataset.sku));
  }

  function renderStore() {
    const box = $('arena-store'); if (!box || !cfg) return;
    if (!inTg()) {
      box.innerHTML = '<div class="arena-note">⭐ Coin packs and the Forge Pass are sold with Telegram Stars — open Zyforix in <a href="https://t.me/ZyforixGameBot" target="_blank" rel="noopener">@ZyforixGameBot</a>.</div>';
      return;
    }
    const prods = Object.entries(cfg.star_products).filter(([k]) => !k.startsWith('skin:'));
    box.innerHTML = prods.map(([k, p]) => `<div class="store-item"><b>${esc(p.title)}</b><span>${esc(p.description)}</span>
      <button data-sku="${k}">⭐ ${p.stars}</button></div>`).join('') +
      (S.passUntil > Date.now() ? `<div class="arena-note">⭐ Forge Pass active until ${new Date(S.passUntil).toLocaleDateString()}</div>` : '');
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
  async function start(game, mode, duelId) {
    if (cur) return;
    let meta;
    if (!Net.token) {
      if (mode !== 'practice') { Net.requireLogin(); return; }
      // Guests can try practice locally; nothing is submitted or saved.
      meta = { run_id: null, game, mode, seed: (Math.random() * 4294967296) >>> 0, guest: true };
    } else {
      try { meta = await Net.post('/api/run/start', { game, mode, duel_id: duelId || null }); }
      catch (e) { return toast('❌ ' + e.message, 'err'); }
    }
    openOverlay();
    const E = Z.games[game];
    cur = { kind: 'run', meta, game, E, st: E.init(meta.seed), inputs: [], queue: [], held: 0, acc: 0, last: 0,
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
    if (cur.kind === 'replay') { showBanner('REPLAY END'); return; }
    showBanner(quit ? 'ENDED' : 'GAME OVER');
    const { meta, st } = cur;
    if (meta.guest) {
      $('ao-result').style.display = 'block';
      $('ao-result').innerHTML = `<div class="res-score">${st.score.toLocaleString()}</div>
        <div class="res-sub">Practice as a guest — not saved</div>
        <p>Connect a wallet or open in Telegram to play today's challenge, climb a league and win $FORGE.</p>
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
    if (r.duel) chips.push(r.duel.status === 'done' ? (r.duel.you_won ? '🏆 Duel won!' : r.duel.winner ? '💀 Duel lost' : '🤝 Duel tied') : '⏳ waiting for opponent');
    lines.push(`<div class="res-chips">${chips.map(c => `<span>${c}</span>`).join('')}</div>`);
    el.innerHTML = lines.join('') + `<div class="res-btns">
      <button class="action-btn" id="res-share">📣 Share</button>
      ${r.mode === 'duel' ? '' : '<button class="action-btn secondary" id="res-duel">⚔️ Challenge a friend</button>'}
      <button class="action-btn secondary" id="res-again">${r.mode === 'daily' ? '🔁 Again' : '🎯 Practice again'}</button>
      <button class="action-btn secondary" onclick="Arena.close()">✕ Close</button></div>`;
    const game = cur.game, mode = r.mode;
    $('res-share').onclick = () => shareScore(game, r);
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
    cur = { kind: 'replay', game: rep.game, E, st: E.init(rep.seed), acc: 0, last: performance.now(), done: false,
      replayNext() { while (i < inputs.length && n >= inputs[i][1]) { i++; n = 0; } if (i >= inputs.length) return 0; n++; return inputs[i][0]; },
      replayDone() { return i >= inputs.length || (i === inputs.length - 1 && n >= inputs[i][1]); } };
    $('ao-mode').textContent = `REPLAY · ${rep.username} · ${rep.score.toLocaleString()} · ${rep.day}`;
    $('ao-controls').className = 'ao-controls hidden';
    cur.raf = requestAnimationFrame(loop);
  }

  // ── duels ──────────────────────────────────────────────────────────
  async function createDuel(game) {
    if (!Net.requireLogin()) return;
    try {
      const d = await Net.post('/api/duel', { game });
      await shareDuel(d, true);
      start(game, 'duel', d.id);
    } catch (e) { toast('❌ ' + e.message, 'err'); }
  }

  async function shareDuel(d, first) {
    const g = GAMES[d.game];
    const text = `⚔️ I challenge you to a ${g.name} duel on Zyforix! Same level, one try each.`;
    await share(text, (inTg() && d.link_telegram) || d.link_web);
    if (first) toast('Duel link ready — now set your score!', 'info');
  }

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
    box.innerHTML = `<b>⚔️ ${esc(d.creator)} challenged you to ${g.icon} ${g.name}!</b> Same level, one attempt each.
      <button class="action-btn" id="accept-duel">Accept duel</button>`;
    $('accept-duel').onclick = () => { box.style.display = 'none'; start(d.game, 'duel', d.id); };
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
  function setHud() {
    if (!cur) return;
    const st = cur.st, h = $('ao-hud');
    const extra = cur.game === 'snake' ? `LENGTH ${st.body.length}` : cur.game === 'tetris' ? `LINES ${st.lines} · LV ${st.level}` :
      `WAVE ${st.wave} · ${'♥'.repeat(Math.max(0, st.lives))}`;
    const secs = Math.floor(st.tick * cur.E.TICK_MS / 1000);
    h.innerHTML = `<span>SCORE <b>${st.score.toLocaleString()}</b></span><span>${extra}</span><span>${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}</span>`;
  }

  function drawFrame() {
    const cv = $('ao-canvas'), ctx = cv.getContext('2d'), st = cur.st, sk = skinFor(cur.game);
    if (cur.game === 'snake') {
      cv.width = 400; cv.height = 400; const c = 20;
      ctx.fillStyle = sk.bg; ctx.fillRect(0, 0, 400, 400);
      ctx.strokeStyle = sk.grid; ctx.lineWidth = 1;
      for (let i = 1; i < 20; i++) { ctx.beginPath(); ctx.moveTo(i * c, 0); ctx.lineTo(i * c, 400); ctx.moveTo(0, i * c); ctx.lineTo(400, i * c); ctx.stroke(); }
      ctx.fillStyle = sk.wall; st.walls.forEach(w => ctx.fillRect(w[0] * c + 1, w[1] * c + 1, c - 2, c - 2));
      if (st.food) {
        ctx.fillStyle = st.golden ? sk.gold : sk.food; ctx.shadowColor = ctx.fillStyle; ctx.shadowBlur = 12;
        ctx.beginPath(); ctx.arc(st.food[0] * c + c / 2, st.food[1] * c + c / 2, c / 2 - 3, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0;
      }
      const n = st.body.length;
      st.body.forEach((p, i) => {
        ctx.fillStyle = i === 0 ? sk.head : sk.body === 'rainbow' ? `hsl(${(i * 24 + st.tick * 4) % 360},90%,60%)`
          : mix(sk.body[0], sk.body[1], i / Math.max(1, n - 1));
        roundRect(ctx, p[0] * c + 1, p[1] * c + 1, c - 2, c - 2, 5);
      });
    } else if (cur.game === 'tetris') {
      cv.width = 300; cv.height = 400; const c = 20;
      ctx.fillStyle = sk.bg; ctx.fillRect(0, 0, 300, 400);
      ctx.strokeStyle = sk.grid;
      for (let y = 0; y < 20; y++) for (let x = 0; x < 10; x++) ctx.strokeRect(x * c + .5, y * c + .5, c - 1, c - 1);
      st.grid.forEach((row, y) => row.forEach((v, x) => { if (v) block(ctx, x * c, y * c, c, sk.cells[v - 1]); }));
      if (st.cur && !st.over) {
        const k = 'IOTSZJL'.indexOf(st.cur.kind);
        let gy = st.cur.y; while (Z.games.tetris._fits(st, st.cur.cells, st.cur.x, gy + 1)) gy++;
        ctx.globalAlpha = 0.25; st.cur.cells.forEach(p => block(ctx, (st.cur.x + p[0]) * c, (gy + p[1]) * c, c, sk.cells[k])); ctx.globalAlpha = 1;
        st.cur.cells.forEach(p => { if (st.cur.y + p[1] >= 0) block(ctx, (st.cur.x + p[0]) * c, (st.cur.y + p[1]) * c, c, sk.cells[k]); });
      }
      ctx.fillStyle = '#94a3b8'; ctx.font = '12px monospace'; ctx.fillText('NEXT', 220, 24);
      const nk = 'IOTSZJL'.indexOf(st.next);
      const shapes = { I: [[0, 1], [1, 1], [2, 1], [3, 1]], O: [[1, 0], [2, 0], [1, 1], [2, 1]], T: [[1, 0], [0, 1], [1, 1], [2, 1]],
        S: [[1, 0], [2, 0], [0, 1], [1, 1]], Z: [[0, 0], [1, 0], [1, 1], [2, 1]], J: [[0, 0], [0, 1], [1, 1], [2, 1]], L: [[2, 0], [0, 1], [1, 1], [2, 1]] };
      shapes[st.next].forEach(p => block(ctx, 214 + p[0] * 16, 36 + p[1] * 16, 16, sk.cells[nk]));
      ctx.fillStyle = '#94a3b8'; ctx.fillText('LINES', 220, 110); ctx.fillStyle = '#fff'; ctx.fillText(String(st.lines), 220, 128);
      ctx.fillStyle = '#94a3b8'; ctx.fillText('LEVEL', 220, 156); ctx.fillStyle = '#fff'; ctx.fillText(String(st.level), 220, 174);
    } else {
      const W = 360, H = 480; cv.width = W; cv.height = H;
      ctx.fillStyle = sk.bg; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = sk.star;
      for (let i = 0; i < 40; i++) { const x = (i * 97) % W, y = (i * 53 + st.tick * (1 + i % 3)) % H; ctx.fillRect(x, y, 2, 2); }
      ctx.fillStyle = sk.bullet; st.bullets.forEach(b => ctx.fillRect(b.x, b.y, 4, 10));
      ctx.fillStyle = '#ff4466'; st.shots.forEach(s => ctx.fillRect(s.x, s.y, 4, 8));
      st.foes.forEach(f => {
        ctx.fillStyle = ['#ff8c00', '#b44fff', '#ff4466'][f.type];
        if (f.type === 1) { ctx.beginPath(); ctx.moveTo(f.x + f.w / 2, f.y + f.h); ctx.lineTo(f.x, f.y); ctx.lineTo(f.x + f.w, f.y); ctx.fill(); }
        else roundRect(ctx, f.x, f.y, f.w, f.h, 6);
        if (f.type === 2 && f.hp < 3) { ctx.fillStyle = '#fff'; ctx.fillRect(f.x, f.y - 5, f.w * f.hp / 3, 3); }
      });
      if (!(st.shield > 0 && (st.tick >> 2) % 2)) {
        const x = st.px, y = H - 40;
        ctx.fillStyle = sk.ship; ctx.beginPath(); ctx.moveTo(x, y - 18); ctx.lineTo(x - 15, y + 14); ctx.lineTo(x + 15, y + 14); ctx.fill();
        ctx.fillStyle = sk.trim; ctx.fillRect(x - 2, y - 10, 4, 12);
      }
    }
  }
  function block(ctx, x, y, c, color) { ctx.fillStyle = color; ctx.fillRect(x + 1, y + 1, c - 2, c - 2); ctx.fillStyle = 'rgba(255,255,255,.25)'; ctx.fillRect(x + 1, y + 1, c - 2, 3); }
  function roundRect(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.fill(); }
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

// Public leaderboard page: today's Arena, weekly leagues, trivia and all-time boards, all read from the live API.
(function () {
  'use strict';
  const { api, fmt, esc, dur } = window.ZP;
  // The three premium avatars that live in app.js on the game page.
  if (window.FX) {
    FX.define('trophy', ['aaaaaaa', 'a.aaa.a', '.aaaaa.', '..aaa..', '...a...', '..bbb..', '.bbbbb.'], { a: '#ffc94a', b: '#c98a12' });
    FX.define('mine', ['...a...', '.a.a.a.', '..bbb..', 'abbcbba', '..bbb..', '.a.a.a.', '...a...'], { a: '#ff4d6d', b: '#3a3f66', c: '#ffffff' });
    FX.define('die', ['.aaaaaaa.', 'aaaaaaaaa', 'aabaaabaa', 'aaaaaaaaa', 'aaaabaaaa', 'aaaaaaaaa', 'aabaaabaa', 'aaaaaaaaa', '.ccccccc.'], { a: '#eef0ff', b: '#11143a', c: '#9aa0c8' });
  }
  const GAMES = { snake: '🐍 Snake', tetris: '🟦 Tetris', shooter: '🚀 Shooter' };
  const TIER_ICON = { Diamond: '💎', Platinum: '🔷', Gold: '🥇', Silver: '🥈', Bronze: '🥉' };
  const state = { daily: null, game: 'snake', trivia: null, triviaView: 'weekly', allView: 'forge', all: {}, ends: {} };

  function avatar(name) {
    const span = document.createElement('span'); span.className = 'av';
    const s = window.FX && FX.sprite(name || 'ship', 4);
    if (s) {
      const c = document.createElement('canvas'); c.width = 30; c.height = 30;
      const x = c.getContext('2d'); x.imageSmoothingEnabled = false;
      const k = Math.min(30 / s.width, 30 / s.height) * 0.82, w = s.width * k, h = s.height * k;
      x.drawImage(s, (30 - w) / 2, (30 - h) / 2, w, h);
      c.style.cssText = 'width:24px;height:24px;image-rendering:pixelated'; span.appendChild(c);
    } else span.textContent = '👾';
    return span;
  }
  const badge = (tier, staff) => (staff ? '<span class="lb-badge dev" title="Zyforix developer">DEV</span>' : '') + (tier === 'vip' ? '<span class="lb-badge vip">VIP</span>' : tier === 'plus' ? '<span class="lb-badge">PLUS</span>' : '');

  /** rows: [{username, avatar, tier, main, sub, me}] */
  function renderList(el, rows, empty) {
    el.innerHTML = '';
    if (!rows.length) { el.innerHTML = `<li class="lb-empty">${empty}</li>`; return; }
    rows.forEach((r, i) => {
      const li = document.createElement('li');
      li.className = 'lb-row' + (i < 3 ? ' r' + (i + 1) : '');
      li.innerHTML = `<span class="rk">${i < 3 ? ['🥇', '🥈', '🥉'][i] : '#' + (i + 1)}</span><span class="avs"></span>
        <span class="nm"><b>${esc(r.username || 'Player')}${badge(r.tier, r.staff)}${r.me ? ' <small style="color:var(--z-cyan)">(you)</small>' : ''}</b>${r.note ? `<small>${r.note}</small>` : ''}</span>
        <span class="sc">${r.main}${r.sub ? `<small>${r.sub}</small>` : ''}</span>`;
      li.querySelector('.avs').replaceWith(avatar(r.avatar));
      el.appendChild(li);
    });
  }
  const skeleton = (el, n = 5) => { el.innerHTML = Array.from({ length: n }, () => '<li class="skel"></li>').join(''); };
  const failed = (el, retry) => {
    el.innerHTML = '<li class="lb-empty"><b>Couldn\'t load this board.</b>The server may be waking up. <button class="zp-btn" type="button" style="margin-top:10px">Try again</button></li>';
    el.querySelector('button').onclick = retry;
  };

  // ── Today's Arena ───────────────────────────────────
  async function loadDaily() {
    const el = document.getElementById('lb-daily');
    if (!state.daily) skeleton(el);
    try { state.daily = await api('/api/daily-challenge'); } catch (e) { return failed(el, loadDaily); }
    const d = state.daily;
    state.ends.daily = Date.now() + d.ends_in * 1000;
    const p = d.prizes || [];
    document.getElementById('lb-daily-prize').innerHTML =
      `Top ${p.length} each day win test $FORGE (${p.slice(0, 3).join(', ')}… down to ${p[p.length - 1]}). Prizes are paid when at least ${d.min_players} players have entered that game. ${d.attempts} attempts per player per game.`;
    drawDaily();
  }
  function drawDaily() {
    const d = state.daily; if (!d) return;
    const g = d.games[state.game] || { top: [] };
    const prizes = d.prizes || [];
    renderList(document.getElementById('lb-daily'), g.top.map((r, i) => ({ ...r, main: fmt(r.score, 0), sub: prizes[i] ? `+${prizes[i]} test $FORGE` : '', note: `Level ${r.level}` })),
      `<b>No runs yet today for ${GAMES[state.game]}.</b>Be the first: every run is replayed and checked by the server. <br><a class="zp-btn primary" style="margin-top:12px" href="/?tab=arena">Play today's challenge</a>`);
  }

  // ── Weekly leagues ───────────────────────────────────
  async function loadLeague() {
    const el = document.getElementById('lb-league');
    el.innerHTML = '<div class="lb-list"><span class="skel"></span><span class="skel"></span></div>';
    let L; try { L = await api('/api/league/top'); } catch (e) { el.innerHTML = '<ul class="lb-list"></ul>'; return failed(el.firstChild, loadLeague); }
    state.ends.league = Date.now() + L.ends_in * 1000;
    document.getElementById('lb-league-count').textContent = `${fmt(L.players, 0)} player${L.players === 1 ? '' : 's'} in leagues this week`;
    el.innerHTML = '';
    L.tiers.forEach((t) => {
      const box = document.createElement('div'); box.className = 'zp-card lb-tier';
      box.innerHTML = `<h3><span>${TIER_ICON[t.name] || ''} ${t.name}</span><span class="zp-tag gold">Top 3: ${t.prizes.join(' / ')} $F</span></h3><ul class="lb-list"></ul>`;
      renderList(box.querySelector('ul'), t.top.map((r) => ({ ...r, main: fmt(r.points, 0), sub: 'pts', note: `Level ${r.level}` })), 'No points scored in this tier yet.');
      el.appendChild(box);
    });
  }

  // ── Trivia ───────────────────────────────────
  async function loadTrivia() {
    const el = document.getElementById('lb-trivia');
    if (!state.trivia) skeleton(el);
    try { state.trivia = await api('/api/trivia'); } catch (e) { return failed(el, loadTrivia); }
    const b = state.trivia.leaderboard;
    document.getElementById('lb-trivia-prize').textContent =
      `Weekly championship: the top 3 by total score win ${b.prizes.join(', ')} test $FORGE (needs at least ${b.min_players} players that week). Every correct answer also earns Coins.`;
    drawTrivia();
  }
  function drawTrivia() {
    const T = state.trivia; if (!T) return;
    const b = T.leaderboard, rows = state.triviaView === 'weekly' ? b.weekly : b.daily;
    renderList(document.getElementById('lb-trivia'), rows.map((r) => ({ ...r, main: fmt(r.score, 0),
      sub: state.triviaView === 'weekly' ? `${r.days} day${r.days === 1 ? '' : 's'}` : `${r.correct}/${T.questions} correct` })),
      `<b>No finished rounds ${state.triviaView === 'weekly' ? 'this week' : 'today'}.</b>Five questions, twenty seconds each. <br><a class="zp-btn primary" style="margin-top:12px" href="/?tab=daily">Play today's trivia</a>`);
  }

  // ── All-time ───────────────────────────────────
  async function loadAll() {
    const v = state.allView, el = document.getElementById('lb-all');
    if (!state.all[v]) {
      skeleton(el);
      try { state.all[v] = await api('/api/leaderboard' + (v === 'level' ? '?by=level' : '')); } catch (e) { return failed(el, loadAll); }
    }
    renderList(el, state.all[v].map((r) => v === 'level'
      ? { ...r, main: 'Lv ' + r.level, sub: fmt(r.xp, 0) + ' XP', note: `${TIER_ICON[r.league_name] || ''} ${r.league_name} league` }
      : { ...r, main: fmt(r.total_mined, 2), sub: 'test $FORGE won', note: `Level ${r.level} · ${TIER_ICON[r.league_name] || ''} ${r.league_name}` }),
      v === 'level' ? 'No players yet.' : '<b>No prizes have been paid yet this season.</b>Test $FORGE is won in the Arena, weekly leagues and the trivia championship.');
  }

  // ── Tabs, timers ───────────────────────────────────
  const loaders = { daily: loadDaily, league: loadLeague, trivia: loadTrivia, all: loadAll };
  const loaded = {};
  function show(name, push) {
    document.querySelectorAll('.lb-tab').forEach((b) => b.setAttribute('aria-selected', b.dataset.tab === name));
    document.querySelectorAll('.lb-panel').forEach((p) => p.classList.toggle('on', p.id === 'panel-' + name));
    if (!loaded[name]) { loaded[name] = 1; loaders[name](); }
    if (push) history.replaceState(null, '', '#' + name);
  }
  function tick() {
    for (const [k, t] of Object.entries(state.ends)) {
      const el = document.getElementById('lb-' + k + '-timer');
      if (el) el.textContent = (k === 'daily' ? 'Resets in ' : 'Week ends in ') + dur((t - Date.now()) / 1000);
      if (t - Date.now() < -5000) { delete state.ends[k]; loaders[k](); }
    }
  }
  function sub(groupId, key, redraw) {
    document.querySelectorAll(`#${groupId} button`).forEach((b) => b.addEventListener('click', () => {
      document.querySelectorAll(`#${groupId} button`).forEach((x) => x.setAttribute('aria-pressed', x === b));
      state[key] = b.dataset.v; redraw();
    }));
  }

  document.addEventListener('DOMContentLoaded', () => {
    const tabs = [...document.querySelectorAll('.lb-tab')];
    tabs.forEach((b, i) => {
      b.addEventListener('click', () => show(b.dataset.tab, true));
      b.addEventListener('keydown', (e) => {
        const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (d) { const n = tabs[(i + d + tabs.length) % tabs.length]; n.focus(); show(n.dataset.tab, true); }
      });
    });
    sub('lb-games', 'game', drawDaily);
    sub('lb-trivia-view', 'triviaView', drawTrivia);
    sub('lb-all-view', 'allView', loadAll);
    const start = (location.hash || '').slice(1);
    show(loaders[start] ? start : 'daily');
    setInterval(tick, 1000);
    // Keep the visible board fresh without hammering the API.
    setInterval(() => { const on = document.querySelector('.lb-tab[aria-selected="true"]'); if (on && !document.hidden) { state.all = {}; loaders[on.dataset.tab](); } }, 60000);
  });
})();

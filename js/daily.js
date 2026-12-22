/* Zyforix Daily Arcade: trivia, quests, personal goals, community goals and today's challenge in one screen.
 * Everything shown here comes from the server (/api/daily-arcade); the client only renders and sends choices. */
const DailyArcade = (() => {
  let el = null, data = null, timers = [], quiz = null, tab = 'daily';
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = s => { s = Math.max(0, s | 0); const d = s / 86400 | 0, h = (s % 86400) / 3600 | 0, m = (s % 3600) / 60 | 0, x = s % 60;
    return d ? `${d}d ${h}h` : h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${String(x).padStart(2, '0')}s`; };
  const num = n => (+n || 0).toLocaleString('en-US');
  const CAT = { general: '🌍 General', gaming: '🕹️ Gaming', technology: '💻 Tech', blockchain: '⛓️ Blockchain', security: '🛡️ Web3 safety',
                science: '🔬 Science', history: '🏛️ History', sports: '⚽ Sports', entertainment: '🎬 Entertainment' };
  const ICON = { games_today: 'pad', plays_today: 'pad', daily_runs_today: 'trophy', pb_today: 'star', puzzles_today: 'question', trivia_done_today: 'question',
                 trivia_correct_today: 'question', plays_week: 'pad', daily_days_week: 'trophy', pb_week: 'star', trivia_days_week: 'question',
                 duels_done_week: 'ship', duel_wins_week: 'ship', league_points: 'gem' };
  const toastMsg = (m, k) => { if (typeof toast === 'function') toast(m, k); };
  const clearTimers = () => { timers.forEach(clearInterval); timers = []; };

  function ensure() {
    if (el) return el;
    el = document.createElement('div'); el.className = 'da'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Daily Arcade');
    el.innerHTML = `<div class="da-top"><div><div class="da-kicker">DAILY ARCADE</div><div class="da-reset">New day in <b data-reset>—</b></div></div>
      <button type="button" class="nav-icon-btn" data-close aria-label="Close">✕</button></div><div class="da-body"></div>`;
    el.querySelector('[data-close]').onclick = close;
    addEventListener('keydown', e => { if (e.key === 'Escape' && isOpen() && !quiz) close(); });
    document.body.appendChild(el); return el;
  }
  function isOpen() { return !!(el && el.classList.contains('open')); }
  async function open() {
    ensure(); el.classList.add('open'); document.body.classList.add('da-lock'); document.dispatchEvent(new Event('zy-drawer'));
    if (!data) el.querySelector('.da-body').innerHTML = '<div class="da-skel"></div><div class="da-skel"></div><div class="da-skel"></div>';
    await load();
  }
  function close() {
    if (!el) return;
    if (quiz) { endQuiz(); return; }
    el.classList.remove('open'); document.body.classList.remove('da-lock'); clearTimers(); document.dispatchEvent(new Event('zy-drawer'));
  }
  async function load() {
    try { data = Net.token ? await Net.get('/api/daily-arcade') : await fetch(API_URL + '/api/daily-arcade').then(r => r.json()); }
    catch (e) { if (el) el.querySelector('.da-body').innerHTML = `<p class="da-empty">Couldn't load the Daily Arcade. ${esc(e.message || '')}</p>`; return; }
    badge(); if (isOpen() && !quiz) render();
    if (data.unlocked_now && data.unlocked_now.length && typeof Progress !== 'undefined') Progress.load(true);
  }
  function badge() {
    if (!data) return;
    const n = (data.rewards_today ? data.rewards_today.quests_ready : 0) + (data.trivia && Net.token && !(data.trivia.attempt && data.trivia.attempt.finished) ? 1 : 0);
    document.querySelectorAll('.bottom-nav button[data-k="daily"]').forEach(b => b.classList.toggle('dot', n > 0));
    const hb = document.getElementById('da-home-ready'); if (hb) hb.textContent = n ? `${n} ready` : 'All caught up';
  }

  // ── rendering ──
  function render() {
    clearTimers();
    const body = el.querySelector('.da-body'), d = data;
    let left = d.resets_in; const rs = el.querySelector('[data-reset]');
    const tick = () => { rs.textContent = fmt(left); left = Math.max(0, left - 1); if (left === 0) load(); }; tick(); timers.push(setInterval(tick, 1000));
    body.innerHTML = '';
    if (d.signed_in) body.appendChild(summary(d));
    else {
      const g = document.createElement('div'); g.className = 'da-card da-guest';
      g.innerHTML = `<b>Sign in to play the Daily Arcade</b><p>Trivia, quests, goals and rewards are saved to your account. Connect a wallet or open Zyforix in Telegram.</p>`;
      const b = Object.assign(document.createElement('button'), { className: 'btn-primary', type: 'button', textContent: '🔗 Sign in' });
      b.onclick = () => { close(); if (typeof switchToWalletTab === 'function') switchToWalletTab(); }; g.appendChild(b); body.appendChild(g);
    }
    body.appendChild(triviaCard(d.trivia));
    body.appendChild(puzzleCard());
    if (d.signed_in) body.appendChild(challengeCard(d.challenge));
    if (d.signed_in) body.appendChild(socialCard());
    if (d.signed_in) {
      const tabs = document.createElement('div'); tabs.className = 'da-tabs'; tabs.setAttribute('role', 'tablist');
      [['daily', `Today's quests`], ['weekly', 'This week'], ['done', 'Completed']].forEach(([k, label]) => {
        const b = Object.assign(document.createElement('button'), { type: 'button', textContent: label, className: k === tab ? 'on' : '' });
        b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', k === tab); b.onclick = () => { tab = k; render(); }; tabs.appendChild(b);
      });
      body.appendChild(tabs);
      const list = document.createElement('div'); list.className = 'da-quests';
      const all = d.quests.daily.concat(d.quests.weekly);
      const items = tab === 'done' ? all.filter(q => q.claimed) : (tab === 'daily' ? d.quests.daily : d.quests.weekly).filter(q => !q.claimed);
      items.sort((a, b) => (b.done - a.done) || (b.progress / b.goal - a.progress / a.goal));
      if (!items.length) list.innerHTML = `<p class="da-empty">${tab === 'done' ? 'Nothing claimed yet. Finish a quest to see it here.' : 'All quests here are claimed. Nice work.'}</p>`;
      items.forEach((q, i) => list.appendChild(questCard(q, i)));
      if (tab === 'weekly') list.insertAdjacentHTML('afterbegin', `<small class="da-note">Weekly quests reset in ${fmt(d.weekly_resets_in)}</small>`);
      body.appendChild(list);
      body.appendChild(goalsCard(d.personal_goals));
    }
    d.community.forEach(g => body.appendChild(communityCard(g)));
    const cs = document.createElement('div'); cs.className = 'camp-slot'; body.appendChild(cs); if (typeof Premium !== 'undefined') Premium.campaigns();
    body.appendChild(leaderCard(d.trivia.leaderboard));
    paintIcons(body);
  }
  function summary(d) {
    const r = d.rewards_today, s = d.streak, c = document.createElement('div'); c.className = 'da-summary';
    c.innerHTML = `
      <div class="da-sum"><b>${s.current}</b><small>🔥 day streak</small></div>
      <div class="da-sum"><b>${num(Math.floor(r.coins))}</b><small>🪙 earned today</small></div>
      <div class="da-sum"><b>${r.quests_claimed}/${r.quests_total}</b><small>🎯 quests done</small></div>
      <div class="da-sum ${r.quests_ready ? 'hot' : ''}"><b>${r.quests_ready}</b><small>✨ ready to claim</small></div>`;
    return c;
  }
  function triviaCard(t) {
    const c = document.createElement('div'); c.className = 'da-card da-trivia';
    const a = t.attempt, done = a && a.finished;
    const pips = t.sets.map((s, i) => `<span class="pip d${s.difficulty} ${a && i < a.answered ? 'used' : ''}" title="${esc(CAT[s.category] || s.category)}"></span>`).join('');
    c.innerHTML = `<div class="da-tri-head"><canvas class="gc-icon" data-icon="question" width="64" height="64"></canvas>
        <div><div class="da-kicker">DAILY TRIVIA</div><b class="da-tri-title">${done ? (a.correct === 5 ? 'Perfect score!' : `${a.correct}/5 correct`) : 'Five questions. Twenty seconds each.'}</b>
        <small>${done ? `${num(a.score)} points · +${num(a.rewards.coins)} Coins · +${a.rewards.xp} XP` : `Same questions for everyone, harder as you go. ${t.rewards.coins_per_correct} Coins per right answer, +${t.rewards.perfect_bonus} for a perfect 5.`}</small></div></div>
      <div class="da-pips">${pips}</div>
      <div class="da-cats">${[...new Set(t.sets.map(s => s.category))].map(k => `<span>${esc(CAT[k] || k)}</span>`).join('')}</div>`;
    const row = document.createElement('div'); row.className = 'da-row';
    if (!data.signed_in) row.innerHTML = '<small class="da-note">Sign in to play today\'s trivia.</small>';
    else if (done) row.innerHTML = `<small class="da-note">Trivia streak: ${t.streak} day${t.streak === 1 ? '' : 's'} · new questions in ${fmt(t.resets_in)}</small>`;
    else {
      const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn-primary da-go', textContent: a && a.answered ? `▶ Continue (${a.answered}/5)` : '▶ Start trivia' });
      b.onclick = startQuiz; row.appendChild(b);
      if (t.streak) row.insertAdjacentHTML('beforeend', `<small class="da-note">🔥 ${t.streak}-day trivia streak</small>`);
    }
    c.appendChild(row); return c;
  }
  function puzzleCard() {
    const c = document.createElement('div'); c.className = 'da-card da-chal';
    c.innerHTML = `<div class="da-kicker">DAILY PUZZLES</div><small class="da-note">One chess and one draughts puzzle a day, the same for everyone · 3 tries · up to 300 Coins each</small><div class="da-chal-row"></div>`;
    const row = c.querySelector('.da-chal-row');
    const paint = (v) => {
      row.innerHTML = '';
      [['chess', 'chess', 'Chess'], ['draughts', 'draughts', 'Draughts']].forEach(([g, ic, name]) => {
        const p = v && v[g]; const b = document.createElement('button'); b.type = 'button';
        b.className = 'da-chal-g' + (p && (p.solved || p.tries_left <= 0) ? ' spent' : '');
        b.innerHTML = `<canvas class="gc-icon" data-icon="${ic}" width="64" height="64"></canvas><b>${name}</b><small>${p ? esc(p.goal) : '…'}</small>
          <small>${!p ? '' : p.solved ? '✓ Solved' + (p.coins ? ' +' + num(p.coins) : '') : p.tries_left <= 0 ? 'See the answer' : p.tries_left + ' tries left'}</small>`;
        b.onclick = () => { if (p && typeof BoardGames !== 'undefined') BoardGames.puzzle(g, p, () => Net.get('/api/puzzles').then(paint).catch(() => {})); };
        row.appendChild(b);
      });
      if (typeof paintIcons === 'function') paintIcons(row);
    };
    paint(null); Net.get('/api/puzzles').then(paint).catch(() => { row.innerHTML = '<small class="da-note">Puzzles are unavailable right now.</small>'; });
    return c;
  }
  function challengeCard(ch) {
    const c = document.createElement('div'); c.className = 'da-card da-chal';
    c.innerHTML = `<div class="da-kicker">TODAY'S ARENA CHALLENGE</div><small class="da-note">Same level for everyone · ${ch.attempts} tries per game · server-verified</small><div class="da-chal-row"></div>`;
    const row = c.querySelector('.da-chal-row');
    [['snake', 'apple', 'Snake'], ['tetris', 'tetromino', 'Tetris'], ['shooter', 'ship', 'Shooter']].forEach(([g, ic, name]) => {
      const st = ch.games[g] || { tries: 0, best: null };
      const b = document.createElement('button'); b.type = 'button'; b.className = 'da-chal-g' + (st.tries >= ch.attempts ? ' spent' : '');
      b.innerHTML = `<canvas class="gc-icon" data-icon="${ic}" width="64" height="64"></canvas><b>${name}</b><small>${st.best !== null && st.best !== undefined ? 'Best ' + num(st.best) : 'Not played'}</small><small>${Math.max(0, ch.attempts - st.tries)} tries left</small>`;
      b.onclick = () => { close(); if (typeof playArena === 'function') playArena(g); };
      row.appendChild(b);
    });
    return c;
  }
  function socialCard() {
    const c = document.createElement('div'); c.className = 'da-card';
    c.innerHTML = `<div class="da-kicker">PLAY WITH FRIENDS</div><small class="da-note">Send a same-level challenge, or invite a friend. Completed challenges count toward the Social quest.</small>
      <div class="da-social"><button type="button" class="btn-primary" data-a="duel">⚔️ Challenge a friend</button><button type="button" class="btn-ghost" data-a="invite">📣 Invite friends</button></div>`;
    c.querySelector('[data-a=duel]').onclick = () => { close(); if (typeof Arena !== 'undefined' && Arena.createDuel) Arena.createDuel('snake'); else ShareKit.composer('snake', d => playArena && playArena(d.game)); };
    c.querySelector('[data-a=invite]').onclick = () => { close(); if (typeof openGame === 'function') openGame('referrals'); };
    return c;
  }
  function questCard(q, i) {
    const pct = Math.min(100, Math.round(q.progress / q.goal * 100)), c = document.createElement('div');
    c.className = 'da-quest' + (q.done && !q.claimed ? ' ready' : '') + (q.claimed ? ' claimed' : '') + (q.sponsored ? ' sponsored' : '');
    c.style.animationDelay = (i * 45) + 'ms';
    const rew = [q.coins ? `🪙 ${num(q.coins)}` : '', q.xp ? `⭐ ${q.xp} XP` : '', q.forge ? `💎 ${q.forge} test $FORGE` : '', q.cosmetic ? '🎨 skin' : ''].filter(Boolean).join(' · ');
    c.innerHTML = `<div class="dq-ic"><canvas class="gc-icon" data-icon="${ICON[q.metric] || 'star'}" width="64" height="64"></canvas></div>
      <div class="dq-body"><b>${esc(q.title)}${q.sponsored ? ' <span class="dq-sp">SPONSORED</span>' : ''}</b><small>${esc(q.desc)}</small>
        <div class="dq-bar" role="progressbar" aria-valuenow="${q.progress}" aria-valuemax="${q.goal}"><i style="width:${pct}%"></i></div>
        <small class="dq-meta"><span>${num(q.progress)} / ${num(q.goal)}</span><span>${rew}</span></small></div>`;
    if (!q.claimed) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'dq-btn' + (q.done ? ' ready' : '');
      b.textContent = q.done ? 'CLAIM' : `${pct}%`; b.disabled = !q.done; b.onclick = () => claim(q, b); c.appendChild(b);
    } else c.insertAdjacentHTML('beforeend', '<span class="dq-done">✓</span>');
    return c;
  }
  async function claim(q, b) {
    b.disabled = true;
    try {
      const r = await Net.post('/api/quests/claim', { id: q.id });
      FX.burstAt(b, null, ['#ffc94a', '#3dffa8', '#2ef2ff', '#fff'], 30, 4); FX.sfx('coin'); FX.haptic('success');
      const parts = [`+${num(r.reward.coins)} Coins`, `+${r.reward.xp} XP`]; if (r.reward.forge) parts.push(`+${r.reward.forge} test $FORGE`);
      if (typeof Progress !== 'undefined') Progress.reward('QUEST COMPLETE', `${q.title} · ${parts.join(' · ')}`, ICON[q.metric] || 'star');
      if (typeof S !== 'undefined') { S.coins = Number(r.coins) + (Net.pendingCoins || 0); S.level = r.level; S.xp = r.xp; if (r.balance !== undefined) S.balance = r.balance; if (typeof updateUI === 'function') updateUI(); }
      await load();
    } catch (e) { b.disabled = false; toastMsg('❌ ' + e.message, 'err'); }
  }
  function goalsCard(g) {
    const c = document.createElement('div'); c.className = 'da-card';
    c.innerHTML = `<div class="da-kicker">MY GOALS THIS WEEK</div><small class="da-note">Set up to 3 personal targets. Each one you hit is worth ${g.xp_each} XP.</small><div class="da-goals"></div>`;
    const list = c.querySelector('.da-goals');
    g.items.forEach(it => {
      const pct = Math.min(100, Math.round(it.progress / it.target * 100)), row = document.createElement('div'); row.className = 'da-goal' + (it.completed ? ' won' : '');
      row.innerHTML = `<div style="flex:1;min-width:0"><b>${esc(it.title)}</b><div class="dq-bar"><i style="width:${pct}%"></i></div><small>${num(it.progress)} / ${num(it.target)}${it.completed ? ' · ✓ +' + it.xp + ' XP' : ''}</small></div>`;
      if (!it.completed) { const x = Object.assign(document.createElement('button'), { type: 'button', className: 'nav-icon-btn', textContent: '✕' }); x.setAttribute('aria-label', 'Remove goal'); x.onclick = () => removeGoal(it.id); row.appendChild(x); }
      list.appendChild(row);
      if (it.just_completed && typeof Progress !== 'undefined') Progress.reward('GOAL REACHED', `${it.title} · +${it.xp} XP`, 'star');
    });
    if (g.slots_left > 0) {
      const f = document.createElement('form'); f.className = 'da-goal-form';
      f.innerHTML = `<select aria-label="Goal type">${g.templates.map(t => `<option value="${t.id}" data-min="${t.min}" data-max="${t.max}">${esc(t.label.replace('{n}', 'N'))}</option>`).join('')}</select>
        <input type="number" inputmode="numeric" aria-label="Target" required><button class="btn-primary" type="submit">Set goal</button>`;
      const sel = f.querySelector('select'), inp = f.querySelector('input');
      const sync = () => { const o = sel.selectedOptions[0]; inp.min = o.dataset.min; inp.max = o.dataset.max; inp.placeholder = `${num(o.dataset.min)}–${num(o.dataset.max)}`; inp.value = o.dataset.min; };
      sel.onchange = sync; sync();
      f.onsubmit = async e => { e.preventDefault(); try { data.personal_goals = await Net.post('/api/goals', { template: sel.value, target: +inp.value }); FX.sfx('power'); render(); } catch (er) { toastMsg('❌ ' + er.message, 'err'); } };
      c.appendChild(f);
    } else c.insertAdjacentHTML('beforeend', '<small class="da-note">All 3 goal slots used this week.</small>');
    return c;
  }
  async function removeGoal(id) { try { data.personal_goals = await Net.post('/api/goals/remove', { id }); render(); } catch (e) { toastMsg('❌ ' + e.message, 'err'); } }
  function communityCard(g) {
    const c = document.createElement('div'); c.className = 'da-card da-comm' + (g.status !== 'active' ? ' over' : '');
    const status = g.status === 'active' ? `${fmt(g.ends_in)} left` : g.status === 'succeeded' ? '✓ Goal reached' : 'Goal missed';
    const rew = [g.reward.coins ? `🪙 ${num(g.reward.coins)}` : '', g.reward.xp ? `⭐ ${g.reward.xp} XP` : '', g.reward.pool_forge ? `💎 ${num(g.reward.pool_forge)} test $FORGE pool` : ''].filter(Boolean).join(' · ');
    c.innerHTML = `<div class="da-kicker">COMMUNITY GOAL${g.sponsored ? ' · SPONSORED' : ''}</div><b class="da-tri-title">${esc(g.title)}</b><small>${esc(g.desc)}</small>
      <div class="dc-bar"><i style="width:${g.pct}%"></i><span>${g.pct}%</span></div>
      <div class="dc-stats"><span><b>${num(g.progress)}</b> / ${num(g.target)} ${esc(g.metric_label.toLowerCase())}</span><span>👥 ${num(g.participants)}</span><span>⏱ ${status}</span></div>
      <small class="da-note">Rewards if reached: ${rew || '—'}. To qualify, contribute at least ${num(g.reward.min_contribution)}${g.my_contribution ? ` (you: ${num(g.my_contribution)})` : ''}. Daily limits stop any one account from carrying the total.</small>`;
    return c;
  }
  function leaderCard(lb) {
    const c = document.createElement('div'); c.className = 'da-card';
    let which = 'daily';
    const draw = () => {
      const rows = lb[which];
      c.querySelector('.dl-list').innerHTML = rows.length ? rows.map((r, i) => `<div class="dl-row ${r.me ? 'me' : ''}"><span class="dl-rank">${i < 3 ? ['🥇', '🥈', '🥉'][i] : '#' + (i + 1)}</span>
          <span class="lb-avatar" data-av="${esc(r.avatar || 'ship')}"></span><span class="dl-name">${esc(r.username || 'Player')} ${typeof Premium !== 'undefined' ? Premium.badge(r.tier, r.staff) : ''}</span>
          <span class="dl-score">${num(r.score)}${which === 'daily' ? ` <small>${r.correct}/5</small>` : ` <small>${r.days}d</small>`}</span></div>`).join('')
        : '<p class="da-empty">No finished quizzes yet. Be first.</p>';
      if (typeof fillLbAvatars === 'function') fillLbAvatars(c);
      c.querySelectorAll('.da-tabs button').forEach(b => b.classList.toggle('on', b.dataset.k === which));
    };
    c.innerHTML = `<div class="da-kicker">TRIVIA LEADERBOARD</div><div class="da-tabs small"><button type="button" data-k="daily">Today</button><button type="button" data-k="weekly">Weekly championship</button></div>
      <div class="dl-list"></div><small class="da-note">Weekly champions: top 3 win ${lb.prizes.join(' / ')} test $FORGE from the trivia pool when at least ${lb.min_players} players took part. Test $FORGE has no monetary value.</small>`;
    c.querySelectorAll('.da-tabs button').forEach(b => b.onclick = () => { which = b.dataset.k; draw(); });
    draw(); return c;
  }

  // ── trivia play ──
  async function startQuiz() {
    quiz = { el: document.createElement('div'), busy: false, tmr: null };
    quiz.el.className = 'da-quiz';
    el.querySelector('.da-body').replaceChildren(quiz.el);
    el.querySelector('[data-reset]').parentElement.style.visibility = 'hidden';
    await nextQ();
  }
  function endQuiz() {
    if (quiz && quiz.tmr) clearInterval(quiz.tmr);
    quiz = null; el.querySelector('[data-reset]').parentElement.style.visibility = ''; load();
  }
  async function nextQ() {
    let q;
    try { q = await Net.post('/api/trivia/next', {}); }
    catch (e) { toastMsg('❌ ' + e.message, 'err'); endQuiz(); return; }
    if (q.done) return results(q);
    quiz.q = q; quiz.busy = false;
    quiz.el.innerHTML = `<div class="dz-top"><span class="dz-n">Q${q.idx + 1}<small>/${q.of}</small></span><span class="dz-cat">${esc(CAT[q.category] || q.category)} · ${'★'.repeat(q.difficulty)}${'☆'.repeat(3 - q.difficulty)}</span><span class="dz-score">${num(q.score)}</span></div>
      <div class="dz-timer"><i></i></div><h3 class="dz-q">${esc(q.question)}</h3><div class="dz-choices"></div><div class="dz-fb" aria-live="polite"></div>`;
    const box = quiz.el.querySelector('.dz-choices');
    q.choices.forEach((ch, i) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'dz-ch'; b.innerHTML = `<span>${'ABCD'[i]}</span>${esc(ch)}`;
      b.style.animationDelay = (i * 60) + 'ms'; b.onclick = () => answer(i); box.appendChild(b);
    });
    const bar = quiz.el.querySelector('.dz-timer i'), end = Date.now() + q.remaining * 1000;
    quiz.tmr = setInterval(() => {
      const left = (end - Date.now()) / 1000, pct = Math.max(0, left / q.time_limit * 100);
      bar.style.width = pct + '%'; bar.classList.toggle('low', left < 6);
      if (left < 5.5 && left > 0 && Math.abs(left - Math.round(left)) < 0.06) FX.sfx('tick');
      if (left <= 0) { clearInterval(quiz.tmr); answer(-1); }
    }, 100);
  }
  async function answer(i) {
    if (!quiz || quiz.busy) return;
    quiz.busy = true; clearInterval(quiz.tmr);
    const btns = [...quiz.el.querySelectorAll('.dz-ch')]; btns.forEach(b => b.disabled = true);
    let r;
    try { r = await Net.post('/api/trivia/answer', { idx: quiz.q.idx, choice: i }); }
    catch (e) { toastMsg('❌ ' + e.message, 'err'); return nextQ(); }
    if (btns[r.correct_choice]) btns[r.correct_choice].classList.add('right');
    if (i >= 0 && !r.correct && btns[i]) btns[i].classList.add('wrong');
    const fb = quiz.el.querySelector('.dz-fb');
    if (r.correct) {
      FX.sfx('coin'); FX.haptic('success'); FX.burstAt(btns[i], null, ['#3dffa8', '#2ef2ff', '#fff'], 22, 3.5); FX.popAt(btns[i], '+' + r.points, '#3dffa8');
      fb.innerHTML = `<b class="ok">Correct! +${r.points}</b>${r.streak > 1 ? ` <span>🔥 ${r.streak} in a row</span>` : ''}`;
    } else {
      FX.sfx('bad'); FX.haptic('error'); quiz.el.classList.add('shake'); setTimeout(() => quiz && quiz.el.classList.remove('shake'), 400);
      fb.innerHTML = `<b class="no">${r.timed_out || i < 0 ? 'Time\'s up!' : 'Not quite.'}</b> <span>The answer was ${esc(quiz.q.choices[r.correct_choice])}.</span>`;
    }
    quiz.el.querySelector('.dz-score').textContent = num(r.score);
    setTimeout(() => { if (!quiz) return; r.done ? results(r) : nextQ(); }, r.correct ? 1100 : 1800);
  }
  function results(r) {
    if (!quiz) return;
    const right = r.correct_total ?? r.correct ?? 0, perfect = right === 5;
    quiz.el.innerHTML = `<div class="dz-res"><canvas class="gc-icon" data-icon="${perfect ? 'trophy' : 'star'}" width="64" height="64"></canvas>
      <div class="da-kicker">${perfect ? 'PERFECT QUIZ' : 'QUIZ COMPLETE'}</div><div class="dz-big">${right}/5</div><div class="dz-pts">${num(r.score)} points</div>
      ${r.rewards ? `<div class="dz-rew"><span>🪙 +${num(r.rewards.coins)} Coins</span><span>⭐ +${r.rewards.xp} XP</span></div>` : ''}
      <p class="da-note">New questions every day at 00:00 UTC. Your total this week counts toward the weekly championship.</p></div>`;
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn-primary btn-xl', textContent: 'Back to the Daily Arcade' });
    b.onclick = endQuiz; quiz.el.querySelector('.dz-res').appendChild(b);
    const sh = Object.assign(document.createElement('button'), { type: 'button', className: 'btn-ghost', textContent: '📣 Share my score' });
    sh.onclick = () => ShareKit.sheet({ what: 'trivia', ref: data && data.day, title: 'Share your quiz score',
      text: `🧠 I got ${right}/5 on today's Zyforix trivia (${num(r.score)} points). Same questions for everyone. Can you beat it?`,
      url: location.origin + '/?tab=daily', note: 'Your friends get the same five questions today.',
      cardOpts: { kind: 'trivia', game: 'trivia', username: (data && data.profile && data.profile.username) || 'Player', avatar: data && data.profile && data.profile.avatar, score: r.score,
                  headline: perfect ? 'PERFECT QUIZ!' : `${right}/5 CORRECT`, sub: 'DAILY TRIVIA · 5 QUESTIONS' } });
    quiz.el.querySelector('.dz-res').appendChild(sh);
    paintIcons(quiz.el);
    FX.confetti(); FX.sfx(perfect ? 'win' : 'power'); FX.haptic('success');
    if (typeof S !== 'undefined' && r.rewards) { S.coins = (+S.coins || 0) + r.rewards.coins; if (typeof updateUI === 'function') updateUI(); }
    if (typeof Progress !== 'undefined') Progress.load(true);
  }

  return { open, close, isOpen, load, inQuiz: () => !!quiz };
})();

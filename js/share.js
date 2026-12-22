/* Zyforix sharing: first-touch attribution, branded share cards, share sheet, challenge composer, referral dashboard.
 * Shares and clicks are only counted for analytics; rewards come from completed, verified play on the server. */

// ── attribution (first touch, kept locally until sign-in) ────────────
const Attribution = (() => {
  const KEY = 'zy_attr';
  function capture() {
    try {
      const q = new URLSearchParams(location.search);
      const src = q.get('utm_source') || q.get('src') || (q.get('ref') ? 'referral' : null) || (document.referrer && !document.referrer.includes(location.host) ? 'web' : null);
      const campaign = q.get('utm_campaign') || q.get('c');
      if (!localStorage.getItem(KEY) && (src || campaign)) localStorage.setItem(KEY, JSON.stringify({ source: src || 'direct', campaign: campaign || null, at: Date.now() }));
      const code = q.get('ref');
      if (code && !sessionStorage.getItem('zy_refclick_' + code)) {
        sessionStorage.setItem('zy_refclick_' + code, '1');
        fetch(API_URL + '/api/ref/click', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, channel: q.get('src') || q.get('utm_source') || 'direct', campaign }) }).catch(() => {});
      }
    } catch (e) {}
  }
  function get() { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return null; } }
  capture();
  return { get };
})();

// ── share cards and the share sheet ──────────────────────────────────
const ShareKit = (() => {
  const W = 1200, H = 630;
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const GAME_ICON = { snake: 'apple', tetris: 'tetromino', shooter: 'ship', trivia: 'question', chess: 'knight', draughts: 'checker' };
  const GAME_NAME = { snake: 'SNAKE', tetris: 'TETRIS', shooter: 'SHOOTER', trivia: 'DAILY TRIVIA', chess: 'CHESS', draughts: 'DRAUGHTS' };
  let logo = null, word = null;
  const img = (src) => new Promise(res => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });
  async function loadLogo() { if (!logo) [logo, word] = await Promise.all([img('/brand/zyforix-mark.svg'), img('/brand/zyforix-wordmark.svg')]); return logo; }

  /** opts: { kind: 'challenge'|'score'|'win'|'referral'|'trivia', game, username, avatar, score, opponent, opponentScore, headline, sub, link } */
  async function card(opts) {
    await loadLogo();
    try { await document.fonts.load('32px "Press Start 2P"'); } catch (e) {}
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d'); g.imageSmoothingEnabled = false;
    const bg = g.createLinearGradient(0, 0, W, H); bg.addColorStop(0, '#1a1150'); bg.addColorStop(.55, '#0b0c2a'); bg.addColorStop(1, '#05061a');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    // stars + perspective grid
    let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 140; i++) { g.fillStyle = `rgba(255,255,255,${.15 + rnd() * .6})`; const s = rnd() < .9 ? 2 : 4; g.fillRect(rnd() * W | 0, rnd() * H * .6 | 0, s, s); }
    g.strokeStyle = 'rgba(124,92,255,.35)'; g.lineWidth = 2;
    for (let i = 0; i <= 12; i++) { g.beginPath(); g.moveTo(W / 2, H * .62); g.lineTo(i * W / 12, H); g.stroke(); }
    for (let i = 0; i < 6; i++) { const y = H * .62 + (H * .38) * Math.pow(i / 6, 1.8); g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
    // frame
    g.strokeStyle = '#2ef2ff'; g.lineWidth = 6; g.shadowColor = '#2ef2ff'; g.shadowBlur = 24; g.strokeRect(18, 18, W - 36, H - 36); g.shadowBlur = 0;
    // brand
    if (logo) g.drawImage(logo, 48, 44, 84, 84);
    g.textBaseline = 'top';
    if (word) g.drawImage(word, 146, 58, 255, 40);
    else { g.font = '30px "Press Start 2P", monospace'; g.fillStyle = '#ffc94a'; g.fillText('ZYFORIX', 150, 62); }
    g.font = '16px "Press Start 2P", monospace'; g.fillStyle = '#2ef2ff'; g.fillText('PLAY · COMPETE · LEVEL UP', 152, 104);
    // game art
    const icon = (typeof iconCanvas === 'function') ? iconCanvas(GAME_ICON[opts.game] || opts.game || 'star', 64) : null;
    if (icon) { g.shadowColor = '#7c5cff'; g.shadowBlur = 40; g.drawImage(icon, W - 330, 60, 260, 260); g.shadowBlur = 0; }
    // headline
    const head = opts.headline || ({ challenge: 'I CHALLENGE YOU', score: 'NEW SCORE', win: 'VICTORY!', referral: 'JOIN ME ON ZYFORIX', trivia: 'DAILY TRIVIA' }[opts.kind] || 'ZYFORIX');
    g.font = '40px "Press Start 2P", monospace'; g.fillStyle = '#ffffff'; g.shadowColor = '#ff3fb4'; g.shadowBlur = 18; g.fillText(head, 60, 190); g.shadowBlur = 0;
    g.font = '22px "Press Start 2P", monospace'; g.fillStyle = '#a9b0e0'; g.fillText(opts.sub || (GAME_NAME[opts.game] ? GAME_NAME[opts.game] + (opts.kind === 'challenge' ? ' · SAME LEVEL · ONE TRY' : '') : ''), 62, 250);
    // player block(s)
    const player = (x, y, name, avatar, score, color) => {
      g.fillStyle = 'rgba(255,255,255,.07)'; g.strokeStyle = color; g.lineWidth = 3;
      g.beginPath(); g.roundRect ? g.roundRect(x, y, 470, 150, 18) : g.rect(x, y, 470, 150); g.fill(); g.stroke();
      const av = (typeof iconCanvas === 'function') ? iconCanvas(avatar || 'ship', 64) : null; if (av) g.drawImage(av, x + 20, y + 25, 100, 100);
      g.font = '20px "Press Start 2P", monospace'; g.fillStyle = '#ffffff'; g.fillText(String(name || 'Player').slice(0, 14), x + 140, y + 32);
      g.font = '44px "Press Start 2P", monospace'; g.fillStyle = color; g.fillText(score === null || score === undefined ? '???' : Number(score).toLocaleString('en-US'), x + 140, y + 76);
    };
    if (opts.kind === 'referral') {
      g.font = '24px Inter, sans-serif'; g.fillStyle = '#e8eaff';
      ['16 games · chess & draughts · verified Arena', 'Weekly leagues, duels and community goals', 'Free to play on web and Telegram'].forEach((l, i) => g.fillText('▸ ' + l, 62, 320 + i * 44));
    } else {
      player(60, 300, opts.username, opts.avatar, opts.score, '#ffc94a');
      if (opts.opponent !== undefined) {
        g.font = '36px "Press Start 2P", monospace'; g.fillStyle = '#ff3fb4'; g.fillText('VS', 552, 352);
        player(670, 300, opts.opponent || 'You?', opts.opponentAvatar || 'squid', opts.opponentScore, '#2ef2ff');
      }
    }
    // link strip
    g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(18, H - 96, W - 36, 78);
    g.font = '18px "Press Start 2P", monospace'; g.fillStyle = '#3dffa8'; g.fillText((opts.link || 'zyforix.com').replace(/^https?:\/\//, '').slice(0, 52), 48, H - 70);
    g.font = '14px Inter, sans-serif'; g.fillStyle = '#7d84b8'; g.textAlign = 'right'; g.fillText('Polygon Amoy testnet · test $FORGE has no monetary value', W - 48, H - 64); g.textAlign = 'left';
    return cv;
  }

  const withSrc = (url, ch) => url + (url.includes('?') ? '&' : '?') + 'src=' + ch;
  const inTg = () => !!(window.Telegram && Telegram.WebApp && Telegram.WebApp.initData);
  const openUrl = (u) => { if (inTg() && Telegram.WebApp.openLink) Telegram.WebApp.openLink(u); else window.open(u, '_blank', 'noopener'); };
  function log(what, ref, channel) { Net.post('/api/share', { what, ref, channel }).catch(() => {}); }

  /** sheet({ what, ref, title, text, url, cardOpts }) */
  async function sheet(o) {
    const el = document.createElement('div'); el.className = 'share-sheet'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Share');
    el.innerHTML = `<div class="ss-bg"></div><div class="ss-panel"><div class="ss-head"><b>${esc(o.title || 'Share')}</b><button type="button" class="nav-icon-btn" data-x aria-label="Close">✕</button></div>
      <div class="ss-card"><div class="da-skel" style="height:100%"></div></div>
      <div class="ss-btns">
        <button type="button" data-ch="whatsapp" class="ss-wa">WhatsApp</button><button type="button" data-ch="telegram" class="ss-tg">Telegram</button>
        <button type="button" data-ch="x" class="ss-x">X</button><button type="button" data-ch="copy">Copy link</button>
        <button type="button" data-ch="native" class="ss-native" hidden>More…</button><button type="button" data-ch="image">Save image</button></div>
      <small class="da-note">${esc(o.note || 'Your friend opens the link, plays the same level, and the server checks both scores.')}</small></div>`;
    document.body.appendChild(el);
    const closeS = () => el.remove();
    el.querySelector('[data-x]').onclick = closeS; el.querySelector('.ss-bg').onclick = closeS;
    let cv = null, file = null;
    try {
      cv = await card({ link: o.url, ...o.cardOpts });
      const img = new Image(); img.alt = o.title || 'Share card'; img.src = cv.toDataURL('image/png');
      el.querySelector('.ss-card').replaceChildren(img);
      const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
      if (blob) file = new File([blob], 'zyforix.png', { type: 'image/png' });
    } catch (e) { el.querySelector('.ss-card').remove(); }
    const nat = el.querySelector('.ss-native');
    if (navigator.share) nat.hidden = false;
    el.querySelectorAll('[data-ch]').forEach(b => b.onclick = async () => {
      const ch = b.dataset.ch, url = withSrc(o.url, ch === 'image' ? 'image' : ch), text = o.text;
      FX.haptic('light');
      if (ch === 'whatsapp') openUrl('https://wa.me/?text=' + encodeURIComponent(text + ' ' + url));
      else if (ch === 'telegram') { const u = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`; if (inTg() && Telegram.WebApp.openTelegramLink) Telegram.WebApp.openTelegramLink(u); else openUrl(u); }
      else if (ch === 'x') openUrl(`https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`);
      else if (ch === 'copy') { try { await navigator.clipboard.writeText(text + ' ' + url); toast('📋 Link copied', 'success'); } catch (e) { prompt('Copy this link', url); } }
      else if (ch === 'native') { try { const d = { text, url }; if (file && navigator.canShare && navigator.canShare({ files: [file] })) d.files = [file]; await navigator.share(d); } catch (e) { return; } }
      else if (ch === 'image' && cv) { const a = document.createElement('a'); a.download = 'zyforix-' + (o.what || 'share') + '.png'; a.href = cv.toDataURL('image/png'); a.click(); }
      log(o.what, o.ref, ch === 'image' ? 'other' : ch);
    });
  }

  // ── challenge a friend ─────────────────────────────────────────────
  const GAMES = [['snake', 'Snake', 'apple'], ['tetris', 'Tetris', 'tetromino'], ['shooter', 'Shooter', 'ship']];
  const STAKES = [0, 100, 250, 500, 1000], STAKE_MIN = 50, STAKE_MAX = 5000;
  const fmtC = n => Math.floor(Number(n) || 0).toLocaleString('en-US');
  function composer(preset, onCreate) {
    const el = document.createElement('div'); el.className = 'share-sheet'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Challenge a friend');
    el.innerHTML = `<div class="ss-bg"></div><form class="ss-panel"><div class="ss-head"><b>⚔️ Challenge a friend</b><button type="button" class="nav-icon-btn" data-x aria-label="Close">✕</button></div>
      <small class="da-note">Pick a game. You both get the exact same level and one try each. The server replays both runs, highest verified score wins Coins.</small>
      <div class="cc-games">${GAMES.map(([k, n, ic]) => `<label class="cc-g"><input type="radio" name="g" value="${k}" ${k === (preset || 'snake') ? 'checked' : ''}><canvas class="gc-icon" data-icon="${ic}" width="64" height="64"></canvas><b>${n}</b></label>`).join('')}</div>
      <input class="cc-msg" maxlength="80" placeholder="Add some trash talk (optional)" aria-label="Message for your friend">
      <div class="cc-stake-head"><b>💰 Put your Coins where your mouth is</b><small>You have 🪙 ${fmtC(typeof S !== 'undefined' ? S.coins : 0)}</small></div>
      <div class="cc-stakes" role="radiogroup" aria-label="Coins wager">${STAKES.map(v => `<label class="cc-s"><input type="radio" name="st" value="${v}" ${v === 0 ? 'checked' : ''}><span>${v ? fmtC(v) : 'No bet'}</span></label>`).join('')}
        <label class="cc-s"><input type="radio" name="st" value="custom"><span>Other</span></label></div>
      <input class="cc-custom" type="number" inputmode="numeric" min="${STAKE_MIN}" max="${STAKE_MAX}" step="10" placeholder="${STAKE_MIN}–${fmtC(STAKE_MAX)} Coins" aria-label="Custom wager" hidden>
      <small class="da-note cc-stake-note">Your friend matches the stake to accept. Winner takes the pot; a tie or an unaccepted challenge gives the Coins back.</small>
      <button class="btn-primary btn-xl" type="submit">Create &amp; set my score</button>
      <small class="da-note">After your run you'll get a link and a card to send on WhatsApp, Telegram or X. Links expire after 48 hours.</small></form>`;
    document.body.appendChild(el); if (typeof paintIcons === 'function') paintIcons(el);
    const closeC = () => el.remove();
    el.querySelector('[data-x]').onclick = closeC; el.querySelector('.ss-bg').onclick = closeC;
    const custom = el.querySelector('.cc-custom'), submit = el.querySelector('button[type=submit]');
    const stakeVal = () => { const v = el.querySelector('input[name=st]:checked').value; return v === 'custom' ? Math.floor(Number(custom.value) || 0) : Number(v); };
    const upd = () => {
      custom.hidden = el.querySelector('input[name=st]:checked').value !== 'custom';
      const v = stakeVal(); submit.textContent = v > 0 ? `Bet ${fmtC(v)} Coins & set my score` : 'Create & set my score';
    };
    el.querySelectorAll('input[name=st]').forEach(r => r.onchange = () => { upd(); if (!custom.hidden) custom.focus(); });
    custom.oninput = upd;
    el.querySelector('form').onsubmit = async e => {
      e.preventDefault();
      const game = el.querySelector('input[name=g]:checked').value, message = el.querySelector('.cc-msg').value.trim(), stake = stakeVal();
      if (stake && (stake < STAKE_MIN || stake > STAKE_MAX)) return toast(`Bets are ${STAKE_MIN}–${fmtC(STAKE_MAX)} Coins`, 'err');
      if (stake && typeof S !== 'undefined' && S.coins < stake) return toast(`Not enough Coins — you have ${fmtC(S.coins)}`, 'err');
      const btn = submit; btn.disabled = true;
      try { const d = await Net.post('/api/duel', { game, message, stake }); closeC(); if (stake && Net.refresh) Net.refresh(); onCreate(d); }
      catch (er) { btn.disabled = false; toast('❌ ' + er.message, 'err'); }
    };
  }
  function shareDuel(d, myScore) {
    const name = { snake: 'Snake', tetris: 'Tetris', shooter: 'Shooter' }[d.game];
    const url = (inTg() && d.link_telegram) || d.link_web;
    const done = d.status === 'done';
    const text = done ? (d.you_won ? `🏆 I just beat ${d.you === 'creator' ? d.opponent : d.creator} at ${name} on Zyforix. Think you can do better?` : `⚔️ Good ${name} duel on Zyforix. Rematch?`)
      : `⚔️ I scored ${Number(myScore ?? d[d.you + '_score'] ?? 0).toLocaleString('en-US')} in ${name} on Zyforix. Same level, one try. ${d.stake ? `💰 ${fmtC(d.stake)} Coins says you can't beat it.` : 'Beat me!'}${d.message ? ' "' + d.message + '"' : ''}`;
    const meIsCreator = d.you !== 'opponent';
    sheet({ what: 'duel', ref: d.id, title: done ? (d.you_won ? '🏆 Share your win' : 'Share the result') : '⚔️ Send your challenge', text, url,
            cardOpts: { kind: done ? (d.you_won ? 'win' : 'score') : 'challenge', game: d.game,
                        username: meIsCreator ? d.creator : d.opponent, avatar: meIsCreator ? d.creator_avatar : d.opponent_avatar,
                        score: meIsCreator ? d.creator_score : d.opponent_score, opponent: meIsCreator ? (d.opponent || 'You?') : d.creator,
                        opponentAvatar: meIsCreator ? d.opponent_avatar : d.creator_avatar,
                        opponentScore: done ? (meIsCreator ? d.opponent_score : d.creator_score) : null,
                        sub: [d.stake && !done ? `💰 ${fmtC(d.stake)} COINS ON IT` : '', d.message ? '"' + String(d.message).slice(0, 34) + '"' : ''].filter(Boolean).join(' · ') || undefined } });
  }
  return { card, sheet, composer, shareDuel, inTg };
})();

// ── referral dashboard ───────────────────────────────────────────────
const Referrals = (() => {
  let data = null, busy = false;
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const n = v => (+v || 0).toLocaleString('en-US');
  async function load() {
    const box = document.getElementById('ref-dash'); if (!box) return;
    if (!Net.token) { box.innerHTML = '<p class="da-note" style="text-align:center">Sign in to get your invite link and track your friends.</p>'; return; }
    if (busy) return; busy = true;
    try { data = await Net.get('/api/referrals'); render(box); } catch (e) { box.innerHTML = `<p class="da-note">Couldn't load referrals: ${esc(e.message)}</p>`; }
    busy = false;
  }
  function render(box) {
    const d = data, s = d.stats, r = d.rules;
    const st = { qualified: ['✓ Active player', 'ok'], pending: ['⏳ Getting started', 'wait'], held: ['🔎 Under review', 'hold'], rejected: ['✕ Not eligible', 'no'] };
    box.innerHTML = `
      <div class="ref-stats">
        <div><b>${n(s.clicks)}</b><small>Link clicks</small></div><div><b>${n(s.registrations)}</b><small>Joined</small></div>
        <div><b>${n(s.qualified)}</b><small>Active players</small></div><div><b>${n(s.active)}</b><small>Played this week</small></div>
        <div><b>${n(Math.floor(s.rewards_coins))}</b><small>Coins earned</small></div><div><b>${(+s.rewards_forge).toFixed(2)}</b><small>Test $FORGE</small></div></div>
      <div class="ref-link"><code>${esc(d.link_web)}</code><button type="button" class="btn-primary" id="ref-share">📣 Invite friends</button></div>
      <div class="pf-h">MILESTONES <small>${n(s.qualified)} active</small></div>
      <div class="ref-miles">${d.milestones.map(m => `<div class="ref-m ${m.paid ? 'paid' : m.reached ? 'reached' : ''}"><b>${m.at}</b><small>${[m.coins ? '🪙 ' + n(m.coins) : '', m.badge ? '🏅 badge' : '', m.cosmetic ? '🎨 skin' : '', m.forge ? '💎 ' + m.forge + ' test $FORGE*' : ''].filter(Boolean).join('<br>')}</small>${m.paid ? '<i>✓</i>' : ''}</div>`).join('')}</div>
      <div class="pf-h">YOUR FRIENDS <small>${n(s.pending)} getting started${s.held ? ' · ' + n(s.held) + ' under review' : ''}</small></div>
      <div class="ref-list">${d.referred.length ? d.referred.map(f => `<div class="ref-f"><div><b>${esc(f.name)}</b><small>joined ${new Date(f.joined).toLocaleDateString()}</small>
          ${f.checklist ? `<small class="ref-ck">${f.checklist.days >= r.min_days ? '✓' : '○'} ${f.checklist.days}/${r.min_days} days · ${f.checklist.plays >= r.min_plays ? '✓' : '○'} ${f.checklist.plays}/${r.min_plays} games · ${f.checklist.verified ? '✓' : '○'} trivia or Arena run · ${f.checklist.hours >= r.min_age_hours ? '✓' : '○'} 48h</small>` : ''}</div>
          <span class="ref-st ${st[f.status][1]}">${st[f.status][0]}</span></div>`).join('') : '<p class="da-note">No one yet. Send your link to a friend who likes retro games.</p>'}</div>
      <div class="ref-rules"><b>How it works</b><ul>
        <li>Your friend joins with your link and plays. They count as an <b>active player</b> after ${r.min_days} days of play, ${r.min_plays} games, one finished trivia or Arena run, and ${r.min_age_hours} hours.</li>
        <li>For each active friend: +1% mining boost (max +50%), 5% of the Coins they earn (up to ${n(r.coins_per_referral)} per friend) and 5% of their test $FORGE prizes (up to ${r.forge_per_referral} per friend).</li>
        <li>One level only: you never earn from your friends' referrals. Clicks and shares alone earn nothing.</li>
        <li>Self-referrals and duplicate accounts are held for review and may be rejected. *Test $FORGE milestone rewards are paid only while the referral pool has budget; test $FORGE has no monetary value.</li></ul></div>`;
    box.querySelector('#ref-share').onclick = () => ShareKit.sheet({ what: 'referral', ref: d.code, title: '📣 Invite friends',
      text: '🎮 Come play Zyforix with me: 16 games including chess and draughts, daily puzzles and trivia, and a verified Arena. Free on web and Telegram.',
      url: (ShareKit.inTg() && d.link_telegram) || d.link_web, note: 'Friends count once they\'ve really played. Sharing alone doesn\'t earn anything.',
      cardOpts: { kind: 'referral', game: 'star', username: (typeof S !== 'undefined' && S.username) || 'Player' } });
    const c = document.getElementById('ref-count'); if (c) c.textContent = n(s.qualified);
  }
  return { load };
})();

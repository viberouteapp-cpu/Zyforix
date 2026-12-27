const TIERS_NAME = { plus: 'Arcade Plus', vip: 'VIP' };
/* Zyforix premium store, membership perks in the UI, personal stats history, sponsored campaign cards.
 * Purchases are confirmed by the server (Stripe webhooks / Telegram payments); the page only shows what the server says. */
const Premium = (() => {
  let store = null, mine = null, interval = 'month';
  // Payment method on the web: card (Stripe, USD) or Paystack (local currency). Players in Africa default to Paystack.
  let method = (() => { try { return localStorage.getItem('zy_pay') || (/^Africa\//.test(Intl.DateTimeFormat().resolvedOptions().timeZone || '') ? 'paystack' : 'card'); } catch (e) { return 'card'; } })();
  const LOCALE = { NGN: 'en-NG', GHS: 'en-GH', KES: 'en-KE', ZAR: 'en-ZA', XOF: 'fr-CI' };   // shows ₦ / GH₵ / Ksh / R
  const money = (minor, cur) => { try { return new Intl.NumberFormat(LOCALE[cur] || undefined, { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(minor / 100); } catch (e) { return cur + ' ' + Math.round(minor / 100).toLocaleString(); } };
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const usd = c => '$' + (c / 100).toFixed(2);
  const inTg = () => !!(window.Telegram && Telegram.WebApp && Telegram.WebApp.initData);
  const dev = staff => staff ? '<span class="tier-badge dev" title="Zyforix developer">DEV</span>' : '';
  const badge = (tier, staff) => dev(staff) + (tier === 'vip' ? '<span class="tier-badge vip" title="VIP">👑</span>' : tier === 'plus' ? '<span class="tier-badge plus" title="Arcade Plus">✦</span>' : '');

  async function load() {
    const box = document.getElementById('premium-store'); if (!box) return;
    try {
      store = await fetch(API_URL + '/api/store').then(r => r.json());
      mine = Net.token ? await Net.get('/api/membership') : null;
      render(box);
    } catch (e) { box.innerHTML = `<p class="da-note">Couldn't load the store: ${esc(e.message)}</p>`; }
  }
  function openUrl(u) { if (inTg() && Telegram.WebApp.openLink) Telegram.WebApp.openLink(u); else window.open(u, '_blank', 'noopener'); }
  async function stars(sku) {
    try {
      const { link } = await Net.post('/api/stars/invoice', { sku });
      if (Telegram.WebApp.openInvoice) Telegram.WebApp.openInvoice(link, st => { if (st === 'paid') { toast('✅ Payment received!', 'success'); setTimeout(() => { Net.refresh && Net.refresh(); load(); }, 2500); } });
      else openUrl(link);
    } catch (e) { toast('❌ ' + e.message, 'err'); }
  }
  async function subscribe(tier) {
    if (!Net.requireLogin()) return;
    if (inTg()) return stars(tier + '_30');
    try {
      let r = await Net.post('/api/membership/checkout', { tier, interval });
      if (r.change_required) {
        // Already subscribed: change the plan in place (Stripe charges or credits the difference), never a second subscription.
        const f = r.change_required.from, t = r.change_required.to, per = (i) => i === 'year' ? 'yearly' : 'monthly';
        const ok = confirm(`Switch from ${f.name} (${per(f.interval)}) to ${t.name} (${per(t.interval)})?\n\n`
          + `Your current subscription is changed, not doubled. Stripe charges or credits the difference for the rest of this billing period, on the card you already use.`);
        if (!ok) return;
        r = await Net.post('/api/membership/checkout', { tier, interval, confirm_change: true });
      }
      if (r.changed) { toast(`✅ You're now on ${TIERS_NAME[r.tier] || r.tier}. Stripe will email the receipt.`, 'success'); setTimeout(() => Net.refresh && Net.refresh(), 1500); return; }
      openUrl(r.checkout_url); toast('🔗 Secure checkout opened', 'info');
    }
    catch (e) { toast('💳 ' + e.message, 'err'); }
  }
  /** Ask once for a receipt email (Paystack requires one); remembered on this device only. */
  function askEmail() {
    return new Promise((resolve) => {
      let saved = ''; try { saved = localStorage.getItem('zy_receipt_email') || ''; } catch (e) {}
      const d = document.createElement('dialog'); d.className = 'pm-dialog';
      d.innerHTML = `<form method="dialog"><h3>Email for your receipt</h3>
        <p>Paystack sends your receipt here. Zyforix doesn't keep it.</p>
        <input type="email" name="email" required autocomplete="email" inputmode="email" placeholder="you@example.com" value="${esc(saved)}">
        <div class="pm-dialog-actions"><button type="button" class="btn-ghost" value="cancel">Cancel</button><button type="submit" class="btn-primary" value="ok">Continue to Paystack</button></div></form>`;
      document.body.appendChild(d);
      const input = d.querySelector('input'), done = (v) => { d.close(); d.remove(); resolve(v); };
      d.querySelector('[value=cancel]').onclick = () => done(null);
      d.addEventListener('cancel', (e) => { e.preventDefault(); done(null); });
      d.querySelector('form').onsubmit = (e) => { e.preventDefault(); if (!input.checkValidity()) { input.reportValidity(); return; }
        try { localStorage.setItem('zy_receipt_email', input.value.trim()); } catch (x) {} done(input.value.trim()); };
      d.showModal(); input.focus();
    });
  }
  async function paystack(sku) {
    if (!Net.requireLogin()) return;
    const email = await askEmail(); if (!email) return;
    try { const r = await Net.post('/api/paystack/checkout', { sku, email }); toast('🔗 Opening Paystack…', 'info'); location.href = r.authorization_url; }
    catch (e) { toast('💳 ' + e.message, 'err'); }
  }
  async function buy(key) {
    if (!Net.requireLogin()) return;
    try { const r = await Net.post('/api/checkout', { item_key: key }); openUrl(r.checkout_url); toast('🔗 Secure checkout opened', 'info'); }
    catch (e) { toast('💳 ' + e.message, 'err'); }
  }
  function render(box) {
    const tier = mine && mine.tier, T = store.tiers, tg = inTg();
    const ps = !tg && store.paystack && store.paystack.enabled ? store.paystack : null;
    if (!ps && method === 'paystack') method = 'card';
    if (ps && !store.web_payments) method = 'paystack';
    const usePs = !!ps && method === 'paystack', web = store.web_payments || usePs;
    const psSku = (k) => `${k}_${interval === 'year' ? 365 : 30}`;
    const cur = tier ? `<div class="pm-current">${badge(tier)} <b>${esc(T[tier].name)}</b> · active until ${new Date(mine.until).toLocaleDateString()}
        ${mine.memberships.some(m => m.source === 'stripe' && m.status !== 'refunded') ? `<button type="button" class="btn-ghost" data-act="portal">Manage billing</button>` : ''}</div>` : '';
    const plan = (k, t) => {
      const pi = usePs && ps.items[psSku(k)];
      const price = tg ? `⭐ ${t.stars_30d} <small>/ 30 days</small>`
        : usePs ? (pi ? `${money(pi.minor, ps.currency)} <small>/ ${interval === 'year' ? '1 year' : '30 days'}</small>` : '<small>Not available</small>')
        : `${usd(t.usd[interval])} <small>/ ${interval}</small>`;
      const save = !tg && interval === 'year' ? `<span class="pm-save">2 months free</span>` : '';
      const on = tier === k;
      return `<div class="pm-plan ${k} ${on ? 'on' : ''}"><div class="pm-name">${badge(k)} ${esc(t.name)}</div><div class="pm-price">${price}${save}</div>
        <ul>${t.perks.map(p => `<li>${esc(p)}</li>`).join('')}</ul>
        ${on && !usePs ? '<span class="pm-own">✓ Your plan</span>' : usePs ? (pi ? `<button type="button" class="btn-primary" data-ps="${psSku(k)}">${on ? 'Add more time' : 'Pay with Paystack'}</button>` : '')
          : (tg || web) ? `<button type="button" class="btn-primary" data-sub="${k}">${tg ? 'Get with Stars' : 'Subscribe'}</button>` : '<span class="pm-soon">Card payments opening soon</span>'}</div>`;
    };
    const methodSwitch = ps && store.web_payments ? `<div class="da-tabs small pm-int pm-method" role="group" aria-label="Payment method">
        <button type="button" data-m="card" class="${!usePs ? 'on' : ''}">💳 Card (USD)</button><button type="button" data-m="paystack" class="${usePs ? 'on' : ''}">🟢 Paystack (${esc(ps.currency)})</button></div>` : '';
    box.innerHTML = `${cur}${methodSwitch}
      ${tg ? '' : `<div class="da-tabs small pm-int"><button type="button" data-int="month" class="${interval === 'month' ? 'on' : ''}">Monthly</button><button type="button" data-int="year" class="${interval === 'year' ? 'on' : ''}">Yearly</button></div>`}
      <div class="pm-plans"><div class="pm-plan free ${!tier ? 'on' : ''}"><div class="pm-name">Free</div><div class="pm-price">Free</div><ul>${store.free.map(p => `<li>${esc(p)}</li>`).join('')}</ul>${!tier ? '<span class="pm-own">✓ Your plan</span>' : ''}</div>
        ${plan('plus', T.plus)}${plan('vip', T.vip)}</div>
      <div class="pf-h">COIN &amp; SKIN PACKS</div>
      <div class="pm-items">${tg ? Object.entries(store.star_products).filter(([k]) => k.startsWith('coins_')).map(([k, p]) => `<div class="pm-item"><b>${esc(p.title)}</b><small>${esc(p.description)}</small><button type="button" class="btn-ghost" data-star="${k}">⭐ ${p.stars}</button></div>`).join('')
        : Object.entries(store.items).map(([k, it]) => `<div class="pm-item"><b>${esc(it.name)}</b><small>${esc(it.description)}</small>${
            usePs ? (ps.items[k] ? `<button type="button" class="btn-ghost" data-ps="${k}">${money(ps.items[k].minor, ps.currency)}</button>` : '')
            : web ? `<button type="button" class="btn-ghost" data-buy="${k}">${usd(it.price_cents)}</button>` : '<span class="pm-soon">Soon</span>'}</div>`).join('')}</div>
      <div class="ref-rules"><b>Fair play</b><ul>
        <li>Memberships and packs are cosmetic or convenience only. Nothing you buy changes Arena levels, scores, leagues or prizes.</li>
        <li>No purchase includes $FORGE, and purchases don't count toward any future token programme.</li>
        <li>${tg ? 'Paid with Telegram Stars. Each pass lasts 30 days and does not renew automatically.'
          : usePs ? 'Paystack passes last 30 days or 1 year and do not renew automatically. Buying again adds time. Pay by card, bank transfer or USSD.'
          : 'Card subscriptions renew automatically until you cancel; cancel any time from Manage billing and keep your perks until the period ends.'}</li>
        <li>Problems with a purchase? Email <a href="mailto:zyforixgame@gmail.com">zyforixgame@gmail.com</a>. Undelivered purchases are refunded. See the <a href="/terms#purchases">Terms</a>.</li></ul></div>`;
    box.querySelectorAll('[data-int]').forEach(b => b.onclick = () => { interval = b.dataset.int; render(box); });
    box.querySelectorAll('[data-sub]').forEach(b => b.onclick = () => subscribe(b.dataset.sub));
    box.querySelectorAll('[data-buy]').forEach(b => b.onclick = () => buy(b.dataset.buy));
    box.querySelectorAll('[data-star]').forEach(b => b.onclick = () => stars(b.dataset.star));
    box.querySelectorAll('[data-ps]').forEach(b => b.onclick = () => paystack(b.dataset.ps));
    box.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { method = b.dataset.m; try { localStorage.setItem('zy_pay', method); } catch (e) {} render(box); });
    const pb = box.querySelector('[data-act=portal]');
    if (pb) pb.onclick = async () => { try { openUrl((await Net.post('/api/membership/portal', {})).url); } catch (e) { toast('❌ ' + e.message, 'err'); } };
  }

  // ── stats history (window grows with membership) ──
  async function stats(box, days) {
    box.innerHTML = '<p class="da-note">Loading your stats…</p>';
    let s; try { s = await Net.get('/api/stats/me?days=' + days); } catch (e) { box.innerHTML = `<p class="da-note">${esc(e.message)}</p>`; return; }
    const opts = [[7, '7 days'], [30, '30 days'], [90, '90 days'], [365, '1 year'], [3650, 'All time']];
    box.innerHTML = `<div class="da-tabs small">${opts.map(([d, l]) => `<button type="button" data-d="${d}" class="${s.days === Math.min(d, s.max_days) && d <= s.max_days ? 'on' : ''}" ${d > s.max_days ? 'disabled title="Arcade Plus / VIP"' : ''}>${l}${d > s.max_days ? ' 🔒' : ''}</button>`).join('')}</div>
      <canvas class="st-chart" width="640" height="160" aria-label="Games played per day"></canvas>
      <div class="st-grid">${s.arena.map(a => `<div><b>${esc(a.game)}</b><small>${a.runs} runs · best ${(+a.best).toLocaleString()} · avg ${(+a.avg).toLocaleString()}</small></div>`).join('') || '<small class="da-note">No verified Arena runs in this window.</small>'}</div>
      ${s.trivia_by_category.length ? `<div class="pf-h">TRIVIA ACCURACY</div><div class="st-grid">${s.trivia_by_category.map(c => `<div><b>${esc(c.category)}</b><small>${c.correct}/${c.answered} · ${Math.round(c.correct / c.answered * 100)}%</small></div>`).join('')}</div>` : ''}
      ${s.max_days < 3650 ? `<small class="da-note">${s.max_days === 7 ? 'Arcade Plus unlocks 90 days of history; VIP keeps everything.' : 'VIP keeps your full history.'}</small>` : ''}`;
    box.querySelectorAll('[data-d]').forEach(b => b.onclick = () => stats(box, +b.dataset.d));
    const cv = box.querySelector('.st-chart'), g = cv.getContext('2d'), data = s.per_day;
    const max = Math.max(1, ...data.map(d => d.plays)), n = Math.max(data.length, 1), bw = cv.width / Math.max(n, 7);
    g.fillStyle = 'rgba(255,255,255,.06)'; g.fillRect(0, cv.height - 1, cv.width, 1);
    data.forEach((d, i) => { const h = (d.plays / max) * (cv.height - 20); const gr = g.createLinearGradient(0, cv.height - h, 0, cv.height);
      gr.addColorStop(0, '#2ef2ff'); gr.addColorStop(1, '#7c5cff'); g.fillStyle = gr; g.fillRect(i * bw + 2, cv.height - h, Math.max(2, bw - 4), h); });
    g.fillStyle = '#a9b0e0'; g.font = '12px Inter, sans-serif'; g.fillText(`max ${max} games/day`, 6, 14);
  }

  // ── sponsored campaigns ──
  async function campaigns() {
    let list = [];
    try { list = await fetch(API_URL + '/api/campaigns?platform=' + (inTg() ? 'telegram' : 'web'), { headers: Net.token ? { Authorization: 'Bearer ' + Net.token } : {} }).then(r => r.json()); } catch (e) { return; }
    document.querySelectorAll('.camp-slot').forEach(slot => {
      slot.innerHTML = '';
      list.slice(0, 1).forEach(c => {
        const a = document.createElement('div'); a.className = 'camp-card'; if (c.brand_color) a.style.setProperty('--camp', c.brand_color);
        a.innerHTML = `<small class="camp-dis">${esc(c.disclosure)}</small>${c.logo_url ? `<img src="${esc(c.logo_url)}" alt="${esc(c.sponsor_name)}" referrerpolicy="no-referrer" loading="lazy">` : ''}
          <div><b>${esc(c.title)}</b><p>${esc(c.descr)}</p>${c.rules ? `<details><summary>Rules</summary><p>${esc(c.rules)}</p></details>` : ''}</div>
          ${c.link_url ? `<a class="btn-ghost" href="${esc(c.link_url)}" target="_blank" rel="noopener sponsored">Visit ${esc(c.sponsor_name)}</a>` : ''}`;
        const ev = kind => fetch(API_URL + `/api/campaigns/${encodeURIComponent(c.id)}/event`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind }) }).catch(() => {});
        const lk = a.querySelector('a'); if (lk) lk.addEventListener('click', () => ev('click'));
        new IntersectionObserver((es, o) => { if (es[0].isIntersecting) { ev('impression'); o.disconnect(); } }, { threshold: .5 }).observe(a);
        slot.appendChild(a);
      });
    });
  }
  return { load, stats, campaigns, badge };
})();

function applyTheme() { document.body.classList.toggle('theme-sunset', typeof S !== 'undefined' && S.theme === 'sunset'); }

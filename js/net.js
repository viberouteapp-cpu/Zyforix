/* Zyforix network layer: sign-in, wallets, server-authoritative balance, withdrawals.
 *
 * Loaded before game.js. The server is the only source of truth for $FORGE:
 * games report earnings here, this file batches them to /api/earn, and the
 * balance shown is always "server balance + earnings not yet sent".
 */
'use strict';

const API_URL = (function () {
  try { return localStorage.getItem('zyforix_api') || window.ZYFORIX_API; }
  catch (e) { return window.ZYFORIX_API; }
})();
const AMOY_CHAIN_ID = '0x13882';
const AMOY = {
  chainId: AMOY_CHAIN_ID, chainName: 'Polygon Amoy Testnet',
  nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 },
  // First entry is what wallets save when we add the network; publicnode has been the reliable one.
  rpcUrls: ['https://polygon-amoy-bor-rpc.publicnode.com', 'https://rpc-amoy.polygon.technology'],
  blockExplorerUrls: ['https://amoy.polygonscan.com'],
};
// Reown (WalletConnect) Cloud project. Its "Allowed domains" must list every site domain.
const WC_PROJECT_ID = '48cab64c0ce3e427fea4ed6643c95496';
const REWARDS_ABI = ['function claim(uint256 amount, uint256 claimId, uint256 deadline, bytes signature)'];

let TG_USER_ID = null, TG_WALLET = null, _activeProvider = null;   // kept for older code paths

const Net = {
  token: null, kind: null,           // kind: 'telegram' | 'wallet'
  cfg: null,
  provider: null, address: null, providerName: '',
  wallets: new Map(),                // EIP-6963 discovered wallets: uuid -> {info, provider}
  queue: {}, pendingAmount: 0, pendingCoins: 0, multPending: 0, flushTimer: null,
  lastGuestNag: 0, capNotified: false,
  ready: null,
};

// ── HTTP ─────────────────────────────────────────────────────────────
async function api(path, { method = 'GET', body, auth = true, keepalive = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth && Net.token) headers.Authorization = 'Bearer ' + Net.token;
  let res;
  try {
    res = await fetch(API_URL + path, { method, headers, keepalive, cache: 'no-store',
      body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    const err = new Error('Can\'t reach the server — check your connection and try again'); err.network = true; throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && auth && Net.token) Net.signOut(true);
  if (!res.ok) { const err = new Error(data.error || `Server error ${res.status}`); err.status = res.status; throw err; }
  return data;
}
Net.post = (path, body) => api(path, { method: 'POST', body: body || {} });
Net.get = (path) => api(path);

// ── state from server → game UI ─────────────────────────────────────
function applyServerState(st) {
  if (!st || typeof S === 'undefined') return;
  S.userId = String(st.user_id);
  S.balance = Number(st.balance);                 // $FORGE (prizes only)
  S.coins = Number(st.coins) + Net.pendingCoins;  // Coins (play currency)
  S.coinsToday = Number(st.coins_today) || 0; S.coinCap = Number(st.coin_cap) || 20000;
  S.leagueTier = st.league_tier || 0; S.leagueName = st.league_name || 'Bronze';
  S.passUntil = st.pass_until ? Date.parse(st.pass_until) : 0;
  S.skinsOwned = st.skins_owned || []; S.equipped = st.equipped || {};
  S.username = st.username || '';
  S.avatar = st.avatar || 'ship'; S.title = st.title || null; S.theme = st.theme || null; S.membership = st.membership || null;
  if (typeof applyTheme === 'function') applyTheme();
  S.xp = st.xp; S.level = st.level;
  if (st.autominer) { S.auto = st.autominer; S.autoAt = Date.now(); }
  S.upgrades = { pickaxe: 0, drill: 0, laser: 0, ...(st.upgrades || {}) };
  const sh = st.shop || {};
  ['autominer', 'shield', 'extralife', 'timewarp', 'snakeslow', 'paddleboost', 'padwide',
   'mempeek', 'mathhint', 'simonslow', 'loadeddice'].forEach(k => { S.shop[k] = sh[k] || 0; });
  S.shop.earnpassUntil = sh.earn_pass_until ? Date.parse(sh.earn_pass_until) : 0;
  S.xpBoostUntil = sh.xp_boost_until ? Date.parse(sh.xp_boost_until) : 0;
  S.multLeft = Math.max(0, (sh.multiplier_actions_left || 0) - Net.multPending);
  S.weaponsOwned = (st.weapons_owned || [1]).map((v, i) => i === 0 || !!v);
  S.referralBoost = Number(st.referral_boost) || 1;
  S.referralCount = st.referral_count || 0;
  S.referralCode = st.referral_code;
  S.walletAddress = st.wallet_address || '';
  S.walletConnected = !!st.wallet_address;
  TG_WALLET = st.wallet_address || null;
  if (st.wallet_address && typeof showConnectedWallet === 'function') showConnectedWallet(st.wallet_address);
  ['updateUI', 'updateMineUpgradeUI', 'updateShopUI', 'updateWeaponUI', 'updateReferralUI', 'arenaOnState', 'progressOnState']
    .forEach(fn => { if (typeof window[fn] === 'function') try { window[fn](); } catch (e) { console.warn(fn, e); } });
  Net.renderAccountBanner();
}
Net.refresh = async function () {
  if (!Net.token) return;
  try { applyServerState(await api('/api/me')); } catch (e) { console.warn('refresh', e); }
};

// ── sessions ─────────────────────────────────────────────────────────
function saveSession() {
  try {
    if (Net.kind === 'wallet') localStorage.setItem('zyforix_session', JSON.stringify({ token: Net.token, address: Net.address }));
    else localStorage.removeItem('zyforix_session');
  } catch (e) { /* private mode */ }
}
Net.signOut = function (expired) {
  Net.token = null; Net.kind = null; Net.address = null; Net.provider = null; _activeProvider = null;
  Net.queue = {}; Net.pendingAmount = 0; Net.pendingCoins = 0; Net.multPending = 0;
  try { localStorage.removeItem('zyforix_session'); } catch (e) {}
  if (typeof S !== 'undefined') { S.walletConnected = false; S.walletAddress = ''; }
  const btn = document.getElementById('connect-btn');
  if (btn) { btn.textContent = '🔗 Connect Wallet'; btn.classList.remove('connected'); }
  const nc = document.getElementById('wallet-not-connected'), cv = document.getElementById('wallet-connected-view');
  if (nc) nc.style.display = 'block'; if (cv) cv.style.display = 'none';
  if (expired) toast('Session expired — reconnect your wallet', 'err');
  Net.renderAccountBanner();
};

async function loginTelegram() {
  const tg = window.Telegram && window.Telegram.WebApp;
  if (!tg || !tg.initData) return false;
  try { tg.ready(); tg.expand(); } catch (e) {}
  const r = await api('/api/auth/telegram', { method: 'POST', body: { init_data: tg.initData, attribution: (window.Attribution && Attribution.get()) || null }, auth: false });
  Net.token = r.token; Net.kind = 'telegram';
  TG_USER_ID = r.state.user_id;
  applyServerState(r.state);
  toast(`👋 Welcome, ${(tg.initDataUnsafe && tg.initDataUnsafe.user && tg.initDataUnsafe.user.first_name) || 'Forger'}!`, 'info');
  return true;
}

async function restoreWalletSession() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('zyforix_session') || 'null'); } catch (e) {}
  if (!saved || !saved.token) return false;
  Net.token = saved.token; Net.kind = 'wallet'; Net.address = (saved.address || '').toLowerCase();
  try { applyServerState(await api('/api/me')); } catch (e) { if (e.status === 401) return false; }
  // Silently re-attach an injected wallet that is still authorised for this site.
  setTimeout(async () => {
    for (const { info, provider } of Net.wallets.values()) {
      try {
        const accs = await provider.request({ method: 'eth_accounts' });
        if (accs && accs[0] && accs[0].toLowerCase() === Net.address) { attachProvider(provider, info.name); break; }
      } catch (e) {}
    }
  }, 600);
  return true;
}

// ── wallet discovery (EIP-6963: each installed wallet announces itself) ─
window.addEventListener('eip6963:announceProvider', (ev) => {
  const d = ev.detail;
  if (!d || !d.info || !d.provider) return;
  Net.wallets.set(d.info.uuid, d);
  Net.renderWalletOptions();
});
function discoverWallets() {
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  // Old wallets that don't support EIP-6963 still inject window.ethereum.
  const legacy = () => {
    if (!Net.wallets.size && window.ethereum) {
      const e = window.ethereum;
      const name = e.isTrust || e.isTrustWallet ? 'Trust Wallet' : e.isCoinbaseWallet ? 'Coinbase Wallet' : e.isRabby ? 'Rabby'
        : e.isMetaMask ? 'MetaMask' : 'Browser Wallet';
      Net.wallets.set('legacy', { info: { uuid: 'legacy', name, icon: '', rdns: 'legacy' }, provider: e });
      Net.renderWalletOptions();
    }
  };
  setTimeout(legacy, 500); setTimeout(legacy, 2000);
  window.addEventListener('ethereum#initialized', legacy, { once: true });   // MetaMask mobile injects late
}

const isMobile = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
// Inside Telegram even if its script is slow or failed to load: the page head sets ZY_IN_TG from Telegram's launch parameters.
const inTelegram = () => !!(window.ZY_IN_TG || (window.Telegram && window.Telegram.WebApp && window.Telegram.WebApp.initData));

/** Open a link from inside the Telegram Mini App. Telegram's in-app browser blocks window.open and app
 *  schemes, so wallet links have to go through Telegram.WebApp.openLink (https only). */
function tgOpen(url) {
  const tg = window.Telegram && window.Telegram.WebApp;
  if (!tg) return false;
  try {
    if (/^https:\/\/t\.me\//.test(url) && tg.openTelegramLink) tg.openTelegramLink(url);
    else tg.openLink(url, { try_instant_view: false });
    return true;
  } catch (e) { return false; }
}
function singleEncodeWcUri(url) {
  return url.replace(/([?&]uri=)(wc%253A[^&#]*)/i, (m, k, v) => { try { return k + decodeURIComponent(v); } catch (e) { return m; } });
}
// Inside Telegram, route every window.open (the WalletConnect wallet list uses it) through openLink.
(function patchTelegramOpen() {
  if (!inTelegram()) return;
  const native = window.open.bind(window);
  window.open = function (url, target, features) {
    let u = String(url || '');
    // WalletConnect's modal double-encodes the pairing URI on Telegram Android, expecting Telegram to decode it once.
    // openLink passes https links through as they are, so the wallet received "wc%3A…" and showed "Invalid deeplink".
    // Hand wallets the standard, singly encoded uri=wc%3A… instead.
    if (/^https?:\/\//.test(u)) u = singleEncodeWcUri(u);
    if (/^https?:\/\//.test(u)) { if (tgOpen(u)) return null; return native(u, target, features); }
    // An app link (trust://, metamask://, wc:…) can't be opened from Telegram's browser and would replace the game
    // with "net::ERR_UNKNOWN_URL_SCHEME". Use the wallet's https link instead, or do nothing.
    const web = walletWebLink(u);
    if (web) { if (!tgOpen(web)) native(web, '_blank'); }
    return null;
  };
})();
function walletWebLink(url) {
  const m = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(url);
  const app = m && WALLET_APPS[m[1].toLowerCase()];
  return app && app.web ? app.web + m[2] : null;
}

// In Chrome on Android, the wallet list opens wallets through app links such as trust://wc?uri=…, which Chrome can
// silently ignore (Trust never opens) or turn into a blank tab (MetaMask). Send them as Android intent links
// instead: Chrome opens the installed wallet straight away and stays on this page; without the app installed it
// goes to the wallet's own web link.
const WALLET_APPS = {
  trust:    { pkg: 'com.wallet.crypto.trustapp', web: 'https://link.trustwallet.com/' },
  metamask: { pkg: 'io.metamask', web: 'https://metamask.app.link/' },
  rainbow:  { pkg: 'me.rainbow', web: 'https://rnbwapp.com/' },
  okex:     { pkg: 'com.okinc.okex.gp' }, bitkeep: { pkg: 'com.bitkeep.wallet' }, safepalwallet: { pkg: 'io.safepal.wallet' },
  cbwallet: { pkg: 'org.toshi' }, zerion: { pkg: 'io.zerion.android' }, uniswap: { pkg: 'com.uniswap.mobile' },
};
function androidIntentFor(url) {
  const m = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(url);
  if (!m || /^(https?|intent|about|javascript|data|blob)$/i.test(m[1])) return null;
  const scheme = m[1].toLowerCase(), app = WALLET_APPS[scheme];
  let rest = m[2];
  // Trust Wallet's app reads everything after "uri=" as it stands and does not decode it, so an encoded
  // WalletConnect URI fails with "Invalid deeplink: wc%3A…". Hand it the URI decoded once (its universal link,
  // the fallback below, still gets it encoded as Trust's docs ask).
  let fallbackRest = rest;
  if (scheme === 'trust') {
    const w = /^wc\?uri=(.+)$/i.exec(rest);
    if (w) { try { const raw = decodeURIComponent(w[1]); rest = 'wc?uri=' + raw; fallbackRest = 'wc?uri=' + encodeURIComponent(raw); } catch (_) {} }
  }
  let tail = 'scheme=' + scheme + ';';
  if (app && app.pkg) tail += 'package=' + app.pkg + ';';
  if (app && app.web) tail += 'S.browser_fallback_url=' + encodeURIComponent(app.web + fallbackRest) + ';';
  return 'intent://' + rest + '#Intent;' + tail + 'end';
}
(function patchAndroidWalletLinks() {
  if (inTelegram() || !/Android/i.test(navigator.userAgent)) return;
  const native = window.open.bind(window);
  window.open = function (url, target, features) {
    const intent = androidIntentFor(String(url || ''));
    if (intent) { location.href = intent; return null; }
    return native(url, target, features);
  };
})();

/** Deep links that open this page inside a wallet's own browser (keeps ?ref, ?tab, ?duel). */
function walletBrowserLink(wallet) {
  const full = location.href.split('#')[0];
  const noScheme = full.replace(/^https?:\/\//, '');
  return {
    metamask: 'https://metamask.app.link/dapp/' + noScheme,
    trust: 'https://link.trustwallet.com/open_url?coin_id=966&url=' + encodeURIComponent(full),
    coinbase: 'https://go.cb-w.com/dapp?cb_url=' + encodeURIComponent(full),
  }[wallet];
}
function goTo(url) { if (inTelegram()) tgOpen(url); else location.href = url; }

/** On phones, WalletConnect requests (sign, send) only show up once the wallet app is in front.
 *  Nudge the user there using the link the wallet gave us when it connected. */
function nudgeWallet(provider) {
  if (!isMobile() || !provider || !provider.session) return;
  const r = (provider.session.peer && provider.session.peer.metadata && provider.session.peer.metadata.redirect) || {};
  const link = r.universal || r.native;
  toast('📲 Open your wallet app to approve', 'info');
  if (!link) return;
  setTimeout(() => {
    if (inTelegram()) { if (/^https:/.test(link)) tgOpen(link); }
    else if (/^https:/.test(link)) window.open(link, '_blank', 'noopener');
    else location.href = link;     // app scheme: opens the app, the page stays
  }, 350);
}

function walletTile(icon, name, desc, onClick, badge) {
  const el = document.createElement('div');
  el.className = 'wallet-opt';
  if (badge) { const b = document.createElement('div'); b.className = 'wallet-opt-badge'; b.textContent = badge; el.appendChild(b); }
  const ic = document.createElement('div'); ic.className = 'wallet-opt-icon';
  if (icon && /^data:image\/|^https:\/\//.test(icon)) {
    const img = document.createElement('img'); img.src = icon; img.alt = ''; img.width = 32; img.height = 32; ic.appendChild(img);
  } else ic.textContent = icon || '👛';
  const nm = document.createElement('div'); nm.className = 'wallet-opt-name'; nm.textContent = name;
  const ds = document.createElement('div'); ds.className = 'wallet-opt-desc'; ds.textContent = desc;
  el.append(ic, nm, ds);
  el.addEventListener('click', onClick);
  return el;
}

Net.renderWalletOptions = function () {
  const box = document.getElementById('wallet-options');
  if (!box) return;
  box.innerHTML = '';
  if (!inTelegram()) {
    for (const w of Net.wallets.values()) {
      box.appendChild(walletTile(w.info.icon, w.info.name, 'Detected in this browser', () => connectInjected(w), 'DETECTED'));
    }
  }
  box.appendChild(walletTile('🔷', 'WalletConnect', inTelegram() ? 'Works inside Telegram' : 'Trust, Rainbow, 300+ wallets',
    () => connectWalletConnect(), inTelegram() ? 'BEST HERE' : ''));
  // No wallet in this browser: on phones, offer to reopen the game inside a wallet app's browser
  // (most reliable on mobile). Inside Telegram, WalletConnect is the main route, these are a fallback.
  if (!Net.wallets.size && (isMobile() || inTelegram())) {
    const where = inTelegram() ? ' (leaves Telegram)' : '';
    box.appendChild(walletTile('🦊', 'MetaMask app', 'Open the game in MetaMask' + where, () => goTo(walletBrowserLink('metamask'))));
    box.appendChild(walletTile('🛡️', 'Trust Wallet app', 'Open the game in Trust' + where, () => goTo(walletBrowserLink('trust'))));
    box.appendChild(walletTile('🔵', 'Coinbase Wallet app', 'Open the game in Coinbase' + where, () => goTo(walletBrowserLink('coinbase'))));
  } else if (!Net.wallets.size) {
    box.appendChild(walletTile('🦊', 'MetaMask', 'Install the browser extension', () => window.open('https://metamask.io/download/', '_blank', 'noopener')));
  }
  if (!inTelegram()) box.appendChild(walletTile('✈️', 'Telegram', 'Play in @ZyforixGameBot',
    () => window.open('https://t.me/ZyforixGameBot', '_blank', 'noopener')));
  const warn = document.getElementById('telegram-warning');
  if (warn) warn.style.display = inTelegram() ? 'block' : 'none';
};

// ── connecting ───────────────────────────────────────────────────────
function utf8ToHex(s) {
  return '0x' + Array.from(new TextEncoder().encode(s)).map(b => b.toString(16).padStart(2, '0')).join('');
}
function friendly(err) {
  const code = err && (err.code || (err.error && err.error.code));
  const msg = (err && (err.reason || (err.data && err.data.message) || err.message)) || 'Failed';
  if (code === 4100 || /not been authorized/i.test(msg))
    return 'Your wallet hasn\'t allowed this site to use that account on Polygon Amoy. In MetaMask, open the zyforix.com connection, allow Polygon Amoy (or disconnect and connect again), then press Finish withdrawal';
  if (code === 4001 || code === 'ACTION_REJECTED' || /reject|denied|cancel/i.test(msg)) return 'Cancelled in wallet';
  if (/insufficient funds/i.test(msg)) return 'Not enough test POL for gas — use a faucet below';
  return msg.slice(0, 140);
}

async function connectInjected(w) {
  try { await finishConnect(w.provider, w.info.name); }
  catch (e) { toast('❌ ' + friendly(e), 'err'); }
}

// ethers is only needed to send a withdrawal, so it is loaded then, from this site, instead of on every page view.
let _ethersLoad = null;
function loadEthers() {
  if (window.ethers) return Promise.resolve(window.ethers);
  if (!_ethersLoad) _ethersLoad = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/js/vendor/ethers-5.7.2.umd.min.js'; s.async = true;
    s.onload = () => window.ethers ? resolve(window.ethers) : reject(new Error('Could not start the wallet library'));
    s.onerror = () => { _ethersLoad = null; reject(new Error('Could not load the wallet library — check your connection')); };
    document.head.appendChild(s);
  });
  return _ethersLoad;
}

let _wcLoad = null;
function loadWalletConnect() {
  if (window.ZyforixWC) return Promise.resolve(window.ZyforixWC);
  if (!_wcLoad) _wcLoad = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/js/vendor/walletconnect.js'; s.async = true;
    s.onload = () => window.ZyforixWC ? resolve(window.ZyforixWC) : reject(new Error('WalletConnect failed to start'));
    s.onerror = () => { _wcLoad = null; reject(new Error('Could not load WalletConnect — check your connection')); };
    document.head.appendChild(s);
  });
  return _wcLoad;
}
let _wcProvider = null;
async function getWalletConnectProvider() {
  if (_wcProvider) return _wcProvider;
  const { EthereumProvider } = await loadWalletConnect();
  _wcProvider = await EthereumProvider.init({
    projectId: WC_PROJECT_ID,
    optionalChains: [80002],        // optional, so wallets that don't list Amoy yet can still connect
    rpcMap: { 80002: AMOY.rpcUrls[0] },
    showQrModal: true,
    qrModalOptions: { themeMode: 'dark' },
    metadata: {
      name: 'Zyforix', description: 'Retro arcade with skill-based competitions.',
      url: location.origin, icons: [location.origin + '/android-chrome-192x192.png'],
      // Where the wallet sends the player back after approving.
      // On the web there is no link that returns to the player's own browser: a link to this site makes some wallets
      // (MetaMask) open the game in their built-in browser instead. So only Telegram gets one.
      ...(inTelegram() ? { redirect: { universal: 'https://t.me/ZyforixGameBot' } } : {}),
    },
  });
  _wcProvider.on('disconnect', () => { if (Net.provider === _wcProvider) { Net.provider = null; _activeProvider = null; } });
  return _wcProvider;
}
/** After a reload the WalletConnect session is still stored; re-attach it without a new QR/pairing. */
async function restoreWalletConnect() {
  try {
    if (!Object.keys(localStorage).some(k => k.startsWith('wc@2:'))) return false;
    const p = await getWalletConnectProvider();
    const acc = p.session && p.accounts && p.accounts[0];
    const mine = (Net.address || (typeof S !== 'undefined' && S.walletAddress) || '').toLowerCase();
    if (acc && mine && acc.toLowerCase() === mine) { attachProvider(p, 'WalletConnect'); return true; }
  } catch (e) {}
  return false;
}
async function connectWalletConnect() {
  toast('⏳ Opening WalletConnect…', 'info');
  try {
    const p = await getWalletConnectProvider();
    // A session left over from earlier (another wallet, or another person on this device) is never reused silently:
    // only one for the wallet this account already proved is kept; anything else starts a fresh wallet choice.
    const old = p.session && p.accounts && p.accounts[0];
    const mine = ((typeof S !== 'undefined' && S.walletAddress) || '').toLowerCase();
    if (p.session && !(old && mine && old.toLowerCase() === mine)) { try { await p.disconnect(); } catch (e) {} }
    if (!p.session) {
      try { await p.connect(); }
      catch (e) {
        if (!relayTrouble(e)) throw e;
        // The connection to WalletConnect's relay dropped (common on mobile data, or after the app was in the
        // background). Start again with a fresh connection once.
        toast('⏳ Reconnecting to WalletConnect…', 'info');
        await resetWalletConnect();
        const p2 = await getWalletConnectProvider();
        await p2.connect();
        return finishConnect(p2, 'WalletConnect');
      }
    }
    await finishConnect(p, 'WalletConnect');
  } catch (e) {
    toast('❌ ' + (relayTrouble(e) ? 'Could not reach WalletConnect. Check your internet connection and try again, or use the MetaMask option.' : friendly(e)), 'err');
  }
}
function relayTrouble(e) {
  const m = String((e && (e.message || e)) || '');
  return /publish|relay|socket|stalled|transport|network|timed? ?out|fetch/i.test(m) && !/reject|denied|cancel/i.test(m);
}
async function resetWalletConnect() {
  const p = _wcProvider; _wcProvider = null;
  try { if (p && p.signer && p.signer.client && p.signer.client.core) await p.signer.client.core.relayer.transportClose(); } catch (e) {}
  // Drop the stored pairing data that no longer has a live session, so the new attempt starts clean.
  try { Object.keys(localStorage).filter(k => k.startsWith('wc@2:')).forEach(k => localStorage.removeItem(k)); } catch (e) {}
}

function attachProvider(provider, name) {
  Net.provider = provider; _activeProvider = provider; Net.providerName = name;
  if (provider._zyforixHooked) return;
  provider._zyforixHooked = true;
  if (provider.on) provider.on('accountsChanged', (accs) => {
    if (Net.provider !== provider) return;
    const a = (accs && accs[0] || '').toLowerCase();
    if (!a) { Net.provider = null; _activeProvider = null; toast('Wallet disconnected', 'info'); return; }
    if (S.walletAddress && a !== S.walletAddress.toLowerCase()) {
      if (Net.kind === 'wallet') Net.signOut();
      else { Net.provider = null; _activeProvider = null; }
      toast('Wallet account changed — connect again to sign in with it', 'info');
    }
  });
}

/** Yes/no question: Telegram's own dialog inside Telegram, the browser's elsewhere. */
function askConfirm(text) {
  const tg = window.Telegram && window.Telegram.WebApp;
  if (tg && tg.initData && tg.showConfirm) return new Promise(res => { try { tg.showConfirm(text, ok => res(!!ok)); } catch (e) { res(window.confirm(text)); } });
  return Promise.resolve(window.confirm(text));
}

async function finishConnect(provider, name) {
  const accs = await provider.request({ method: 'eth_requestAccounts' });
  const address = accs && accs[0];
  if (!address) throw new Error('No account returned');
  const lower = address.toLowerCase();
  const alreadyProven = Net.token && S.walletAddress && S.walletAddress.toLowerCase() === lower;
  if (!alreadyProven) {
    const purpose = Net.kind === 'telegram' ? 'link' : 'login';
    const short = lower.slice(0, 6) + '…' + lower.slice(-4);
    if (purpose === 'link' && !(await askConfirm(`Link wallet ${short} to this Telegram account?\n\nAny Coins and test $FORGE on that wallet's Zyforix account move here. Only continue if the wallet is yours.`))) {
      if (provider === _wcProvider) { try { await provider.disconnect(); } catch (e) {} }
      toast('Wallet not linked', 'info'); return;
    }
    const { message } = await api(`/api/auth/nonce?address=${lower}&purpose=${purpose}`, { auth: false });
    toast(`✍️ Sign the message in your wallet for ${short} (free, no gas)`, 'info');
    if (provider === _wcProvider) nudgeWallet(provider);
    const signature = await provider.request({ method: 'personal_sign', params: [utf8ToHex(message), address] });
    if (purpose === 'link') {
      applyServerState(await Net.post('/api/wallet/link', { address: lower, signature }));
    } else {
      const r = await api('/api/auth/wallet', { method: 'POST', auth: false, body: { address: lower, signature, attribution: (window.Attribution && Attribution.get()) || null } });
      Net.token = r.token; Net.kind = 'wallet';
      applyServerState(r.state);
    }
  }
  Net.address = lower;
  attachProvider(provider, name);
  saveSession();
  Net.renderWalletSession();
  ensureChain(provider).catch(() => {});   // nice-to-have now; required again at withdraw
  toast(`✅ ${name} connected: ${address.slice(0, 6)}…${address.slice(-4)}`, 'success');
  Net.loadWithdrawals();
  Net.applyPendingReferral();
}

async function ensureChain(provider, force) {
  const current = await provider.request({ method: 'eth_chainId' }).catch(() => null);
  // MetaMask grants networks per site: eth_chainId can say Amoy while this site isn't allowed to use it, so before a
  // transaction we always ask to switch (a no-op when allowed, a permission prompt when not).
  if (!force && current && (current.toLowerCase() === AMOY_CHAIN_ID || Number(current) === 80002)) return;
  if (provider === _wcProvider) nudgeWallet(provider);
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: AMOY_CHAIN_ID }] });
  } catch (e) {
    const code = e && (e.code || (e.data && e.data.originalError && e.data.originalError.code));
    if (code === 4902 || code === -32603 || /unrecognized|not added|unknown chain/i.test(e.message || '')) {
      await provider.request({ method: 'wallet_addEthereumChain', params: [AMOY] });
    } else throw e;
  }
}

// ── earning (batched, server-capped) ─────────────────────────────────
Net.earn = function (source, amount, xp) {
  amount = Number(amount) || 0;
  if (!Net.token) {
    if (Date.now() - Net.lastGuestNag > 90000) {
      Net.lastGuestNag = Date.now();
      toast('🔒 Connect a wallet (or open in Telegram) to save the $FORGE you earn', 'info');
    }
    return false;
  }
  const q = Net.queue[source] || (Net.queue[source] = { source, amount: 0, xp: 0, count: 0 });
  q.amount += amount; q.xp += Number(xp) || 0; q.count += 1;
  Net.pendingAmount += amount; Net.pendingCoins += amount * 10000;
  if (!Net.flushTimer) Net.flushTimer = setTimeout(() => Net.flush(), 4000);
  return true;
};
Net.useMultiplier = function () { Net.multPending += 1; };

Net.flush = async function (keepalive) {
  clearTimeout(Net.flushTimer); Net.flushTimer = null;
  const items = Object.values(Net.queue);
  const mult = Net.multPending;
  if (!Net.token || (!items.length && !mult)) return;
  Net.queue = {}; Net.multPending = 0;
  const sent = items.reduce((a, i) => a + i.amount, 0);
  const sentCoins = sent * 10000;
  const body = {
    mult_used: mult,
    items: items.map(i => ({ source: i.source, amount: i.amount.toFixed(18).replace(/\.?0+$/, '') || '0',
      xp: Math.round(i.xp), count: Math.max(1, i.count) })),
  };
  try {
    const r = await api('/api/earn', { method: 'POST', body, keepalive: !!keepalive });
    Net.pendingAmount = Math.max(0, Net.pendingAmount - sent);
    Net.pendingCoins = Math.max(0, Net.pendingCoins - sentCoins);
    S.coins = Number(r.coins) + Net.pendingCoins; S.balance = Number(r.balance);
    S.level = r.level; S.xp = r.xp;
    S.coinsToday = Number(r.coins_today); S.coinCap = Number(r.coin_cap);
    if (r.capped && !Net.capNotified) {
      Net.capNotified = true;
      toast(`⏳ Arcade Coin cap reached for today (${S.coinCap.toLocaleString()}). The Arena still pays — try today's challenge!`, 'info');
    }
    Net.renderAccountBanner();
    if (typeof updateUI === 'function') updateUI();
  } catch (e) {
    if (e.network) {          // put it back and retry later
      items.forEach(i => { const q = Net.queue[i.source] || (Net.queue[i.source] = { source: i.source, amount: 0, xp: 0, count: 0 });
        q.amount += i.amount; q.xp += i.xp; q.count += i.count; });
      Net.multPending += mult;
      Net.flushTimer = setTimeout(() => Net.flush(), 15000);
    } else {
      Net.pendingAmount = Math.max(0, Net.pendingAmount - sent);
      Net.pendingCoins = Math.max(0, Net.pendingCoins - sentCoins);
      Net.refresh();
    }
  }
};
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') Net.flush(true); });
window.addEventListener('pagehide', () => Net.flush(true));

// Spend helpers return fresh numbers from the server; callers update UI.
Net.requireLogin = function () {
  if (Net.token) return true;
  toast('🔒 Connect a wallet or open in Telegram first', 'err');
  if (typeof switchToWalletTab === 'function') switchToWalletTab();
  return false;
};
Net.useItem = function (item) {
  if (!Net.token) return;
  Net.post('/api/shop/use', { item }).catch(e => console.warn('use item', item, e));
};

// ── withdrawals ──────────────────────────────────────────────────────
let _withdrawing = false;
Net.withdraw = async function (amount) {
  if (_withdrawing) return;
  if (!Net.requireLogin()) return;
  if (Net.cfg && !Net.cfg.withdrawals_enabled) return toast('Withdrawals are paused while the new contract is deployed', 'err');
  if (!S.walletAddress) return toast('Connect and verify a wallet first', 'err');
  if (!Net.provider && await restoreWalletConnect()) { /* reattached */ }
  if (!Net.provider) {
    toast('Reconnect your wallet to sign the claim transaction', 'info');
    Net.showWalletPicker();
    return;
  }
  _withdrawing = true;
  try {
    await Net.flush();
    const accs = await Net.provider.request({ method: 'eth_accounts' });
    if (!accs[0] || accs[0].toLowerCase() !== S.walletAddress.toLowerCase())
      throw new Error(`Switch your wallet to ${S.walletAddress.slice(0, 6)}…${S.walletAddress.slice(-4)} (the verified one)`);

    let { open } = await api('/api/withdraw');
    let v = open;
    if (v) toast(`Resuming your unfinished withdrawal of ${fmt(v.amount)} $FORGE`, 'info');
    else {
      toast('⏳ Preparing withdrawal…', 'info');
      v = await Net.post('/api/withdraw', { amount: String(amount) });
      Net.refresh();
    }
    // Make sure this site may use the verified account and Polygon Amoy (asks only if it's missing).
    await Net.provider.request({ method: 'eth_requestAccounts' }).catch(() => {});
    await ensureChain(Net.provider, true);
    const ethers = await loadEthers();
    const web3 = new ethers.providers.Web3Provider(Net.provider, 'any');
    const signer = web3.getSigner();
    const contract = new ethers.Contract(v.contract, REWARDS_ABI, signer);
    // Polygon enforces a ≥25 gwei priority fee; ethers v5's default (1.5 gwei) gets stuck.
    const block = await web3.getBlock('latest');
    const tip = ethers.utils.parseUnits('30', 'gwei');
    const overrides = { maxPriorityFeePerGas: tip, maxFeePerGas: block.baseFeePerGas.mul(2).add(tip) };
    toast('🦊 Confirm the claim in your wallet…', 'info');
    if (Net.provider === _wcProvider) nudgeWallet(Net.provider);
    let tx;
    try { tx = await contract.claim(v.amount_wei, v.claim_id, v.deadline, v.signature, overrides); }
    catch (e) {
      const c = e && (e.code || (e.error && e.error.code));
      if (!(c === 4100 || /not been authorized/i.test((e && e.message) || ''))) throw e;
      // Ask the wallet to (re)grant this site the account and network, then try once more.
      toast('🔐 Allow zyforix.com to use your account on Polygon Amoy…', 'info');
      await Net.provider.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });
      await ensureChain(Net.provider, true);
      tx = await contract.claim(v.amount_wei, v.claim_id, v.deadline, v.signature, overrides);
    }
    Net.post('/api/withdraw/submitted', { claim_id: v.claim_id, tx_hash: tx.hash }).catch(() => {});
    toast('⏳ Waiting for confirmation…', 'info');
    await tx.wait();
    addTx('💸 Withdrawal', '-' + fmt(v.amount));
    toast(`✅ ${fmt(v.amount)} $FORGE sent to your wallet!`, 'success');
    Net.showTx(tx.hash);
    Net.loadWithdrawals();
  } catch (e) {
    const m = friendly(e);
    toast('❌ ' + (m === 'Cancelled in wallet' ? 'Cancelled. Your withdrawal stays reserved for 30 min — press Withdraw again to finish it.' : m), 'err');
    Net.refresh();
  } finally { _withdrawing = false; }
};
Net.showTx = function (hash) {
  const el = document.getElementById('withdraw-last-tx');
  if (!el) return;
  el.innerHTML = '';
  const a = document.createElement('a');
  a.href = 'https://amoy.polygonscan.com/tx/' + hash; a.target = '_blank'; a.rel = 'noopener';
  a.textContent = 'View transaction ↗'; a.style.color = 'var(--cyan)';
  el.appendChild(a);
};
Net.loadWithdrawals = async function () {
  if (!Net.token) return;
  try {
    const { open, history } = await api('/api/withdraw');
    const h = document.getElementById('claim-history');
    if (h) {
      h.innerHTML = '';
      if (!history.length) h.textContent = 'No withdrawals yet.';
      history.forEach(c => {
        const row = document.createElement('div'); row.className = 'tx-item';
        const label = { pending: '⏳ Reserved', submitted: '📤 Sent', paid: '✅ Paid', refunded: '↩️ Expired (refunded)' }[c.status] || c.status;
        const t = document.createElement('span'); t.className = 'tx-type'; t.textContent = label;
        const am = document.createElement('span'); am.className = 'tx-amount'; am.textContent = '-' + fmt(c.amount);
        const tm = document.createElement('span'); tm.className = 'tx-time';
        if (c.tx_hash) { const a = document.createElement('a'); a.href = 'https://amoy.polygonscan.com/tx/' + c.tx_hash; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'tx ↗'; a.style.color = 'var(--cyan)'; tm.appendChild(a); }
        else tm.textContent = new Date(c.created_at).toLocaleDateString();
        row.append(t, am, tm); h.appendChild(row);
      });
    }
    const btn = document.getElementById('withdraw-btn');
    if (btn) btn.textContent = open ? `⬇ Finish withdrawal (${fmt(open.amount)} $FORGE)` : '⬇ Withdraw to my wallet';
  } catch (e) { /* not fatal */ }
};
Net.showWalletPicker = function () {
  const nc = document.getElementById('wallet-not-connected'), cv = document.getElementById('wallet-connected-view');
  if (nc) nc.style.display = 'block';
  if (cv && !S.walletAddress) cv.style.display = 'none';
  Net.renderWalletOptions();
  if (typeof switchToWalletTab === 'function') switchToWalletTab();
  if (nc) nc.scrollIntoView({ behavior: 'smooth', block: 'center' });
};

// ── referrals from ?ref= links ───────────────────────────────────────
Net.applyPendingReferral = async function () {
  let code = null;
  try {
    code = new URLSearchParams(location.search).get('ref') || localStorage.getItem('zyforix_ref');
    if (code) localStorage.setItem('zyforix_ref', code);
  } catch (e) {}
  if (!code || !Net.token) return;
  try {
    const at = (window.Attribution && Attribution.get()) || {};
    const r = await Net.post('/api/referral', { code, source: at.source || 'referral', campaign: at.campaign || null });
    if (r.referrer_id) toast(r.status === 'under_review' ? '🔎 Invite received — it will be checked before it counts.' : '🎉 Invite applied! Play a few days to count as an active friend.', 'success');
    try { localStorage.removeItem('zyforix_ref'); } catch (e) {}
  } catch (e) {
    if (e.status && e.status < 500) try { localStorage.removeItem('zyforix_ref'); } catch (x) {}
  }
};

// ── account banner (guest / season notice) ───────────────────────────
// ── wallet session (what this device is connected to, signed in or not) ──
function wcSessionAddress() {
  try {
    for (const k of Object.keys(localStorage)) {
      if (!k.startsWith('wc@2:client') || !k.endsWith('//session')) continue;
      for (const s of JSON.parse(localStorage.getItem(k) || '[]'))
        for (const ns of Object.values(s.namespaces || {}))
          for (const acc of (ns.accounts || [])) { const a = String(acc).split(':').pop(); if (/^0x[0-9a-fA-F]{40}$/.test(a)) return a.toLowerCase(); }
    }
  } catch (e) {}
  return null;
}
Net.walletSession = () => (Net.provider && Net.address) ? Net.address : wcSessionAddress();
Net.disconnectWallet = async function () {
  const end = (async () => {
    if (_wcProvider || Object.keys(localStorage).some(k => k.startsWith('wc@2:'))) {
      const p = await getWalletConnectProvider(); if (p.session) await p.disconnect();
    }
  })().catch(() => {});
  await Promise.race([end, new Promise(r => setTimeout(r, 4000))]);   // tell the wallet if we can; never wait on a slow relay
  try { Object.keys(localStorage).filter(k => k.startsWith('wc@2:')).forEach(k => localStorage.removeItem(k)); } catch (e) {}
  Net.provider = null; _activeProvider = null;
  if (Net.kind === 'wallet') Net.signOut(); else Net.address = null;
  toast('Wallet disconnected', 'info');
  Net.renderWalletSession();
};
Net.renderWalletSession = function () {
  const el = document.getElementById('wallet-session'); if (!el) return;
  const a = Net.walletSession();
  el.style.display = a ? 'flex' : 'none';
  const t = document.getElementById('wallet-session-addr'); if (a && t) t.textContent = a.slice(0, 6) + '…' + a.slice(-4);
};

Net.renderAccountBanner = function () {
  Net.renderWalletSession();
  const el = document.getElementById('account-banner');
  if (!el) return;
  if (Net.token) {
    el.className = 'account-banner ok';
    const pass = S.passUntil > Date.now() ? ' · ⭐ Forge Pass' : '';
    el.textContent = `🏆 ${S.leagueName || 'Bronze'} League${pass} · 🪙 ${Math.floor(S.coins || 0).toLocaleString()} Coins · 💎 ${(S.balance || 0).toFixed(2)} $FORGE`;
  } else {
    el.className = 'account-banner guest';
    el.textContent = '🔒 Guest mode — nothing is saved. Connect a wallet or open in Telegram to compete and earn.';
  }
};

// ── boot ─────────────────────────────────────────────────────────────
Net.ready = (async function boot() {
  discoverWallets();
  api('/api/config', { auth: false }).then(c => {
    Net.cfg = c;
    const note = document.getElementById('withdraw-note');
    if (note) note.textContent = c.withdrawals_enabled
      ? `Minimum ${c.min_withdraw} $FORGE · up to ${c.max_withdraw_per_day}/day · you pay a little test POL gas`
      : '⏸ Withdrawals are paused while the upgraded rewards contract is deployed. Your balance is safe.';
  }).catch(() => {});
  try {
    if (!(await loginTelegram())) await restoreWalletSession();
    if (Net.token && (Net.address || S.walletAddress) && !Net.provider) setTimeout(() => { if (!Net.provider) restoreWalletConnect(); }, 6000);
  } catch (e) { console.warn('login', e); toast('⚠️ ' + e.message, 'err'); }
  Net.renderWalletOptions();
  Net.renderAccountBanner();
  Net.loadWithdrawals();
  Net.applyPendingReferral();
  if (new URLSearchParams(location.search).get('tab') === 'withdraw' && typeof switchToWalletTab === 'function') switchToWalletTab();
  // Arena deep links (?duel=…, Telegram start_param) are handled in arena.js once it loads.
})();

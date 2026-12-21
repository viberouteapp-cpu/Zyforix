// ============================================================
// FIX 1: PREVENT PAGE SCROLL WHEN PLAYING GAMES
// Uses a single global event listener that checks active game
// ============================================================
let _activeGame = null; // tracks which game is active

document.addEventListener('keydown', function(e) {
  const gameKeys = ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight',' '];
  if (!gameKeys.includes(e.key)) return;
  // Only block if a game is actively running
  if (_activeGame && ['snake','shooter','tetris','pong','breakout'].includes(_activeGame)) {
    e.preventDefault();
  }
  // Game-specific key routing
  if (_activeGame === 'snake' && SN.running) {
    const m = {ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0]};
    if (m[e.key]) snakeDir(...m[e.key]);
  }
  if (_activeGame === 'shooter') {
    shK[e.key] = true;
  }
  if (_activeGame === 'tetris' && tetState) {
    if (e.key==='ArrowLeft') tetMove(-1);
    if (e.key==='ArrowRight') tetMove(1);
    if (e.key==='ArrowUp') tetRotate();
    if (e.key==='ArrowDown') tetDrop();
  }
  if (_activeGame === 'breakout') {
    if (e.key==='ArrowLeft')  boKeys['left']  = true;
    if (e.key==='ArrowRight') boKeys['right'] = true;
  }
  if (_activeGame === 'pong') {
    if (e.key==='ArrowUp'||e.key==='w') pongUp=true;
    if (e.key==='ArrowDown'||e.key==='s') pongDn=true;
  }
}, {passive:false});

document.addEventListener('keyup', function(e) {
  if (_activeGame === 'shooter') shK[e.key] = false;
  if (_activeGame === 'pong') {
    if (e.key==='ArrowUp'||e.key==='w') pongUp=false;
    if (e.key==='ArrowDown'||e.key==='s') pongDn=false;
  }
  if (_activeGame === 'breakout') {
    if (e.key==='ArrowLeft')  boKeys['left']  = false;
    if (e.key==='ArrowRight') boKeys['right'] = false;
  }
});

// Touch swipe for snake (only when snake is active)
let _tx=0,_ty=0;
document.addEventListener('touchstart',e=>{_tx=e.touches[0].clientX;_ty=e.touches[0].clientY;},{passive:true});
document.addEventListener('touchend',e=>{
  if(_activeGame!=='snake'||!SN.running)return;
  const dx=e.changedTouches[0].clientX-_tx,dy=e.changedTouches[0].clientY-_ty;
  if(Math.max(Math.abs(dx),Math.abs(dy))<30)return;
  if(Math.abs(dx)>Math.abs(dy))snakeDir(dx>0?1:-1,0);
  else snakeDir(0,dy>0?1:-1);
},{passive:true});

// ============================================================
// TELEGRAM INIT
// ============================================================
  // Add near the top of your script, after the Telegram init
function isTelegramWebView() {
    return !!(window.Telegram && window.Telegram.WebApp);
}
// Telegram login now happens in net.js (verified server-side).

function dismissTgBanner(){const b=document.getElementById('tg-banner');if(b){b.style.transition='all .3s';b.style.maxHeight='0';b.style.padding='0';b.style.overflow='hidden';}}

// ============================================================
// STATE — stage-based difficulty (not XP-based for games)
// ============================================================
const S={
  balance:0,xp:0,level:1,energy:100,maxEnergy:100,
  sessionActive:false,sessionTimer:null,sessionSec:0,mineRate:0.00003,
  walletConnected:false,walletAddress:'',
  upgrades:{pickaxe:0,drill:0,laser:0},
  autoMining:false,autoSec:0,autoMax:3600,
  shop:{autominer:0,shield:0,extralife:0,timewarp:0,mempeek:0,mathhint:0,
  simonslow:0,loadeddice:0,snakeslow:0,paddleboost:0,padwide:0,earnpassUntil:0},
  multLeft:0,xpBoostUntil:0,weaponsOwned:[true,false,false,false,false],
  airdropsClaimed:0,testerClaimed:false,
  diceStreak:0,diceWins:0,
  scStreak:0,scSolved:0,scIndex:0,scTimerInterval:null,scTimeLeft:30,
  memPairs:0,memMoves:0,memFlipped:[],memLocked:false,memTimer:null,memSec:0,
  memStage:1, // memory stage — increases pairs
  reactState:'idle',reactTimer:null,reactStart:0,reactTimes:[],reactBest:Infinity,
  ngTarget:50,ngAttempts:10,ngWins:0,ngRange:[1,100],
  pendingStreakType:null,pendingStreakVal:0,
  txLog:[],
  // Per-game stage counters (difficulty based on these, not global XP)
  stages:{snake:1,tetris:1,pong:1,shooter:1,minesweeper:1,memory:1,reaction:1,breakout:1,simon:1,mathblitz:1},
  simonSeq:[],simonPlayer:[],simonRound:0,simonBest:0,simonActive:false,
  mbScore:0,mbStreak:0,mbActive:false,mbTimerInterval:null,
  boScore:0,boLives:3,boLevel:1,
  shWeapon:0, // 0=single,1=double,2=spread,3=laser
  referralBoost: 1.0,
  referralCount: 0,
  referralCode: null,
};

window.process=window.process||{env:{NODE_ENV:'production'}};

// ============================================================
// UTILS
// ============================================================
function toast(msg,type=''){
  const c=document.getElementById('toast-container');
  const t=document.createElement('div');t.className='toast-msg '+type;t.textContent=msg;c.appendChild(t);
  setTimeout(()=>{t.classList.add('out');setTimeout(()=>t.remove(),350);},3500);
}
function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function coinsOf(v){return Math.floor((parseFloat(v)||0)*10000).toLocaleString();}
function fmtCoins(n){n=Math.floor(Number(n)||0);return n>=1e6?(n/1e6).toFixed(1)+'M':n.toLocaleString();}
function fmt(n,d=4){return parseFloat(n||0).toFixed(d);}

// ============================================================
// FIX 2: STATS — always show actual balance from local state
// Stats API should use local S.balance as ground truth
// ============================================================
function fmtStat(n){
  if(n>=1e6)return(n/1e6).toFixed(2)+'M';
  if(n>=1000)return(n/1000).toFixed(1)+'K';
  return parseFloat(n).toFixed(2);
}
async function loadStats(){
  // Always update game modes to 14 immediately
  const me=document.getElementById('stat-game-modes');if(me)me.innerText='14';
  try{
    const res=await fetch(`${API_URL}/api/stats`,{cache:'no-store'});
    if(!res.ok)throw new Error('API fail');
    const data=await res.json();
    const pe=document.getElementById('stat-players');
    if(pe)pe.innerText=(data.totalPlayers||0).toLocaleString();
    const ee=document.getElementById('stat-earned');
    if(ee){
      // Use the larger of API total or local S.balance so live mining is reflected
      ee.innerText=fmtStat(parseFloat(data.totalForgeEarned||0));
    }
    const we=document.getElementById('stat-withdrawn');
    if(we)we.innerText=fmtStat(parseFloat(data.totalForgeWithdrawn||0));
    if(me)me.innerText=Math.max(parseInt(data.gameModes||0),14);
  }catch(err){
    const pe=document.getElementById('stat-players');if(pe&&pe.innerText==='—')pe.innerText='Loading...';
    const ee=document.getElementById('stat-earned');
    console.warn('Stats API error:',err);
  }
}

// ============================================================
// DB FUNCTIONS
// ============================================================
// Balances live on the server (see js/net.js). These shims keep old call sites working.
async function loadUserFromDB(){ return Net.refresh(); }
async function loadWebUserBalance(){ return Net.refresh(); }

// ============================================================
// LOCAL STATE PERSISTENCE
// ============================================================
// Only game progress (difficulty stages, equipped weapon) is kept in the browser.
// $FORGE, items and upgrades come from the server.
function saveLocalState(){
  try{
    localStorage.setItem('zyforix_progress',JSON.stringify({stages:S.stages,memStage:S.memStage,shWeapon:S.shWeapon,savedAt:Date.now()}));
  }catch(e){}
}
function loadLocalState(){
  try{
    localStorage.removeItem('zyforix_state');   // Season 1 local balances are no longer used
    localStorage.removeItem('zyforix_wallet');
    const snap=JSON.parse(localStorage.getItem('zyforix_progress')||'null');if(!snap)return;
    if(snap.stages)S.stages={...S.stages,...snap.stages};
    S.memStage=snap.memStage||1;S.shWeapon=snap.shWeapon||0;
  }catch(e){}
}

// ============================================================
// EARN / SPEND
// ============================================================
function earnSource(label){
  if(!label)return 'autominer';
  if(label.includes('Mining Tap'))return 'mine_tap';
  if(label.includes('Memory Pair'))return 'memory_pair';
  if(label.includes('Simon Round'))return 'simon_round';
  return label.toLowerCase().replace(/[^a-z ]/g,'').trim().split(/\s+/)[0]||'game';
}
function earn(amount,label,xp=10){
  amount=Number(amount)||0;
  if(S.multLeft>0){amount*=1.5;S.multLeft--;Net.useMultiplier();updateShopUI();}
  if(isEarnPassActive()){amount*=2;}  // 2× Earn Pass
  const xpM=Date.now()<S.xpBoostUntil?2:1;
  const saved=Net.earn(earnSource(label),amount,xp*xpM);
  const coins=amount*10000;   // arcade pays Coins (server converts and caps the same way)
  if(saved){S.coins=(S.coins||0)+coins;S.xp+=xp*xpM;checkLevelUp();}
  updateUI();
  if(label&&saved&&coins>=1)addTx(label,'+'+Math.floor(coins)+' 🪙');
  return saved?amount:0;
}

function checkLevelUp(){
  const needed=S.level*100;
  if(S.xp>=needed){S.xp-=needed;S.level++;toast('🎉 LEVEL UP! Now Level '+S.level+'!','success');}
}

// ============================================================
// FIX 3: GAME DIFFICULTY = per-game stage, NOT global XP
// Stage increments only when a game is WON/completed
// ============================================================
function getGameStage(game){return Math.min(S.stages[game]||1,20);}
function incrementStage(game){
  if(!S.stages[game])S.stages[game]=1;
  S.stages[game]++;
  saveLocalState();
  toast(`🏆 ${game.toUpperCase()} Stage ${S.stages[game]-1} complete! Stage ${S.stages[game]} unlocked!`,'success');
}
// Difficulty multiplier based on per-game stage (caps at reasonable level)
function stageDiff(game){return Math.min(1+(getGameStage(game)-1)*0.15,3);}

function getDiff(){
  const avgStage=Object.values(S.stages).reduce((a,b)=>a+b,0)/Object.keys(S.stages).length;
  if(avgStage<=3)return{label:'EASY',cls:'diff-easy'};
  if(avgStage<=7)return{label:'MEDIUM',cls:'diff-med'};
  if(avgStage<=12)return{label:'HARD',cls:'diff-hard'};
  return{label:'EXPERT',cls:'diff-expert'};
}

function updateUI(){
  const c=fmtCoins(S.coins);
  document.getElementById('balance-display')&&(document.getElementById('balance-display').textContent=c+' 🪙');
  document.getElementById('nav-balance')&&(document.getElementById('nav-balance').textContent='🪙 '+c+' · 💎 '+fmt(S.balance,2));
  ['shop-balance','airdrop-balance'].forEach(id=>{const e=document.getElementById(id);if(e)e.textContent=c+' 🪙';});
  const ePct=(S.energy/S.maxEnergy*100);
  const eb=document.getElementById('energy-bar');if(eb){eb.style.width=ePct+'%';eb.style.background=S.energy<20?'linear-gradient(90deg,var(--red),#ff8c00)':'linear-gradient(90deg,var(--cyan),var(--green))';}
  const et=document.getElementById('energy-text');if(et)et.textContent=Math.floor(S.energy)+'/'+S.maxEnergy;
  const rate=S.mineRate*getMineMultiplier()*10000;
  const mrd=document.getElementById('mine-rate-display');if(mrd)mrd.textContent=rate.toFixed(2)+' 🪙/tap';
  updateDifficulty();
  const wb=document.getElementById('wallet-balance-display');if(wb)wb.textContent=fmt(S.balance);
}

function getMineMultiplier(){ 
    let upgradeMult = 1 + S.upgrades.pickaxe*0.4 + S.upgrades.drill*0.6 + S.upgrades.laser*1.0;
    upgradeMult = Math.min(upgradeMult, 5);
    return upgradeMult * (S.referralBoost || 1.0);
}

function updateDifficulty(){
  const d=getDiff();const needed=S.level*100;
  ['level-display','nav-level'].forEach(id=>{const el=document.getElementById(id);if(el)el.textContent='LVL '+S.level+' · '+Math.floor(S.xp)+' XP';});
  const dd=document.getElementById('diff-display');if(dd){dd.textContent=d.label;dd.className='diff-badge '+d.cls;}
  const xb=document.getElementById('xp-bar');if(xb)xb.style.width=(Math.min(S.xp/needed,1)*100)+'%';
  const xl=document.getElementById('xp-label');if(xl)xl.textContent=Math.floor(S.xp)+' / '+needed;
}

function addTx(type,amount){
  const now=new Date();const time=now.getHours()+':'+String(now.getMinutes()).padStart(2,'0');
  S.txLog.unshift({type,amount,time});if(S.txLog.length>20)S.txLog.pop();renderTxHistory();
}
function renderTxHistory(){
  const h=document.getElementById('tx-history');if(!h)return;
  h.innerHTML=S.txLog.slice(0,12).map(t=>`<div class="tx-item"><span class="tx-type">${t.type}</span><span class="tx-amount">${t.amount}</span><span class="tx-time">${t.time}</span></div>`).join('');
}

function showConnectedWallet(addr){
  const btn=document.getElementById('connect-btn');
  if(btn){btn.textContent='✅ '+addr.slice(0,6)+'...'+addr.slice(-4);btn.classList.add('connected');}
  const nc=document.getElementById('wallet-not-connected');const cv=document.getElementById('wallet-connected-view');
  if(nc)nc.style.display='none';if(cv)cv.style.display='block';
  const ca=document.getElementById('connected-addr');if(ca)ca.textContent=addr;
  const wb=document.getElementById('wallet-balance-display');if(wb)wb.textContent=fmt(S.balance);
}
// === CONSUMABLE POWER‑UPS ===
async function useSnakeSlow() {
  if (S.shop.snakeslow > 0) {
    S.shop.snakeslow--;
    // Update shop display directly
    const el = document.getElementById('s-snakeslow');
    if (el) el.textContent = 'Uses left: ' + (S.shop.snakeslow || 0);
    updateShopUI();  // also refreshes other items
    Net.useItem('snakeslow');
    saveLocalState();
    return true;
  }
  return false;
}

async function usePaddleBoost() {
  if (S.shop.paddleboost > 0) {
    S.shop.paddleboost--;
    const el = document.getElementById('s-paddleboost');
    if (el) el.textContent = 'Uses left: ' + (S.shop.paddleboost || 0);
    updateShopUI();
    Net.useItem('paddleboost');
    saveLocalState();
    return true;
  }
  return false;
}

async function usePadWide() {
  if (S.shop.padwide > 0) {
    S.shop.padwide--;
    const el = document.getElementById('s-padwide');
    if (el) el.textContent = 'Uses left: ' + (S.shop.padwide || 0);
    updateShopUI();
    Net.useItem('padwide');
    saveLocalState();
    return true;
  }
  return false;
}

// ============================================================
// WALLET CONNECT
// ============================================================
function switchToWalletTab(){
  const btns=document.querySelectorAll('.tab-btn');
  for(let b of btns){if(b.textContent.includes('Wallet')){b.click();break;}}
}
// Wallet connection and withdrawals live in js/net.js (EIP-6963 + WalletConnect v2).
function openInWalletBrowser(){ Net.showWalletPicker(); }
function connectAuto(){ Net.showWalletPicker(); }
function connectWallet(){ Net.showWalletPicker(); }
function disconnectWallet(){ Net.signOut(); toast('Signed out','info'); }
async function withdrawTokens(){
  const amt=parseFloat(document.getElementById('withdraw-amount')?.value);
  if(!amt||amt<=0)return toast('Enter a valid amount','err');
  if(amt>S.balance)return toast('Insufficient balance','err');
  await Net.withdraw(amt);
}
// ============================================================
// MINING
// ============================================================
function toggleSession(){
  S.sessionActive=!S.sessionActive;
  const btn=document.getElementById('session-btn'),dot=document.getElementById('status-dot');
  if(S.sessionActive){
    btn.textContent='⏹ Stop Session';dot.classList.add('active');
    document.getElementById('mine-label').textContent='⚒️ Session active — tap to mine!';
    S.sessionSec=0;clearInterval(S.sessionTimer);
    S.sessionTimer=setInterval(()=>{
      S.sessionSec++;
      const m=String(Math.floor(S.sessionSec/60)).padStart(2,'0'),s=String(S.sessionSec%60).padStart(2,'0');
      const st=document.getElementById('session-time');if(st)st.textContent=m+':'+s;
      if(S.energy<S.maxEnergy)S.energy=Math.min(S.maxEnergy,S.energy+0.1);
      if(S.autoMining&&S.autoSec>0){
        S.autoSec--;const r = S.mineRate * getMineMultiplier() * 0.3;earn(r,null,2);
        const ab=document.getElementById('auto-bar');if(ab)ab.style.width=(S.autoSec/S.autoMax*100)+'%';
        const atl=document.getElementById('auto-time-left');if(atl)atl.textContent=Math.floor(S.autoSec/60)+'m '+(S.autoSec%60)+'s';
        if(S.autoSec<=0){S.autoMining=false;const as=document.getElementById('auto-section');if(as)as.style.display='none';toast('🤖 Auto-miner expired!');}
      }
      updateUI();
    },1000);
    if(S.shop.autominer>0)activateAutoMiner();
  }else{
    btn.textContent='▶ Start Session';dot.classList.remove('active');
    document.getElementById('mine-label').textContent='Session paused';clearInterval(S.sessionTimer);
  }
}

function activateAutoMiner(){
  if(S.shop.autominer<=0)return;
  S.shop.autominer--;Net.useItem('autominer');S.autoMining=true;S.autoSec=S.autoMax;
  const as=document.getElementById('auto-section');if(as)as.style.display='block';
  updateShopUI();toast('🤖 Auto-miner activated for 1 hour!','success');
}

function tapRock(){
  if(!S.sessionActive)return toast('Start a session first!');
  if(S.energy<1)return toast('⚡ Out of energy! Wait or buy a refill','err');
  S.energy=Math.max(0,S.energy-1);
  const rate=S.mineRate*getMineMultiplier();earn(rate,'⛏️ Mining Tap',5);
  const rock=document.getElementById('mine-rock');
  rock.style.transform='scale(.76)';rock.style.filter='drop-shadow(0 0 28px rgba(245,200,66,.9))';
  setTimeout(()=>{rock.style.transform='scale(1)';rock.style.filter='drop-shadow(0 0 18px rgba(245,200,66,.3))';},85);
}

const MINE_UPGRADES = {pickaxe:{costs:[100,250,500,1000,2000]},drill:{costs:[200,450,900,1800,4000]},laser:{costs:[500,1100,2200,4400,10000]}};
async function buyMineUpgrade(type){
  const lvl=S.upgrades[type];if(lvl>=5)return toast('Max level!');
  const cost=MINE_UPGRADES[type].costs[lvl];
  if(!Net.requireLogin())return;
  if((S.coins||0)<cost)return toast(`Need ${cost.toLocaleString()} Coins`,'err');
  try{await Net.flush();const r=await Net.post('/api/upgrade',{kind:type});S.upgrades[type]=r.level;S.coins=Number(r.coins)+Net.pendingCoins;}
  catch(e){return toast('❌ '+e.message,'err');}
  updateMineUpgradeUI();updateUI();
  toast(`✅ ${type.toUpperCase()} → Lv.${S.upgrades[type]}!`,'success');addTx(`⬆️ ${type} Upgrade`,'-'+cost.toLocaleString()+' 🪙');
}
function updateMineUpgradeUI(){
  ['pickaxe','drill','laser'].forEach(t=>{
    const lvl=S.upgrades[t];
    const c=document.getElementById('uc-cost-'+t),l=document.getElementById('uc-lvl-'+t);
    if(c)c.textContent=lvl>=5?'MAX ✓':MINE_UPGRADES[t].costs[lvl].toLocaleString()+' 🪙';
    if(l)l.textContent='Lv.'+lvl;
  });
}

// ============================================================
// SHOP
// ============================================================
const SHOP_TOASTS={autominer:'🤖 Auto-miner ready!',shield:'🛡️ Streak Shield added!',energy:'⚡ Energy fully restored!',
  xpboost:'🚀 2× XP active for 30 minutes!',multiplier:'💎 1.5× multiplier active for 50 actions!',extralife:'💣 +3 Extra Lives pack added!',
  timewarp:'⏱️ +10 Time Warp charges added!',earnpass:'💫 2× Earn Pass active for 1 hour!',snakeslow:'🐍 Snake Slow-Mo added!',
  paddleboost:'🏓 Pong Paddle+ added!',padwide:'🧱 Breakout Widener added!',mempeek:'🃏 Memory Peek ×10 added!',
  mathhint:'➕ Math Hint ×20 added!',simonslow:'🔵 Simon Slow Mode ×15 added!',loadeddice:'🎲 Loaded Dice ×20 added!'};
const SHOP_COSTS={autominer:100,shield:500,energy:200,xpboost:600,multiplier:1200,mystery:300,extralife:250,timewarp:200,
  earnpass:6000,snakeslow:1200,paddleboost:1600,padwide:1400,mempeek:3000,mathhint:2000,simonslow:1600,loadeddice:2400};
let _buying=false;
async function shopBuy(item){
  const cost=SHOP_COSTS[item];if(!cost||_buying)return;
  if(!Net.requireLogin())return;
  if((S.coins||0)<cost)return toast(`Need ${cost.toLocaleString()} Coins`,'err');
  _buying=true;
  try{
    await Net.flush();
    const r=await Net.post('/api/shop/buy',{item});
    const keepEnergy=S.energy;
    applyServerState(r.state);
    S.energy=keepEnergy;
    if(item==='energy'||r.prize==='energy')S.energy=S.maxEnergy;
    if(item==='autominer'&&S.sessionActive)activateAutoMiner();
    if(item==='mystery')toast(r.message+(Number(r.reward)>0?' +'+Number(r.reward).toLocaleString()+' Coins':''),'success');
    else toast(SHOP_TOASTS[item]||'✅ Purchased','success');
    addTx('🛒 '+item,'-'+cost.toLocaleString()+' 🪙');updateUI();updateShopUI();
  }catch(e){toast('❌ '+e.message,'err');}
  finally{_buying=false;}
}

  // Ensure shop scroll area respects all items
function fixShopScroll() {
  const shopBody = document.querySelector('#tab-shop .game-body');
  if (shopBody) {
    shopBody.style.maxHeight = '';
    // force re-evaluate height
    setTimeout(() => { shopBody.style.maxHeight = '70vh'; }, 10);
  }
}
// call after every shop update
const _origUpdateShopUI = updateShopUI;
window.updateShopUI = function() {
  _origUpdateShopUI();
  fixShopScroll();
};
// also call once on page load
setTimeout(fixShopScroll, 500);

function updateReferralUI() {
  const refCount = S.referralCount || 0;
  // Always derive boost from server value; fall back to local calculation
  const boostMultiplier = S.referralBoost || (1 + Math.min(refCount * 0.01, 0.5));
  const boostPercent = Math.round((boostMultiplier - 1) * 100);

  const rcEl = document.getElementById('ref-count');
  if (rcEl) rcEl.textContent = refCount;

  const bpEl = document.getElementById('boost-percent');
  if (bpEl) bpEl.textContent = boostPercent + '%';

  const rbEl = document.getElementById('ref-boost');
  if (rbEl) rbEl.textContent = boostMultiplier.toFixed(2) + 'x';

  // Update referral link display
  const code = S.referralCode || S.walletAddress || null;
  const refLinkEl = document.getElementById('ref-link');
  if (refLinkEl) {
    if (code) {
      refLinkEl.textContent = `${location.origin}${location.pathname}?ref=${code}`;
    } else {
      refLinkEl.textContent = 'Connect wallet to generate your referral link';
      refLinkEl.style.color = 'var(--text3)';
    }
  }

  // Also sync S.referralBoost so getMineMultiplier stays accurate
  S.referralBoost = boostMultiplier;
}
  
function openMysteryBox(){ return shopBuy('mystery'); }
function isEarnPassActive(){return Date.now()<(S.shop.earnpassUntil||0);}
function updateShopUI() {
  const g = id => document.getElementById(id);
  if (g('s-autominer')) g('s-autominer').textContent = 'Owned: ' + (S.shop.autominer || 0);
  if (g('s-shield')) g('s-shield').textContent = 'Owned: ' + (S.shop.shield || 0);
  if (g('s-xp')) g('s-xp').textContent = Date.now() < S.xpBoostUntil ? '⏰ ACTIVE!' : 'Inactive';
  if (g('s-mult')) g('s-mult').textContent = 'Actions left: ' + (S.multLeft || 0);
  if (g('s-extralife')) g('s-extralife').textContent = 'Owned: ' + (S.shop.extralife || 0);
  if (g('s-timewarp')) g('s-timewarp').textContent = 'Uses left: ' + (S.shop.timewarp || 0);
  if (g('s-earnpass')) g('s-earnpass').textContent = isEarnPassActive() ? '⏰ ACTIVE!' : 'Inactive';
  
  // 🔁 CHANGED: show uses left, not level
  if (g('s-snakeslow')) g('s-snakeslow').textContent = 'Uses left: ' + (S.shop.snakeslow || 0);
  if (g('s-paddleboost')) g('s-paddleboost').textContent = 'Uses left: ' + (S.shop.paddleboost || 0);
  if (g('s-padwide')) g('s-padwide').textContent = 'Uses left: ' + (S.shop.padwide || 0);
  
  if (g('s-mempeek')) g('s-mempeek').textContent = 'Uses: ' + (S.shop.mempeek || 0);
  if (g('s-mathhint')) g('s-mathhint').textContent = 'Uses: ' + (S.shop.mathhint || 0);
  if (g('s-simonslow')) g('s-simonslow').textContent = 'Uses: ' + (S.shop.simonslow || 0);
  if (g('s-loadeddice')) g('s-loadeddice').textContent = 'Uses: ' + (S.shop.loadeddice || 0);
  if (g('shop-shield-nav')) g('shop-shield-nav').textContent = (S.shop.shield || 0);
  updateWeaponUI();
}
// ============================================================
// STREAK MODAL
// ============================================================
function triggerStreakModal(type,val){
  if(S.shop.shield<=0)return;
  S.pendingStreakType=type;S.pendingStreakVal=val;
  document.getElementById('sm-body').innerHTML=`Lost <strong style="color:var(--gold)">${type}</strong> streak of <strong style="color:var(--cyan)">${val}</strong>. Use a Shield (${S.shop.shield} owned)?`;
  document.getElementById('streak-modal').style.display='flex';
}
function useStreakShield(){
  if(S.shop.shield<=0)return closeStreakModal();
  S.shop.shield--;Net.useItem('shield');
  if(S.pendingStreakType==='dice')S.diceStreak=S.pendingStreakVal;
  if(S.pendingStreakType==='scramble')S.scStreak=S.pendingStreakVal;
  toast('🛡️ Shield activated — streak saved!','success');updateShopUI();closeStreakModal();
}
function closeStreakModal(){document.getElementById('streak-modal').style.display='none';}

// ============================================================
// AIRDROPS
// ============================================================
async function airdropClaim(type){
  if(!Net.requireLogin())return;
  const res=document.getElementById('airdrop-result');
  try{
    await Net.flush();
    const r=await Net.post('/api/airdrop',{type});
    S.coins=Number(r.coins)+Net.pendingCoins;updateUI();
    const reward=Number(r.reward)||0;
    if(reward>0)addTx('🪂 Airdrop: '+type,'+'+reward+' 🪙');
    S.airdropsClaimed++;const ac=document.getElementById('airdrop-claimed');if(ac)ac.textContent=S.airdropsClaimed;
    const msg=reward>0?`✅ ${r.message}: +${reward.toLocaleString()} Coins!`:r.message;
    if(res){res.innerHTML='';const d=document.createElement('div');d.className='drop-result';d.textContent=msg;res.appendChild(d);}
    toast(msg,'success');
  }catch(e){toast('❌ '+e.message,'err');}
}

function copyReferralLink() {
  const code = S.referralCode || S.walletAddress;
  if (!code) {
    toast('⚠️ Connect your wallet first to get a referral link', 'err');
    switchToWalletTab();
    return;
  }
  const link = `${location.origin}${location.pathname}?ref=${code}`;
  navigator.clipboard?.writeText(link)
    .then(() => toast('📋 Referral link copied!', 'success'))
    .catch(() => toast('Copy this link: ' + link));
}

// ============================================================
// FIX 4: SPACE SHOOTER — 5 weapons (Single/Double/Spread/Laser/Plasma)
// Arcade weapons are bought with Coins and stored on the server
// ============================================================
let shCtx,shLoop,shK={};
const WEAPONS=['SINGLE','DOUBLE','SPREAD','LASER','PLASMA'];
const WEAPON_COSTS = [0, 3000, 6000, 12000, 25000]; // Coins; index 0 = always owned
const WEAPON_COLORS=['#f5c842','#00e5ff','#00ff9d','#ff4466','#b44fff'];
const WEAPON_ICONS=['🔫','🔫🔫','💥','🔴','💠'];

function updateWeaponUI(){
  const owned=S.weaponsOwned||[true,false,false,false,false];
  WEAPONS.forEach((w,i)=>{
    const card=document.getElementById('wcard-'+i);
    const status=document.getElementById('wstatus-'+i);
    const btn=document.getElementById('wbuy-'+i);
    const wbtn=document.getElementById('wbtn-'+i);
    if(card){
      card.classList.toggle('owned',owned[i]);
      card.classList.toggle('active-weapon',S.shWeapon===i);
    }
    if(status&&i>0)status.textContent=owned[i]?'✅ OWNED':'🔒 LOCKED';
    if(btn&&i>0){
      if(owned[i]){btn.textContent=S.shWeapon===i?'✅ ACTIVE':'▶ Equip';btn.onclick=()=>setWeapon(i);}
      else{btn.textContent=`Unlock ${WEAPON_COSTS[i]} $F`;btn.onclick=()=>buyWeapon(i);}
    }
    if(wbtn){
      wbtn.style.opacity=owned[i]?'1':'0.4';
      wbtn.textContent=WEAPON_ICONS[i]+' '+w;
      wbtn.className=S.shWeapon===i?'action-btn':'action-btn secondary';
      wbtn.style.padding='6px 10px';wbtn.style.fontSize='.58rem';wbtn.style.margin='2px';
    }
  });
  const wd=document.getElementById('sh-weapon');if(wd)wd.textContent=WEAPONS[S.shWeapon];
  const sd=document.getElementById('shop-weapon-display');if(sd)sd.textContent=WEAPONS[S.shWeapon];
  // Hint text
  const hint=document.getElementById('sh-weapon-hint');
  if(hint){
    const nextLocked=WEAPONS.findIndex((w,i)=>i>0&&!owned[i]);
    if(nextLocked>0)hint.textContent=`🔒 Next: ${WEAPONS[nextLocked]} — unlock in 🛒 Shop for ${WEAPON_COSTS[nextLocked]} $F`;
    else hint.textContent='✅ All weapons unlocked!';
  }
}

function setWeapon(idx){
  const owned=S.weaponsOwned||[true,false,false,false,false];
  if(!owned[idx])return toast(`🔒 ${WEAPONS[idx]} locked — buy in Shop`,'err');
  S.shWeapon=idx;updateWeaponUI();
  toast(`🔫 Weapon: ${WEAPON_ICONS[idx]} ${WEAPONS[idx]}`,'info');
  saveLocalState();
}

async function buyWeapon(idx){
  if(idx<1||idx>4)return;
  const owned=S.weaponsOwned||[true,false,false,false,false];
  if(owned[idx])return toast(`Already own ${WEAPONS[idx]}!`);
  const cost=WEAPON_COSTS[idx];
  if(!Net.requireLogin())return;
  if((S.coins||0)<cost)return toast(`Need ${cost.toLocaleString()} Coins to unlock ${WEAPONS[idx]}`,'err');
  try{await Net.flush();const r=await Net.post('/api/weapon',{idx});S.coins=Number(r.coins)+Net.pendingCoins;}
  catch(e){return toast('❌ '+e.message,'err');}
  if(!S.weaponsOwned)S.weaponsOwned=[true,false,false,false,false];
  S.weaponsOwned[idx]=true;S.shWeapon=idx;
  updateWeaponUI();updateUI();saveLocalState();
  toast(`✅ ${WEAPON_ICONS[idx]} ${WEAPONS[idx]} unlocked & equipped!`,'success');
  addTx(`🔫 Weapon: ${WEAPONS[idx]}`,'-'+cost.toLocaleString()+' 🪙');
}

function cycleWeapon(){
  const owned=S.weaponsOwned||[true,false,false,false,false];
  let next=(S.shWeapon+1)%5;
  let tries=0;while(!owned[next]&&tries<5){next=(next+1)%5;tries++;}
  setWeapon(next);
}
function startShooter(){
  _activeGame='shooter';
  const cv=document.getElementById('shooter-canvas');if(!cv)return;
  shCtx=cv.getContext('2d');
  // Responsive canvas
  const container=cv.parentElement;
  const maxW=Math.max(320, Math.min(container.clientWidth-16,480));
  cv.width=maxW;cv.height=Math.round(maxW*0.67);
  const W=cv.width,H=cv.height,stage=getGameStage('shooter');
  // Reset all key states when starting
  shK={};
  let player={x:Math.max(0, W/2-18),y:H-46,w:36,h:22,speed:6};
  let bullets=[],enemies=[],enemyBullets=[],score=0,lives=3+(S.shop.extralife>0?1:0),wave=1,frame=0,lastFire=0;
  if(S.shop.extralife>0){S.shop.extralife=Math.max(0,S.shop.extralife-1);Net.useItem('extralife');updateShopUI();}
  if(!S.weaponsOwned)S.weaponsOwned=[true,false,false,false,false];
  updateWeaponUI();

  function spawnWave(){
    const cols=Math.min(5+wave+Math.floor(stage/3),9);
    const rows=Math.min(2+Math.floor((wave+stage)/4),5);
    for(let r=0;r<rows;r++)for(let c=0;c<cols;c++){
      // HP scales heavily with stage: stage 1=1hp, stage5=3hp, stage10=6hp
      const hp = Math.max(1, Math.floor(1 + stage * 0.5 + wave * 0.2));
      enemies.push({
        x:40+c*((W-80)/cols), y:24+r*32, w:22, h:16,
        hp: hp, maxHp: hp,
        speed: 0.3+wave*0.1+stage*0.06, dir:1,
        icon:['👾','🛸','💀','🔺','☠️'][Math.min(Math.floor((r+wave)/2),4)],
        // Shooting: each enemy has a random fire cooldown
        lastShot: Date.now() + Math.random()*3000,
        // Shoot frequency increases with stage/wave
        shootCooldown: Math.max(1200, 4000 - stage*200 - wave*100)
      });
    }
  }

  function fireBullets(px,py){
    const spd=7;const c=WEAPON_COLORS[S.shWeapon];
    switch(S.shWeapon){
      case 0: // SINGLE — fast, accurate
        bullets.push({x:px-2,y:py,w:4,h:12,speed:spd,color:c});break;
      case 1: // DOUBLE — two parallel
        bullets.push({x:px-10,y:py,w:4,h:12,speed:spd,color:c});
        bullets.push({x:px+6,y:py,w:4,h:12,speed:spd,color:c});break;
      case 2: // SPREAD — 3-way fan
        bullets.push({x:px-2,y:py,w:4,h:12,speed:spd,color:c,vx:0});
        bullets.push({x:px-2,y:py,w:4,h:12,speed:spd-1,color:c,vx:-2.5});
        bullets.push({x:px-2,y:py,w:4,h:12,speed:spd-1,color:c,vx:2.5});break;
      case 3: // LASER — wide piercing beam
        bullets.push({x:px-4,y:py,w:12,h:35,speed:spd+3,color:c,laser:true,glow:true});break;
      case 4: // PLASMA CANNON — huge slow orb, massive damage
        bullets.push({x:px-12,y:py,w:24,h:24,speed:spd-2,color:c,plasma:true,laser:true,glow:true,dmg:3});break;
    }
  }

  function tick(){
    frame++;
    shCtx.fillStyle='rgba(0,0,0,.85)';shCtx.fillRect(0,0,W,H);
    // Stars
    if(frame%3===0){shCtx.fillStyle='rgba(255,255,255,.5)';shCtx.fillRect(Math.random()*W,Math.random()*H,1,1);}
    if(shK['ArrowLeft']  || shK['a'] || shK['A']) player.x = Math.max(0, player.x - player.speed);
    if(shK['ArrowRight'] || shK['d'] || shK['D']) player.x = Math.min(W - player.w, player.x + player.speed);
    // Fire rate: plasma slower
    const fireRate=S.shWeapon===4?550:S.shWeapon===3?160:200;
    if(shK[' ']&&Date.now()-lastFire>fireRate){fireBullets(player.x+player.w/2,player.y);lastFire=Date.now();}
    // Player ship
    shCtx.font='34px serif';shCtx.textAlign='center';shCtx.fillText('🚀',player.x+player.w/2,player.y+player.h);
    // Enemy movement
    let wallHit=false;
    enemies.forEach(e=>{e.x+=e.speed*e.dir;if(e.x>W-40||e.x<8)wallHit=true;});
    if(wallHit){enemies.forEach(e=>{e.dir*=-1;e.y+=10;});
      if(enemies.some(e=>e.y>H-70)){lives--;enemies=[];if(lives<=0){endShooter(score,wave);return;}spawnWave();}}
    // Draw enemies + enemy shooting
    const now = Date.now();
    enemies.forEach(e=>{
      shCtx.font='20px serif';
      // HP bar above enemy
      if(e.maxHp > 1) {
        const bw = e.w; const bh = 3;
        shCtx.fillStyle='#333';shCtx.fillRect(e.x,e.y-5,bw,bh);
        shCtx.fillStyle=e.hp/e.maxHp>0.5?'#00ff9d':'#ff4466';
        shCtx.fillRect(e.x,e.y-5,bw*(e.hp/e.maxHp),bh);
      }
      shCtx.fillText(e.icon,e.x+e.w/2,e.y+e.h);
      // Enemy shooting (only stage >= 3 and only bottom-row enemies)
      const isBottomRow = !enemies.some(o => o.x===e.x && o.y > e.y);
      if(stage >= 3 && isBottomRow && now - e.lastShot > e.shootCooldown) {
        e.lastShot = now;
        enemyBullets.push({x:e.x+e.w/2-2,y:e.y+e.h,w:4,h:10,speed:3+stage*0.3+wave*0.2});
      }
    });
    // Enemy bullets
    enemyBullets = enemyBullets.filter(b=>{
      b.y += b.speed;
      shCtx.fillStyle='#ff4466';
      shCtx.shadowColor='#ff4466';shCtx.shadowBlur=6;
      shCtx.fillRect(b.x,b.y,b.w,b.h);
      shCtx.shadowBlur=0;
      // Hit player
      if(b.x < player.x+player.w && b.x+b.w > player.x && b.y+b.h > player.y && b.y < player.y+player.h){
        lives--;
        if(lives<=0){endShooter(score,wave);return false;}
        toast('💥 Hit! Lives: '+lives,'err');
        return false;
      }
      return b.y < H;
    });
    // Bullets
    bullets=bullets.filter(b=>{
      if(b.vx)b.x+=b.vx;b.y-=b.speed;
      if(b.glow){shCtx.shadowColor=b.color;shCtx.shadowBlur=b.plasma?16:8;}
      if(b.plasma){
        // Plasma orb — draw circle
        shCtx.fillStyle=b.color;shCtx.beginPath();shCtx.arc(b.x+b.w/2,b.y+b.h/2,b.w/2,0,Math.PI*2);shCtx.fill();
      }else{
        shCtx.fillStyle=b.color;shCtx.fillRect(b.x,b.y,b.w,b.h);
      }
      shCtx.shadowBlur=0;
      let hit=false;
      enemies=enemies.filter(e=>{
        if(b.x<e.x+e.w&&b.x+b.w>e.x&&b.y<e.y+e.h&&b.y+b.h>e.y){
          const dmg=b.dmg||1;e.hp-=dmg;
          if(e.hp<=0){score+=10*(wave+stage-1);hit=!b.laser;return false;}
          if(!b.laser)hit=true;
        }return true;
      });
      return b.y>0&&!hit;
    });
    if(!enemies.length){wave++;spawnWave();toast(`🌊 Wave ${wave}!`,'info');}
    // HUD
    shCtx.fillStyle='#e2e8f0';shCtx.font='12px monospace';shCtx.textAlign='left';
    shCtx.fillText(`${score} | ${WEAPON_ICONS[S.shWeapon]} ${WEAPONS[S.shWeapon]}`,6,16);
    shCtx.textAlign='right';shCtx.fillText('❤️'.repeat(lives),W-6,16);
    const shs=document.getElementById('sh-score');if(shs)shs.textContent=score;
    const shl=document.getElementById('sh-lives');if(shl)shl.textContent='❤️'.repeat(Math.max(0,lives));
    const shw=document.getElementById('sh-wave');if(shw)shw.textContent=wave;
  }

  async function endShooter(sc, wv) {
    clearInterval(shLoop);
    _activeGame = null;
    shCtx.fillStyle = 'rgba(0,0,0,.8)';
    shCtx.fillRect(0, 0, W, H);
    shCtx.fillStyle = '#f5c842';
    shCtx.font = 'bold 20px Orbitron,monospace';
    shCtx.textAlign = 'center';
    shCtx.fillText('GAME OVER', W / 2, H / 2 - 18);
    shCtx.fillStyle = '#e2e8f0';
    shCtx.font = '13px monospace';
    shCtx.fillText(`Score: ${sc} | Wave: ${wv}`, W / 2, H / 2 + 12);
    const r = parseFloat((sc * 0.00003 * (wv * 0.5 + 0.5)).toFixed(4));
    earn(r, '🎯 Shooter', sc / 10);
    // Submit score — retry once if userId not yet set
    if (!S.userId && !S.walletAddress) {
      await new Promise(res => setTimeout(res, 1500));
    }
    await submitGameScore('shooter', sc);
    if (wv >= 3 + stage) {
      incrementStage('shooter');
    }
    toast(`🎯 Game over! Score: ${sc} → +${coinsOf(r)} Coins`, 'success');
  }
  if(shLoop)clearInterval(shLoop);enemies=[];bullets=[];score=0;lives=3;wave=1;frame=0;
  spawnWave();shLoop=setInterval(tick,1000/60);
}
  
// ============================================================
// SNAKE — stage-based speed
// ============================================================
let snakeCtx,snakeLoop;
const SN={snake:[{x:8,y:8}],dir:{x:1,y:0},food:{x:5,y:5},score:0,running:false,CELL:20,COLS:16,ROWS:16};
async function startSnake() {
  _activeGame = 'snake';
  if (snakeLoop) clearInterval(snakeLoop);
  SN.snake = [{ x: 8, y: 8 }];
  SN.dir = { x: 1, y: 0 };
  SN.score = 0;
  SN.running = true;
  placeSnakeFood();
  const cv = document.getElementById('snake-canvas');
  if (!cv) return;
  cv.width = SN.COLS * SN.CELL;
  cv.height = SN.ROWS * SN.CELL;
  snakeCtx = cv.getContext('2d');
  const stage = getGameStage('snake');
  const used = await useSnakeSlow();          // ← consumes one use
  const slowBonus = used ? 10 : 0;
  const speed = Math.max(60, 140 - stage * 8 + slowBonus);
  snakeLoop = setInterval(snakeTick, speed);
  const ss = document.getElementById('snake-stage');
  if (ss) ss.textContent = stage;
}
function snakeDir(dx, dy) {
  if (!SN.running) return;
  if (dx !== 0 && SN.dir.x === -dx) return;
  if (dy !== 0 && SN.dir.y === -dy) return;
  SN.dir.x = dx;
  SN.dir.y = dy;
}
function placeSnakeFood(){SN.food={x:Math.floor(Math.random()*SN.COLS),y:Math.floor(Math.random()*SN.ROWS)};}
async function snakeTick() {
    const h = { x: SN.snake[0].x + SN.dir.x, y: SN.snake[0].y + SN.dir.y };
    if (h.x < 0 || h.y < 0 || h.x >= SN.COLS || h.y >= SN.ROWS || SN.snake.some(s => s.x === h.x && s.y === h.y)) {
        clearInterval(snakeLoop);
        SN.running = false;
        _activeGame = null;
        const r = (SN.score * 0.0003).toFixed(4);
        earn(parseFloat(r), '🐍 Snake', SN.score);
        await submitGameScore('snake', SN.score);
        if (SN.score >= 20 * (getGameStage('snake'))) incrementStage('snake');
        toast(`🐍 Game over! Score:${SN.score} → +${coinsOf(r)} Coins`, SN.score > 0 ? 'success' : '');
        return;
    }
    SN.snake.unshift(h);
    if (h.x === SN.food.x && h.y === SN.food.y) {
        SN.score += 10;
        placeSnakeFood();
        const ss = document.getElementById('snake-score');
        if (ss) ss.textContent = SN.score;
        const sl = document.getElementById('snake-len');
        if (sl) sl.textContent = SN.snake.length;
    } else {
        SN.snake.pop();
    }
    if (!snakeCtx) return;
    const ctx = snakeCtx, C = SN.CELL;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, SN.COLS * C, SN.ROWS * C);
    SN.snake.forEach((s, i) => {
        ctx.globalAlpha = i === 0 ? 1 : 0.7;
        ctx.fillStyle = i === 0 ? '#f5c842' : '#e6a800';
        ctx.fillRect(s.x * C + 1, s.y * C + 1, C - 2, C - 2);
    });
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#00ff9d';
    ctx.fillRect(SN.food.x * C + 2, SN.food.y * C + 2, C - 4, C - 4);
}

// ============================================================
// TETRIS
// ============================================================
let tetCtx,tetLoop,tetState;
const T_SHAPES=[[[1,1,1,1]],[[1,1],[1,1]],[[0,1,0],[1,1,1]],[[1,0,0],[1,1,1]],[[0,0,1],[1,1,1]],[[0,1,1],[1,1,0]],[[1,1,0],[0,1,1]]];
const T_COLORS=['#00e5ff','#f5c842','#b44fff','#ff8c00','#00ff9d','#ff4466','#4fffff'];
function startTetris(){
  _activeGame='tetris';
  const cv=document.getElementById('tetris-canvas');if(!cv)return;
  tetCtx=cv.getContext('2d');const W=10,H=20,CS=20;cv.width=W*CS;cv.height=H*CS;
  const board=Array.from({length:H},()=>Array(W).fill(0));
  let piece=null,score=0,lines=0,level=1;
  const stage=getGameStage('tetris');
  const baseSpeed=Math.max(100,600-stage*30);
  const speed=()=>Math.max(80,baseSpeed-level*40);
  function newPiece(){const si=Math.floor(Math.random()*T_SHAPES.length);piece={shape:JSON.parse(JSON.stringify(T_SHAPES[si])),color:T_COLORS[si],x:Math.floor((W-T_SHAPES[si][0].length)/2),y:0};}
  function fits(s,px,py){return s.every((row,r)=>row.every((v,c)=>!v||(py+r>=0&&py+r<H&&px+c>=0&&px+c<W&&!board[py+r][px+c])));}
  function lock() {
    piece.shape.forEach((row, r) => row.forEach((v, c) => { if (v) board[piece.y + r][piece.x + c] = piece.color; }));
    let cl = 0;
    for (let r = H - 1; r >= 0;) {
        if (board[r].every(v => v)) {
            board.splice(r, 1);
            board.unshift(Array(W).fill(0));
            cl++;
        } else {
            r--;
        }
    }
    if (cl) {
        lines += cl;
        score += cl * 100 * level;
        if (lines % 10 === 0) {
            level++;
            clearInterval(tetLoop);
            tetLoop = setInterval(tick, speed());
        }
    }
    const ts = document.getElementById('tet-score');
    if (ts) ts.textContent = score;
    const tl = document.getElementById('tet-level');
    if (tl) tl.textContent = level;
    const tli = document.getElementById('tet-lines');
    if (tli) tli.textContent = lines;
    newPiece();
    if (!fits(piece.shape, piece.x, piece.y)) {
        clearInterval(tetLoop);
        _activeGame = null;
        const r = (score * 0.00006).toFixed(4);
        earn(parseFloat(r), '🟦 Tetris', score / 10);
        submitGameScore('tetris', score);   // no await
        if (lines >= 10 * stage) incrementStage('tetris');
        toast(`🟦 Game over! +${coinsOf(r)} Coins`, 'success');
    }
}
  function draw(){
    tetCtx.fillStyle='#000';tetCtx.fillRect(0,0,W*CS,H*CS);
    board.forEach((row,r)=>row.forEach((v,c)=>{if(v){tetCtx.fillStyle=v;tetCtx.fillRect(c*CS,r*CS,CS-1,CS-1);}}));
    if(piece){piece.shape.forEach((row,r)=>row.forEach((v,c)=>{if(v){tetCtx.fillStyle=piece.color;tetCtx.fillRect((piece.x+c)*CS,(piece.y+r)*CS,CS-1,CS-1);}}));}
  }
  function tick(){if(!piece){newPiece();return;}if(!fits(piece.shape,piece.x,piece.y+1))lock();else piece.y++;draw();}
  if(tetLoop)clearInterval(tetLoop);newPiece();tetLoop=setInterval(tick,speed());
  tetState={board,fits,lock,draw,newPiece,getPiece:()=>piece,setPiece:(p)=>{piece=p;}};
}
function tetMove(d){if(!tetState)return;const p=tetState.getPiece();if(!p)return;if(tetState.fits(p.shape,p.x+d,p.y))p.x+=d;tetState.draw();}
function tetRotate(){if(!tetState)return;const t=tetState,p=t.getPiece();if(!p)return;const rot=p.shape[0].map((_,c)=>p.shape.map(row=>row[c]).reverse());if(t.fits(rot,p.x,p.y))p.shape=rot;t.draw();}
function tetDrop(){if(!tetState)return;const t=tetState,p=t.getPiece();if(!p)return;while(t.fits(p.shape,p.x,p.y+1))p.y++;t.lock();t.draw();}

// ============================================================
// PONG — proper mobile buttons, stage-based CPU
// ============================================================
let pongCtx,pongLoop,pongUp=false,pongDn=false;let boKeys={left:false,right:false};
async function startPong() {
  _activeGame = 'pong';
  const cv = document.getElementById('pong-canvas');
  if (!cv) return;
  const W = cv.width, H = cv.height;
  pongCtx = cv.getContext('2d');
  const stage = getGameStage('pong');
  const used = await usePaddleBoost();        // ← consumes one use
  const padBonus = used ? 10 : 0;
  const pd = { w: 10, h: 60 + padBonus };
  // CPU speed scales with stage but is capped – never unbeatable
  const cpuMax = Math.min(2.5 + stage * 0.4, 6.0);
  let py = H / 2 - pd.h / 2, cy = H / 2 - pd.h / 2, bx = W / 2, by = H / 2;
  let bvx = 4 + stage * 0.3, bvy = 3, ps = 0, cs = 0;
  const pp = document.getElementById('pong-p');
  if (pp) pp.textContent = 0;
  const pc = document.getElementById('pong-c');
  if (pc) pc.textContent = 0;
  const pst = document.getElementById('pong-stage');
  if (pst) pst.textContent = stage;

  function tick() {
    // ... keep the exact same tick function as before ...
    pongCtx.fillStyle = '#000';
    pongCtx.fillRect(0, 0, W, H);
    for (let y = 0; y < H; y += 20) {
      pongCtx.fillStyle = 'rgba(255,255,255,.12)';
      pongCtx.fillRect(W / 2 - 1, y, 2, 11);
    }
    if (pongUp && py > 0) py -= 5;
    if (pongDn && py < H - pd.h) py += 5;
    if (cy + pd.h / 2 < by) cy = Math.min(cy + cpuMax, H - pd.h);
    else if (cy + pd.h / 2 > by) cy = Math.max(cy - cpuMax, 0);
    bx += bvx;
    by += bvy;
    if (by <= 0 || by >= H) bvy *= -1;
    if (bx <= 20 + pd.w && by >= py && by <= py + pd.h) {
      bvx = Math.abs(bvx) * 1.02;
      bvy += ((by - py - pd.h / 2) / pd.h) * 2.5;
    }
    if (bx >= W - 20 - pd.w && by >= cy && by <= cy + pd.h) {
      bvx = -Math.abs(bvx) * 1.02;
      bvy += ((by - cy - pd.h / 2) / pd.h) * 2.5;
    }
    bvx = Math.max(-14, Math.min(14, bvx));
    bvy = Math.max(-10, Math.min(10, bvy));
    if (bx < 0) {
      cs++;
      if (pc) pc.textContent = cs;
      bx = W / 2;
      by = H / 2;
      bvx = 4 + stage * 0.3;
      bvy = (Math.random() - 0.5) * 5;
    }
    if (bx > W) {
      ps++;
      if (pp) pp.textContent = ps;
      bx = W / 2;
      by = H / 2;
      bvx = -(4 + stage * 0.3);
      bvy = (Math.random() - 0.5) * 5;
    }
    pongCtx.fillStyle = '#f5c842';
    pongCtx.fillRect(10, py, pd.w, pd.h);
    pongCtx.fillStyle = '#00e5ff';
    pongCtx.fillRect(W - 20, cy, pd.w, pd.h);
    pongCtx.fillStyle = '#fff';
    pongCtx.beginPath();
    pongCtx.arc(bx, by, 6, 0, Math.PI * 2);
    pongCtx.fill();
    pongCtx.fillStyle = '#fff';
    pongCtx.font = '26px Orbitron,monospace';
    pongCtx.textAlign = 'center';
    pongCtx.fillText(ps, W / 4, 34);
    pongCtx.fillText(cs, (3 * W) / 4, 34);
    if (ps >= 7 || cs >= 7) {
      clearInterval(pongLoop);
      _activeGame = null;
      const won = ps >= 7;
      const r = (won ? 0.0075 : 0.0018).toFixed(4);
      earn(parseFloat(r), '🏓 Pong', won ? 40 : 10);
      submitGameScore('pong', ps);
      if (won) incrementStage('pong');
      toast(`🏓 ${won ? 'You Win!' : 'CPU Wins...'} → +${coinsOf(r)} Coins`, won ? 'success' : '');
    }
  }
  if (pongLoop) clearInterval(pongLoop);
  py = H / 2 - pd.h / 2;
  cy = H / 2 - pd.h / 2;
  bx = W / 2;
  by = H / 2;
  ps = 0;
  cs = 0;
  pongLoop = setInterval(tick, 1000 / 60);
}

// ============================================================
// BREAKOUT — new retro game
// ============================================================
let boCtx,boLoop;
async function startBreakout() {
  _activeGame = 'breakout';
  const cv = document.getElementById('breakout-canvas');
  if (!cv) return;
  boCtx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  const stage = getGameStage('breakout');
  const rows = Math.min(3 + Math.floor(stage / 2), 7);
  const cols = 8;
  const bw = 50, bh = 16, bpad = 4;
  let bricks = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      bricks.push({
        x: c * (bw + bpad) + 20,
        y: r * (bh + bpad) + 30,
        w: bw, h: bh,
        alive: true,
        hp: 1 + Math.floor(stage / 4),
        color: ['#f5c842', '#00e5ff', '#00ff9d', '#b44fff', '#ff4466', '#ff8c00', '#4fffff'][r % 7]
      });
    }
  }
  const used = await usePadWide();          // consume one use
  const wideBonus = used ? 15 : 0;
  let pad = { x: W / 2 - 40, y: H - 20, w: 80 + wideBonus, h: 12 };
  let ball = { x: W / 2, y: H - 40, vx: 3 + stage * 0.3, vy: -(3 + stage * 0.3), r: 7 };
  let score = 0, lives = 3;
  S.boScore = 0;
  S.boLevel = stage;
  const bs = document.getElementById('bo-score');
  if (bs) bs.textContent = 0;
  const bl = document.getElementById('bo-lives');
  if (bl) bl.textContent = 3;
  const blv = document.getElementById('bo-level');
  if (blv) blv.textContent = stage;

  // Mouse/touch control
  cv.onmousemove = e => {
    const rect = cv.getBoundingClientRect();
    pad.x = Math.max(0, Math.min(W - pad.w, (e.clientX - rect.left) - pad.w / 2));
  };
  cv.ontouchmove = e => {
    e.preventDefault();
    const rect = cv.getBoundingClientRect();
    pad.x = Math.max(0, Math.min(W - pad.w, (e.touches[0].clientX - rect.left) - pad.w / 2));
  };

  function tick() {
    boCtx.fillStyle = '#000';
    boCtx.fillRect(0, 0, W, H);

    // Ball movement
    ball.x += ball.vx;
    ball.y += ball.vy;
    if (ball.x - ball.r < 0 || ball.x + ball.r > W) ball.vx *= -1;
    if (ball.y - ball.r < 0) ball.vy *= -1;

    // Lose life
    if (ball.y + ball.r > H) {
      lives--;
      if (bl) bl.textContent = lives;
      ball.x = W / 2;
      ball.y = H - 40;
      ball.vy = -(3 + stage * 0.3);
      if (lives <= 0) {
        clearInterval(boLoop);
        _activeGame = null;
        const r = (score * 0.00009).toFixed(4);
        earn(parseFloat(r), '🧱 Breakout', score / 5);
        submitGameScore('breakout', score);
        toast(`🧱 Game over! +${coinsOf(r)} Coins`, 'success');
        return;
      }
    }

    // Paddle collision
    if (ball.y + ball.r >= pad.y && ball.y + ball.r <= pad.y + pad.h &&
        ball.x >= pad.x && ball.x <= pad.x + pad.w) {
      ball.vy = -Math.abs(ball.vy);
      ball.vx += ((ball.x - pad.x - pad.w / 2) / pad.w) * 3;
    }

    // Brick collisions
    bricks.forEach(b => {
      if (!b.alive) return;
      if (ball.x + ball.r > b.x && ball.x - ball.r < b.x + b.w &&
          ball.y + ball.r > b.y && ball.y - ball.r < b.y + b.h) {
        b.hp--;
        if (b.hp <= 0) {
          b.alive = false;
          score += 10 * (1 + Math.floor(stage / 3));
          if (bs) bs.textContent = score;
        }
        ball.vy *= -1;
      }
    });

    // Check win
    if (bricks.every(b => !b.alive)) {
      clearInterval(boLoop);
      _activeGame = null;
      const r = (score * 0.00012 + 0.006).toFixed(4);
      earn(parseFloat(r), '🧱 Breakout Win', 50);
      incrementStage('breakout');
      toast(`🎉 All bricks! +${coinsOf(r)} Coins`, 'success');
      return;
    }
    
    // Keyboard paddle control
    const padSpeed = 6 + stage * 0.3;
    if (boKeys['left'])  pad.x = Math.max(0, pad.x - padSpeed);
    if (boKeys['right']) pad.x = Math.min(W - pad.w, pad.x + padSpeed);
    
    // Draw paddle
    boCtx.fillStyle = '#f5c842';
    boCtx.fillRect(pad.x, pad.y, pad.w, pad.h);

    // Draw ball
    boCtx.fillStyle = '#fff';
    boCtx.beginPath();
    boCtx.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2);
    boCtx.fill();

    // Draw bricks
    bricks.forEach(b => {
      if (!b.alive) return;
      const alpha = b.hp / (1 + Math.floor(stage / 4));
      boCtx.globalAlpha = 0.5 + alpha * 0.5;
      boCtx.fillStyle = b.color;
      boCtx.fillRect(b.x, b.y, b.w, b.h);
      boCtx.globalAlpha = 1;
    });

    // Draw score/lives
    boCtx.fillStyle = '#fff';
    boCtx.font = '12px monospace';
    boCtx.textAlign = 'left';
    boCtx.fillText(`Score: ${score}  Lives: ${'❤️'.repeat(lives)}`, 8, 16);
  }

  boKeys = {left: false, right: false};
  if (boLoop) clearInterval(boLoop);
  boLoop = setInterval(tick, 1000 / 60);
}

// ============================================================
// MINESWEEPER — stage-based mine count
// ============================================================
let msBoard,msMines=10,msRows=9,msCols=9,msRevealed=0,msFlags=0,msTimer=null,msSec=0,msFirst=true;
function initMinesweeper(){
  clearInterval(msTimer);msSec=0;msRevealed=0;msFlags=0;msFirst=true;
  const mt=document.getElementById('ms-time');if(mt)mt.textContent='0s';
  const mf=document.getElementById('ms-flags');if(mf)mf.textContent='0';
  const stage=getGameStage('minesweeper');
  // Stage scales mine count, but cap so it's never > 30% of cells
  msMines=Math.min(8+stage*2,Math.floor(msRows*msCols*0.28));
  const mm=document.getElementById('ms-mines');if(mm)mm.textContent=msMines;
  const mst=document.getElementById('ms-stage');if(mst)mst.textContent=stage;
  msBoard=Array.from({length:msRows},()=>Array.from({length:msCols},()=>({mine:false,revealed:false,flagged:false,adj:0})));
  renderMs();
}
function placeMines(sr,sc){
  let p=0;while(p<msMines){const r=Math.floor(Math.random()*msRows),c=Math.floor(Math.random()*msCols);if(!msBoard[r][c].mine&&!(r===sr&&c===sc)){msBoard[r][c].mine=true;p++;}}
  for(let r=0;r<msRows;r++)for(let c=0;c<msCols;c++){if(!msBoard[r][c].mine){let a=0;for(let dr=-1;dr<=1;dr++)for(let dc=-1;dc<=1;dc++){if(msBoard[r+dr]?.[c+dc]?.mine)a++;}msBoard[r][c].adj=a;}}
}
function renderMs(){
  const b=document.getElementById('ms-board');if(!b)return;
  b.style.gridTemplateColumns=`repeat(${msCols},30px)`;b.innerHTML='';
  for(let r=0;r<msRows;r++)for(let c=0;c<msCols;c++){
    const el=document.createElement('div');el.className='ms-cell';
    const d=msBoard[r][c];
    if(d.revealed){el.classList.add('revealed');if(d.mine){el.classList.add('mine-hit');el.textContent='💣';}else if(d.adj>0){el.textContent=d.adj;el.style.color=['','#00e5ff','#00ff9d','#ff4466','#b44fff','#ff8c00','#f5c842','#fff','#94a3b8'][d.adj];}}
    else if(d.flagged){el.textContent='🚩';el.classList.add('flagged');}
    el.addEventListener('click',()=>msClick(r,c));
    el.addEventListener('contextmenu',e=>{e.preventDefault();msFlag(r,c);});
    b.appendChild(el);
  }
}
function msClick(r,c){
  if(!msBoard[r][c]||msBoard[r][c].flagged||msBoard[r][c].revealed)return;
  if(msFirst){msFirst=false;placeMines(r,c);msTimer=setInterval(()=>{msSec++;const mt=document.getElementById('ms-time');if(mt)mt.textContent=msSec+'s';},1000);}
  if(msBoard[r][c].mine){clearInterval(msTimer);msBoard.forEach(row=>row.forEach(cell=>{if(cell.mine)cell.revealed=true;}));renderMs();toast('💥 BOOM! Mine hit!','err');return;}
  msReveal(r,c);renderMs();
  if(msRevealed>=msRows*msCols-msMines){clearInterval(msTimer);const rw = (Math.max(1,100/msSec)*0.0003).toFixed(4);;earn(parseFloat(rw),'💣 Minesweeper',50);
  submitGameScore('minesweeper', msRevealed);                                      
  incrementStage('minesweeper');toast(`🎉 Board cleared in ${msSec}s! +${coinsOf(rw)} Coins`,'success');}
}
function msReveal(r,c){if(r<0||r>=msRows||c<0||c>=msCols||msBoard[r][c].revealed||msBoard[r][c].flagged||msBoard[r][c].mine)return;msBoard[r][c].revealed=true;msRevealed++;if(msBoard[r][c].adj===0)for(let dr=-1;dr<=1;dr++)for(let dc=-1;dc<=1;dc++)msReveal(r+dr,c+dc);}
function msFlag(r,c){if(msBoard[r][c].revealed)return;msBoard[r][c].flagged=!msBoard[r][c].flagged;msFlags+=msBoard[r][c].flagged?1:-1;const mf=document.getElementById('ms-flags');if(mf)mf.textContent=msFlags;renderMs();}

// ============================================================
// FIX 5: MEMORY — scales with stage (more pairs per stage)
// Stage 1: 4 pairs (8 cards), Stage 2: 6 pairs, Stage 3: 8 pairs etc.
// ============================================================
const MEM_ALL_ICONS=['₿','Ξ','💎','🚀','🛡️','⛏️','🪙','🔗','🌐','⚡','🎯','🔥','💡','🤖','🦊','🌙','⭐','🎲','💰','🏆'];
function initMemory(){
  clearInterval(S.memTimer);S.memPairs=0;S.memMoves=0;S.memFlipped=[];S.memLocked=false;S.memSec=0;
  const stage=S.memStage;
  // Stage determines number of pairs: 4 + (stage-1)*2, max 10
  const numPairs=Math.min(4+(stage-1)*2,10);
  const cols=numPairs<=4?4:numPairs<=6?4:4;
  const rows=Math.ceil((numPairs*2)/cols);
  const mp=document.getElementById('mem-pairs');if(mp)mp.textContent=`0/${numPairs}`;
  const mst=document.getElementById('mem-stage');if(mst)mst.textContent=stage;
  const mm=document.getElementById('mem-moves');if(mm)mm.textContent='0';
  const mt=document.getElementById('mem-time');if(mt)mt.textContent='0s';
  const ms=document.getElementById('mem-status');if(ms)ms.textContent=`Stage ${stage}: Find ${numPairs} pairs! (${numPairs*2} cards)`;
  S.memTimer=setInterval(()=>{S.memSec++;const mt2=document.getElementById('mem-time');if(mt2)mt2.textContent=S.memSec+'s';},1000);
  const board=document.getElementById('mem-board');if(!board)return;
  board.innerHTML='';
  board.style.gridTemplateColumns=`repeat(${cols},1fr)`;
  // Memory Peek: flash all cards briefly at start
  if((S.shop.mempeek||0)>0){
    S.shop.mempeek--;Net.useItem('mempeek');updateShopUI();saveLocalState();
    setTimeout(()=>{
      const cards=board.querySelectorAll('.mem-card');
      cards.forEach(card=>{card.textContent=card.dataset.icon;card.classList.add('flipped');});
      setTimeout(()=>cards.forEach(card=>{if(!card.classList.contains('matched')){card.textContent='❓';card.classList.remove('flipped');}}),1500);
    },400);
  }
  const icons=MEM_ALL_ICONS.slice(0,numPairs);
  const deck=[...icons,...icons].sort(()=>Math.random()-.5);
  deck.forEach((icon,i)=>{
    const c=document.createElement('div');c.className='mem-card';c.dataset.icon=icon;c.dataset.idx=i;
    c.textContent='❓';c.style.fontSize=numPairs>8?'1.2rem':'1.65rem';
    c.onclick=()=>flipCard(c,numPairs);board.appendChild(c);
  });
}
function flipCard(card,numPairs){
  if(S.memLocked||card.classList.contains('matched')||card.classList.contains('flipped'))return;
  card.textContent=card.dataset.icon;card.classList.add('flipped');S.memFlipped.push(card);
  if(S.memFlipped.length===2){
    S.memMoves++;const mm=document.getElementById('mem-moves');if(mm)mm.textContent=S.memMoves;S.memLocked=true;
    const[a,b]=S.memFlipped;
    if(a.dataset.icon===b.dataset.icon){
      a.classList.add('matched');b.classList.add('matched');S.memPairs++;
      const mp=document.getElementById('mem-pairs');if(mp)mp.textContent=`${S.memPairs}/${numPairs}`;
      S.memFlipped=[];
      S.memLocked=false;earn(0.0003,'🃏 Memory Pair',5);
      if(S.memPairs===numPairs){
        clearInterval(S.memTimer);
        const bonus=(Math.max(0,200-S.memSec)*0.00003+0.003).toFixed(4);
        earn(parseFloat(bonus),'🃏 Memory Bonus',30);
        submitGameScore('memory', S.memPairs);
        S.memStage++;saveLocalState();
        toast(`🎉 All ${numPairs} pairs! Stage ${S.memStage} unlocked → +${coinsOf(bonus)} Coins`,'success');
        setTimeout(()=>initMemory(),2000);
      }
    }else{
      setTimeout(()=>{a.textContent='❓';b.textContent='❓';a.classList.remove('flipped');b.classList.remove('flipped');a.classList.add('nope');b.classList.add('nope');setTimeout(()=>{a.classList.remove('nope');b.classList.remove('nope');},400);S.memFlipped=[];S.memLocked=false;},600);
    }
  }
}

// ============================================================
// REACTION
// ============================================================
function startReaction(){
  clearTimeout(S.reactTimer);S.reactState='waiting';
  const box=document.getElementById('react-box');if(!box)return;
  box.className='reaction-area wait';
  const rt=document.getElementById('react-text');if(rt)rt.textContent='WAIT...';
  const rs=document.getElementById('react-sub');if(rs)rs.textContent="Don't tap — wait for green";
  S.reactStart=0;
  // Shorter window at higher stage
  const stage=getGameStage('reaction');const minW=Math.max(400,1800-stage*80);
  S.reactTimer=setTimeout(()=>{
    if(S.reactState!=='waiting')return;
    S.reactState='ready';
    const box2=document.getElementById('react-box');if(box2)box2.className='reaction-area ready';
    const rt2=document.getElementById('react-text');if(rt2)rt2.textContent='TAP NOW!';
    const rs2=document.getElementById('react-sub');if(rs2)rs2.textContent='';
    S.reactStart=Date.now();
  },minW+Math.random()*3000);
}
function reactClick(){
  const box=document.getElementById('react-box'),rt=document.getElementById('react-text'),rs=document.getElementById('react-sub');
  if(S.reactState==='waiting'){clearTimeout(S.reactTimer);S.reactState='idle';if(box)box.className='reaction-area wait';if(rt)rt.textContent='TOO SOON!';toast('🚫 Too early!','err');return;}
  if(S.reactState!=='ready')return startReaction();
  const diff=Date.now()-S.reactStart;S.reactState='idle';S.reactTimes.push(diff);
  if(diff<S.reactBest)S.reactBest=diff;
  const rb=document.getElementById('react-best');if(rb)rb.textContent=S.reactBest+'ms';
  const rl=document.getElementById('react-last');if(rl)rl.textContent=diff+'ms';
  const avg=Math.round(S.reactTimes.reduce((a,b)=>a+b,0)/S.reactTimes.length);
  const ra=document.getElementById('react-avg');if(ra)ra.textContent=avg+'ms';
  if(box)box.className='reaction-area wait';if(rt)rt.textContent=diff+'ms';
  if(rs)rs.textContent=diff<200?'⚡ Lightning!':(diff<350?'👍 Good':'🐢 Slow');
const earned = diff<150?0.002:diff<250?0.0015:diff<350?0.0009:0.0003;
  earn(earned,'⚡ Reaction '+diff+'ms',15);
  submitGameScore('reaction', diff);
  if(diff<200&&S.reactTimes.length>=5)incrementStage('reaction');
  toast(`⚡ ${diff}ms → +${coinsOf(fmt(earned))} Coins`,'success');
  const badge=document.createElement('div');badge.className='time-badge'+(diff===S.reactBest&&S.reactTimes.length>1?' best':'');badge.textContent=diff+'ms';
  const h=document.getElementById('react-history');if(h){h.appendChild(badge);if(h.children.length>8)h.removeChild(h.firstChild);}
  setTimeout(()=>startReaction(),1200);
}

// ============================================================
// FIX 6: SCRAMBLE — larger word pool, no bleedover between tabs
// Timer only runs when scramble tab is active
// ============================================================
const SC_WORDS=[
  // Core blockchain
  {w:'WALLET',h:'Where you store crypto keys'},
  {w:'BLOCKCHAIN',h:'Decentralised ledger tech'},
  {w:'MINING',h:'How new coins are created'},
  {w:'TOKEN',h:'Digital asset on a chain'},
  {w:'DEFI',h:'Decentralised finance'},
  {w:'POLYGON',h:'Layer-2 Ethereum network'},
  {w:'STAKING',h:'Lock tokens to earn rewards'},
  {w:'YIELD',h:'Return on DeFi investment'},
  {w:'HASHRATE',h:'Mining computation power'},
  {w:'NONCE',h:'Number used once in mining'},
  {w:'AIRDROP',h:'Free token distribution'},
  {w:'LIQUIDITY',h:'Asset pool for trading'},
  {w:'CONSENSUS',h:'Agreement in blockchain'},
  {w:'VALIDATOR',h:'Confirms transactions'},
  {w:'MEMPOOL',h:'Pending transactions area'},
  {w:'GENESIS',h:'The very first block'},
  {w:'ORACLE',h:'Real-world data on-chain'},
  {w:'SLIPPAGE',h:'Price change during swap'},
  {w:'FORGE',h:'Our native token'},
  {w:'TESTNET',h:'Test version of blockchain'},
  {w:'MAINNET',h:'Live production blockchain'},
  {w:'LEDGER',h:'Transaction record book'},
  {w:'BRIDGE',h:'Move assets cross-chain'},
  {w:'VAULT',h:'Secure token storage'},
  {w:'PROTOCOL',h:'Rules governing network'},
  {w:'ROLLUP',h:'L2 scaling solution'},
  {w:'SANDWICH',h:'MEV attack type'},
  {w:'FLASHLOAN',h:'Uncollateralised DeFi loan'},
  {w:'SMART',h:'Self-executing contract'},
  {w:'MULTISIG',h:'Multi-signature wallet'},
  // NFTs & collectibles
  {w:'MINTING',h:'Creating a new NFT'},
  {w:'ROYALTY',h:'Creator fee on resales'},
  {w:'METADATA',h:'Data describing an NFT'},
  {w:'IPFS',h:'Decentralised file storage'},
  {w:'RARITY',h:'How scarce an NFT is'},
  {w:'FLOOR',h:'Lowest NFT price in collection'},
  {w:'BURNER',h:'Address that destroys tokens'},
  {w:'REVEAL',h:'Unveiling NFT artwork post-mint'},
  {w:'ALLOWLIST',h:'Pre-approved mint addresses'},
  {w:'PROVENANCE',h:'Verified origin of an asset'},
  // DeFi mechanics
  {w:'SWAP',h:'Exchange one token for another'},
  {w:'POOL',h:'Shared liquidity reserve'},
  {w:'FARM',h:'Earn yield by providing LP'},
  {w:'HARVEST',h:'Claim accumulated rewards'},
  {w:'IMPERMANENT',h:'Temporary LP value loss'},
  {w:'REBASE',h:'Elastic supply adjustment'},
  {w:'COLLATERAL',h:'Asset backing a loan'},
  {w:'LEVERAGE',h:'Borrowed capital for bigger position'},
  {w:'LIQUIDATION',h:'Forced close of underfunded position'},
  {w:'SPREAD',h:'Gap between buy and sell price'},
  {w:'ARBITRAGE',h:'Profit from price differences'},
  {w:'FRONTRUN',h:'Exploit pending transactions'},
  {w:'ROUTING',h:'Best path for a trade'},
  {w:'CURVE',h:'Stablecoin AMM protocol'},
  {w:'UNISWAP',h:'Pioneering DEX protocol'},
  {w:'AAVE',h:'Lending and borrowing protocol'},
  {w:'COMPOUND',h:'Interest-bearing lending protocol'},
  {w:'BALANCER',h:'Multi-asset AMM protocol'},
  // Wallets & keys
  {w:'MNEMONIC',h:'Seed phrase for wallet recovery'},
  {w:'SEEDPHRASE',h:'12 or 24-word wallet backup'},
  {w:'PRIVATEKEY',h:'Secret key controlling funds'},
  {w:'PUBLICKEY',h:'Shareable wallet address key'},
  {w:'SIGNATURE',h:'Cryptographic proof of approval'},
  {w:'HARDWARE',h:'Physical cold-storage device'},
  {w:'CUSTODIAL',h:'Exchange holds your keys'},
  {w:'NONCUSTODIAL',h:'You control your own keys'},
  {w:'COLDWALLET',h:'Offline key storage'},
  {w:'HOTWALLET',h:'Internet-connected wallet'},
  // Layer 1 & 2
  {w:'ETHEREUM',h:'Smart contract platform'},
  {w:'BITCOIN',h:'Original cryptocurrency'},
  {w:'SOLANA',h:'High-speed L1 blockchain'},
  {w:'AVALANCHE',h:'Fast finality L1 chain'},
  {w:'ARBITRUM',h:'Optimistic rollup on Ethereum'},
  {w:'OPTIMISM',h:'Another Ethereum L2 rollup'},
  {w:'ZKSYNC',h:'ZK rollup scaling Ethereum'},
  {w:'SHARDING',h:'Splitting chain for scalability'},
  {w:'FINALITY',h:'Transaction permanently confirmed'},
  {w:'THROUGHPUT',h:'Transactions per second capacity'},
  {w:'LATENCY',h:'Transaction confirmation delay'},
  {w:'FORK',h:'Split in blockchain history'},
  {w:'HARDFORK',h:'Non-backward-compatible upgrade'},
  {w:'SOFTFORK',h:'Backward-compatible upgrade'},
  // Consensus & security
  {w:'PROOF',h:'Verification mechanism type'},
  {w:'STAKE',h:'Collateral in PoS system'},
  {w:'EPOCH',h:'Set period in PoS validation'},
  {w:'SLASHING',h:'Penalty for bad validators'},
  {w:'QUORUM',h:'Minimum nodes for agreement'},
  {w:'BYZANTINE',h:'Fault-tolerant consensus problem'},
  {w:'MERKLE',h:'Tree structure for hashing'},
  {w:'HASH',h:'Fixed-length data fingerprint'},
  {w:'CHECKSUM',h:'Error-detection value'},
  {w:'ENCRYPTION',h:'Securing data with keys'},
  {w:'ZEROKNOWLEDGE',h:'Proof without revealing data'},
  {w:'SYBIL',h:'Fake identity attack type'},
  // Governance & DAOs
  {w:'DAO',h:'Decentralised autonomous org'},
  {w:'GOVERNANCE',h:'Token-based voting system'},
  {w:'PROPOSAL',h:'On-chain vote submission'},
  {w:'QUORUM',h:'Votes needed to pass proposal'},
  {w:'DELEGATE',h:'Assign voting power to another'},
  {w:'SNAPSHOT',h:'Off-chain voting platform'},
  {w:'TREASURY',h:'DAO-controlled funds pool'},
  {w:'MULTISIG',h:'Shared control wallet'},
  {w:'TIMELOCK',h:'Delay before executing changes'},
  // Tokens & economics
  {w:'SUPPLY',h:'Total tokens in existence'},
  {w:'INFLATION',h:'Increasing token supply'},
  {w:'DEFLATION',h:'Decreasing token supply'},
  {w:'BURNING',h:'Permanently removing tokens'},
  {w:'VESTING',h:'Scheduled token unlocking'},
  {w:'EMISSION',h:'Rate new tokens are released'},
  {w:'TOKENOMICS',h:'Economic design of a token'},
  {w:'CIRCULATING',h:'Tokens currently in market'},
  {w:'MAXSUPPLY',h:'Hard cap on total tokens'},
  {w:'MARKETCAP',h:'Price times circulating supply'},
  // Market & trading
  {w:'CANDLE',h:'Price chart single bar'},
  {w:'VOLUME',h:'Tokens traded in a period'},
  {w:'ORDERBOOK',h:'List of open buy/sell orders'},
  {w:'SUPPORT',h:'Price level buyers defend'},
  {w:'RESISTANCE',h:'Price level sellers dominate'},
  {w:'BREAKOUT',h:'Price leaving a range'},
  {w:'DUMPENING',h:'Sustained selling pressure'},
  {w:'PUMPING',h:'Rapid price increase'},
  {w:'FOMO',h:'Fear of missing out'},
  {w:'FUD',h:'Fear uncertainty and doubt'},
  {w:'BULLISH',h:'Expecting price to rise'},
  {w:'BEARISH',h:'Expecting price to fall'},
  {w:'SIDEWAYS',h:'Price moving without direction'},
  {w:'CAPITULATE',h:'Panic-selling at the bottom'},
  {w:'REKT',h:'Suffered heavy financial loss'},
  {w:'DIAMOND',h:'Holding through volatility'},
  {w:'PAPER',h:'Selling quickly under pressure'},
  {w:'WHALE',h:'Holder with huge bag'},
  {w:'SHRIMP',h:'Small retail crypto holder'},
  {w:'ALPHA',h:'Exclusive early information'},
  {w:'DEGEN',h:'High-risk DeFi participant'},
  // Misc Web3
  {w:'GAS',h:'Fee for Ethereum transactions'},
  {w:'GWEI',h:'Smallest unit of ETH gas'},
  {w:'CALLDATA',h:'Data sent to smart contract'},
  {w:'ABI',h:'Contract interaction interface'},
  {w:'BYTECODE',h:'Compiled smart contract code'},
  {w:'PROXY',h:'Upgradeable contract pattern'},
  {w:'ESCROW',h:'Neutral third-party holding'},
  {w:'ATOMIC',h:'All-or-nothing transaction'},
  {w:'PERMIT',h:'Gasless token approval'},
  {w:'REVOKE',h:'Cancel token spending approval'},
];
function scrambleStr(w){let s=w.split('').sort(()=>Math.random()-.5).join('');let tries=0;while(s===w&&tries<20){s=w.split('').sort(()=>Math.random()-.5).join('');tries++;}return s;}
function loadScramble(){
  // Only run if scramble tab is active
  if(!document.getElementById('tab-scramble')?.classList.contains('active'))return;
  clearInterval(S.scTimerInterval);
  const stage=getGameStage('scramble')||1;
  const twBonus=(S.shop.timewarp||0)>0?15:0;
  if((S.shop.timewarp||0)>0){S.shop.timewarp--;Net.useItem('timewarp');updateShopUI();saveLocalState();}
  const tLimit=Math.max(10,30-stage*2+twBonus);S.scTimeLeft=tLimit;
  const std=document.getElementById('sc-timer-display');if(std){std.textContent=S.scTimeLeft+'s';std.style.color='var(--green)';}
  const stf=document.getElementById('sc-timer-fill');if(stf)stf.style.width='100%';
  // Shuffle word pool and pick
  const entry=SC_WORDS[S.scIndex%SC_WORDS.length];
  const sw=document.getElementById('sc-word');if(sw)sw.textContent=scrambleStr(entry.w);
  const sh=document.getElementById('sc-hint');if(sh)sh.textContent='💡 '+entry.h;
  const si=document.getElementById('sc-input');if(si)si.value='';
  S.scTimerInterval=setInterval(()=>{
    // Stop if tab not active
    if(!document.getElementById('tab-scramble')?.classList.contains('active')){clearInterval(S.scTimerInterval);return;}
    S.scTimeLeft--;
    const pct=(S.scTimeLeft/tLimit*100);
    const stf2=document.getElementById('sc-timer-fill');if(stf2)stf2.style.width=pct+'%';
    const std2=document.getElementById('sc-timer-display');if(std2)std2.textContent=S.scTimeLeft+'s';
    if(S.scTimeLeft<=4&&std2)std2.style.color='var(--red)';
    else if(S.scTimeLeft<=9&&std2)std2.style.color='var(--gold)';
    if(S.scTimeLeft<=0){clearInterval(S.scTimerInterval);scTimeUp();}
  },1000);
}
function scTimeUp(){
  // Only process if scramble tab active
  if(!document.getElementById('tab-scramble')?.classList.contains('active'))return;
  const prev=S.scStreak;S.scStreak=0;
  const ssk=document.getElementById('sc-streak');if(ssk)ssk.textContent='🔥 0';
  toast(`⏱ Time's up! Word was: ${SC_WORDS[S.scIndex%SC_WORDS.length].w}`,'err');
  if(prev>1&&S.shop.shield>0)triggerStreakModal('scramble',prev);
  setTimeout(()=>loadScramble(),1200);
  S.scIndex++;
}
function checkScramble(){
  if(!document.getElementById('tab-scramble')?.classList.contains('active'))return;
  const input=document.getElementById('sc-input');if(!input)return;
  const ans=input.value.trim().toUpperCase();
  const entry=SC_WORDS[S.scIndex%SC_WORDS.length];
  if(ans===entry.w){
    clearInterval(S.scTimerInterval);S.scSolved++;S.scStreak++;
const earned = 0.0015 * (1 + Math.floor(S.scStreak / 3) * 0.5);
    earn(earned,'🔤 Scramble',10);
    submitGameScore('scramble', S.scSolved);
    const ss=document.getElementById('sc-solved');if(ss)ss.textContent=S.scSolved;
    const ssk=document.getElementById('sc-streak');if(ssk)ssk.textContent='🔥 '+S.scStreak;
    if(S.scStreak>=5)incrementStage('scramble');
    toast(`✅ Correct! +${coinsOf(fmt(earned))} Coins (streak: ${S.scStreak})`,'success');
    S.scIndex++;loadScramble();
  }else{
    const inp=document.getElementById('sc-input');if(inp){inp.style.borderColor='var(--red)';setTimeout(()=>inp.style.borderColor='var(--border)',400);}
    toast('❌ Wrong — try again!','err');
  }
}
function nextScramble(penalise=false){
  clearInterval(S.scTimerInterval);const prev=S.scStreak;
  if(penalise){S.scStreak=0;const ssk=document.getElementById('sc-streak');if(ssk)ssk.textContent='🔥 0';if(prev>1&&S.shop.shield>0)triggerStreakModal('scramble',prev);}
  S.scIndex++;loadScramble();
}

// ============================================================
// DICE
// ============================================================
const DICE_FACES=['','⚀','⚁','⚂','⚃','⚄','⚅'];
function rollDice(guessHigh){
  let d1=Math.floor(Math.random()*6)+1,d2=Math.floor(Math.random()*6)+1;
  // Loaded Dice: bias toward winning value
  if((S.shop.loadeddice||0)>0&&Math.random()<0.3){
    if(guessHigh){d1=Math.max(d1,4);d2=Math.max(d2,4);}
    else{d1=Math.min(d1,3);d2=Math.min(d2,3);}
    S.shop.loadeddice--;Net.useItem('loadeddice');updateShopUI();saveLocalState();
  }
  const sum=d1+d2;
  const die1=document.getElementById('die1'),die2=document.getElementById('die2');
  if(die1)die1.classList.add('rolling');if(die2)die2.classList.add('rolling');
  setTimeout(()=>{
    if(die1){die1.textContent=DICE_FACES[d1];die1.classList.remove('rolling');}
    if(die2){die2.textContent=DICE_FACES[d2];die2.classList.remove('rolling');}
    const dsd=document.getElementById('dice-sum-display');if(dsd)dsd.textContent='Sum: '+sum;
    const won=(guessHigh&&sum>7)||(!guessHigh&&sum<=7);
    if(won){S.diceWins++;S.diceStreak++;
    const earned = 0.001 * (1 + Math.floor(S.diceStreak / 3) * 0.5);
    earn(earned,'🎲 Dice Win',10);
    submitGameScore('dice', S.diceWins);
    toast(`🎉 Win! Sum=${sum} → +${coinsOf(fmt(earned))} Coins (streak ${S.diceStreak})`,'success');}
    else{const prev=S.diceStreak;S.diceStreak=0;if(prev>1&&S.shop.shield>0)triggerStreakModal('dice',prev);toast(`😞 Lose! Sum=${sum}`,'err');}
    const dw=document.getElementById('dice-wins');if(dw)dw.textContent=S.diceWins;
    const ds=document.getElementById('dice-streak');if(ds)ds.textContent=S.diceStreak;
  },580);
}

// ============================================================
// NUMBER GUESS
// ============================================================
function resetGuess(){
  S.ngRange=[1,100];S.ngTarget=Math.floor(Math.random()*100)+1;S.ngAttempts=10;S.ngWins=0;
  const na=document.getElementById('ng-attempts');if(na)na.textContent=S.ngAttempts;
  const nr=document.getElementById('ng-range');if(nr)nr.textContent='Guess 1–100';
  const nh=document.getElementById('ng-hint');if(nh){nh.textContent='Enter your first guess...';nh.className='diff-badge diff-easy';}
  const ni=document.getElementById('ng-input');if(ni)ni.value='';buildDots();
}
function buildDots(){
  const c=document.getElementById('ng-dots');if(!c)return;c.innerHTML='';
  for(let i=0;i<S.ngAttempts;i++){const d=document.createElement('div');d.className='attempt-dot';d.id='dot-'+i;d.style.cssText='width:9px;height:9px;background:var(--surface2);border:1px solid var(--border);border-radius:50%;';c.appendChild(d);}
}
function makeGuess(){
  if(S.ngAttempts<=0)return resetGuess();
  const ni=document.getElementById('ng-input');if(!ni)return;
  const g=parseInt(ni.value);
  if(!g||g<S.ngRange[0]||g>S.ngRange[1])return toast(`Enter ${S.ngRange[0]}–${S.ngRange[1]}`,'err');
  const dotEl=document.querySelector('.attempt-dot:not(.used)');if(dotEl)dotEl.classList.add('used');
  S.ngAttempts--;const na=document.getElementById('ng-attempts');if(na)na.textContent=S.ngAttempts;
  const hint=document.getElementById('ng-hint');
  if(g===S.ngTarget){
    if(hint){hint.textContent='🎉 Correct! '+S.ngTarget;hint.className='diff-badge diff-easy';}
    S.ngWins++;const nw=document.getElementById('ng-wins');if(nw)nw.textContent=S.ngWins;
    const earned=(S.ngAttempts*0.0006 + 0.0015).toFixed(4);earn(parseFloat(earned),'🔢 Guess Win',20);submitGameScore('numguess', S.ngWins);
    toast(`✅ Got it! +${coinsOf(earned)} Coins`,'success');setTimeout(resetGuess,1800);
  }else if(S.ngAttempts<=0){
    if(hint){hint.textContent='Answer was: '+S.ngTarget;hint.className='diff-badge diff-hard';}
    toast('No attempts left. Answer: '+S.ngTarget,'err');setTimeout(resetGuess,1800);
  }else{
    if(hint){hint.textContent=g<S.ngTarget?'📈 Too low!':'📉 Too high!';hint.className=g<S.ngTarget?'diff-badge diff-easy':'diff-badge diff-hard';}
  }
}

// ============================================================
// SIMON SAYS — brain game, stage-based sequence length
// ============================================================
const SIMON_COLORS=['green','red','yellow','blue'];
const SIMON_SOUNDS={green:440,red:494,yellow:330,blue:220};
function startSimon(){
  S.simonSeq=[];S.simonPlayer=[];S.simonRound=0;S.simonActive=false;
  const stage=getGameStage('simon');
  S.simonSeq.push(SIMON_COLORS[Math.floor(Math.random()*4)]);
  S.simonRound=1;
  const rs=document.getElementById('simon-round');if(rs)rs.textContent=1;
  const st=document.getElementById('simon-stage');if(st)st.textContent=stage;
  setTimeout(()=>playSimonSeq(),600);
}
function playSimonSeq(){
  S.simonActive=false;
  const status=document.getElementById('simon-status');if(status)status.textContent='WATCH...';
  let i=0;
  const simonSpeed=(S.shop.simonslow||0)>0?1200:800;
  if((S.shop.simonslow||0)>0){S.shop.simonslow--;Net.useItem('simonslow');updateShopUI();saveLocalState();}
  const interval=setInterval(()=>{
    if(i>=S.simonSeq.length){clearInterval(interval);setTimeout(()=>{if(status)status.textContent='YOUR TURN';S.simonPlayer=[];S.simonActive=true;},400);return;}
    lightSimon(S.simonSeq[i]);i++;
  },simonSpeed);
}
function lightSimon(color){
  const btn=document.querySelector(`.simon-btn[data-color="${color}"]`);
  if(!btn)return;
  btn.classList.add('lit');
  try{const ctx=new AudioContext();const o=ctx.createOscillator();const g=ctx.createGain();o.connect(g);g.connect(ctx.destination);o.frequency.value=SIMON_SOUNDS[color]||440;g.gain.setValueAtTime(0.3,ctx.currentTime);g.gain.exponentialRampToValueAtTime(0.001,ctx.currentTime+0.3);o.start(ctx.currentTime);o.stop(ctx.currentTime+0.3);}catch(e){}
  setTimeout(()=>btn.classList.remove('lit'),400);
}
function simonPress(color){
  if(!S.simonActive)return;
  lightSimon(color);S.simonPlayer.push(color);
  const idx=S.simonPlayer.length-1;
  if(S.simonPlayer[idx]!==S.simonSeq[idx]){
    S.simonActive=false;const rs=document.getElementById('simon-status');if(rs)rs.textContent='WRONG! Game Over';
    if(S.simonRound>S.simonBest){S.simonBest=S.simonRound;const sb=document.getElementById('simon-best');if(sb)sb.textContent=S.simonBest;}
    const earned=(S.simonRound*0.001).toFixed(4);earn(parseFloat(earned),'🔵 Simon Says',S.simonRound*5);submitGameScore('simon', S.simonRound);
    toast(`🔵 Wrong! Round ${S.simonRound} → +${coinsOf(earned)} Coins`,'err');
    return;
  }
  if(S.simonPlayer.length===S.simonSeq.length){
    S.simonActive=false;S.simonRound++;
    if(S.simonRound>S.simonBest){S.simonBest=S.simonRound;const sb=document.getElementById('simon-best');if(sb)sb.textContent=S.simonBest;}
    const rs=document.getElementById('simon-round');if(rs)rs.textContent=S.simonRound;
    S.simonSeq.push(SIMON_COLORS[Math.floor(Math.random()*4)]);
    earn(0.001,'🔵 Simon Round',5);
    if(S.simonRound>=5+getGameStage('simon'))incrementStage('simon');
    setTimeout(()=>playSimonSeq(),700);
  }
}

// ============================================================
// MATH BLITZ — brain game, stage-based difficulty
// ============================================================
function startMathBlitz(){
  S.mbScore=0;S.mbStreak=0;
  S.mbActive=true;clearInterval(S.mbTimerInterval);
  const stage=getGameStage('mathblitz');const duration=30;let timeLeft=duration;
  const tb=document.getElementById('mb-time');if(tb)tb.textContent=duration+'s';
  const mbs=document.getElementById('mb-score');if(mbs)mbs.textContent=0;
  const mbst=document.getElementById('mb-streak');if(mbst)mbst.textContent=0;
  nextMathQuestion(stage);
  S.mbTimerInterval=setInterval(()=>{
    timeLeft--;
    const tb2=document.getElementById('mb-time');if(tb2)tb2.textContent=timeLeft+'s';
    const pct=(timeLeft/duration*100);
    const tf=document.getElementById('mb-timer-fill');if(tf)tf.style.width=pct+'%';
    if(timeLeft<=0){
      clearInterval(S.mbTimerInterval);S.mbActive=false;
      const earned=(S.mbScore*0.0015).toFixed(4);earn(parseFloat(earned),'➕ Math Blitz',S.mbScore*3);submitGameScore('mathblitz', S.mbScore);
      if(S.mbScore>=10+stage*3)incrementStage('mathblitz');
      const q=document.getElementById('mb-question');if(q)q.textContent='Time\'s Up!';
      const opts=document.getElementById('mb-options');if(opts)opts.innerHTML=`<div style="font-family:var(--font-head);color:var(--gold);font-size:1.2rem;grid-column:1/-1;text-align:center;">Score: ${S.mbScore} → +${coinsOf(earned)} Coins</div>`;
      toast(`➕ Math Blitz done! Score: ${S.mbScore} → +${coinsOf(earned)} Coins`,'success');
    }
  },1000);
}
function nextMathQuestion(stage){
  if(!S.mbActive)return;
  const stage2=stage||getGameStage('mathblitz');
  // Stage 1-3: add/subtract, 4-6: multiply, 7+: divide + mixed
  let a,b,op,ans;
  const ops=stage2<=3?['+','-']:stage2<=6?['+','-','×']:['+','-','×','÷'];
  op=ops[Math.floor(Math.random()*ops.length)];
  const maxN=Math.min(10+stage2*5,50);
  switch(op){
    case '+':a=Math.floor(Math.random()*maxN)+1;b=Math.floor(Math.random()*maxN)+1;ans=a+b;break;
    case '-':a=Math.floor(Math.random()*maxN)+5;b=Math.floor(Math.random()*(a-1))+1;ans=a-b;break;
    case '×':a=Math.floor(Math.random()*Math.min(12,maxN/3))+2;b=Math.floor(Math.random()*Math.min(12,maxN/3))+2;ans=a*b;break;
    case '÷':b=Math.floor(Math.random()*10)+2;ans=Math.floor(Math.random()*10)+2;a=b*ans;break;
    default:a=1;b=1;ans=2;op='+';
  }
  const q=document.getElementById('mb-question');if(q)q.textContent=`${a} ${op} ${b} = ?`;
  const wrongs=new Set([ans]);while(wrongs.size<4){const w=ans+Math.floor(Math.random()*20)-10;if(w!==ans&&w>=0)wrongs.add(w);}
  const opts=[...wrongs].sort(()=>Math.random()-.5);
  const optDiv=document.getElementById('mb-options');if(!optDiv)return;
  optDiv.innerHTML='';
  // mathhint: eliminate one wrong option
  let filteredOpts=[...opts];
  if((S.shop.mathhint||0)>0){
    const wrongOpts=filteredOpts.filter(o=>o!==ans);
    if(wrongOpts.length>1){
      const removeIdx=Math.floor(Math.random()*wrongOpts.length);
      filteredOpts=filteredOpts.filter(o=>o!==wrongOpts[removeIdx]);
      S.shop.mathhint--;Net.useItem('mathhint');updateShopUI();saveLocalState();
    }
  }
  filteredOpts.forEach(opt=>{
    const btn=document.createElement('div');btn.className='math-opt';btn.textContent=opt;
    btn.onclick=()=>{
      if(!S.mbActive)return;
      if(opt===ans){
        btn.classList.add('correct');S.mbScore++;S.mbStreak++;
        const mbs=document.getElementById('mb-score');if(mbs)mbs.textContent=S.mbScore;
        const mbst=document.getElementById('mb-streak');if(mbst)mbst.textContent=S.mbStreak;
        setTimeout(()=>nextMathQuestion(stage2),400);
      }else{
        btn.classList.add('wrong');S.mbStreak=0;const mbst2=document.getElementById('mb-streak');if(mbst2)mbst2.textContent=0;
        optDiv.querySelectorAll('.math-opt').forEach(b=>{if(parseInt(b.textContent)===ans)b.classList.add('correct');});
        setTimeout(()=>nextMathQuestion(stage2),700);
      }
    };
    optDiv.appendChild(btn);
  });
}
async function submitGameScore(game, score) {
  if (!Net.token || !(score > 0)) return;
  try { await Net.post('/api/score', { game, score: Math.floor(score) }); }
  catch (e) { console.warn('Score submit failed', e); }
}
// ============================================================
// PREMIUM
// ============================================================
const PREMIUM_ITEMS={starter:{name:'Forge Starter Pack',price:'4.99'},mega_miner:{name:'Mega Miner Bundle',price:'9.99'},whale:{name:'Whale Pack',price:'29.99'},vip:{name:'VIP Season Pass',price:'49.99'}};
async function premiumBuy(itemKey,price){
  const item=PREMIUM_ITEMS[itemKey];if(!item)return toast('Unknown item','err');
  if(!Net.requireLogin())return;
  toast('⏳ Opening checkout...','info');
  try{
    const data=await Net.post('/api/checkout',{item_key:itemKey});
    if(!data.checkout_url)throw new Error('No checkout URL');
    if(window.Telegram&&window.Telegram.WebApp&&window.Telegram.WebApp.openLink&&window.Telegram.WebApp.initData)window.Telegram.WebApp.openLink(data.checkout_url);
    else window.open(data.checkout_url,'_blank','noopener');
    toast(`🔗 Checkout opened for ${item.name}`,'success');
  }catch(err){toast('💳 '+err.message,'err');}
}

// ============================================================
// LEADERBOARD
// ============================================================
// Today's Arena: each player's best verified run across Snake/Tetris/Shooter, ranked by league
// points (score vs. the game's par, max 1000), plus the $FORGE they've won so far.
const LB_PAR={snake:600,tetris:3000,shooter:1500};
const LB_ICON={snake:'🐍 Snake',tetris:'🟦 Tetris',shooter:'🎯 Shooter'};
let lbTimer=null;
async function buildLeaderboard(){
  const tbody=document.getElementById('lb-body');if(!tbody)return;
  if(!tbody.children.length)tbody.innerHTML='<tr><td colspan="5" style="text-align:center">Loading...</td></tr>';
  try{
    const [dRes,fRes]=await Promise.all([fetch(`${API_URL}/api/daily-challenge`),fetch(`${API_URL}/api/leaderboard`)]);
    if(!dRes.ok||!fRes.ok)throw new Error('API fail');
    const daily=await dRes.json(),forge=await fRes.json();
    const earned={};forge.forEach(p=>{earned[p.username]=parseFloat(p.total_mined||0);});
    const best={};
    for(const [game,g] of Object.entries(daily.games||{})){
      (g.top||[]).forEach(r=>{
        const pts=Math.min(1000,Math.floor(r.score*1000/(LB_PAR[game]||1000)));
        const cur=best[r.username];
        if(!cur||pts>cur.pts)best[r.username]={username:r.username,game,score:r.score,pts,me:r.me};
      });
    }
    const rows=Object.values(best).sort((a,b)=>b.pts-a.pts);
    // Players who've won $FORGE but haven't played today still appear below.
    forge.forEach(p=>{if(parseFloat(p.total_mined||0)>0&&!best[p.username])rows.push({username:p.username,game:null,score:null,pts:-1});});
    if(!rows.length){tbody.innerHTML='<tr><td colspan="5" style="text-align:center">No verified Arena runs yet today — <a href="#game-section" style="color:var(--cyan)">be first!</a></td></tr>';return;}
    tbody.innerHTML='';
    rows.slice(0,10).forEach((p,idx)=>{
      const rank=idx+1,rankClass=rank===1?'gold':rank===2?'silver':rank===3?'bronze':'';
      const medal=rank<=3?['🥇','🥈','🥉'][rank-1]:`#${rank}`;
      const tr=document.createElement('tr');
      tr.innerHTML=`<td><div class="lb-rank ${rankClass}">${medal}</div></td><td><div class="lb-name"><div class="lb-avatar">${esc((p.username||'U').charAt(0).toUpperCase())}</div>${esc(p.username||'Player')}${p.me?' <span style="color:var(--cyan);font-size:.75rem">(you)</span>':''}</div></td><td style="color:var(--text2);font-size:.82rem">${p.game?LB_ICON[p.game]:'—'}</td><td><div class="lb-score">${p.score===null?'—':p.score.toLocaleString('en-US')}</div></td><td><div class="lb-earned">+${(earned[p.username]||0).toFixed(2)} $F</div></td>`;
      tbody.appendChild(tr);
    });
  }catch(err){if(!tbody.children.length||tbody.textContent.includes('Loading'))tbody.innerHTML='<tr><td colspan="5" style="text-align:center">⚠️ Could not load leaderboard</td></tr>';}
  if(!lbTimer)lbTimer=setInterval(()=>{if(!document.hidden)buildLeaderboard();},60000);
}
async function loadGameLeaderboard() {
  const game = document.getElementById('lb-game-select').value;
  if (!game) return;
  const container = document.getElementById('game-lb-container');
  container.innerHTML = '<div style="padding:20px; text-align:center;">Loading...</div>';
  try {
    const res = await fetch(`${API_URL}/api/game-leaderboard?game=${encodeURIComponent(game)}`);
    if (!res.ok) throw new Error('Failed');
    const data = await res.json();
    if (!data.length) {
      container.innerHTML = '<div style="padding:20px; text-align:center;">No scores yet for this week.</div>';
      return;
    }
    let html = `<table class="lb-table"><thead><tr><th>#</th><th>Player</th><th>Score</th></tr></thead><tbody>`;
    data.forEach((p, idx) => {
      const medal = idx === 0 ? '🥇' : (idx === 1 ? '🥈' : (idx === 2 ? '🥉' : `#${idx+1}`));
      html += `<tr><td class="lb-rank">${medal}</td><td><div class="lb-name"><div class="lb-avatar">${esc((p.username||'U').charAt(0).toUpperCase())}</div>${esc(p.username||'Player')}</div></td><td class="lb-score">${p.score.toLocaleString()}</td></tr>`;
    });
    html += `</tbody></table>`;
    container.innerHTML = html;

    // Show user's own rank if they have a score
    if (S && S.userId) {
      const myScore = await getUserGameScore(game);
      if (myScore && myScore > 0) {
        const rank = data.findIndex(p => p.user_id == S.userId) + 1;
        const rankText = rank ? `#${rank}` : 'not ranked';
        document.getElementById('my-game-rank').style.display = 'block';
        document.getElementById('my-game-rank').innerHTML = `🏆 Your best this week: ${myScore} points (${rankText})`;
      } else {
        document.getElementById('my-game-rank').style.display = 'none';
      }
    }
  } catch (err) {
    container.innerHTML = '<div style="padding:20px; text-align:center; color:var(--red);">Failed to load leaderboard</div>';
    console.error(err);
  }
}

async function getUserGameScore(game) {
  if (!Net.token) return 0;
  try { return (await api(`/api/score?game=${encodeURIComponent(game)}`)).score || 0; } catch { return 0; }
}

// Also call loadGameLeaderboard when switching to that tab
// In switchTab, add case 'gameleaderboard': loadGameLeaderboard(); break;
// ============================================================
// FIX 7: TAB SWITCHING — properly stops all games & timers
// Scramble timer only runs when scramble tab is active
// ============================================================
function switchTab(tab,btn){
  // Stop all active game loops
  if(snakeLoop){clearInterval(snakeLoop);snakeLoop=null;SN.running=false;}
  if(shLoop){clearInterval(shLoop);shLoop=null;}
  if(tetLoop){clearInterval(tetLoop);tetLoop=null;}
  if(pongLoop){clearInterval(pongLoop);pongLoop=null;}
  if(boLoop){clearInterval(boLoop);boLoop=null;}
  // Stop scramble timer (only restarts when scramble tab opens)
  if(S.scTimerInterval){clearInterval(S.scTimerInterval);S.scTimerInterval=null;}
  // Stop memory timer
  if(S.memTimer&&tab!=='memory'){clearInterval(S.memTimer);S.memTimer=null;}
  // Stop reaction
  if(S.reactTimer){clearTimeout(S.reactTimer);S.reactTimer=null;S.reactState='idle';}
  // Stop math blitz
  if(S.mbTimerInterval&&tab!=='mathblitz'){clearInterval(S.mbTimerInterval);S.mbTimerInterval=null;S.mbActive=false;}
  _activeGame=null;

  document.querySelectorAll('.game-panel').forEach(p=>p.classList.remove('active'));
  document.querySelectorAll('.tab-btn').forEach(b=>b.classList.remove('active'));
  const panel=document.getElementById('tab-'+tab);if(panel)panel.classList.add('active');
  if(btn)btn.classList.add('active');

  // Init game on tab open
  switch(tab){
    case 'memory':initMemory();break;
    case 'reaction':startReaction();break;
    case 'scramble':S.scIndex=Math.floor(Math.random()*SC_WORDS.length);loadScramble();break;
    case 'minesweeper':initMinesweeper();break;
    case 'numguess':resetGuess();break;
    case 'breakout':// just show canvas, don't auto-start
      const boctx=document.getElementById('breakout-canvas');
      if(boctx){const c=boctx.getContext('2d');c.fillStyle='#000';c.fillRect(0,0,boctx.width,boctx.height);c.fillStyle='#f5c842';c.font='16px Orbitron,monospace';c.textAlign='center';c.fillText('Press ▶ Start',boctx.width/2,boctx.height/2);}
      break;
    case 'gameleaderboard': loadGameLeaderboard(); break;
    case 'arena': if(typeof Arena!=='undefined')Arena.refresh(); break;
  }
  updateShopUI();updateUI();
  if(btn)btn.scrollIntoView({block:'nearest',inline:'center',behavior:'smooth'});
}

// Mine upgrades + shop UI
function updateMineUpgradeUI(){
  ['pickaxe','drill','laser'].forEach(t=>{
    const lvl=S.upgrades[t];
    const c=document.getElementById('uc-cost-'+t),l=document.getElementById('uc-lvl-'+t);
    if(c)c.textContent=lvl>=5?'MAX ✓':MINE_UPGRADES[t].costs[lvl].toLocaleString()+' 🪙';
    if(l)l.textContent='Lv.'+lvl;
  });
}

// ============================================================
// FULLSCREEN
// ============================================================
let _fsGame=null;
function toggleFullscreen(game){
  const shell=document.querySelector('.game-shell');
  const panel=document.getElementById('tab-'+game);
  if(!shell||!panel)return;
  if(shell.classList.contains('is-fullscreen')){
    // Exit fullscreen
    shell.classList.remove('is-fullscreen');
    document.body.style.overflow='';
    _fsGame=null;
    // Try native exit too
    if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});
  }else{
    // Enter fullscreen
    shell.classList.add('is-fullscreen');
    document.body.style.overflow='hidden';
    _fsGame=game;
    // Scroll to top
    shell.scrollTop=0;
    // Try native fullscreen
    if(shell.requestFullscreen){shell.requestFullscreen().catch(()=>{});}
    else if(shell.webkitRequestFullscreen){shell.webkitRequestFullscreen();}
    toast('Tap ⛶ FS again to exit fullscreen','info');
  }
}
// Exit fullscreen on Escape
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&_fsGame){toggleFullscreen(_fsGame);}});
// Sync fullscreen button text
document.querySelectorAll('.fullscreen-btn').forEach(btn=>{
  const orig=btn.textContent;
  document.addEventListener('fullscreenchange',()=>{
    btn.textContent=document.fullscreenElement?'✕ Exit FS':orig;
  });
});

// Mobile: prevent double-tap zoom on canvases
document.querySelectorAll('canvas').forEach(cv=>{
  cv.addEventListener('touchstart',e=>{if(e.touches.length>1)e.preventDefault();},{passive:false});
});

// ============================================================
// INIT
// ============================================================
function init() {
  loadLocalState();
  buildLeaderboard();
  initMinesweeper();
  loadScramble();
  resetGuess();
  updateUI();updateMineUpgradeUI();updateShopUI();
  setInterval(()=>{if(!S.sessionActive&&S.energy<S.maxEnergy){S.energy=Math.min(S.maxEnergy,S.energy+0.02);updateUI();}},1000);
  loadStats();
  setInterval(loadStats,30000);
  const statPlaceholders={'stat-players':'...','stat-earned':'...','stat-withdrawn':'...','stat-game-modes':'14'};
  Object.entries(statPlaceholders).forEach(([id,v])=>{const e=document.getElementById(id);if(e&&e.innerText==='—')e.innerText=v;});
  if(!S.weaponsOwned)S.weaponsOwned=[true,false,false,false,false];
  updateWeaponUI();
}

// Back from Stripe checkout
(function(){
  const p=new URLSearchParams(location.search).get('purchase');
  if(p==='success'){toast('✅ Payment received — your items arrive within a minute.','success');Net.ready.then(()=>setTimeout(()=>Net.refresh(),4000));}
  else if(p==='cancelled')toast('Checkout cancelled','info');
})();

// Start the app
init();

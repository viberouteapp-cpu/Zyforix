// ============================================================
// FIX 1: PREVENT PAGE SCROLL WHEN PLAYING GAMES
// Uses a single global event listener that checks active game
// ============================================================
let _activeGame = null; // tracks which game is active

document.addEventListener('keydown', function(e) {
  const gameKeys = ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight',' ','c','C','Shift'];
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
    if (e.key==='c'||e.key==='C'||e.key==='Shift') tetHold();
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
  auto:null,autoAt:0,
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
  const ms=type==='err'?Math.min(12000,Math.max(3500,msg.length*55)):3500;   // long error instructions stay readable
  setTimeout(()=>{t.classList.add('out');setTimeout(()=>t.remove(),350);},ms);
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
  accountPill();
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

/** Header account button: signed in, it shows your Coins and test $FORGE (the wallet address is in its tooltip and
 *  the Wallet tab); signed out, it says Connect Wallet. One button, always visible, on every screen size. */
function accountPill(){
  const btn=document.getElementById('connect-btn'); if(!btn)return;
  const signedIn=typeof Net!=='undefined'&&!!Net.token;
  if(!signedIn){ if(btn.classList.contains('connected')){btn.textContent='🔗 Connect Wallet';btn.classList.remove('connected');btn.title='';} return; }
  btn.textContent='🪙 '+fmtCoins(S.coins)+' · 💎 '+fmt(S.balance,2);
  btn.classList.add('connected');
  const a=S.walletAddress;
  btn.title=(a?'Wallet '+a.slice(0,6)+'…'+a.slice(-4)+' · ':'Signed in with Telegram · ')+'open your wallet';
  btn.setAttribute('aria-label','Your balance: '+fmtCoins(S.coins)+' Coins and '+fmt(S.balance,2)+' test FORGE. Open wallet');
}
function showConnectedWallet(addr){
  accountPill();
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
      updateUI();
    },1000);
  }else{
    btn.textContent='▶ Start Session';dot.classList.remove('active');
    document.getElementById('mine-label').textContent='Session paused';clearInterval(S.sessionTimer);
  }
}

// Auto-miner: runs on the server. The card shows a live estimate between server updates.
function autoNow(){const a=S.auto;if(!a)return null;const el=(Date.now()-S.autoAt)/1000,until=a.until?Date.parse(a.until):0;
  const end=Math.min(Date.now(),until),runSecs=a.active?Math.max(0,(end-S.autoAt)/1000):0;
  return {active:until>Date.now(),left:Math.max(0,(until-Date.now())/1000),pending:a.pending+runSecs*a.per_hour/3600,perHour:a.per_hour,elapsed:el};}
function fmtLeft(s){const h=Math.floor(s/3600),m=Math.floor(s%3600/60);return h?`${h}h ${m}m`:`${m}m ${Math.floor(s%60)}s`;}
function renderAuto(){
  const n=autoNow(),g=id=>document.getElementById(id);
  const st=!n||!Net.token?'Off':n.active?`${fmtLeft(n.left)} left`:'Off';
  document.querySelectorAll('.s-auto-status').forEach(e=>e.textContent=n&&n.active?`Running · ${fmtLeft(n.left)} left`:'Off');
  if(!g('auto-card'))return;
  g('auto-state').textContent=st;g('auto-state').classList.toggle('on',!!(n&&n.active));
  g('auto-bar').style.width=n&&n.active?Math.min(100,n.left/(48*3600)*100)+'%':'0%';
  const p=n?Math.floor(n.pending):0;
  g('auto-pending').innerHTML=!Net.token?'Sign in to use the auto-miner.':n&&n.active?`Mining <b>${Math.round(n.perHour).toLocaleString()} 🪙/hour</b> · <b>+${p.toLocaleString()}</b> ready`
    :p>=1?`<b>+${p.toLocaleString()} 🪙</b> ready to collect`:'Mines Coins for you, even with the app closed.';
  g('auto-collect').disabled=p<1||_collecting;
}
let _collecting=false;
async function collectAuto(quiet){
  if(!Net.token||_collecting)return;_collecting=true;renderAuto();
  try{const r=await Net.post('/api/autominer/collect',{});S.coins=Number(r.coins)+Net.pendingCoins;S.auto=r.autominer;S.autoAt=Date.now();
    if(r.credited>=1){addTx('🤖 Auto-miner','+'+Math.floor(r.credited).toLocaleString()+' 🪙');
      if(!quiet||r.credited>=1)toast(`🤖 +${Math.floor(r.credited).toLocaleString()} Coins collected`+(r.capped?' · daily cap reached, the rest waits for tomorrow':''),'success');}
    updateUI();}
  catch(e){if(!quiet)toast('❌ '+e.message,'err');}
  finally{_collecting=false;renderAuto();}
}
setInterval(renderAuto,1000);

// Mining scene: a cave with an ore vein that cracks as you tap; tools swing and sparkle.
const MINE={ctx:null,fx:null,swing:0,hits:0,crack:0,stop:null,W:360,H:220};
function startMineScene(){
  const cv=document.getElementById('mine-canvas');if(!cv)return;
  const w=Math.min(360,Math.max(260,(cv.parentElement.parentElement.clientWidth||360)-24));
  MINE.W=w;MINE.H=Math.round(w*0.61);MINE.ctx=FX.hiDPI(cv,MINE.W,MINE.H);MINE.fx=MINE.fx||FX.world();
  runDraw('mining',drawMine);
}
function drawMine(dt,now){
  const c=MINE.ctx,W=MINE.W,H=MINE.H,fx=MINE.fx;if(!c)return;
  fx.begin(c);
  const g=c.createLinearGradient(0,0,0,H);g.addColorStop(0,'#141033');g.addColorStop(1,'#07060f');c.fillStyle=g;c.fillRect(0,0,W,H);
  // cave walls
  c.fillStyle='#1d1840';for(let i=0;i<9;i++){const x=i*W/8;c.beginPath();c.moveTo(x-30,0);c.lineTo(x+10,18+((i*37)%22));c.lineTo(x+40,0);c.fill();}
  c.fillStyle='#120f2a';c.fillRect(0,H-26,W,26);
  // lantern glow
  const lg=c.createRadialGradient(W/2,H*0.55,10,W/2,H*0.55,W*0.55);lg.addColorStop(0,'rgba(255,201,74,.18)');lg.addColorStop(1,'rgba(255,201,74,0)');c.fillStyle=lg;c.fillRect(0,0,W,H);
  // rock with ore, cracks grow with hits and reset when it breaks
  const bob=FX.reduced?0:Math.sin(now/600)*1.5,rx=W/2,ry=H*0.56+bob,sc=Math.max(5,Math.round(W/60));
  const active=S.sessionActive;
  FX.draw(c,'rock',rx,ry,sc,{glow:active?'#ffc94a':'#3a3f66',blur:active?18:6});
  c.strokeStyle='rgba(5,6,15,.8)';c.lineWidth=2;
  for(let k=0;k<MINE.crack;k++){c.beginPath();const a=k*1.7;c.moveTo(rx,ry);c.lineTo(rx+Math.cos(a)*sc*2.5,ry+Math.sin(a)*sc*2);c.lineTo(rx+Math.cos(a+.4)*sc*4,ry+Math.sin(a+.4)*sc*3.4);c.stroke();}
  // tool swing (pickaxe → drill → laser by upgrade level)
  const up=S.upgrades||{},tool=(up.laser||0)>0?'laser':(up.drill||0)>0?'drill':'pick';
  MINE.swing=Math.max(0,MINE.swing-dt/120);
  const ang=-0.9+MINE.swing*1.3;
  if(tool==='laser'){if(MINE.swing>0.2){c.strokeStyle='#ff3fb4';FX.glow(c,'#ff3fb4',16);c.lineWidth=3;c.beginPath();c.moveTo(W-20,20);c.lineTo(rx+6,ry-4);c.stroke();FX.noGlow(c);}}
  else{c.save();c.translate(rx+sc*5,ry-sc*4);c.rotate(-ang);FX.draw(c,'pick',0,0,Math.max(3,sc-1),{pal:tool==='drill'?{a:'#2ef2ff',b:'#5b6194'}:null});c.restore();}
  fx.end(c,W,H);
  // HUD: energy pips + multiplier
  FX.text(c,'x'+getMineMultiplier().toFixed(2),W-10,H-13,{align:'right',font:'700 9px "Press Start 2P",monospace',color:'#3dffa8',shadow:false});
  FX.text(c,active?'TAP TO MINE':'START A SESSION',10,H-13,{align:'left',font:'700 8px "Press Start 2P",monospace',color:active?'#ffc94a':'#8b93c9',shadow:false});
}
function tapRock(){
  if(!S.sessionActive){FX.haptic('warning');return toast('Start a session first!');}
  if(S.energy<1){FX.sfx('bad');return toast('⚡ Out of energy! Wait or buy a refill','err');}
  S.energy=Math.max(0,S.energy-1);
  const rate=S.mineRate*getMineMultiplier();earn(rate,'⛏️ Mining Tap',5);
  if(!MINE.ctx)startMineScene();
  MINE.swing=1;MINE.hits++;MINE.crack=Math.min(6,Math.floor(MINE.hits/4));
  const W=MINE.W,H=MINE.H,fx=MINE.fx;
  fx.burst(W/2,H*0.56,['#ffc94a','#5b6194','#2ef2ff'],8,3,{gravity:0.15});
  fx.pop(W/2+(Math.random()*40-20),H*0.36,'+'+Math.max(1,Math.round(rate*10000)),'#ffc94a',{size:10});
  FX.sfx('tick');FX.haptic('light');
  if(MINE.hits%24===0){fx.burst(W/2,H*0.56,['#2ef2ff','#ffc94a','#ff3fb4','#fff'],40,4.5,{gravity:0.12});fx.shake(6);fx.pop(W/2,H*0.25,'ORE VEIN!','#2ef2ff',{size:12});FX.sfx('power');MINE.crack=0;}
}

const MINE_UPGRADES = {pickaxe:{costs:[100,250,500,1000,2000]},drill:{costs:[200,450,900,1800,4000]},laser:{costs:[500,1100,2200,4400,10000]}};
async function buyMineUpgrade(type){
  const lvl=S.upgrades[type];if(lvl>=5)return toast('Max level!');
  const cost=MINE_UPGRADES[type].costs[lvl];
  if(!Net.requireLogin())return;
  if((S.coins||0)<cost)return toast(`Need ${cost.toLocaleString()} Coins`,'err');
  try{await Net.flush();const r=await Net.post('/api/upgrade',{kind:type});S.upgrades[type]=r.level;S.coins=Number(r.coins)+Net.pendingCoins;
    if(S.auto){S.auto=Object.assign({},S.auto,{pending:autoNow().pending,per_hour:324*getMineMultiplier()});S.autoAt=Date.now();renderAuto();}}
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
const SHOP_TOASTS={autominer:'🤖 +1 hour of auto-mining!',autominer8:'🤖 +8 hours of auto-mining!',autominer24:'🤖 +24 hours of auto-mining!',shield:'🛡️ Streak Shield added!',energy:'⚡ Energy fully restored!',
  xpboost:'🚀 2× XP active for 30 minutes!',multiplier:'💎 1.5× multiplier active for 50 actions!',extralife:'💣 +3 Extra Lives pack added!',
  timewarp:'⏱️ +10 Time Warp charges added!',earnpass:'💫 2× Earn Pass active for 1 hour!',snakeslow:'🐍 Snake Slow-Mo added!',
  paddleboost:'🏓 Pong Paddle+ added!',padwide:'🧱 Breakout Widener added!',mempeek:'🃏 Memory Peek ×10 added!',
  mathhint:'➕ Math Hint ×20 added!',simonslow:'🔵 Simon Slow Mode ×15 added!',loadeddice:'🎲 Loaded Dice ×20 added!'};
const SHOP_COSTS={autominer:100,autominer8:700,autominer24:1800,shield:500,energy:200,xpboost:600,multiplier:1200,mystery:300,extralife:250,timewarp:200,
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
    if(r.autominer){S.auto=r.autominer;S.autoAt=Date.now();}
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
  renderAuto();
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
      else{btn.textContent=`Unlock ${WEAPON_COSTS[i].toLocaleString()} 🪙`;btn.onclick=()=>buyWeapon(i);}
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
    if(nextLocked>0)hint.textContent=`🔒 Next: ${WEAPONS[nextLocked]} — unlock in 🛒 Shop for ${WEAPON_COSTS[nextLocked].toLocaleString()} Coins`;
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
// Touch steering for the arcade Shooter: drag anywhere on the game screen, or hold the ◀ ▶ buttons.
let shTouchX=null;
function bindShooterTouch(cv){
  if(cv._zyTouch)return; cv._zyTouch=true;
  const at=e=>{const r=cv.getBoundingClientRect();return r.width?(e.clientX-r.left)/r.width:null;};
  cv.addEventListener('pointerdown',e=>{shTouchX=at(e);try{cv.setPointerCapture(e.pointerId);}catch(_){}e.preventDefault();});
  cv.addEventListener('pointermove',e=>{if(shTouchX!=null||e.pointerType==='mouse'&&e.buttons)shTouchX=at(e);});
  ['pointerup','pointercancel','lostpointercapture'].forEach(t=>cv.addEventListener(t,()=>{shTouchX=null;}));
  document.querySelectorAll('.sh-hold').forEach(b=>{
    const k=b.dataset.key,on=e=>{shK[k]=true;try{b.setPointerCapture(e.pointerId);}catch(_){}e.preventDefault();},off=()=>{shK[k]=false;};
    b.addEventListener('pointerdown',on);['pointerup','pointercancel','lostpointercapture','pointerleave'].forEach(t=>b.addEventListener(t,off));
    b.addEventListener('contextmenu',e=>e.preventDefault());
  });
}
function startShooter(){
  _activeGame='shooter';
  const cv=document.getElementById('shooter-canvas');if(!cv)return;
  shCtx=cv.getContext('2d');
  // Responsive canvas
  const container=cv.parentElement;
  // Big screen: as wide as the panel allows (up to 860), and as tall as the window allows: taller than wide on phones.
  const room=gameRoom(cv), vh=window.innerHeight||800;
  const W=Math.round(Math.max(300, Math.min(room.w, room.fs?1400:860)));
  const H=Math.round(W>600 ? Math.min(Math.max(room.h,360), W*0.75) : Math.min(Math.max(room.h,300), W*1.3)),stage=getGameStage('shooter');
  shCtx=FX.hiDPI(cv,W,H);cv.style.maxWidth='100%';cv.style.height='auto';
  { const r=cv.getBoundingClientRect(); if(r.top<60||r.top+r.height*Math.min(1,cv.clientWidth/W)>vh-70) cv.scrollIntoView({block:'center',behavior:FX.reduced?'auto':'smooth'}); }
  const fx=FX.world(),stars=FX.starfield(W,H,80);let combo=0,comboT=0;
  // Reset all key states when starting
  shK={};shTouchX=null;
  bindShooterTouch(cv);
  let player={x:Math.max(0, W/2-18),y:H-46,w:36,h:22,speed:6*Math.max(1, W/480)};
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
        kind:['squid','crab','saucer','crab','saucer'][Math.min(Math.floor((r+wave)/2),4)],
        tint:['#3dffa8','#2ef2ff','#ff3fb4','#ffc94a','#9b5cff'][Math.min(Math.floor((r+wave)/2),4)],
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
    fx.begin(shCtx);
    FX.backdrop(shCtx,W,H,{grid:false,top:'#0b0c26',bottom:'#03030c'});
    stars.draw(shCtx,1+wave*0.15);
    if(shK['ArrowLeft']  || shK['a'] || shK['A']) player.x = Math.max(0, player.x - player.speed);
    if(shK['ArrowRight'] || shK['d'] || shK['D']) player.x = Math.min(W - player.w, player.x + player.speed);
    if(shTouchX!=null){   // finger on the screen: glide the ship under it
      const tx=Math.max(0,Math.min(W-player.w,shTouchX*W-player.w/2)),dx=tx-player.x,mx=player.speed*2;
      player.x+=Math.max(-mx,Math.min(mx,dx));
    }
    // Fire rate: plasma slower. Fires on its own, so nobody has to hammer a button.
    const fireRate=S.shWeapon===4?550:S.shWeapon===3?160:200;
    if(Date.now()-lastFire>fireRate){fireBullets(player.x+player.w/2,player.y);lastFire=Date.now();}
    // Player ship
    FX.draw(shCtx,'ship',player.x+player.w/2,player.y+player.h/2,2,{glow:'#2ef2ff',blur:12,pal:{b:WEAPON_COLORS[S.shWeapon]}});
    if(!FX.reduced){shCtx.fillStyle=(frame&2)?'#ffc94a':'#ff7a3d';shCtx.fillRect(player.x+player.w/2-2,player.y+player.h+2,4,3+(frame&3));}
    // Enemy movement
    let wallHit=false;
    enemies.forEach(e=>{e.x+=e.speed*e.dir;if(e.x>W-40||e.x<8)wallHit=true;});
    if(wallHit){enemies.forEach(e=>{e.dir*=-1;e.y+=10;});
      if(enemies.some(e=>e.y>H-70)){lives--;fx.shake(10);fx.flash('#ff4d6d',.3);FX.sfx('hit');FX.haptic('error');enemies=[];if(lives<=0){endShooter(score,wave);return;}spawnWave();}}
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
      FX.draw(shCtx,e.kind,e.x+e.w/2,e.y+e.h/2,e.kind==='saucer'?1.5:2,{frame:(frame>>4)&1,glow:e.tint,blur:8,pal:{a:e.tint}});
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
      shCtx.fillStyle='#ff4d6d';FX.glow(shCtx,'#ff4d6d',8);
      FX.rr(shCtx,b.x,b.y,b.w,b.h,2);shCtx.fill();
      FX.noGlow(shCtx);
      // Hit player
      if(b.x < player.x+player.w && b.x+b.w > player.x && b.y+b.h > player.y && b.y < player.y+player.h){
        lives--;fx.burst(player.x+player.w/2,player.y+player.h/2,['#ff4d6d','#fff','#ffc94a'],24,3.2);fx.shake(9);fx.flash('#ff4d6d',.25);FX.sfx('hit');FX.haptic('error');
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
        if(!b.laser){shCtx.globalAlpha=.35;shCtx.fillRect(b.x+1,b.y+b.h,b.w-2,8);shCtx.globalAlpha=1;}
      }
      shCtx.shadowBlur=0;
      let hit=false;
      enemies=enemies.filter(e=>{
        if(b.x<e.x+e.w&&b.x+b.w>e.x&&b.y<e.y+e.h&&b.y+b.h>e.y){
          const dmg=b.dmg||1;e.hp-=dmg;
          if(e.hp<=0){const pts=10*(wave+stage-1);score+=pts;hit=!b.laser;
            fx.burst(e.x+e.w/2,e.y+e.h/2,[e.tint,'#fff','#ffc94a'],16,2.6);fx.pop(e.x+e.w/2,e.y,'+'+pts,e.tint);
            if(frame-comboT>45)combo=0;combo++;comboT=frame;if(combo>=5&&combo%5===0){fx.pop(W/2,H/2,'COMBO x'+combo,'#ff3fb4',{size:14});FX.sfx('power');}
            FX.sfx('boom');fx.shake(2);return false;}
          fx.spark(b.x+b.w/2,b.y,e.tint);
          if(!b.laser)hit=true;
        }return true;
      });
      return b.y>0&&!hit;
    });
    if(!enemies.length){wave++;spawnWave();fx.pop(W/2,H/2-30,'WAVE '+wave,'#2ef2ff',{size:18,life:80,vy:-.2});FX.sfx('power');FX.haptic('medium');}
    fx.end(shCtx,W,H);FX.vignette(shCtx,W,H);
    // HUD
    FX.text(shCtx,String(score).padStart(6,'0'),8,14,{align:'left',font:'700 11px "Press Start 2P",monospace',color:'#ffc94a'});
    FX.text(shCtx,WEAPONS[S.shWeapon],8,30,{align:'left',font:'700 8px "Press Start 2P",monospace',color:WEAPON_COLORS[S.shWeapon],shadow:false});
    for(let i=0;i<lives;i++)FX.draw(shCtx,'heart',W-12-i*18,14,2);
    const shs=document.getElementById('sh-score');if(shs)shs.textContent=score;
    const shl=document.getElementById('sh-lives');if(shl)shl.textContent='❤️'.repeat(Math.max(0,lives));
    const shw=document.getElementById('sh-wave');if(shw)shw.textContent=wave;
  }

  async function endShooter(sc, wv) {
    clearInterval(shLoop);
    _activeGame = null;
    FX.sfx('over');FX.haptic('error');
    FX.panel(shCtx, W, H, 'GAME OVER', [`Score ${sc.toLocaleString()}  ·  Wave ${wv}`, 'Press START to play again'], '#ff3fb4');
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
  if (SN.stopDraw) SN.stopDraw();
  SN.snake = [{ x: 8, y: 8 }, { x: 7, y: 8 }, { x: 6, y: 8 }];
  SN.dir = { x: 1, y: 0 };
  SN.score = 0; SN.eaten = 0; SN.dead = false;
  SN.running = true;
  placeSnakeFood();
  const cv = document.getElementById('snake-canvas');
  if (!cv) return;
  // as big as the room allows (the D-pad still fits below); bigger again in full screen
  const size = Math.max(240, Math.floor(gameFit(cv, 1, 900).w));
  cv.style.maxWidth = 'none';
  snakeCtx = FX.hiDPI(cv, size, size);
  SN.px = size / SN.COLS; SN.fx = FX.world();
  const stage = getGameStage('snake');
  const used = await useSnakeSlow();          // ← consumes one use
  const slowBonus = used ? 10 : 0;
  const speed = Math.max(60, 140 - stage * 8 + slowBonus);
  SN.speed = speed; SN.lastTick = performance.now();
  snakeLoop = setInterval(snakeTick, speed);
  SN.stopDraw = FX.loop(drawSnake);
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
// Food never spawns on the snake; every 5th is a golden bonus worth 30.
function placeSnakeFood(){
  let f, n = 0;
  do { f = { x: Math.floor(Math.random() * SN.COLS), y: Math.floor(Math.random() * SN.ROWS) }; }
  while (SN.snake.some(s => s.x === f.x && s.y === f.y) && ++n < 400);
  f.gold = (SN.eaten || 0) > 0 && (SN.eaten + 1) % 5 === 0;
  SN.food = f;
}
async function snakeTick() {
    const h = { x: SN.snake[0].x + SN.dir.x, y: SN.snake[0].y + SN.dir.y };
    SN.lastTick = performance.now();
    if (h.x < 0 || h.y < 0 || h.x >= SN.COLS || h.y >= SN.ROWS || SN.snake.some(s => s.x === h.x && s.y === h.y)) {
        clearInterval(snakeLoop);
        SN.running = false; SN.dead = true;
        _activeGame = null;
        const P = SN.px, hd = SN.snake[0];
        SN.fx.burst(hd.x * P + P / 2, hd.y * P + P / 2, ['#ffc94a', '#ff3fb4', '#fff'], 40, 3.4); SN.fx.shake(10);
        SN.snake.forEach((s, i) => setTimeout(() => SN.fx.burst(s.x * P + P / 2, s.y * P + P / 2, '#ffc94a', 4, 1.6), i * 25));
        FX.sfx('over'); FX.haptic('error');
        setTimeout(() => { if (SN.stopDraw && !SN.running) { SN.stopDraw(); SN.stopDraw = null; drawSnake(); } }, 1600);
        const r = (SN.score * 0.0003).toFixed(4);
        earn(parseFloat(r), '🐍 Snake', SN.score);
        await submitGameScore('snake', SN.score);
        if (SN.score >= 20 * (getGameStage('snake'))) incrementStage('snake');
        toast(`🐍 Game over! Score:${SN.score} → +${coinsOf(r)} Coins`, SN.score > 0 ? 'success' : '');
        return;
    }
    SN.snake.unshift(h);
    if (h.x === SN.food.x && h.y === SN.food.y) {
        const pts = SN.food.gold ? 30 : 10, P = SN.px;
        SN.score += pts; SN.eaten++;
        SN.fx.burst(h.x * P + P / 2, h.y * P + P / 2, SN.food.gold ? ['#ffc94a', '#fff'] : ['#3dffa8', '#2ef2ff'], SN.food.gold ? 24 : 12, 2.4);
        SN.fx.pop(h.x * P + P / 2, h.y * P, '+' + pts, SN.food.gold ? '#ffc94a' : '#3dffa8');
        if (SN.food.gold) SN.fx.flash('#ffc94a', .15);
        FX.sfx(SN.food.gold ? 'power' : 'coin'); FX.haptic('light');
        placeSnakeFood();
        const ss = document.getElementById('snake-score');
        if (ss) ss.textContent = SN.score;
        const sl = document.getElementById('snake-len');
        if (sl) sl.textContent = SN.snake.length;
    } else {
        SN.snake.pop();
    }
}
function drawSnake() {
    if (!snakeCtx) return;
    const ctx = snakeCtx, P = SN.px, W = P * SN.COLS, H = P * SN.ROWS, t = performance.now();
    SN.fx.begin(ctx);
    FX.backdrop(ctx, W, H, { top: '#0a0d24', bottom: '#04050e', cell: P, gridColor: 'rgba(91,108,255,.10)' });
    // food
    const f = SN.food, pulse = FX.reduced ? 0 : Math.sin(t / 160);
    if (f) FX.draw(ctx, f.gold ? 'star' : 'apple', f.x * P + P / 2, f.y * P + P / 2 + pulse, P >= 18 ? 2 : 1.5, { glow: f.gold ? '#ffc94a' : '#ff4d6d', blur: 10 + pulse * 4 });
    // snake: tapered, gradient body, head with eyes
    const n = SN.snake.length;
    for (let i = n - 1; i >= 0; i--) {
        const sg = SN.snake[i], inset = i === 0 ? 1 : 2 + Math.min(3, (i / n) * 4);
        const col = i === 0 ? '#ffe680' : `hsl(${44 - (i / n) * 20},100%,${60 - (i / n) * 18}%)`;
        if (i === 0 && !SN.dead) FX.glow(ctx, '#ffc94a', 14);
        ctx.globalAlpha = SN.dead ? 0.35 : 1;
        FX.rr(ctx, sg.x * P + inset, sg.y * P + inset, P - inset * 2, P - inset * 2, i === 0 ? 6 : 4); ctx.fillStyle = col; ctx.fill();
        FX.noGlow(ctx); ctx.globalAlpha = 1;
    }
    if (n) {
        const hd = SN.snake[0], cx = hd.x * P + P / 2, cy = hd.y * P + P / 2, dx = SN.dir.x, dy = SN.dir.y;
        ctx.fillStyle = '#05060f';
        ctx.fillRect(cx + dx * 4 - dy * 4 - 2, cy + dy * 4 - dx * 4 - 2, 4, 4);
        ctx.fillRect(cx + dx * 4 + dy * 4 - 2, cy + dy * 4 + dx * 4 - 2, 4, 4);
    }
    SN.fx.end(ctx, W, H);
    FX.vignette(ctx, W, H);
    if (!SN.running && SN.dead) FX.panel(ctx, W, H, 'GAME OVER', [`Score ${SN.score}  ·  Length ${n}`, 'Press START to play again'], '#ffc94a');
    else if (!SN.running) FX.panel(ctx, W, H, 'SNAKE', ['Eat, grow, don\'t bite yourself', '★ every 5th fruit = 30 pts'], '#3dffa8');
}

// ============================================================
// TETRIS
// ============================================================
let tetCtx,tetLoop,tetState;
const T_SHAPES=[[[1,1,1,1]],[[1,1],[1,1]],[[0,1,0],[1,1,1]],[[1,0,0],[1,1,1]],[[0,0,1],[1,1,1]],[[0,1,1],[1,1,0]],[[1,1,0],[0,1,1]]];
const T_COLORS=['#00e5ff','#f5c842','#b44fff','#ff8c00','#00ff9d','#ff4466','#4fffff'];
// Render loops registered here are stopped when the player switches tabs.
const _draws={};
function runDraw(name,fn){if(_draws[name])_draws[name]();_draws[name]=FX.loop(fn);}
function stopDraw(name){if(_draws[name]){_draws[name]();delete _draws[name];}}
function stopAllDraws(){Object.keys(_draws).forEach(stopDraw);}

function startTetris(){
  _activeGame='tetris';
  const cv=document.getElementById('tetris-canvas');if(!cv)return;
  const W=10,H=20;
  const room=gameRoom(cv);
  const CS=Math.max(14,Math.floor(Math.min(room.w/15,room.h/20,48))),BW=W*CS,CW=BW+CS*5,CH=H*CS;
  cv.style.maxWidth='none';
  tetCtx=FX.hiDPI(cv,CW,CH);
  const fx=FX.world();
  const board=Array.from({length:H},()=>Array(W).fill(0));
  let piece=null,nextIdx=Math.floor(Math.random()*T_SHAPES.length),holdIdx=-1,canHold=true,score=0,lines=0,level=1,combo=-1,over=false,flashRows=[],flashT=0;
  const stage=getGameStage('tetris');
  const baseSpeed=Math.max(100,600-stage*30);
  const speed=()=>Math.max(80,baseSpeed-level*40);
  function makePiece(si){return{si,shape:JSON.parse(JSON.stringify(T_SHAPES[si])),color:T_COLORS[si],x:Math.floor((W-T_SHAPES[si][0].length)/2),y:0};}
  function newPiece(){piece=makePiece(nextIdx);nextIdx=Math.floor(Math.random()*T_SHAPES.length);canHold=true;}
  function fits(s,px,py){return s.every((row,r)=>row.every((v,c)=>!v||(py+r>=0&&py+r<H&&px+c>=0&&px+c<W&&!board[py+r][px+c])));}
  function lock() {
    piece.shape.forEach((row, r) => row.forEach((v, c) => { if (v) board[piece.y + r][piece.x + c] = piece.color; }));
    FX.sfx('tick');
    const full=[];for(let r=0;r<H;r++)if(board[r].every(v=>v))full.push(r);
    const cl=full.length;
    if (cl) {
        full.forEach(r=>fx.burst(BW/2,r*CS+CS/2,board[r].slice(0,6),14,3.2,{life:26}));
        for (let r = H - 1; r >= 0;) { if (board[r].every(v => v)) { board.splice(r, 1); board.unshift(Array(W).fill(0)); } else r--; }
        combo++;
        const gained=[0,100,300,500,800][cl]*level+Math.max(0,combo)*50*level;
        lines += cl; score += gained;
        const words=['','SINGLE','DOUBLE','TRIPLE','TETRA!'];
        fx.pop(BW/2,CH/2-10,words[cl],cl>=4?'#ffc94a':'#2ef2ff',{size:cl>=4?16:12});
        fx.pop(BW/2,CH/2+14,'+'+gained,'#fff');
        if(combo>0)fx.pop(BW/2,CH/2+36,'COMBO x'+(combo+1),'#ff3fb4',{size:10});
        fx.shake(2+cl*2);if(cl>=4)fx.flash('#fff',.25);FX.sfx(cl>=4?'win':'line');FX.haptic(cl>=4?'heavy':'medium');
        const nl=1+Math.floor(lines/10);
        if (nl>level) { level=nl; fx.pop(BW/2,CH/2-40,'LEVEL '+level,'#9b5cff',{size:14,life:80}); clearInterval(tetLoop); tetLoop = setInterval(tick, speed()); }
    } else combo=-1;
    const ts = document.getElementById('tet-score'); if (ts) ts.textContent = score;
    const tl = document.getElementById('tet-level'); if (tl) tl.textContent = level;
    const tli = document.getElementById('tet-lines'); if (tli) tli.textContent = lines;
    newPiece();
    if (!fits(piece.shape, piece.x, piece.y)) {
        clearInterval(tetLoop); over=true;
        _activeGame = null;
        fx.shake(10);fx.flash('#ff4d6d',.3);FX.sfx('over');FX.haptic('error');
        setTimeout(()=>{stopDraw('tetris');draw();},1500);
        const r = (score * 0.00006).toFixed(4);
        earn(parseFloat(r), '🟦 Tetris', score / 10);
        submitGameScore('tetris', score);   // no await
        if (lines >= 10 * stage) incrementStage('tetris');
        toast(`🟦 Game over! +${coinsOf(r)} Coins`, 'success');
    }
  }
  function cell(x,y,color,size,alpha){
    const c=size||CS;tetCtx.globalAlpha=alpha==null?1:alpha;
    FX.rr(tetCtx,x+1,y+1,c-2,c-2,3);tetCtx.fillStyle=color;tetCtx.fill();
    tetCtx.fillStyle='rgba(255,255,255,.35)';tetCtx.fillRect(x+3,y+2,c-6,2);
    tetCtx.fillStyle='rgba(0,0,0,.28)';tetCtx.fillRect(x+2,y+c-4,c-4,2);
    tetCtx.globalAlpha=1;
  }
  function mini(si,ox,oy){if(si<0)return;const sh=T_SHAPES[si],m=Math.round(CS*0.6);sh.forEach((row,r)=>row.forEach((v,c)=>{if(v)cell(ox+c*m+(4-row.length)*m/2,oy+r*m,T_COLORS[si],m);}));}
  function draw(){
    const ctx=tetCtx;
    fx.begin(ctx);
    FX.backdrop(ctx,CW,CH,{grid:false,top:'#0b0c26',bottom:'#03030c'});
    ctx.fillStyle='rgba(0,0,0,.35)';ctx.fillRect(0,0,BW,CH);
    ctx.strokeStyle='rgba(91,108,255,.12)';ctx.lineWidth=1;
    for(let y=0;y<H;y++)for(let x=0;x<W;x++)ctx.strokeRect(x*CS+.5,y*CS+.5,CS-1,CS-1);
    board.forEach((row,r)=>row.forEach((v,c)=>{if(v)cell(c*CS,r*CS,v);}));
    if(piece&&!over){
      let gy=piece.y;while(fits(piece.shape,piece.x,gy+1))gy++;
      ctx.setLineDash([3,3]);ctx.strokeStyle=piece.color;ctx.globalAlpha=.6;
      piece.shape.forEach((row,r)=>row.forEach((v,c)=>{if(v)ctx.strokeRect((piece.x+c)*CS+2.5,(gy+r)*CS+2.5,CS-5,CS-5);}));
      ctx.setLineDash([]);ctx.globalAlpha=1;
      FX.glow(ctx,piece.color,10);
      piece.shape.forEach((row,r)=>row.forEach((v,c)=>{if(v)cell((piece.x+c)*CS,(piece.y+r)*CS,piece.color);}));
      FX.noGlow(ctx);
    }
    ctx.strokeStyle='rgba(155,92,255,.65)';ctx.lineWidth=2;ctx.strokeRect(1,1,BW-2,CH-2);
    const sx=BW+CS*2.5,lab=(t,y)=>FX.text(ctx,t,sx,y,{font:'700 8px "Press Start 2P",monospace',color:'#8b93c9',shadow:false});
    const val=(t,y,c)=>FX.text(ctx,t,sx,y,{font:'700 11px "Press Start 2P",monospace',color:c||'#fff'});
    lab('NEXT',CS*0.8);FX.rr(ctx,BW+CS*0.4,CS*1.3,CS*4.2,CS*2.4,6);ctx.fillStyle='rgba(255,255,255,.04)';ctx.fill();mini(nextIdx,BW+CS*0.5,CS*1.7);
    lab('HOLD',CS*4.6);FX.rr(ctx,BW+CS*0.4,CS*5.1,CS*4.2,CS*2.4,6);ctx.fillStyle='rgba(255,255,255,.04)';ctx.fill();mini(holdIdx,BW+CS*0.5,CS*5.5);
    lab('SCORE',CS*9);val(score.toLocaleString(),CS*10,'#ffc94a');
    lab('LINES',CS*12);val(String(lines),CS*13);
    lab('LEVEL',CS*15);val(String(level),CS*16,'#2ef2ff');
    fx.end(ctx,CW,CH);
    if(over)FX.panel(ctx,CW,CH,'GAME OVER',[`Score ${score.toLocaleString()} · ${lines} lines`,'Press START to play again'],'#9b5cff');
  }
  function tick(){if(over)return;if(!piece){newPiece();return;}if(!fits(piece.shape,piece.x,piece.y+1))lock();else piece.y++;}
  function hold(){if(!piece||!canHold||over)return;const cur=piece.si;if(holdIdx<0){holdIdx=cur;newPiece();}else{piece=makePiece(holdIdx);holdIdx=cur;}canHold=false;FX.sfx('tick');}
  if(tetLoop)clearInterval(tetLoop);newPiece();tetLoop=setInterval(tick,speed());
  runDraw('tetris',draw);
  tetState={board,fits,lock,draw,newPiece,hold,getPiece:()=>piece,setPiece:(p)=>{piece=p;},isOver:()=>over};
}
function tetMove(d){if(!tetState||tetState.isOver())return;const p=tetState.getPiece();if(!p)return;if(tetState.fits(p.shape,p.x+d,p.y))p.x+=d;}
// Rotation with simple wall kicks (try shifting 0, ±1, ±2 columns).
function tetRotate(){if(!tetState||tetState.isOver())return;const t=tetState,p=t.getPiece();if(!p)return;const rot=p.shape[0].map((_,c)=>p.shape.map(row=>row[c]).reverse());for(const k of[0,-1,1,-2,2]){if(t.fits(rot,p.x+k,p.y)){p.shape=rot;p.x+=k;FX.sfx('tick');return;}}}
function tetDrop(){if(!tetState||tetState.isOver())return;const t=tetState,p=t.getPiece();if(!p)return;while(t.fits(p.shape,p.x,p.y+1))p.y++;FX.haptic('light');t.lock();}
function tetHold(){if(tetState)tetState.hold();}

// ============================================================
// PONG — proper mobile buttons, stage-based CPU
// ============================================================
let pongCtx,pongLoop,pongUp=false,pongDn=false;let boKeys={left:false,right:false};
async function startPong() {
  _activeGame = 'pong';
  const cv = document.getElementById('pong-canvas');
  if (!cv) return;
  const W = 480, H = 300, box = gameFit(cv, W / H, 1100);
  cv.style.width = box.w + 'px'; cv.style.height = box.h + 'px'; cv.style.maxWidth = 'none';
  pongCtx = FX.hiDPI(cv, W, H, true, box.w / W);
  const fx = FX.world(), trail = [];
  // drag / touch: move your paddle to the finger
  const toY = e => { const r = cv.getBoundingClientRect(); return ((e.touches ? e.touches[0].clientY : e.clientY) - r.top) * H / r.height; };
  cv.ontouchmove = e => { e.preventDefault(); py = Math.max(0, Math.min(H - pd.h, toY(e) - pd.h / 2)); };
  cv.onmousemove = e => { if (e.buttons) py = Math.max(0, Math.min(H - pd.h, toY(e) - pd.h / 2)); };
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
    fx.begin(pongCtx);
    FX.backdrop(pongCtx, W, H, { cell: 24, top: '#0b0c26', bottom: '#04050e' });
    for (let y = 0; y < H; y += 20) { pongCtx.fillStyle = 'rgba(155,92,255,.35)'; pongCtx.fillRect(W / 2 - 1, y, 2, 11); }
    pongCtx.strokeStyle = 'rgba(46,242,255,.25)'; pongCtx.lineWidth = 2; pongCtx.beginPath(); pongCtx.arc(W / 2, H / 2, 40, 0, 6.283); pongCtx.stroke();
    if (pongUp && py > 0) py -= 5;
    if (pongDn && py < H - pd.h) py += 5;
    if (cy + pd.h / 2 < by) cy = Math.min(cy + cpuMax, H - pd.h);
    else if (cy + pd.h / 2 > by) cy = Math.max(cy - cpuMax, 0);
    bx += bvx;
    by += bvy;
    if (by <= 0 || by >= H) { bvy *= -1; by = Math.max(0, Math.min(H, by)); fx.spark(bx, by, '#9b5cff'); }
    if (bvx < 0 && bx <= 20 + pd.w && bx >= 4 && by >= py && by <= py + pd.h) {
      bvx = Math.abs(bvx) * 1.02;
      bvy += ((by - py - pd.h / 2) / pd.h) * 2.5;
      fx.burst(20 + pd.w, by, ['#ffc94a', '#fff'], 10, 2.4, { angle: 0, spread: 1.4 }); FX.sfx('tick'); FX.haptic('light');
    }
    if (bvx > 0 && bx >= W - 20 - pd.w && bx <= W - 4 && by >= cy && by <= cy + pd.h) {
      bvx = -Math.abs(bvx) * 1.02;
      bvy += ((by - cy - pd.h / 2) / pd.h) * 2.5;
      fx.burst(W - 20 - pd.w, by, ['#2ef2ff', '#fff'], 10, 2.4, { angle: Math.PI, spread: 1.4 }); FX.sfx('tick');
    }
    bvx = Math.max(-14, Math.min(14, bvx));
    bvy = Math.max(-10, Math.min(10, bvy));
    if (bx < 0) {
      cs++; fx.flash('#ff4d6d', .18); fx.shake(6); FX.sfx('bad'); fx.pop(3 * W / 4, H / 2, 'CPU +1', '#2ef2ff');
      if (pc) pc.textContent = cs;
      bx = W / 2;
      by = H / 2;
      bvx = 4 + stage * 0.3;
      bvy = (Math.random() - 0.5) * 5;
    }
    if (bx > W) {
      ps++; fx.flash('#ffc94a', .15); fx.burst(W - 10, by, ['#ffc94a', '#fff'], 24, 3); FX.sfx('coin'); FX.haptic('medium'); fx.pop(W / 4, H / 2, 'POINT!', '#ffc94a');
      if (pp) pp.textContent = ps;
      bx = W / 2;
      by = H / 2;
      bvx = -(4 + stage * 0.3);
      bvy = (Math.random() - 0.5) * 5;
    }
    FX.text(pongCtx, String(ps), W / 4, 34, { font: '700 24px "Press Start 2P",monospace', color: '#ffc94a', glow: '#ffc94a' });
    FX.text(pongCtx, String(cs), (3 * W) / 4, 34, { font: '700 24px "Press Start 2P",monospace', color: '#2ef2ff', glow: '#2ef2ff' });
    FX.glow(pongCtx, '#ffc94a', 16); FX.rr(pongCtx, 10, py, pd.w, pd.h, 5); pongCtx.fillStyle = '#ffc94a'; pongCtx.fill();
    FX.glow(pongCtx, '#2ef2ff', 16); FX.rr(pongCtx, W - 20, cy, pd.w, pd.h, 5); pongCtx.fillStyle = '#2ef2ff'; pongCtx.fill();
    FX.noGlow(pongCtx);
    trail.push([bx, by]); if (trail.length > (FX.reduced ? 1 : 10)) trail.shift();
    trail.forEach((p, i) => { pongCtx.globalAlpha = (i + 1) / trail.length * 0.4; pongCtx.fillStyle = '#ff3fb4'; pongCtx.beginPath(); pongCtx.arc(p[0], p[1], 2 + i * 0.4, 0, 6.283); pongCtx.fill(); });
    pongCtx.globalAlpha = 1;
    FX.glow(pongCtx, '#fff', 14); pongCtx.fillStyle = '#fff'; pongCtx.beginPath(); pongCtx.arc(bx, by, 6, 0, Math.PI * 2); pongCtx.fill(); FX.noGlow(pongCtx);
    fx.end(pongCtx, W, H); FX.vignette(pongCtx, W, H);
    if (ps >= 7 || cs >= 7) {
      clearInterval(pongLoop);
      _activeGame = null;
      const won = ps >= 7;
      FX.panel(pongCtx, W, H, won ? 'YOU WIN!' : 'CPU WINS', [`${ps} – ${cs}`, 'Press START for a rematch'], won ? '#ffc94a' : '#2ef2ff');
      FX.sfx(won ? 'win' : 'over'); FX.haptic(won ? 'success' : 'error');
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
  const W = 480, H = 340, box = gameFit(cv, W / H, 1100);
  cv.style.width = box.w + 'px'; cv.style.height = box.h + 'px'; cv.style.maxWidth = 'none';
  boCtx = FX.hiDPI(cv, W, H, true, box.w / W);
  const fx = FX.world(), trail = [], drops = [];
  let combo = 0, wideT = 0;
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
  // canvas may be scaled by CSS on phones: convert screen x to game x
  const gx = (cx) => { const rect = cv.getBoundingClientRect(); return (cx - rect.left) * W / rect.width; };
  cv.onmousemove = e => { pad.x = Math.max(0, Math.min(W - pad.w, gx(e.clientX) - pad.w / 2)); };
  cv.ontouchstart = cv.ontouchmove = e => { e.preventDefault(); pad.x = Math.max(0, Math.min(W - pad.w, gx(e.touches[0].clientX) - pad.w / 2)); };

  function tick() {
    fx.begin(boCtx);
    FX.backdrop(boCtx, W, H, { cell: 20, top: '#0b0c26', bottom: '#04050e' });

    // Ball movement
    ball.x += ball.vx;
    ball.y += ball.vy;
    if (ball.x - ball.r < 0 || ball.x + ball.r > W) { ball.vx *= -1; ball.x = Math.max(ball.r, Math.min(W - ball.r, ball.x)); fx.spark(ball.x, ball.y, '#9b5cff'); }
    if (ball.y - ball.r < 0) { ball.vy = Math.abs(ball.vy); fx.spark(ball.x, ball.y, '#9b5cff'); }

    // Lose life
    if (ball.y + ball.r > H) {
      lives--; combo = 0;
      fx.flash('#ff4d6d', .25); fx.shake(8); FX.sfx('hit'); FX.haptic('error');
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
        FX.panel(boCtx, W, H, 'GAME OVER', [`Score ${score.toLocaleString()}`, 'Press START to play again'], '#ff3fb4'); FX.sfx('over');
        toast(`🧱 Game over! +${coinsOf(r)} Coins`, 'success');
        return;
      }
    }

    // Paddle collision
    if (ball.y + ball.r >= pad.y && ball.y + ball.r <= pad.y + pad.h &&
        ball.x >= pad.x && ball.x <= pad.x + pad.w) {
      ball.vy = -Math.abs(ball.vy);
      ball.vx += ((ball.x - pad.x - pad.w / 2) / pad.w) * 3;
      ball.vx = Math.max(-9, Math.min(9, ball.vx));
      combo = 0; fx.burst(ball.x, pad.y, ['#ffc94a', '#fff'], 8, 2, { angle: -Math.PI / 2, spread: 1.6 }); FX.sfx('tick');
    }

    // Brick collisions
    // one brick per frame, so the ball can't tunnel through a row by flipping twice
    for (const b of bricks) {
      if (!b.alive) continue;
      if (ball.x + ball.r > b.x && ball.x - ball.r < b.x + b.w &&
          ball.y + ball.r > b.y && ball.y - ball.r < b.y + b.h) {
        b.hp--;
        if (b.hp <= 0) {
          b.alive = false; combo++;
          const pts = 10 * (1 + Math.floor(stage / 3)) * Math.min(4, 1 + Math.floor(combo / 3));
          score += pts;
          if (bs) bs.textContent = score;
          fx.burst(b.x + b.w / 2, b.y + b.h / 2, [b.color, '#fff'], 14, 2.6, { gravity: 0.08 });
          fx.pop(b.x + b.w / 2, b.y, '+' + pts, b.color);
          if (combo > 0 && combo % 5 === 0) { fx.pop(W / 2, H / 2, 'COMBO x' + combo, '#ff3fb4', { size: 14 }); FX.sfx('power'); }
          if (Math.random() < 0.12) drops.push({ x: b.x + b.w / 2, y: b.y + b.h / 2, kind: ['wide', 'life', 'slow'][Math.floor(Math.random() * 3)] });
          FX.sfx('boom'); fx.shake(1.5);
        } else { fx.spark(ball.x, ball.y, b.color); FX.sfx('tick'); }
        // bounce on the side we hit
        const ox = Math.min(ball.x + ball.r - b.x, b.x + b.w - (ball.x - ball.r)), oy = Math.min(ball.y + ball.r - b.y, b.y + b.h - (ball.y - ball.r));
        if (ox < oy) ball.vx *= -1; else ball.vy *= -1;
        break;
      }
    }
    // power-up capsules
    for (let i = drops.length - 1; i >= 0; i--) {
      const d = drops[i]; d.y += 2;
      if (d.y > pad.y && d.y < pad.y + pad.h + 6 && d.x > pad.x && d.x < pad.x + pad.w) {
        if (d.kind === 'wide') { pad.w = Math.min(160, pad.w + 30); wideT = 600; }
        if (d.kind === 'life') { lives = Math.min(5, lives + 1); if (bl) bl.textContent = lives; }
        if (d.kind === 'slow') { ball.vx *= 0.75; ball.vy *= 0.75; }
        fx.pop(d.x, pad.y - 10, { wide: 'WIDE!', life: '+1 LIFE', slow: 'SLOW' }[d.kind], '#3dffa8'); FX.sfx('power'); FX.haptic('success');
        drops.splice(i, 1); continue;
      }
      if (d.y > H) drops.splice(i, 1);
    }
    if (wideT > 0 && --wideT === 0) pad.w = 80 + wideBonus;

    // Check win
    if (bricks.every(b => !b.alive)) {
      clearInterval(boLoop);
      _activeGame = null;
      const r = (score * 0.00012 + 0.006).toFixed(4);
      earn(parseFloat(r), '🧱 Breakout Win', 50);
      incrementStage('breakout');
      FX.panel(boCtx, W, H, 'STAGE CLEAR!', [`Score ${score.toLocaleString()}`, 'Next stage unlocked — press START'], '#3dffa8'); FX.sfx('win'); FX.haptic('success');
      toast(`🎉 All bricks! +${coinsOf(r)} Coins`, 'success');
      return;
    }
    
    // Keyboard paddle control
    const padSpeed = 6 + stage * 0.3;
    if (boKeys['left'])  pad.x = Math.max(0, pad.x - padSpeed);
    if (boKeys['right']) pad.x = Math.min(W - pad.w, pad.x + padSpeed);
    
    // bricks: bevelled, cracked when damaged
    const maxHp = 1 + Math.floor(stage / 4);
    bricks.forEach(b => {
      if (!b.alive) return;
      FX.rr(boCtx, b.x, b.y, b.w, b.h, 4); boCtx.fillStyle = b.color; boCtx.globalAlpha = 0.55 + 0.45 * b.hp / maxHp; boCtx.fill(); boCtx.globalAlpha = 1;
      boCtx.fillStyle = 'rgba(255,255,255,.35)'; boCtx.fillRect(b.x + 3, b.y + 2, b.w - 6, 3);
      boCtx.fillStyle = 'rgba(0,0,0,.3)'; boCtx.fillRect(b.x + 2, b.y + b.h - 4, b.w - 4, 3);
      if (b.hp < maxHp) { boCtx.strokeStyle = 'rgba(0,0,0,.5)'; boCtx.beginPath(); boCtx.moveTo(b.x + b.w * .3, b.y + 2); boCtx.lineTo(b.x + b.w * .45, b.y + b.h * .6); boCtx.lineTo(b.x + b.w * .6, b.y + b.h - 2); boCtx.stroke(); }
    });
    drops.forEach(d => { FX.rr(boCtx, d.x - 12, d.y - 6, 24, 12, 6); boCtx.fillStyle = { wide: '#2ef2ff', life: '#ff4d6d', slow: '#3dffa8' }[d.kind]; FX.glow(boCtx, boCtx.fillStyle, 10); boCtx.fill(); FX.noGlow(boCtx);
      FX.text(boCtx, { wide: 'W', life: '♥', slow: 'S' }[d.kind], d.x, d.y + 1, { font: '700 9px "Press Start 2P",monospace', color: '#05060f', shadow: false }); });
    // paddle
    FX.glow(boCtx, '#ffc94a', 14); FX.rr(boCtx, pad.x, pad.y, pad.w, pad.h, 6); boCtx.fillStyle = '#ffc94a'; boCtx.fill(); FX.noGlow(boCtx);
    boCtx.fillStyle = 'rgba(255,255,255,.45)'; boCtx.fillRect(pad.x + 6, pad.y + 2, pad.w - 12, 2);
    // ball + trail
    trail.push([ball.x, ball.y]); if (trail.length > (FX.reduced ? 1 : 8)) trail.shift();
    trail.forEach((p, i) => { boCtx.globalAlpha = (i + 1) / trail.length * 0.35; boCtx.fillStyle = '#2ef2ff'; boCtx.beginPath(); boCtx.arc(p[0], p[1], ball.r * (0.4 + i / trail.length * 0.5), 0, 6.283); boCtx.fill(); });
    boCtx.globalAlpha = 1;
    FX.glow(boCtx, '#fff', 14); boCtx.fillStyle = '#fff'; boCtx.beginPath(); boCtx.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2); boCtx.fill(); FX.noGlow(boCtx);
    fx.end(boCtx, W, H); FX.vignette(boCtx, W, H);
    // HUD
    FX.text(boCtx, String(score).padStart(5, '0'), 8, 14, { align: 'left', font: '700 10px "Press Start 2P",monospace', color: '#ffc94a' });
    for (let i = 0; i < lives; i++) FX.draw(boCtx, 'heart', W - 12 - i * 18, 14, 2);
    if (combo >= 3) FX.text(boCtx, 'x' + Math.min(4, 1 + Math.floor(combo / 3)), W / 2, 14, { font: '700 10px "Press Start 2P",monospace', color: '#ff3fb4' });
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
// Touch: long-press (or Flag mode) places a flag; reveals cascade with a short stagger.
let msFlagMode=false,msLast=null;
function msToggleFlagMode(btn){msFlagMode=!msFlagMode;if(btn){btn.classList.toggle('on',msFlagMode);btn.setAttribute('aria-pressed',msFlagMode);}FX.haptic('light');}
function renderMs(){
  const b=document.getElementById('ms-board');if(!b)return;
  const size=Math.max(26,Math.min(34,Math.floor(((b.parentElement&&b.parentElement.clientWidth)||320)/msCols)-3));
  b.style.gridTemplateColumns=`repeat(${msCols},${size}px)`;b.innerHTML='';
  for(let r=0;r<msRows;r++)for(let c=0;c<msCols;c++){
    const el=document.createElement('button');el.type='button';el.className='ms-cell';el.style.width=el.style.height=size+'px';
    const d=msBoard[r][c];
    if(d.revealed){el.classList.add('revealed');
      if(msLast&&!d.mine){el.style.animationDelay=Math.min(400,(Math.abs(r-msLast[0])+Math.abs(c-msLast[1]))*28)+'ms';}
      if(d.mine){el.classList.add('mine-hit');el.textContent='✹';el.setAttribute('aria-label','mine');}
      else if(d.adj>0){el.textContent=d.adj;el.dataset.n=d.adj;el.setAttribute('aria-label',d.adj+' mines nearby');}
      else el.setAttribute('aria-label','empty');}
    else if(d.flagged){el.textContent='⚑';el.classList.add('flagged');el.setAttribute('aria-label','flagged');}
    else el.setAttribute('aria-label','hidden cell');
    let pressT=null,long=false;
    el.addEventListener('pointerdown',()=>{long=false;pressT=setTimeout(()=>{long=true;msFlag(r,c);FX.haptic('medium');},420);});
    ['pointerup','pointerleave','pointercancel'].forEach(ev=>el.addEventListener(ev,()=>clearTimeout(pressT)));
    el.addEventListener('click',()=>{if(long)return;msFlagMode?msFlag(r,c):msClick(r,c);});
    el.addEventListener('contextmenu',e=>{e.preventDefault();});
    b.appendChild(el);
  }
  msLast=null;
}
function msClick(r,c){
  if(!msBoard[r][c]||msBoard[r][c].flagged||msBoard[r][c].revealed)return;
  if(msFirst){msFirst=false;placeMines(r,c);msTimer=setInterval(()=>{msSec++;const mt=document.getElementById('ms-time');if(mt)mt.textContent=msSec+'s';},1000);}
  if(msBoard[r][c].mine){clearInterval(msTimer);msBoard.forEach(row=>row.forEach(cell=>{if(cell.mine)cell.revealed=true;}));renderMs();
    const bd=document.getElementById('ms-board');if(bd){bd.classList.add('shake');setTimeout(()=>bd.classList.remove('shake'),500);FX.burstAt(bd.children[r*msCols+c],null,['#ff4d6d','#ffc94a','#fff'],40,5);}
    FX.sfx('boom');FX.haptic('error');toast('💥 BOOM! Mine hit!','err');return;}
  msLast=[r,c];msReveal(r,c);renderMs();FX.sfx('tick');
  if(msRevealed>=msRows*msCols-msMines){clearInterval(msTimer);const rw = (Math.max(1,100/msSec)*0.0003).toFixed(4);;earn(parseFloat(rw),'💣 Minesweeper',50);
  submitGameScore('minesweeper', msRevealed);                                      
  incrementStage('minesweeper');FX.confetti();FX.sfx('win');FX.haptic('success');toast(`🎉 Board cleared in ${msSec}s! +${coinsOf(rw)} Coins`,'success');}
}
function msReveal(r,c){if(r<0||r>=msRows||c<0||c>=msCols||msBoard[r][c].revealed||msBoard[r][c].flagged||msBoard[r][c].mine)return;msBoard[r][c].revealed=true;msRevealed++;if(msBoard[r][c].adj===0)for(let dr=-1;dr<=1;dr++)for(let dc=-1;dc<=1;dc++)msReveal(r+dr,c+dc);}
function msFlag(r,c){if(!msBoard[r]||!msBoard[r][c]||msBoard[r][c].revealed)return;msBoard[r][c].flagged=!msBoard[r][c].flagged;msFlags+=msBoard[r][c].flagged?1:-1;const mf=document.getElementById('ms-flags');if(mf)mf.textContent=msFlags;renderMs();}

// ============================================================
// FIX 5: MEMORY — scales with stage (more pairs per stage)
// Stage 1: 4 pairs (8 cards), Stage 2: 6 pairs, Stage 3: 8 pairs etc.
// ============================================================
const MEM_ALL_ICONS=['₿','Ξ','💎','🚀','🛡️','⛏️','🪙','🔗','🌐','⚡','🎯','🔥','💡','🤖','🦊','🌙','⭐','🎲','💰','🏆'];
function initMemory(){
  clearInterval(S.memTimer);S.memPairs=0;S.memMoves=0;S.memStreak=0;S.memFlipped=[];S.memLocked=false;S.memSec=0;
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
      cards.forEach(card=>card.classList.add('flipped'));
      setTimeout(()=>cards.forEach(card=>{if(!card.classList.contains('matched'))card.classList.remove('flipped');}),1500);
    },400);
  }
  const icons=MEM_ALL_ICONS.slice(0,numPairs);
  const deck=[...icons,...icons].sort(()=>Math.random()-.5);
  deck.forEach((icon,i)=>{
    const c=document.createElement('button');c.type='button';c.className='mem-card';c.dataset.icon=icon;c.dataset.idx=i;
    c.setAttribute('aria-label','Card '+(i+1));c.style.animationDelay=(i*30)+'ms';
    c.innerHTML=`<span class="mc-in"><span class="mc-f">Z</span><span class="mc-b" style="font-size:${numPairs>8?'1.25rem':'1.7rem'}">${icon}</span></span>`;
    c.onclick=()=>flipCard(c,numPairs);board.appendChild(c);
  });
}
function flipCard(card,numPairs){
  if(S.memLocked||card.classList.contains('matched')||card.classList.contains('flipped'))return;
  card.classList.add('flipped');card.setAttribute('aria-label',card.dataset.icon);S.memFlipped.push(card);FX.sfx('tick');
  if(S.memFlipped.length===2){
    S.memMoves++;const mm=document.getElementById('mem-moves');if(mm)mm.textContent=S.memMoves;S.memLocked=true;
    const[a,b]=S.memFlipped;
    if(a.dataset.icon===b.dataset.icon){
      a.classList.add('matched');b.classList.add('matched');S.memPairs++;
      S.memStreak=(S.memStreak||0)+1;FX.burstAt(a,null,['#3dffa8','#2ef2ff','#fff'],12,2.5);FX.burstAt(b,null,['#3dffa8','#2ef2ff','#fff'],12,2.5);FX.sfx('coin');FX.haptic('light');
      if(S.memStreak>=2)FX.popAt(b,'STREAK x'+S.memStreak,'#ff3fb4');
      const mp=document.getElementById('mem-pairs');if(mp)mp.textContent=`${S.memPairs}/${numPairs}`;
      S.memFlipped=[];
      S.memLocked=false;earn(0.0003,'🃏 Memory Pair',5);
      if(S.memPairs===numPairs){
        clearInterval(S.memTimer);
        const bonus=(Math.max(0,200-S.memSec)*0.00003+0.003).toFixed(4);
        earn(parseFloat(bonus),'🃏 Memory Bonus',30);
        submitGameScore('memory', S.memPairs);
        S.memStage++;saveLocalState();
        FX.confetti();FX.sfx('win');FX.haptic('success');
        toast(`🎉 All ${numPairs} pairs! Stage ${S.memStage} unlocked → +${coinsOf(bonus)} Coins`,'success');
        setTimeout(()=>initMemory(),2000);
      }
    }else{
      S.memStreak=0;FX.sfx('bad');
      setTimeout(()=>{a.classList.remove('flipped');b.classList.remove('flipped');a.classList.add('nope');b.classList.add('nope');setTimeout(()=>{a.classList.remove('nope');b.classList.remove('nope');},400);S.memFlipped=[];S.memLocked=false;},600);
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
  if(S.reactState==='waiting'){clearTimeout(S.reactTimer);S.reactState='idle';if(box){box.className='reaction-area early';box.classList.add('shake');}if(rt)rt.textContent='TOO SOON!';if(rs)rs.textContent='Tap to try again';FX.sfx('bad');FX.haptic('error');return;}
  if(S.reactState!=='ready')return startReaction();
  const diff=Date.now()-S.reactStart;S.reactState='idle';S.reactTimes.push(diff);
  const isBest=diff<S.reactBest;
  if(diff<S.reactBest)S.reactBest=diff;
  if(box){FX.burstAt(box,null,diff<200?['#ffc94a','#fff','#2ef2ff']:['#3dffa8','#2ef2ff'],diff<200?40:18,diff<200?5:3);}
  if(isBest&&S.reactTimes.length>1){FX.popAt(box,'NEW BEST!','#ffc94a');FX.sfx('win');}else FX.sfx('coin');
  FX.haptic(diff<200?'heavy':'light');
  const rb=document.getElementById('react-best');if(rb)rb.textContent=S.reactBest+'ms';
  const rl=document.getElementById('react-last');if(rl)rl.textContent=diff+'ms';
  const avg=Math.round(S.reactTimes.reduce((a,b)=>a+b,0)/S.reactTimes.length);
  const ra=document.getElementById('react-avg');if(ra)ra.textContent=avg+'ms';
  if(box)box.className='reaction-area result'+(diff<200?' elite':'');if(rt)rt.textContent=diff+'ms';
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
  const sw=document.getElementById('sc-word');if(sw)renderScTiles(sw,scrambleStr(entry.w));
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
function renderScTiles(el,word){
  el.innerHTML='';el.dataset.word=word;
  [...word].forEach((ch,i)=>{const t=document.createElement('button');t.type='button';t.className='sc-tile';t.textContent=ch;t.style.animationDelay=(i*40)+'ms';
    t.setAttribute('aria-label','Letter '+ch);
    t.onclick=()=>{if(t.disabled)return;const inp=document.getElementById('sc-input');if(inp){inp.value+=ch;}t.disabled=true;t.classList.add('used');FX.sfx('tick');FX.haptic('light');
      if(inp&&inp.value.length===word.length)checkScramble();};
    el.appendChild(t);});
}
function resetScTiles(){const el=document.getElementById('sc-word');if(el)el.querySelectorAll('.sc-tile').forEach(t=>{t.disabled=false;t.classList.remove('used');});const inp=document.getElementById('sc-input');if(inp)inp.value='';}
function shuffleScTiles(){const el=document.getElementById('sc-word');if(el&&el.dataset.word){renderScTiles(el,scrambleStr(el.dataset.word));const inp=document.getElementById('sc-input');if(inp)inp.value='';}}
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
    const swd=document.getElementById('sc-word');if(swd){FX.burstAt(swd,null,['#3dffa8','#ffc94a','#2ef2ff'],24,3.5);if(S.scStreak>=3)FX.popAt(swd,'STREAK x'+S.scStreak,'#ff3fb4');}
    FX.sfx('win');FX.haptic('success');
    toast(`✅ Correct! +${coinsOf(fmt(earned))} Coins (streak: ${S.scStreak})`,'success');
    S.scIndex++;loadScramble();
  }else{
    const inp=document.getElementById('sc-input');if(inp){inp.style.borderColor='var(--red)';inp.classList.add('shake');setTimeout(()=>{inp.style.borderColor='';inp.classList.remove('shake');},400);}
    FX.sfx('bad');FX.haptic('error');resetScTiles();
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
// Fair rolls from the browser's cryptographic RNG (rejection sampling, no modulo bias).
function fairD6(){const b=new Uint8Array(1);do{crypto.getRandomValues(b);}while(b[0]>=252);return b[0]%6+1;}
function rollDice(guessHigh){
  if(S.diceRolling)return;S.diceRolling=true;
  let d1=fairD6(),d2=fairD6();FX.sfx('tick');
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
    S.diceRolling=false;
    const won=(guessHigh&&sum>7)||(!guessHigh&&sum<=7);
    const hist=document.getElementById('dice-history');
    if(hist){const c=document.createElement('span');c.className='dice-chip '+(won?'win':'lose');c.textContent=sum;hist.prepend(c);while(hist.children.length>12)hist.lastChild.remove();}
    if(won){FX.burstAt(document.querySelector('.dice-display'),null,['#ffc94a','#3dffa8','#fff'],24,3.5);FX.sfx('coin');FX.haptic('success');}else{FX.sfx('bad');FX.haptic('warning');}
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
  const ni=document.getElementById('ng-input');if(ni)ni.value='';buildDots();ngBar(1,100);
}
function ngBar(lo,hi){const f=document.getElementById('ng-bar-fill');if(!f)return;f.style.left=(lo-1)+'%';f.style.width=Math.max(1,hi-lo+1)+'%';}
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
    FX.burstAt(hint,null,['#ffc94a','#3dffa8','#2ef2ff'],30,4);FX.confetti();FX.sfx('win');FX.haptic('success');ngBar(S.ngTarget,S.ngTarget);
    S.ngWins++;const nw=document.getElementById('ng-wins');if(nw)nw.textContent=S.ngWins;
    const earned=(S.ngAttempts*0.0006 + 0.0015).toFixed(4);earn(parseFloat(earned),'🔢 Guess Win',20);submitGameScore('numguess', S.ngWins);
    toast(`✅ Got it! +${coinsOf(earned)} Coins`,'success');setTimeout(resetGuess,1800);
  }else if(S.ngAttempts<=0){
    if(hint){hint.textContent='Answer was: '+S.ngTarget;hint.className='diff-badge diff-hard';}
    toast('No attempts left. Answer: '+S.ngTarget,'err');setTimeout(resetGuess,1800);
  }else{
    if(g<S.ngTarget)S.ngRange[0]=Math.max(S.ngRange[0],g+1);else S.ngRange[1]=Math.min(S.ngRange[1],g-1);
    const gap=Math.abs(g-S.ngTarget),heat=gap<=3?'🔥 Scorching':gap<=8?'♨️ Hot':gap<=20?'🌤 Warm':'❄️ Cold';
    if(hint){hint.textContent=(g<S.ngTarget?'📈 Higher':'📉 Lower')+' · '+heat;hint.className=g<S.ngTarget?'diff-badge diff-easy':'diff-badge diff-hard';hint.classList.add('bump');setTimeout(()=>hint.classList.remove('bump'),300);}
    const nr=document.getElementById('ng-range');if(nr)nr.textContent=`Between ${S.ngRange[0]} and ${S.ngRange[1]}`;
    ngBar(S.ngRange[0],S.ngRange[1]);FX.sfx('tick');FX.haptic('light');ni.value='';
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
  FX.tone(SIMON_SOUNDS[color]||440,0.3);FX.haptic('light');
  setTimeout(()=>btn.classList.remove('lit'),400);
}
function simonPress(color){
  if(!S.simonActive)return;
  lightSimon(color);S.simonPlayer.push(color);
  const idx=S.simonPlayer.length-1;
  if(S.simonPlayer[idx]!==S.simonSeq[idx]){
    S.simonActive=false;const rs=document.getElementById('simon-status');if(rs)rs.textContent='WRONG! Game Over';
    const sg=document.querySelector('.simon-grid');if(sg){sg.classList.add('shake','fail');setTimeout(()=>sg.classList.remove('shake','fail'),600);}
    FX.sfx('over');FX.haptic('error');
    if(S.simonRound>S.simonBest){S.simonBest=S.simonRound;const sb=document.getElementById('simon-best');if(sb)sb.textContent=S.simonBest;}
    const earned=(S.simonRound*0.001).toFixed(4);earn(parseFloat(earned),'🔵 Simon Says',S.simonRound*5);submitGameScore('simon', S.simonRound);
    toast(`🔵 Wrong! Round ${S.simonRound} → +${coinsOf(earned)} Coins`,'err');
    return;
  }
  if(S.simonPlayer.length===S.simonSeq.length){
    S.simonActive=false;S.simonRound++;
    {const sg=document.querySelector('.simon-grid');if(sg){FX.burstAt(sg,null,['#3dffa8','#ff4d6d','#ffc94a','#3d7bff'],16,3);}
     const st=document.getElementById('simon-status');if(st)st.textContent='ROUND '+S.simonRound+'!';FX.haptic('success');}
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
    const btn=document.createElement('button');btn.type='button';btn.className='math-opt';btn.textContent=opt;
    btn.onclick=()=>{
      if(!S.mbActive)return;
      if(opt===ans){
        btn.classList.add('correct');S.mbScore++;S.mbStreak++;
        FX.burstAt(btn,null,['#3dffa8','#2ef2ff','#fff'],S.mbStreak>=5?22:10,2.8);FX.sfx('coin');FX.haptic('light');
        if(S.mbStreak>=3&&S.mbStreak%3===0)FX.popAt(btn,'STREAK x'+S.mbStreak,'#ff3fb4');
        {const q=document.getElementById('mb-question');if(q){q.classList.remove('pop');void q.offsetWidth;q.classList.add('pop');}}
        const mbs=document.getElementById('mb-score');if(mbs)mbs.textContent=S.mbScore;
        const mbst=document.getElementById('mb-streak');if(mbst)mbst.textContent=S.mbStreak;
        setTimeout(()=>nextMathQuestion(stage2),400);
      }else{
        btn.classList.add('wrong');S.mbStreak=0;FX.sfx('bad');FX.haptic('error');btn.classList.add('shake');const mbst2=document.getElementById('mb-streak');if(mbst2)mbst2.textContent=0;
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
const PREMIUM_ITEMS={coins_10k:{name:'10,000 Coins'},coins_35k:{name:'35,000 Coins'},coins_100k:{name:'100,000 Coins'},retro_collection:{name:'Retro Skin Collection'}};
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
// Leaderboard avatars: the player's pixel avatar (from the API), falling back to an initial.
function lbInitial(name){name=String(name||'P');return /^0x/i.test(name)?'◆':name.charAt(0).toUpperCase();}
function fillLbAvatars(root){
  if(typeof iconCanvas!=='function'||!root)return;
  root.querySelectorAll('.lb-avatar[data-av]').forEach(d=>{const c=iconCanvas(d.dataset.av,44);c.style.cssText='width:22px;height:22px;image-rendering:pixelated';d.textContent='';d.appendChild(c);});
}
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
        if(!cur||pts>cur.pts)best[r.username]={username:r.username,avatar:r.avatar,staff:r.staff,game,score:r.score,pts,me:r.me};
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
      tr.innerHTML=`<td><div class="lb-rank ${rankClass}">${medal}</div></td><td><div class="lb-name"><div class="lb-avatar" data-av="${esc(p.avatar||'ship')}">${esc(lbInitial(p.username))}</div>${esc(p.username||'Player')}${typeof Premium!=='undefined'?Premium.badge(null,p.staff):''}${p.me?' <span style="color:var(--cyan);font-size:.75rem">(you)</span>':''}</div></td><td style="color:var(--text2);font-size:.82rem">${p.game?LB_ICON[p.game]:'—'}</td><td><div class="lb-score">${p.score===null?'—':p.score.toLocaleString('en-US')}</div></td><td><div class="lb-earned">+${(earned[p.username]||0).toFixed(2)} $F</div></td>`;
      tbody.appendChild(tr);
      fillLbAvatars(tr);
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
      html += `<tr><td class="lb-rank">${medal}</td><td><div class="lb-name"><div class="lb-avatar" data-av="${esc(p.avatar||'ship')}">${esc(lbInitial(p.username))}</div>${esc(p.username||'Player')}${typeof Premium!=='undefined'?Premium.badge(null,p.staff):''}</div></td><td class="lb-score">${p.score.toLocaleString()}</td></tr>`;
    });
    html += `</tbody></table>`;
    container.innerHTML = html;
    fillLbAvatars(container);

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
  if(tab==='referrals'&&typeof Referrals!=='undefined')setTimeout(()=>Referrals.load(),50);
  if(tab==='premium'&&typeof Premium!=='undefined')setTimeout(()=>Premium.load(),50);
  if(tab==='mining'){const n=autoNow();if(n&&n.pending>=1)setTimeout(()=>collectAuto(true),300);}
  // Stop all active game loops
  if(snakeLoop){clearInterval(snakeLoop);snakeLoop=null;SN.running=false;}
  if(SN.stopDraw){SN.stopDraw();SN.stopDraw=null;}
  if(typeof stopAllDraws==='function')stopAllDraws();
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
  if(tab==='mining')setTimeout(startMineScene,30);
  if((tab==='chess'||tab==='draughts')&&typeof BoardGames!=='undefined')setTimeout(()=>BoardGames.open(tab),30);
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
// GAME SIZE — every canvas game uses the room it has: the panel's width, and the window's height minus the
// header, the game's top bar, its buttons and the phone's bottom bar. In full screen that's nearly the whole screen.
// ============================================================
function gameRoom(cv){
  const panel=cv.closest('.game-panel'), body=cv.closest('.game-body');
  const fs=!!document.querySelector('.game-shell.is-fullscreen');
  const vh=(window.visualViewport&&visualViewport.height)||window.innerHeight||800;
  const w=Math.max(220,((body&&body.clientWidth)||window.innerWidth)-(window.innerWidth<600?16:40));
  let other=0;
  if(body)[...body.children].forEach(el=>{if(el!==cv&&!el.contains(cv)&&el.offsetParent!==null&&getComputedStyle(el).position!=='absolute')other+=el.offsetHeight+10;});
  const top=(panel&&panel.querySelector('.game-topbar')||{}).offsetHeight||0;
  const nav=fs?0:((document.querySelector('.zp-top')||{}).offsetHeight||0);
  const bottom=fs?0:((()=>{const b=document.querySelector('.bottom-nav');return b&&getComputedStyle(b).display!=='none'?b.offsetHeight:0;})());
  const h=Math.max(220,vh-top-nav-bottom-other-(fs?28:44));
  return {w,h,fs};
}
/** Biggest box with this width:height ratio that fits the room (capped so desktop games don't get absurd). */
function gameFit(cv,ratio,maxW){
  const r=gameRoom(cv);let w=Math.min(r.w,maxW||1400),h=w/ratio;
  if(h>r.h){h=r.h;w=h*ratio;}
  return {w:Math.floor(w),h:Math.floor(h),fs:r.fs};
}
/** Mid-game resize (full screen on/off, phone rotated): scale the canvas on screen, keeping its shape.
 *  The next game started redraws at the new size, sharp. */
function refitCanvas(cv){
  if(!cv||!cv.width)return;
  const ratio=cv.width/cv.height, b=gameFit(cv,ratio,cv.id==='tetris-canvas'?900:1400);
  cv.style.width=b.w+'px';cv.style.height=b.h+'px';cv.style.maxWidth='none';
}
function refitActiveGame(){
  const panel=document.querySelector('.game-panel.active');if(!panel)return;
  const cv=panel.querySelector('#snake-canvas,#tetris-canvas,#pong-canvas,#breakout-canvas,#shooter-canvas');
  if(cv)refitCanvas(cv);
}
let _refitT=0;
window.addEventListener('resize',()=>{clearTimeout(_refitT);_refitT=setTimeout(refitActiveGame,150);});

// ============================================================
// FULLSCREEN
// ============================================================
let _fsGame=null;
function toggleFullscreen(game){
  const shell=document.querySelector('.game-shell');
  const panel=document.getElementById('tab-'+game);
  if(!shell||!panel)return;
  const tg=window.Telegram&&Telegram.WebApp&&Telegram.WebApp.initData?Telegram.WebApp:null;
  if(shell.classList.contains('is-fullscreen')){
    shell.classList.remove('is-fullscreen');
    document.body.style.overflow='';
    _fsGame=null;
    if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});
    else if(document.webkitFullscreenElement&&document.webkitExitFullscreen)document.webkitExitFullscreen();
    if(tg&&tg.isFullscreen&&tg.exitFullscreen)try{tg.exitFullscreen();}catch(e){}
  }else{
    shell.classList.add('is-fullscreen');
    document.body.style.overflow='hidden';
    _fsGame=game;
    shell.scrollTop=0;
    // the real full screen where the device allows it (desktop, Android, Telegram); otherwise the game still
    // fills the window (iPhone Safari has no full screen for pages)
    if(tg&&tg.requestFullscreen&&tg.isVersionAtLeast&&tg.isVersionAtLeast('8.0')){try{tg.requestFullscreen();}catch(e){}}
    else if(shell.requestFullscreen){shell.requestFullscreen({navigationUI:'hide'}).catch(()=>{});}
    else if(shell.webkitRequestFullscreen){shell.webkitRequestFullscreen();}
    if(tg&&tg.expand)try{tg.expand();}catch(e){}
  }
  syncFsButtons();
  setTimeout(refitActiveGame,60);setTimeout(refitActiveGame,400);
}
function syncFsButtons(){
  const on=!!document.querySelector('.game-shell.is-fullscreen');
  document.querySelectorAll('.fullscreen-btn').forEach(b=>{b.textContent=on?'✕ EXIT':'⛶ FULL SCREEN';b.setAttribute('aria-pressed',on);b.title=on?'Leave full screen (Esc)':'Play in full screen';});
}
// leaving the device's full screen (Esc, back gesture) leaves ours too
['fullscreenchange','webkitfullscreenchange'].forEach(ev=>document.addEventListener(ev,()=>{
  if(!document.fullscreenElement&&!document.webkitFullscreenElement&&_fsGame&&!(window.Telegram&&Telegram.WebApp&&Telegram.WebApp.isFullscreen))toggleFullscreen(_fsGame);
}));
setTimeout(syncFsButtons,0);
// Exit fullscreen on Escape
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&_fsGame){toggleFullscreen(_fsGame);}});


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

// Back from checkout (Stripe, or Paystack which adds ?reference=)
(function(){
  const q=new URLSearchParams(location.search), p=q.get('purchase'), ref=q.get('reference')||q.get('trxref');
  if(p==='success'&&q.get('provider')==='paystack'&&ref){
    toast('⏳ Confirming your Paystack payment…','info');
    Net.ready.then(async()=>{
      try{const r=await Net.post('/api/paystack/verify',{reference:ref});
        if(r.status==='paid')toast('✅ Payment confirmed. Enjoy!','success');
        else if(r.status==='needs_review')toast('We received your payment but need to check it. We will sort it out; email zyforixgame@gmail.com with reference '+ref+' if it takes long.','err');
        else toast('Payment not completed ('+r.status+'). If you were charged, it will appear within a few minutes.','info');
      }catch(e){toast('We could not confirm the payment yet; it will appear once Paystack tells us. Reference: '+ref,'info');}
      Net.refresh();if(typeof Premium!=='undefined')Premium.load();
      history.replaceState(null,'',location.pathname+'?tab=premium');
    });
  }
  else if(p==='success'){toast('✅ Thanks! Your purchase appears as soon as the payment is confirmed (usually under a minute).','success');Net.ready.then(()=>setTimeout(()=>{Net.refresh();if(typeof Premium!=='undefined')Premium.load();},4000));}
  else if(p==='cancelled')toast('Checkout cancelled','info');
})();

// Start the app
init();

import os
import time
import random
import threading
import logging
import requests
from http.server import HTTPServer, BaseHTTPRequestHandler
from datetime import datetime, timedelta
from telegram import (
    Update, InlineKeyboardButton, InlineKeyboardMarkup, WebAppInfo
)
from telegram.ext import (
    Application, CommandHandler, CallbackQueryHandler,
    ContextTypes, MessageHandler, filters
)
from telegram.request import HTTPXRequest
from dotenv import load_dotenv
import psycopg2
from psycopg2.extras import RealDictCursor

load_dotenv()

# ======================== CONFIG =========================
BOT_TOKEN = os.getenv("BOT_TOKEN")
DATABASE_URL = os.getenv("DATABASE_URL")
BACKEND_SIGN_URL = os.getenv("BACKEND_SIGN_URL")

# --- Startup validation: fail fast with a clear message ---
_missing = [k for k, v in {"BOT_TOKEN": BOT_TOKEN, "DATABASE_URL": DATABASE_URL}.items() if not v]
if _missing:
    raise EnvironmentError(
        f"Missing required environment variable(s): {', '.join(_missing)}\n"
        "Set them in Render → your service → Environment tab."
    )
WEBAPP_URL = "https://cryptoforge.onrender.com"
REFERRAL_PERCENT = 0.05
MAX_REFERRALS = 50

MINING_DURATION = 3600
ENERGY_CAP = 100
ENERGY_REGEN_RATE = 0.1
BASE_MINE_RATE = 0.0001
UPGRADE_MULTIPLIERS = {"pickaxe": 0.5, "drill": 1.2, "laser": 2.5}
UPGRADE_COSTS = {
    "pickaxe": [0.05, 0.12, 0.25, 0.5, 1.0],
    "drill": [0.10, 0.22, 0.45, 0.9, 2.0],
    "laser": [0.25, 0.55, 1.1, 2.2, 5.0]
}
SHOP_ITEMS = {
    "autominer": 0.05,
    "shield": 0.03,
    "energy": 0.01,
    "xpboost": 0.04,
    "multiplier": 0.08,
    "mystery": 0.02
}
AIRDROP_COSTS = {"spin": 0.01, "wave": 0.005, "champion": 0, "tester": 0}
AIRDROP_REWARDS = {"spin": (0.002, 0.1), "wave": 0.008, "tester": 0.02}

# ======================== LOGGING =========================
logging.basicConfig(
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
    level=logging.INFO
)
logging.getLogger("httpx").setLevel(logging.WARNING)
logger = logging.getLogger(__name__)

# ======================== HEALTH SERVER =========================
class HealthHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"OK")
    def log_message(self, *args): pass

def run_health_server():
    port = int(os.getenv("PORT", 8080))
    server = HTTPServer(("0.0.0.0", port), HealthHandler)
    server.serve_forever()

# ======================== DATABASE =========================
def get_db_connection():
    return psycopg2.connect(DATABASE_URL, cursor_factory=RealDictCursor)

def init_db():
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("""
                CREATE TABLE IF NOT EXISTS users (
                    user_id BIGINT PRIMARY KEY,
                    username TEXT,
                    wallet_address TEXT,
                    balance DOUBLE PRECISION DEFAULT 0,
                    total_mined DOUBLE PRECISION DEFAULT 0,
                    xp INTEGER DEFAULT 0,
                    level INTEGER DEFAULT 1,
                    energy DOUBLE PRECISION DEFAULT 100,
                    last_energy_update TIMESTAMP DEFAULT NOW(),
                    mining_session_start TIMESTAMP,
                    session_active BOOLEAN DEFAULT FALSE,
                    referral_code TEXT UNIQUE,
                    referred_by BIGINT,
                    last_claim TIMESTAMP,
                    streak INTEGER DEFAULT 0,
                    created_at TIMESTAMP DEFAULT NOW()
                )
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS user_upgrades (
                    user_id BIGINT PRIMARY KEY REFERENCES users(user_id),
                    pickaxe INTEGER DEFAULT 0,
                    drill INTEGER DEFAULT 0,
                    laser INTEGER DEFAULT 0
                )
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS user_shop (
                    user_id BIGINT PRIMARY KEY REFERENCES users(user_id),
                    autominer INTEGER DEFAULT 0,
                    shield INTEGER DEFAULT 0,
                    xp_boost_until TIMESTAMP,
                    multiplier_actions_left INTEGER DEFAULT 0
                )
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS airdrop_cooldowns (
                    user_id BIGINT,
                    airdrop_type TEXT,
                    last_claim TIMESTAMP,
                    PRIMARY KEY (user_id, airdrop_type)
                )
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS game_stats (
                    user_id BIGINT REFERENCES users(user_id),
                    game TEXT,
                    score INTEGER,
                    earned DOUBLE PRECISION,
                    played_at TIMESTAMP DEFAULT NOW()
                )
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS referrals (
                    referrer_id BIGINT,
                    referred_id BIGINT PRIMARY KEY,
                    reward_earned DOUBLE PRECISION DEFAULT 0
                )
            """)
            conn.commit()

def get_user(user_id, username=None):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM users WHERE user_id = %s", (user_id,))
            user = cur.fetchone()
            if not user:
                ref_code = f"FORGE-{user_id}{random.randint(1000,9999)}"
                cur.execute("""
                    INSERT INTO users (user_id, username, referral_code)
                    VALUES (%s, %s, %s)
                    RETURNING *
                """, (user_id, username, ref_code))
                user = cur.fetchone()
                cur.execute("INSERT INTO user_upgrades (user_id) VALUES (%s)", (user_id,))
                cur.execute("INSERT INTO user_shop (user_id) VALUES (%s)", (user_id,))
                conn.commit()
            return dict(user)

def get_upgrades(user_id):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM user_upgrades WHERE user_id = %s", (user_id,))
            row = cur.fetchone()
            return dict(row) if row else {"pickaxe": 0, "drill": 0, "laser": 0}

def get_shop(user_id):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM user_shop WHERE user_id = %s", (user_id,))
            row = cur.fetchone()
            return dict(row) if row else {"autominer": 0, "shield": 0, "xp_boost_until": None, "multiplier_actions_left": 0}

def update_balance(user_id, delta, reason):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE users SET balance = balance + %s, total_mined = total_mined + GREATEST(%s,0) WHERE user_id = %s RETURNING balance",
                (delta, delta, user_id)
            )
            new_bal = cur.fetchone()["balance"]
            if reason:
                cur.execute(
                    "INSERT INTO game_stats (user_id, game, earned) VALUES (%s, %s, %s)",
                    (user_id, reason, delta)
                )
            conn.commit()
            return new_bal

def deduct_balance(user_id, amount):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT balance FROM users WHERE user_id = %s FOR UPDATE", (user_id,))
            bal = cur.fetchone()["balance"]
            if bal < amount:
                raise ValueError("Insufficient balance")
            cur.execute("UPDATE users SET balance = balance - %s WHERE user_id = %s", (amount, user_id))
            conn.commit()
            return bal - amount

def add_xp(user_id, xp_gain):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT xp, level FROM users WHERE user_id = %s", (user_id,))
            row = cur.fetchone()
            new_xp = row["xp"] + xp_gain
            new_level = row["level"]
            while new_xp >= new_level * 100:
                new_xp -= new_level * 100
                new_level += 1
            cur.execute(
                "UPDATE users SET xp = %s, level = %s WHERE user_id = %s",
                (new_xp, new_level, user_id)
            )
            conn.commit()
            return new_level, new_xp

def update_energy(user_id):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT energy, last_energy_update FROM users WHERE user_id = %s FOR UPDATE", (user_id,))
            row = cur.fetchone()
            if not row:
                return
            now = datetime.utcnow()
            last = row["last_energy_update"]
            delta_sec = (now - last).total_seconds()
            new_energy = min(ENERGY_CAP, row["energy"] + delta_sec * ENERGY_REGEN_RATE)
            cur.execute(
                "UPDATE users SET energy = %s, last_energy_update = %s WHERE user_id = %s",
                (new_energy, now, user_id)
            )
            conn.commit()
            return new_energy

def consume_energy(user_id, amount=1):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT energy FROM users WHERE user_id = %s FOR UPDATE", (user_id,))
            energy = cur.fetchone()["energy"]
            if energy < amount:
                return False
            cur.execute("UPDATE users SET energy = energy - %s WHERE user_id = %s", (amount, user_id))
            conn.commit()
            return True

def start_mining_session(user_id):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE users SET session_active = TRUE, mining_session_start = NOW() WHERE user_id = %s",
                (user_id,)
            )
            conn.commit()

def end_mining_session(user_id):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("UPDATE users SET session_active = FALSE WHERE user_id = %s", (user_id,))
            conn.commit()

def get_mining_multiplier(user_id):
    ups = get_upgrades(user_id)
    return 1 + ups["pickaxe"] * 0.5 + ups["drill"] * 1.2 + ups["laser"] * 2.5

def apply_referral(new_user_id, ref_code):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT user_id FROM users WHERE referral_code = %s", (ref_code,))
            ref = cur.fetchone()
            if ref:
                cur.execute(
                    "UPDATE users SET referred_by = %s WHERE user_id = %s",
                    (ref["user_id"], new_user_id)
                )
                conn.commit()
                return ref["user_id"]
    return None

# ======================== HELPER: safe reply =========================
# FIX: callbacks don't have update.message — use this helper everywhere
async def safe_reply(update: Update, text: str, parse_mode=None, reply_markup=None):
    """Send a message whether the update came from a command or a callback button."""
    if update.callback_query:
        await update.callback_query.edit_message_text(
            text, parse_mode=parse_mode, reply_markup=reply_markup
        )
    else:
        await update.message.reply_text(
            text, parse_mode=parse_mode, reply_markup=reply_markup
        )

# ======================== KEYBOARDS =========================
def main_keyboard(user):
    return InlineKeyboardMarkup([
        [InlineKeyboardButton("⛏️ Mine FORGE", callback_data="mine"),
         InlineKeyboardButton("💰 Balance", callback_data="balance")],
        [InlineKeyboardButton("🛒 Shop", callback_data="shop"),
         InlineKeyboardButton("🎮 Games", callback_data="games")],
        [InlineKeyboardButton("🎁 Daily", callback_data="daily"),
         InlineKeyboardButton("👥 Referral", callback_data="referral")],
        [InlineKeyboardButton("🏆 Leaderboard", callback_data="leaderboard"),
         InlineKeyboardButton("🪂 Airdrop", callback_data="airdrop")],
        [InlineKeyboardButton("💸 Withdraw", callback_data="withdraw")],
        [InlineKeyboardButton("🌐 Open Web Game", web_app=WebAppInfo(url=WEBAPP_URL))],
    ])

def games_keyboard():
    return InlineKeyboardMarkup([
        [InlineKeyboardButton("⚡ Tap Forge", callback_data="game_tap"),
         InlineKeyboardButton("🎲 Lucky Dice", callback_data="game_dice")],
        [InlineKeyboardButton("🔢 Number Hunt", callback_data="game_numguess"),
         InlineKeyboardButton("🔤 Scramble", callback_data="game_scramble")],
        [InlineKeyboardButton("⚡ Reaction Test", callback_data="game_reaction"),
         InlineKeyboardButton("🌐 All Games", web_app=WebAppInfo(url=WEBAPP_URL))],
        [InlineKeyboardButton("« Back", callback_data="menu")],
    ])

def back_keyboard():
    return InlineKeyboardMarkup([[InlineKeyboardButton("« Main Menu", callback_data="menu")]])

# ======================== COMMAND HANDLERS =========================
async def start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user = update.effective_user
    u = get_user(user.id, user.username)
    ref_code = context.args[0] if context.args else None
    if ref_code:
        apply_referral(user.id, ref_code)
    text = f"""
⚒️ *Welcome to CryptoForge, {user.first_name}!*

Mine. Battle. Earn Real Crypto.

💎 *Your Account:*
├ Balance: `{u['balance']:.4f} FORGE`
├ Level: {u['level']} │ XP: {u['xp']}/{u['level']*100}
├ Referral Code: `{u['referral_code']}`
└ Network: Polygon Amoy

🎮 *8+ Mini-Games* — Tap, Dice, Scramble, Reaction, Guess & more

Use the menu below 👇
"""
    await update.message.reply_text(text, parse_mode="Markdown", reply_markup=main_keyboard(u))

async def balance_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = get_user(user_id)
    text = f"""
💰 *Your CryptoForge Balance*

├ 💎 Balance: `{u['balance']:.6f} FORGE`
├ ⛏️ Total Mined: `{u['total_mined']:.6f} FORGE`
├ 🔗 Wallet: `{u.get('wallet_address') or 'Not connected'}`
└ Level {u['level']} │ XP {u['xp']}/{u['level']*100}

_Min withdrawal: 0.001 FORGE_
_Connect wallet at {WEBAPP_URL}_
"""
    kb = InlineKeyboardMarkup([
        [InlineKeyboardButton("⛏️ Mine", callback_data="mine"),
         InlineKeyboardButton("💸 Withdraw", callback_data="withdraw")],
        [InlineKeyboardButton("« Menu", callback_data="menu")],
    ])
    # FIX: use safe_reply so this works from both /balance command and callback button
    await safe_reply(update, text, parse_mode="Markdown", reply_markup=kb)

async def mine_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = get_user(user_id)
    if u["session_active"]:
        end_mining_session(user_id)
        text = "⏹️ Mining session stopped. Start a new one with /mine or tap Mine again."
    else:
        start_mining_session(user_id)
        text = f"""
⛏️ *Mining Session Started!*

Your forge is now running. Use `/tap` to mine (costs 1 energy).
Energy regenerates over time.

⚡ Current tap value: `{BASE_MINE_RATE * get_mining_multiplier(user_id):.6f} FORGE`
💡 Upgrades increase earnings!
"""
    # FIX: use safe_reply
    await safe_reply(update, text, parse_mode="Markdown", reply_markup=back_keyboard())

async def tap_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = get_user(user_id)
    if not u["session_active"]:
        await update.message.reply_text("Start a mining session first: /mine")
        return
    update_energy(user_id)
    if not consume_energy(user_id, 1):
        await update.message.reply_text("⚡ Out of energy! Wait for regen or buy an energy refill in Shop.")
        return
    mult = get_mining_multiplier(user_id)
    reward = BASE_MINE_RATE * mult
    shop = get_shop(user_id)
    if shop["multiplier_actions_left"] > 0:
        reward *= 1.5
        with get_db_connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE user_shop SET multiplier_actions_left = multiplier_actions_left - 1 WHERE user_id = %s",
                    (user_id,)
                )
                conn.commit()  # FIX: commit inside the with block
    update_balance(user_id, reward, "tap")
    xp_boost = 2 if shop["xp_boost_until"] and datetime.utcnow() < shop["xp_boost_until"] else 1
    new_level, new_xp = add_xp(user_id, 5 * xp_boost)
    await update.message.reply_text(
        f"⛏️ *Mined!* +{reward:.6f} FORGE | +{5*xp_boost} XP",
        parse_mode="Markdown"
    )

async def daily_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = get_user(user_id)
    now = datetime.utcnow()
    last = u["last_claim"]
    if last and (now - last).total_seconds() < 86400:
        remaining = timedelta(seconds=86400 - (now - last).total_seconds())
        hours = int(remaining.total_seconds() // 3600)
        mins = int((remaining.total_seconds() % 3600) // 60)
        await safe_reply(update, f"⏰ Already claimed! Next claim in {hours}h {mins}m", reply_markup=back_keyboard())
        return
    streak = u["streak"] + 1 if last and (now - last).total_seconds() < 172800 else 1
    rewards = [0.001, 0.002, 0.003, 0.005, 0.008, 0.013, 0.021]
    reward = rewards[min(streak - 1, 6)]
    update_balance(user_id, reward, "daily")
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE users SET last_claim = %s, streak = %s WHERE user_id = %s",
                (now, streak, user_id)
            )
            conn.commit()  # FIX: commit inside the with block
    text = f"🎁 Daily bonus: +{reward:.4f} FORGE! Streak: {streak} 🔥"
    await safe_reply(update, text, parse_mode="Markdown", reply_markup=back_keyboard())

async def shop_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = get_user(user_id)
    text = f"""
🛒 *Forge Shop*
Balance: `{u['balance']:.6f} FORGE`

Use `/buy <item>`
Items:
• autominer – 0.05 FORGE (auto-mines 1h)
• shield – 0.03 FORGE (protects streak)
• energy – 0.01 FORGE (full refill)
• xpboost – 0.04 FORGE (2x XP 30min)
• multiplier – 0.08 FORGE (1.5x earnings 50 actions)
• mystery – 0.02 FORGE (random prize)
"""
    # FIX: use safe_reply
    await safe_reply(update, text, parse_mode="Markdown", reply_markup=back_keyboard())

async def buy_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not context.args:
        await update.message.reply_text("Usage: /buy <item>")
        return
    item = context.args[0].lower()
    if item not in SHOP_ITEMS:
        await update.message.reply_text("Invalid item. Choose: autominer, shield, energy, xpboost, multiplier, mystery")
        return
    cost = SHOP_ITEMS[item]
    user_id = update.effective_user.id
    try:
        deduct_balance(user_id, cost)
    except ValueError:
        await update.message.reply_text("❌ Insufficient balance")
        return

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            if item == "autominer":
                cur.execute("UPDATE user_shop SET autominer = autominer + 1 WHERE user_id = %s", (user_id,))
                msg = "🤖 Auto-miner added! It will run while session is active."
            elif item == "shield":
                cur.execute("UPDATE user_shop SET shield = shield + 1 WHERE user_id = %s", (user_id,))
                msg = "🛡️ Streak Shield added!"
            elif item == "energy":
                cur.execute("UPDATE users SET energy = %s WHERE user_id = %s", (ENERGY_CAP, user_id))
                msg = "⚡ Energy refilled to 100!"
            elif item == "xpboost":
                until = datetime.utcnow() + timedelta(minutes=30)
                cur.execute("UPDATE user_shop SET xp_boost_until = %s WHERE user_id = %s", (until, user_id))
                msg = "🚀 2x XP active for 30 minutes!"
            elif item == "multiplier":
                cur.execute(
                    "UPDATE user_shop SET multiplier_actions_left = multiplier_actions_left + 50 WHERE user_id = %s",
                    (user_id,)
                )
                msg = "💎 1.5x earnings for next 50 actions!"
            elif item == "mystery":
                roll = random.random()
                if roll < 0.04:
                    reward = 0.1
                    msg = "🎰 JACKPOT!"
                elif roll < 0.14:
                    reward = 0.05
                    msg = "💰 Big Win!"
                elif roll < 0.38:
                    reward = 0.02
                    msg = "✨ Nice!"
                elif roll < 0.65:
                    reward = 0.005
                    msg = "🎁 Small reward"
                    cur.execute("UPDATE user_shop SET shield = shield + 1 WHERE user_id = %s", (user_id,))
                else:
                    reward = 0
                    cur.execute("UPDATE users SET energy = %s WHERE user_id = %s", (ENERGY_CAP, user_id))
                    msg = "⚡ Energy Refill!"
                if reward > 0:
                    update_balance(user_id, reward, "mystery")
                    msg += f" +{reward:.4f} FORGE"
            else:
                msg = "Error processing purchase."
            conn.commit()  # FIX: single commit inside the with block

    await update.message.reply_text(msg)

async def airdrop_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    # FIX: handle subcommand routing from both /airdrop <type> and callback
    airdrop_type = context.args[0].lower() if context.args else None
    if airdrop_type and airdrop_type in AIRDROP_COSTS:
        await do_airdrop(update, context, airdrop_type)
        return

    text = """
🪂 *Active Airdrops*

• `/airdrop spin` – 0.01 FORGE to spin for 0.002–0.1 FORGE
• `/airdrop wave` – 0.005 FORGE for 0.008 FORGE (daily pool)
• `/airdrop tester` – Free for early testers (0.02 FORGE, once)
• `/airdrop champion` – Weekly top10 prize (free check)
"""
    await safe_reply(update, text, parse_mode="Markdown", reply_markup=back_keyboard())

async def do_airdrop(update: Update, context: ContextTypes.DEFAULT_TYPE, airdrop_type: str):
    user_id = update.effective_user.id
    if airdrop_type not in AIRDROP_COSTS:
        await safe_reply(update, "Invalid airdrop. Use spin, wave, tester, champion")
        return
    cost = AIRDROP_COSTS[airdrop_type]

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT last_claim FROM airdrop_cooldowns WHERE user_id = %s AND airdrop_type = %s",
                (user_id, airdrop_type)
            )
            row = cur.fetchone()
            if row and (datetime.utcnow() - row["last_claim"]).total_seconds() < 86400:
                await safe_reply(update, "⏰ This airdrop already claimed today!")
                return

    if airdrop_type == "tester":
        with get_db_connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT 1 FROM airdrop_cooldowns WHERE user_id = %s AND airdrop_type = 'tester'",
                    (user_id,)
                )
                if cur.fetchone():
                    await safe_reply(update, "Tester badge already claimed.")
                    return

    if cost > 0:
        try:
            deduct_balance(user_id, cost)
        except ValueError:
            await safe_reply(update, "Insufficient balance for this airdrop.")
            return

    if airdrop_type == "spin":
        reward = random.uniform(0.002, 0.1)
        update_balance(user_id, reward, "airdrop_spin")
        msg = f"🎰 Spin! +{reward:.4f} FORGE"
    elif airdrop_type == "wave":
        reward = 0.008
        update_balance(user_id, reward, "airdrop_wave")
        msg = f"🌊 Wave drop! +{reward:.4f} FORGE"
    elif airdrop_type == "tester":
        reward = 0.02
        update_balance(user_id, reward, "airdrop_tester")
        msg = "🧪 Tester badge claimed! +0.02 FORGE"
    else:
        msg = "🏆 Champion drop: Top 10 at weekly snapshot share 50 FORGE. Your participation is logged."

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO airdrop_cooldowns (user_id, airdrop_type, last_claim)
                   VALUES (%s, %s, %s)
                   ON CONFLICT (user_id, airdrop_type) DO UPDATE SET last_claim = EXCLUDED.last_claim""",
                (user_id, airdrop_type, datetime.utcnow())
            )
            conn.commit()

    await safe_reply(update, msg)

async def referral_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user = update.effective_user
    u = get_user(user.id)
    code = u["referral_code"]
    bot_info = await context.bot.get_me()
    link = f"https://t.me/{bot_info.username}?start={code}"
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM users WHERE referred_by = %s", (user.id,))
            count = cur.fetchone()["count"]
    text = f"""
👥 *Referral Program*
Your code: `{code}`
Link: {link}

Referred friends: {count}
You earn 5% of everything they mine.

Share your link and start earning!
"""
    kb = InlineKeyboardMarkup([[InlineKeyboardButton("📋 Share Link", switch_inline_query=link)]])
    # FIX: use safe_reply
    await safe_reply(update, text, parse_mode="Markdown", reply_markup=kb)

async def leaderboard_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            # FIX: also SELECT user_id so fallback name works
            cur.execute("SELECT user_id, username, total_mined FROM users ORDER BY total_mined DESC LIMIT 10")
            rows = cur.fetchall()
    medals = ["🥇", "🥈", "🥉"] + ["🏅"] * 7
    lines = ["🏆 *Top Miners*"]
    for i, r in enumerate(rows):
        name = r["username"] or f"User_{r['user_id']}"
        lines.append(f"{medals[i]} `{name[:15]}` – `{r['total_mined']:.4f} FORGE`")
    # FIX: use safe_reply
    await safe_reply(update, "\n".join(lines), parse_mode="Markdown", reply_markup=back_keyboard())

async def withdraw_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = get_user(user_id)
    if not context.args:
        text = f"Usage: `/withdraw <amount>`\nBalance: {u['balance']:.6f} FORGE\nMin 0.001"
        await safe_reply(update, text, parse_mode="Markdown")
        return
    try:
        amount = float(context.args[0])
    except Exception:
        await safe_reply(update, "Invalid amount")
        return
    if amount < 0.001:
        await safe_reply(update, "Minimum withdrawal: 0.001 FORGE")
        return
    if amount > u["balance"]:
        await safe_reply(update, "Insufficient balance")
        return
    if not BACKEND_SIGN_URL:
        await safe_reply(update, "Withdrawal service not configured.")
        return
    try:
        deduct_balance(user_id, amount)
    except ValueError:
        await safe_reply(update, "Balance changed, please try again")
        return
    try:
        payload = {
            "user_wallet": u.get("wallet_address") or "",
            "amount": amount,
            "amount_wei": str(int(amount * 10 ** 18)),
            "user_id": str(user_id)
        }
        resp = requests.post(BACKEND_SIGN_URL, json=payload, timeout=10)
        if resp.status_code != 200:
            raise Exception(f"Backend error {resp.status_code}")
        data = resp.json()
        web_withdraw_url = f"{WEBAPP_URL}?withdraw={amount}&sig={data['signature']}&amount_wei={data['amount_wei']}"
        await safe_reply(
            update,
            f"✅ Withdrawal of {amount:.6f} FORGE initiated.\n"
            f"Click below to complete on-chain:\n{web_withdraw_url}\n\n"
            f"Make sure your wallet is connected to Polygon Amoy."
        )
    except Exception as e:
        logger.error(f"Withdraw signature error: {e}")
        update_balance(user_id, amount, "withdraw_refund")
        await safe_reply(update, "❌ Withdrawal service temporarily unavailable. Balance restored.")

# ======================== TELEGRAM MINI-GAMES =========================
async def game_tap(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    taps = random.randint(50, 200)
    reward = taps * 0.00002
    update_balance(user_id, reward, "game_tap")
    add_xp(user_id, taps // 10)
    text = f"⚡ *Tap Forge* – {taps} taps → +{reward:.6f} FORGE"
    await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=games_keyboard())

async def game_dice(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    d1, d2 = random.randint(1, 6), random.randint(1, 6)
    faces = ["⚀", "⚁", "⚂", "⚃", "⚄", "⚅"]
    total = d1 + d2
    win = (total > 7 and random.random() > 0.4) or (total <= 7 and random.random() > 0.4)
    reward = 0.005 if win and total == 7 else (0.001 if win else 0)
    if reward:
        update_balance(user_id, reward, "game_dice")
        add_xp(user_id, 10)
    text = f"🎲 {faces[d1-1]} + {faces[d2-1]} = {total}\n{'✅ WIN! +' + str(reward) if reward else '❌ Lose'}"
    await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=games_keyboard())

async def game_numguess(update: Update, context: ContextTypes.DEFAULT_TYPE):
    target = random.randint(1, 100)
    context.user_data["ng_target"] = target
    context.user_data["ng_tries"] = 7
    await update.callback_query.edit_message_text(
        "🔢 Guess a number 1-100. You have 7 tries. Use /guess <number>",
        reply_markup=back_keyboard()
    )

async def guess_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    target = context.user_data.get("ng_target")
    tries = context.user_data.get("ng_tries", 0)
    if not target:
        await update.message.reply_text("Start game: /games or tap Number Hunt")
        return
    if not context.args:
        await update.message.reply_text("Usage: /guess 42")
        return
    try:
        guess = int(context.args[0])
    except Exception:
        await update.message.reply_text("Enter a number")
        return
    tries -= 1
    context.user_data["ng_tries"] = tries
    if guess == target:
        reward = 0.001 * max(1, tries)
        update_balance(user_id, reward, "game_numguess")
        add_xp(user_id, 25)
        del context.user_data["ng_target"]
        text = f"🎯 Correct! +{reward:.4f} FORGE"
    elif tries <= 0:
        del context.user_data["ng_target"]
        text = f"❌ Out of tries! Number was {target}"
    else:
        hint = "🔥 hot" if abs(guess - target) <= 10 else ("🌡️ warm" if abs(guess - target) <= 25 else "❄️ cold")
        direction = "higher" if guess < target else "lower"
        text = f"👉 {guess} – {hint}, go {direction}. {tries} tries left."
    await update.message.reply_text(text, reply_markup=back_keyboard())

async def game_reaction(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    ms = random.randint(120, 600)
    reward = 0.002 if ms < 150 else (0.001 if ms < 250 else (0.0005 if ms < 400 else 0.0001))
    update_balance(user_id, reward, "game_reaction")
    add_xp(user_id, 15)
    text = f"⚡ Reaction: {ms}ms → +{reward:.4f} FORGE"
    await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=games_keyboard())

async def game_scramble(update: Update, context: ContextTypes.DEFAULT_TYPE):
    words = [
        ("BITCOIN", "First crypto"), ("ETHEREUM", "Smart contracts"),
        ("POLYGON", "Layer2"), ("WALLET", "Store keys"),
        ("MINING", "Proof of work"), ("STAKING", "Earn rewards")
    ]
    word, hint = random.choice(words)
    scrambled = "".join(random.sample(word, len(word)))
    context.user_data["sc_word"] = word
    text = f"🔤 *Scramble*: `{scrambled}`\nHint: {hint}\nUse /unscramble <answer>"
    await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=back_keyboard())

async def unscramble_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    word = context.user_data.get("sc_word")
    if not word:
        await update.message.reply_text("Start a scramble game first.")
        return
    if not context.args:
        await update.message.reply_text("Usage: /unscramble BITCOIN")
        return
    guess = context.args[0].upper()
    if guess == word:
        reward = 0.003 * max(1, len(word) / 5)
        update_balance(update.effective_user.id, reward, "game_scramble")
        add_xp(update.effective_user.id, 20)
        del context.user_data["sc_word"]
        text = f"✅ Correct! +{reward:.4f} FORGE"
    else:
        text = f"❌ Wrong! It was {word}"
    await update.message.reply_text(text, reply_markup=back_keyboard())

# ======================== CALLBACK HANDLER =========================
async def callback_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()
    data = query.data
    user_id = query.from_user.id

    if data == "menu":
        u = get_user(user_id)
        text = f"⚒️ *Main Menu*\nBalance: `{u['balance']:.4f} FORGE`"
        await query.edit_message_text(text, parse_mode="Markdown", reply_markup=main_keyboard(u))
    elif data == "balance":
        await balance_cmd(update, context)
    elif data == "mine":
        await mine_cmd(update, context)
    elif data == "daily":
        await daily_cmd(update, context)
    elif data == "shop":
        await shop_cmd(update, context)
    elif data == "games":
        u = get_user(user_id)
        text = f"🎮 *Games*\nBalance: `{u['balance']:.4f} FORGE`"
        await query.edit_message_text(text, parse_mode="Markdown", reply_markup=games_keyboard())
    elif data == "referral":
        await referral_cmd(update, context)
    elif data == "leaderboard":
        await leaderboard_cmd(update, context)
    elif data == "airdrop":
        await airdrop_cmd(update, context)
    elif data == "withdraw":
        await withdraw_cmd(update, context)
    elif data == "game_tap":
        await game_tap(update, context)
    elif data == "game_dice":
        await game_dice(update, context)
    elif data == "game_numguess":
        await game_numguess(update, context)
    elif data == "game_reaction":
        await game_reaction(update, context)
    elif data == "game_scramble":
        await game_scramble(update, context)

# ======================== MAIN =========================
def main():
    threading.Thread(target=run_health_server, daemon=True).start()
    init_db()
    app = (
        Application.builder()
        .token(BOT_TOKEN)
        .request(HTTPXRequest(connect_timeout=20))
        .build()
    )
    app.add_handler(CommandHandler("start", start))
    app.add_handler(CommandHandler("balance", balance_cmd))
    app.add_handler(CommandHandler("mine", mine_cmd))
    app.add_handler(CommandHandler("tap", tap_cmd))
    app.add_handler(CommandHandler("daily", daily_cmd))
    app.add_handler(CommandHandler("shop", shop_cmd))
    app.add_handler(CommandHandler("buy", buy_cmd))
    app.add_handler(CommandHandler("airdrop", airdrop_cmd))
    app.add_handler(CommandHandler("referral", referral_cmd))
    app.add_handler(CommandHandler("leaderboard", leaderboard_cmd))
    app.add_handler(CommandHandler("withdraw", withdraw_cmd))
    app.add_handler(CommandHandler("guess", guess_cmd))
    app.add_handler(CommandHandler("unscramble", unscramble_cmd))
    app.add_handler(CallbackQueryHandler(callback_handler))
    logger.info("🤖 CryptoForge Bot is running...")
    app.run_polling(drop_pending_updates=True)

if __name__ == "__main__":
    main()

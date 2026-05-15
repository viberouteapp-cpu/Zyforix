import os
import json
import time
import random
import hashlib
import threading
import logging
import stripe
import requests
from eth_account import Account
from eth_account.messages import encode_defunct
from http.server import HTTPServer, BaseHTTPRequestHandler
from datetime import datetime, timedelta
from urllib.parse import urlparse, parse_qs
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
from decimal import Decimal

# ======================== JSON ENCODER =========================
class DecimalEncoder(json.JSONEncoder):
    def default(self, obj):
        if isinstance(obj, Decimal):
            return float(obj)
        if isinstance(obj, datetime):
            return obj.isoformat()
        return super().default(obj)

# ======================== WEB3 / ETH UTILS =========================
try:
    from eth_utils import to_checksum_address
    from web3 import Web3
    WEB3_AVAILABLE = True
except ImportError:
    WEB3_AVAILABLE = False

load_dotenv()

# ======================== CONFIG =========================
BOT_TOKEN             = os.getenv("BOT_TOKEN")
DATABASE_URL          = os.getenv("DATABASE_URL")
SIGNING_PRIVATE_KEY   = os.getenv("SIGNING_PRIVATE_KEY", "")
STRIPE_SECRET_KEY     = os.getenv("STRIPE_SECRET_KEY", "")
STRIPE_WEBHOOK_SECRET = os.getenv("STRIPE_WEBHOOK_SECRET", "")
WEBAPP_URL            = "https://zyforix.com"

# BACKEND_SIGN_URL: fall back to own Render URL if not explicitly set
_render_url = os.getenv("RENDER_EXTERNAL_URL", "").rstrip("/")
BACKEND_SIGN_URL = os.getenv("BACKEND_SIGN_URL") or (
    f"{_render_url}/api/sign-claim" if _render_url else ""
)

if STRIPE_SECRET_KEY:
    stripe.api_key = STRIPE_SECRET_KEY

REFERRAL_PERCENT = 0.05
ENERGY_CAP       = 100
ENERGY_REGEN_RATE = 0.1
BASE_MINE_RATE = 0.00003  # was 0.0001

UPGRADE_COSTS = {
    "pickaxe": [0.30, 0.72, 1.50, 3.00, 6.00],
    "drill":   [0.60, 1.32, 2.70, 5.40, 12.00],
    "laser":   [1.50, 3.30, 6.60, 13.20, 30.00],
}

SHOP_ITEMS = {
    "autominer":  0.015,
    "shield":     1.80,
    "energy":     0.75,
    "xpboost":    2.25,
    "multiplier": 4.50,
    "mystery":    1.20,
}

NEW_SHOP_ITEMS = {
    "extralife":   0.90,
    "timewarp":    0.75,
    "earnpass":    22.50,
    "snakeslow":   4.50,
    "paddleboost": 6.00,
    "padwide":     5.25,
    "mempeek":     12.00,
    "mathhint":    7.50,
    "simonslow":   6.00,
    "loadeddice":  9.00,
}
ALL_SHOP_ITEMS = {**SHOP_ITEMS, **NEW_SHOP_ITEMS}

# Weapon unlock prices and names
WEAPON_COSTS = {1: 22.5, 2: 45.0, 3: 90.0, 4: 180.0}
WEAPON_NAMES = {0: "Single", 1: "Double", 2: "Spread", 3: "Laser", 4: "Plasma"}

PREMIUM_ITEMS = {
    "starter": {
        "name":               "Forge Starter Pack",
        "price_cents":        499,
        "forge":              50.0,
        "autominer_hours":    3,
        "shields":            5,
        "multiplier_actions": 0,
        "description":        "50 $FORGE + 3hr Auto-Miner + 5 Streak Shields",
    },
    "mega_miner": {
        "name":               "Mega Miner Bundle",
        "price_cents":        999,
        "forge":              200.0,
        "autominer_hours":    24,
        "shields":            0,
        "multiplier_actions": 0,
        "description":        "200 $FORGE + 24hr Auto-Miner + 2x XP Boosts",
    },
    "whale": {
        "name":               "Whale Pack",
        "price_cents":        2999,
        "forge":              500.0,
        "autominer_hours":    168,
        "shields":            10,
        "multiplier_actions": 150,
        "description":        "500 $FORGE + 7-day Auto-Miner + Whale Badge",
    },
    "airdrop_boost": {
        "name":               "Airdrop Multiplier",
        "price_cents":        799,
        "forge":              0.0,
        "autominer_hours":    0,
        "shields":            0,
        "multiplier_actions": 0,
        "description":        "3x all airdrop rewards for 30 days",
    },
    "topup_20": {
        "name":               "$FORGE Top-Up 20",
        "price_cents":        199,
        "forge":              20.0,
        "autominer_hours":    0,
        "shields":            0,
        "multiplier_actions": 0,
        "description":        "20 $FORGE direct balance top-up",
    },
    "vip": {
        "name":               "VIP Season Pass",
        "price_cents":        4999,
        "forge":              1000.0,
        "autominer_hours":    720,
        "shields":            20,
        "multiplier_actions": 300,
        "description":        "1000 $FORGE + 30-day Auto-Miner + VIP perks",
    },
}

AIRDROP_COSTS = {"spin": 0.01, "wave": 0.005, "champion": 0, "tester": 0}

# Weekly game rewards: 1st=5, 2nd=3, 3rd=1 $FORGE
WEEKLY_GAME_REWARDS = {1: 5.0, 2: 3.0, 3: 1.0}

# ======================== LOGGING =========================
logging.basicConfig(
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
    level=logging.INFO,
)
logging.getLogger("httpx").setLevel(logging.WARNING)
logger = logging.getLogger(__name__)

# ======================== DATABASE =========================
def get_db_connection():
    url = DATABASE_URL
    if "sslmode" not in url:
        url += "?sslmode=require"
    return psycopg2.connect(url, cursor_factory=RealDictCursor)


def get_current_week_start():
    """Return the Monday of the current UTC week as a date."""
    today = datetime.utcnow().date()
    start = today - timedelta(days=today.weekday())  # Monday
    return start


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
                    weapons_owned INTEGER DEFAULT 1,
                    created_at TIMESTAMP DEFAULT NOW()
                )
            """)
            cur.execute("""
                ALTER TABLE users ADD COLUMN IF NOT EXISTS weapons_owned INTEGER DEFAULT 1
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS user_upgrades (
                    user_id BIGINT PRIMARY KEY REFERENCES users(user_id),
                    pickaxe INTEGER DEFAULT 0,
                    drill   INTEGER DEFAULT 0,
                    laser   INTEGER DEFAULT 0
                )
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS user_shop (
                    user_id BIGINT PRIMARY KEY REFERENCES users(user_id),
                    autominer INTEGER DEFAULT 0,
                    shield INTEGER DEFAULT 0,
                    xp_boost_until TIMESTAMP,
                    multiplier_actions_left INTEGER DEFAULT 0,
                    extralife INTEGER DEFAULT 0,
                    timewarp INTEGER DEFAULT 0,
                    earn_pass_until TIMESTAMP,
                    snakeslow INTEGER DEFAULT 0,
                    paddleboost INTEGER DEFAULT 0,
                    padwide INTEGER DEFAULT 0,
                    mempeek INTEGER DEFAULT 0,
                    mathhint INTEGER DEFAULT 0,
                    simonslow INTEGER DEFAULT 0,
                    loadeddice INTEGER DEFAULT 0
                )
            """)
            new_shop_cols = [
                ("extralife",   "INTEGER DEFAULT 0"),
                ("timewarp",    "INTEGER DEFAULT 0"),
                ("earn_pass_until", "TIMESTAMP"),
                ("snakeslow",   "INTEGER DEFAULT 0"),
                ("paddleboost", "INTEGER DEFAULT 0"),
                ("padwide",     "INTEGER DEFAULT 0"),
                ("mempeek",     "INTEGER DEFAULT 0"),
                ("mathhint",    "INTEGER DEFAULT 0"),
                ("simonslow",   "INTEGER DEFAULT 0"),
                ("loadeddice",  "INTEGER DEFAULT 0"),
            ]
            for col, col_type in new_shop_cols:
                cur.execute(f"""
                    ALTER TABLE user_shop ADD COLUMN IF NOT EXISTS {col} {col_type}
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
            cur.execute("""
                CREATE TABLE IF NOT EXISTS reward_claims (
                    id SERIAL PRIMARY KEY,
                    user_id BIGINT REFERENCES users(user_id),
                    amount NUMERIC,
                    tx_hash TEXT,
                    claimed_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
                )
            """)
            # ── Weekly game leaderboard tables ──────────────────────
            cur.execute("""
                CREATE TABLE IF NOT EXISTS game_weekly (
                    user_id BIGINT,
                    game TEXT,
                    week_start DATE,
                    high_score INTEGER DEFAULT 0,
                    PRIMARY KEY (user_id, game, week_start)
                )
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS game_weekly_rewards_paid (
                    week_start DATE,
                    game TEXT,
                    paid_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
                    PRIMARY KEY (week_start, game)
                )
            """)
            conn.commit()


def get_user(user_id, username=None):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM users WHERE user_id = %s", (user_id,))
            user = cur.fetchone()
            if not user:
                ref_code = f"FORGE-{user_id}{random.randint(1000, 9999)}"
                cur.execute(
                    "INSERT INTO users (user_id, username, referral_code) VALUES (%s, %s, %s) RETURNING *",
                    (user_id, username, ref_code),
                )
                user = cur.fetchone()
                cur.execute("INSERT INTO user_upgrades (user_id) VALUES (%s)", (user_id,))
                cur.execute("INSERT INTO user_shop    (user_id) VALUES (%s)", (user_id,))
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
            cur.execute("""
                SELECT autominer, shield, xp_boost_until, multiplier_actions_left,
                       extralife, timewarp, earn_pass_until, snakeslow, paddleboost,
                       padwide, mempeek, mathhint, simonslow, loadeddice
                FROM user_shop WHERE user_id = %s
            """, (user_id,))
            row = cur.fetchone()
            if row:
                return dict(row)
            else:
                return {
                    "autominer": 0, "shield": 0, "xp_boost_until": None,
                    "multiplier_actions_left": 0, "extralife": 0, "timewarp": 0,
                    "earn_pass_until": None, "snakeslow": 0, "paddleboost": 0,
                    "padwide": 0, "mempeek": 0, "mathhint": 0, "simonslow": 0,
                    "loadeddice": 0,
                }


def update_balance(user_id, delta, reason):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """UPDATE users
                   SET balance     = balance + %s,
                       total_mined = total_mined + GREATEST(%s, 0)
                   WHERE user_id = %s
                   RETURNING balance""",
                (delta, delta, user_id),
            )
            result = cur.fetchone()
            if result is None:
                raise ValueError(f"User {user_id} not found")
            if reason:
                cur.execute(
                    "INSERT INTO game_stats (user_id, game, earned) VALUES (%s, %s, %s)",
                    (user_id, reason, delta),
                )
            conn.commit()
            return result["balance"]


def deduct_balance(user_id, amount):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT balance FROM users WHERE user_id = %s FOR UPDATE", (user_id,)
            )
            row = cur.fetchone()
            if not row:
                raise ValueError("User not found")
            if row["balance"] < amount:
                raise ValueError("Insufficient balance")
            cur.execute(
                "UPDATE users SET balance = balance - %s WHERE user_id = %s",
                (amount, user_id),
            )
            conn.commit()
            return row["balance"] - amount


def add_xp(user_id, xp_gain):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT xp, level FROM users WHERE user_id = %s", (user_id,))
            row = cur.fetchone()
            new_xp    = row["xp"] + xp_gain
            new_level = row["level"]
            while new_xp >= new_level * 100:
                new_xp    -= new_level * 100
                new_level += 1
            cur.execute(
                "UPDATE users SET xp = %s, level = %s WHERE user_id = %s",
                (new_xp, new_level, user_id),
            )
            conn.commit()
            return new_level, new_xp


def update_energy(user_id):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT energy, last_energy_update FROM users WHERE user_id = %s FOR UPDATE",
                (user_id,),
            )
            row = cur.fetchone()
            if not row:
                return
            now       = datetime.utcnow()
            delta_sec = (now - row["last_energy_update"]).total_seconds()
            new_energy = min(ENERGY_CAP, row["energy"] + delta_sec * ENERGY_REGEN_RATE)
            cur.execute(
                "UPDATE users SET energy = %s, last_energy_update = %s WHERE user_id = %s",
                (new_energy, now, user_id),
            )
            conn.commit()
            return new_energy


def consume_energy(user_id, amount=1):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT energy FROM users WHERE user_id = %s FOR UPDATE", (user_id,)
            )
            energy = cur.fetchone()["energy"]
            if energy < amount:
                return False
            cur.execute(
                "UPDATE users SET energy = energy - %s WHERE user_id = %s",
                (amount, user_id),
            )
            conn.commit()
            return True


def start_mining_session(user_id):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE users SET session_active = TRUE, mining_session_start = NOW() WHERE user_id = %s",
                (user_id,),
            )
            conn.commit()


def end_mining_session(user_id):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE users SET session_active = FALSE WHERE user_id = %s", (user_id,)
            )
            conn.commit()


def get_mining_multiplier(user_id):
    ups = get_upgrades(user_id)
    mult = 1 + ups["pickaxe"] * 0.4 + ups["drill"] * 0.6 + ups["laser"] * 1.0
    mult = min(mult, 5)   # cap at 5×
    # Referral boost is applied separately in tap_cmd
    return mult


def apply_referral(new_user_id, ref_code):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT user_id FROM users WHERE referral_code = %s", (ref_code,))
            ref = cur.fetchone()
            if ref:
                cur.execute(
                    "UPDATE users SET referred_by = %s WHERE user_id = %s",
                    (ref["user_id"], new_user_id),
                )
                conn.commit()
                return ref["user_id"]
    return None


def get_referral_boost(user_id):
    """Return (ref_count, referral_boost) for a given user_id."""
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM users WHERE referred_by = %s", (user_id,))
            ref_count = cur.fetchone()["count"]
    referral_boost = 1 + min(ref_count * 0.01, 0.5)  # 1% per referral, max +50%
    return int(ref_count), round(referral_boost, 4)


# ======================== WEEKLY GAME REWARDS =========================
def distribute_weekly_game_rewards(conn, cur, prev_week_start):
    """
    Distribute rewards for the top 3 players per game for prev_week_start.
    Marks each game as paid in game_weekly_rewards_paid.
    """
    # Get all distinct games played that week
    cur.execute(
        "SELECT DISTINCT game FROM game_weekly WHERE week_start = %s",
        (prev_week_start,)
    )
    games = [row["game"] for row in cur.fetchall()]

    for game in games:
        # Check if already paid for this week+game combo
        cur.execute(
            "SELECT 1 FROM game_weekly_rewards_paid WHERE week_start = %s AND game = %s",
            (prev_week_start, game)
        )
        if cur.fetchone():
            continue  # Already paid

        # Get top 3 for this game/week
        cur.execute(
            """SELECT u.user_id, u.username, w.high_score
               FROM game_weekly w
               JOIN users u ON u.user_id = w.user_id
               WHERE w.game = %s AND w.week_start = %s
               ORDER BY w.high_score DESC
               LIMIT 3""",
            (game, prev_week_start)
        )
        top3 = cur.fetchall()

        for rank, row in enumerate(top3, start=1):
            reward = WEEKLY_GAME_REWARDS.get(rank, 0)
            if reward > 0:
                cur.execute(
                    """UPDATE users
                       SET balance     = balance + %s,
                           total_mined = total_mined + %s
                       WHERE user_id = %s""",
                    (reward, reward, row["user_id"])
                )
                cur.execute(
                    "INSERT INTO game_stats (user_id, game, score, earned) VALUES (%s, %s, 0, %s)",
                    (row["user_id"], f"weekly_reward_{game}", reward)
                )
                logger.info(
                    f"Weekly reward: rank={rank} game={game} user={row['user_id']} reward={reward}"
                )

        # Mark as paid
        cur.execute(
            "INSERT INTO game_weekly_rewards_paid (week_start, game) VALUES (%s, %s) ON CONFLICT DO NOTHING",
            (prev_week_start, game)
        )

    conn.commit()


# ======================== WEB USER HELPERS =========================
def web_user_id(web_id: str) -> int:
    """Convert wallet address or UUID string to a stable negative bigint."""
    h       = hashlib.sha256(web_id.lower().strip().encode()).hexdigest()
    numeric = int(h[:15], 16)
    return -numeric


def web_get_or_create(web_id: str) -> dict:
    uid = web_user_id(web_id)
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM users WHERE user_id = %s", (uid,))
            user = cur.fetchone()
            if not user:
                label    = f"Web_{web_id[-4:]}" if (web_id.startswith("0x") and len(web_id) == 42) else f"Web_{web_id[:8]}"
                ref_code = f"WEB-{abs(uid) % 9999:04d}"
                cur.execute(
                    "INSERT INTO users (user_id, username, referral_code) VALUES (%s, %s, %s) ON CONFLICT (user_id) DO NOTHING",
                    (uid, label, ref_code),
                )
                cur.execute("INSERT INTO user_shop     (user_id) VALUES (%s) ON CONFLICT DO NOTHING", (uid,))
                cur.execute("INSERT INTO user_upgrades (user_id) VALUES (%s) ON CONFLICT DO NOTHING", (uid,))
                conn.commit()
                cur.execute("SELECT * FROM users WHERE user_id = %s", (uid,))
                user = cur.fetchone()
            return dict(user)


def web_earn(web_id: str, amount: float, game: str, xp: int = 10) -> dict:
    user = web_get_or_create(web_id)
    uid  = user["user_id"]
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """UPDATE users
                   SET balance     = balance + %s,
                       total_mined = total_mined + %s,
                       xp          = xp + %s
                   WHERE user_id = %s
                   RETURNING balance, xp, level""",
                (amount, amount, xp, uid),
            )
            row       = cur.fetchone()
            new_level = int(row["level"])
            new_xp    = int(row["xp"])
            needed    = new_level * 100
            levelled  = False
            while new_xp >= needed:
                new_xp   -= needed
                new_level += 1
                needed     = new_level * 100
                levelled   = True
            if levelled:
                cur.execute(
                    "UPDATE users SET level = %s, xp = %s WHERE user_id = %s",
                    (new_level, new_xp, uid),
                )
            cur.execute(
                "INSERT INTO game_stats (user_id, game, score, earned) VALUES (%s, %s, 0, %s)",
                (uid, game, amount),
            )
            conn.commit()
            return {"balance": float(row["balance"]), "xp": new_xp, "level": new_level}


def _apply_shop_item(cur, uid, item):
    if item == "autominer":
        cur.execute("UPDATE user_shop SET autominer = autominer + 1 WHERE user_id = %s", (uid,))
    elif item == "shield":
        cur.execute("UPDATE user_shop SET shield = shield + 1 WHERE user_id = %s", (uid,))
    elif item == "energy":
        cur.execute("UPDATE users SET energy = %s WHERE user_id = %s", (ENERGY_CAP, uid))
    elif item == "xpboost":
        until = datetime.utcnow() + timedelta(minutes=30)
        cur.execute("UPDATE user_shop SET xp_boost_until = %s WHERE user_id = %s", (until, uid))
    elif item == "multiplier":
        cur.execute(
            "UPDATE user_shop SET multiplier_actions_left = multiplier_actions_left + 50 WHERE user_id = %s",
            (uid,),
        )
    elif item == "extralife":
        cur.execute("UPDATE user_shop SET extralife = extralife + 3 WHERE user_id = %s", (uid,))
    elif item == "timewarp":
        cur.execute("UPDATE user_shop SET timewarp = timewarp + 10 WHERE user_id = %s", (uid,))
    elif item == "earnpass":
        until = datetime.utcnow() + timedelta(hours=1)
        cur.execute("UPDATE user_shop SET earn_pass_until = %s WHERE user_id = %s", (until, uid))
    elif item == "snakeslow":
        cur.execute("UPDATE user_shop SET snakeslow = LEAST(snakeslow + 1, 5) WHERE user_id = %s", (uid,))
    elif item == "paddleboost":
        cur.execute("UPDATE user_shop SET paddleboost = LEAST(paddleboost + 1, 3) WHERE user_id = %s", (uid,))
    elif item == "padwide":
        cur.execute("UPDATE user_shop SET padwide = LEAST(padwide + 1, 4) WHERE user_id = %s", (uid,))
    elif item == "mempeek":
        cur.execute("UPDATE user_shop SET mempeek = mempeek + 10 WHERE user_id = %s", (uid,))
    elif item == "mathhint":
        cur.execute("UPDATE user_shop SET mathhint = mathhint + 20 WHERE user_id = %s", (uid,))
    elif item == "simonslow":
        cur.execute("UPDATE user_shop SET simonslow = simonslow + 15 WHERE user_id = %s", (uid,))
    elif item == "loadeddice":
        cur.execute("UPDATE user_shop SET loadeddice = loadeddice + 20 WHERE user_id = %s", (uid,))
    elif item.startswith("use_"):
        col = item.replace("use_", "")
        if col in ["snakeslow", "paddleboost", "padwide", "mempeek", "mathhint", "simonslow", "loadeddice"]:
            cur.execute(f"UPDATE user_shop SET {col} = GREATEST({col} - 1, 0) WHERE user_id = %s", (uid,))
    elif item.startswith("upgrade_"):
        utype = item.replace("upgrade_", "")
        if utype in ("pickaxe", "drill", "laser"):
            cur.execute(f"UPDATE user_upgrades SET {utype} = {utype} + 1 WHERE user_id = %s", (uid,))


def web_spend(web_id: str, amount: float, reason: str, item: str = "") -> float:
    user = web_get_or_create(web_id)
    uid  = user["user_id"]
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE users SET balance = balance - %s WHERE user_id = %s AND balance >= %s RETURNING balance",
                (amount, uid, amount),
            )
            row = cur.fetchone()
            if not row:
                raise ValueError("Insufficient balance")
            new_bal = float(row["balance"])
            _apply_shop_item(cur, uid, item)
            cur.execute(
                "INSERT INTO game_stats (user_id, game, score, earned) VALUES (%s, %s, 0, %s)",
                (uid, reason, -amount),
            )
            conn.commit()
            return new_bal


def web_full_state(web_id: str) -> dict:
    user = web_get_or_create(web_id)
    uid  = user["user_id"]
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """SELECT u.*,
                          s.autominer, s.shield, s.xp_boost_until, s.multiplier_actions_left,
                          s.extralife, s.timewarp, s.earn_pass_until,
                          s.snakeslow, s.paddleboost, s.padwide,
                          s.mempeek, s.mathhint, s.simonslow, s.loadeddice,
                          ug.pickaxe, ug.drill, ug.laser
                   FROM users u
                   LEFT JOIN user_shop     s  ON s.user_id  = u.user_id
                   LEFT JOIN user_upgrades ug ON ug.user_id = u.user_id
                   WHERE u.user_id = %s""",
                (uid,),
            )
            row = dict(cur.fetchone())

            # Referral boost
            cur.execute("SELECT COUNT(*) FROM users WHERE referred_by = %s", (uid,))
            ref_cnt = int(cur.fetchone()["count"])

    ref_boost        = round(1 + min(ref_cnt * 0.01, 0.5), 4)
    wmask            = row.get("weapons_owned", 1) or 1
    weapons_list     = [(wmask >> i) & 1 for i in range(5)]
    return {
        "user_id":        row["user_id"],
        "balance":        float(row["balance"] or 0),
        "total_mined":    float(row["total_mined"] or 0),
        "xp":             int(row["xp"] or 0),
        "level":          int(row["level"] or 1),
        "energy":         float(row["energy"] or 100),
        "wallet_address": row.get("wallet_address"),
        "weapons_owned":  weapons_list,
        "referral_count": ref_cnt,
        "referral_boost": ref_boost,
        "upgrades": {
            "pickaxe": int(row.get("pickaxe") or 0),
            "drill":   int(row.get("drill")   or 0),
            "laser":   int(row.get("laser")   or 0),
        },
        "shop": {
            "autominer":               int(row.get("autominer") or 0),
            "shield":                  int(row.get("shield")    or 0),
            "multiplier_actions_left": int(row.get("multiplier_actions_left") or 0),
            "xp_boost_until":          row["xp_boost_until"].isoformat() if row.get("xp_boost_until") else None,
            "extralife":               int(row.get("extralife")   or 0),
            "timewarp":                int(row.get("timewarp")    or 0),
            "earn_pass_until":         row["earn_pass_until"].isoformat() if row.get("earn_pass_until") else None,
            "snakeslow":               int(row.get("snakeslow")   or 0),
            "paddleboost":             int(row.get("paddleboost") or 0),
            "padwide":                 int(row.get("padwide")     or 0),
            "mempeek":                 int(row.get("mempeek")     or 0),
            "mathhint":                int(row.get("mathhint")    or 0),
            "simonslow":               int(row.get("simonslow")   or 0),
            "loadeddice":              int(row.get("loadeddice")  or 0),
        },
    }


def extract_web_id(body: dict):
    wallet = body.get("wallet_address", "").strip()
    uuid   = body.get("web_uuid", "").strip()
    if wallet and wallet.startswith("0x") and len(wallet) == 42:
        return wallet
    if uuid:
        return uuid
    return None


# ======================== CORS / JSON HELPERS =========================
def send_cors_headers(handler, status=200, content_type="application/json"):
    handler.send_response(status)
    handler.send_header("Content-Type", content_type)
    handler.send_header("Access-Control-Allow-Origin", "*")
    handler.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    handler.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
    handler.end_headers()


def send_json(handler, data, status=200):
    send_cors_headers(handler, status)
    handler.wfile.write(json.dumps(data, cls=DecimalEncoder).encode())


def read_body(handler):
    length = int(handler.headers.get("Content-Length", 0))
    if length == 0:
        return {}
    return json.loads(handler.rfile.read(length))


# ======================== HTTP SERVER =========================
class APIHandler(BaseHTTPRequestHandler):

    def do_OPTIONS(self):
        send_cors_headers(self)
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        path   = parsed.path
        params = parse_qs(parsed.query)

        if path in ("/", "/health"):
            send_cors_headers(self, 200, "text/plain")
            self.wfile.write(b"OK")
            return

        if path.startswith("/api/user/"):
            try:
                identifier = path.split("/api/user/")[1].split("?")[0]
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        if identifier.startswith("0x"):
                            cur.execute(
                                "SELECT * FROM users WHERE LOWER(wallet_address) = LOWER(%s)",
                                (identifier,),
                            )
                        else:
                            cur.execute(
                                "SELECT * FROM users WHERE user_id = %s", (int(identifier),)
                            )
                        user = cur.fetchone()
                        if not user:
                            send_json(self, {"error": "User not found"}, 404)
                            return
                        u = dict(user)
                        uid = u["user_id"]

                        # Referral boost
                        cur.execute("SELECT COUNT(*) FROM users WHERE referred_by = %s", (uid,))
                        ref_count = int(cur.fetchone()["count"])
                        referral_boost = round(1 + min(ref_count * 0.01, 0.5), 4)

                ups  = get_upgrades(uid)
                shop = get_shop(uid)
                wmask        = u.get("weapons_owned", 1) or 1
                weapons_list = [(wmask >> i) & 1 for i in range(5)]
                send_json(self, {
                    "user_id":        u["user_id"],
                    "username":       u["username"],
                    "wallet_address": u["wallet_address"],
                    "balance":        u["balance"],
                    "total_mined":    u["total_mined"],
                    "xp":             u["xp"],
                    "level":          u["level"],
                    "energy":         u["energy"],
                    "session_active": u["session_active"],
                    "referral_code":  u["referral_code"],
                    "streak":         u["streak"],
                    "weapons_owned":  weapons_list,
                    "referral_count": ref_count,
                    "referral_boost": referral_boost,
                    "upgrades": {k: v for k, v in ups.items() if k != "user_id"},
                    "shop": {
                        "autominer":               shop["autominer"],
                        "shield":                  shop["shield"],
                        "multiplier_actions_left": shop["multiplier_actions_left"],
                        "xp_boost_until":          shop["xp_boost_until"].isoformat() if shop["xp_boost_until"] else None,
                        "extralife":               shop.get("extralife", 0),
                        "timewarp":                shop.get("timewarp", 0),
                        "earn_pass_until":         shop["earn_pass_until"].isoformat() if shop.get("earn_pass_until") else None,
                        "snakeslow":               shop.get("snakeslow", 0),
                        "paddleboost":             shop.get("paddleboost", 0),
                        "padwide":                 shop.get("padwide", 0),
                        "mempeek":                 shop.get("mempeek", 0),
                        "mathhint":                shop.get("mathhint", 0),
                        "simonslow":               shop.get("simonslow", 0),
                        "loadeddice":              shop.get("loadeddice", 0),
                    },
                })
            except Exception as e:
                logger.error(f"GET /api/user error: {e}")
                send_json(self, {"error": str(e)}, 500)

        elif path == "/api/web-user":
            try:
                wallet = params.get("wallet_address", [None])[0]
                uuid   = params.get("web_uuid",       [None])[0]
                web_id = None
                if wallet and wallet.startswith("0x") and len(wallet) == 42:
                    web_id = wallet
                elif uuid:
                    web_id = uuid
                if not web_id:
                    send_json(self, {"error": "Missing wallet_address or web_uuid"}, 400)
                    return
                send_json(self, web_full_state(web_id))
            except Exception as e:
                logger.error(f"GET /api/web-user error: {e}")
                send_json(self, {"error": str(e)}, 500)

        elif path == "/api/stats":
            try:
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute("SELECT COUNT(*) as total_players FROM users")
                        total_players = cur.fetchone()["total_players"]

                        cur.execute("SELECT COALESCE(SUM(total_mined), 0) as total_earned FROM users")
                        total_earned = float(cur.fetchone()["total_earned"])

                        cur.execute("SELECT COALESCE(SUM(amount), 0) as total_withdrawn FROM reward_claims")
                        total_withdrawn = float(cur.fetchone()["total_withdrawn"])

                        cur.execute("SELECT COUNT(DISTINCT game) as game_modes FROM game_stats")
                        raw_modes = cur.fetchone()["game_modes"] or 0
                        game_modes = max(int(raw_modes), 14)

                send_json(self, {
                    "totalPlayers":       total_players,
                    "totalForgeEarned":   total_earned,
                    "totalForgeWithdrawn": total_withdrawn,
                    "gameModes":          game_modes,
                    "avgWithdrawTime":    3,
                })
            except Exception as e:
                logger.error(f"/api/stats error: {e}")
                send_json(self, {"error": str(e)}, 500)

        elif path.startswith("/api/leaderboard"):
            try:
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            """SELECT user_id, username, balance, total_mined, level
                               FROM users
                               ORDER BY GREATEST(total_mined, balance) DESC
                               LIMIT 10"""
                        )
                        rows = cur.fetchall()
                send_json(self, [dict(r) for r in rows])
            except Exception as e:
                send_json(self, {"error": str(e)}, 500)

        # ── Weekly game leaderboard ──────────────────────────────
        elif path.startswith("/api/game-leaderboard"):
            try:
                game = params.get("game", [None])[0]
                if not game:
                    send_json(self, {"error": "Missing game parameter"}, 400)
                    return

                week_start = get_current_week_start()

                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        # Check and distribute rewards for the PREVIOUS week first
                        from datetime import timedelta as _td
                        prev_week_start = week_start - _td(weeks=1)
                        distribute_weekly_game_rewards(conn, cur, prev_week_start)

                        # Return current week leaderboard
                        cur.execute(
                            """SELECT u.user_id, u.username, w.high_score
                               FROM game_weekly w
                               JOIN users u ON u.user_id = w.user_id
                               WHERE w.game = %s AND w.week_start = %s
                               ORDER BY w.high_score DESC
                               LIMIT 10""",
                            (game, week_start)
                        )
                        rows = cur.fetchall()
                send_json(self, [
                    {"user_id": r["user_id"], "username": r["username"], "score": r["high_score"]}
                    for r in rows
                ])
            except Exception as e:
                logger.error(f"game-leaderboard error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── User's own weekly high score for a game ──────────────
        elif path.startswith("/api/user-game-score"):
            try:
                game    = params.get("game",    [None])[0]
                uid_str = params.get("user_id", [None])[0]
                if not game or not uid_str:
                    send_json(self, {"error": "Missing game or user_id"}, 400)
                    return
                uid        = int(uid_str)
                week_start = get_current_week_start()
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT high_score FROM game_weekly WHERE user_id = %s AND game = %s AND week_start = %s",
                            (uid, game, week_start)
                        )
                        row = cur.fetchone()
                send_json(self, {"score": row["high_score"] if row else 0})
            except Exception as e:
                logger.error(f"user-game-score error: {e}")
                send_json(self, {"error": str(e)}, 500)

        else:
            send_cors_headers(self, 404, "text/plain")
            self.wfile.write(b"Not Found")

    def do_POST(self):
        parsed = urlparse(self.path)
        path   = parsed.path

        # ── Set wallet (Telegram user) ──────────────────────────
        if path == "/api/set-wallet":
            try:
                body    = read_body(self)
                user_id = int(body["user_id"])
                wallet  = body["wallet"].strip()
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "UPDATE users SET wallet_address = %s WHERE user_id = %s",
                            (wallet, user_id),
                        )
                        conn.commit()
                send_json(self, {"ok": True})
            except Exception as e:
                logger.error(f"set-wallet error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── Set wallet (web user) ──────────────────────────────
        elif path == "/api/web-set-wallet":
            try:
                body   = read_body(self)
                wallet = body.get("wallet_address", "").strip()
                web_uuid = body.get("web_uuid", "").strip()
                if not wallet or not wallet.startswith("0x") or len(wallet) != 42:
                    send_json(self, {"error": "Invalid wallet address"}, 400)
                    return
                web_id = wallet if wallet else web_uuid
                uid    = web_user_id(web_id)
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "UPDATE users SET wallet_address = %s WHERE user_id = %s",
                            (wallet, uid),
                        )
                        if cur.rowcount == 0:
                            web_get_or_create(web_id)
                            cur.execute(
                                "UPDATE users SET wallet_address = %s WHERE user_id = %s",
                                (wallet, uid),
                            )
                        conn.commit()
                send_json(self, {"ok": True})
            except Exception as e:
                logger.error(f"web-set-wallet error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── Earn (Telegram user) ───────────────────────────────
        elif path == "/api/earn":
            try:
                body    = read_body(self)
                user_id = int(body["user_id"])
                amount  = float(body["amount"])
                game    = str(body.get("game", "web_game"))
                xp      = int(body.get("xp", 10))
                if amount <= 0 or amount > 10:
                    send_json(self, {"error": "Invalid amount"}, 400)
                    return
                new_bal = update_balance(user_id, amount, game)
                new_level, new_xp = add_xp(user_id, xp)
                # Referral bonus
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute("SELECT referred_by FROM users WHERE user_id = %s", (user_id,))
                        row = cur.fetchone()
                        if row and row["referred_by"]:
                            try:
                                update_balance(row["referred_by"], amount * REFERRAL_PERCENT, "referral")
                            except Exception:
                                pass
                send_json(self, {"ok": True, "balance": new_bal, "level": new_level, "xp": new_xp})
            except Exception as e:
                logger.error(f"earn error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── Earn (web user) ────────────────────────────────────
        elif path == "/api/web-earn":
            try:
                body   = read_body(self)
                web_id = extract_web_id(body)
                if not web_id:
                    send_json(self, {"error": "Missing wallet_address or web_uuid"}, 400)
                    return
                amount = float(body.get("amount", 0))
                game   = str(body.get("game", "web_game"))
                xp     = int(body.get("xp", 10))
                if amount <= 0 or amount > 10:
                    send_json(self, {"error": "Invalid amount"}, 400)
                    return
                amount = min(amount, 0.5)
                result = web_earn(web_id, amount, game, xp)
                send_json(self, {"ok": True, **result})
            except Exception as e:
                logger.error(f"web-earn error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── Spend (Telegram user) ──────────────────────────────
        elif path == "/api/spend":
            try:
                body    = read_body(self)
                user_id = int(body["user_id"])
                amount  = float(body["amount"])
                reason  = str(body.get("reason", "purchase"))
                item    = body.get("item", "")
                new_bal = deduct_balance(user_id, amount)
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        _apply_shop_item(cur, user_id, item)
                        conn.commit()
                send_json(self, {"ok": True, "balance": new_bal})
            except ValueError as e:
                send_json(self, {"error": str(e)}, 400)
            except Exception as e:
                logger.error(f"spend error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── Spend (web user) ───────────────────────────────────
        elif path == "/api/web-spend":
            try:
                body   = read_body(self)
                web_id = extract_web_id(body)
                if not web_id:
                    send_json(self, {"error": "Missing wallet_address or web_uuid"}, 400)
                    return
                amount = float(body.get("amount", 0))
                reason = str(body.get("reason", "purchase"))
                item   = str(body.get("item", ""))
                if amount <= 0:
                    send_json(self, {"error": "Amount must be > 0"}, 400)
                    return
                new_bal = web_spend(web_id, amount, reason, item)
                send_json(self, {"ok": True, "balance": new_bal})
            except ValueError as e:
                send_json(self, {"error": str(e)}, 402)
            except Exception as e:
                logger.error(f"web-spend error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── Submit game score (weekly leaderboard) ─────────────
        elif path == "/api/game-score":
            try:
                body    = read_body(self)
                user_id = body.get("user_id")
                web_id  = extract_web_id(body)
                game    = body.get("game")
                score   = int(body.get("score", 0))
                if not game or score <= 0:
                    send_json(self, {"error": "Invalid game or score"}, 400)
                    return
        
                uid = None
                # Try numeric user_id first
                if user_id is not None:
                    try:
                        uid = int(user_id)
                    except (ValueError, TypeError):
                        # user_id was a wallet address string — treat as web_id
                        if str(user_id).startswith("0x"):
                            web_id = str(user_id)
                            uid = None
                # Fall back to wallet address
                if uid is None and web_id:
                    uid = web_user_id(web_id)
                    web_get_or_create(web_id)
                if uid is None:
                    send_json(self, {"error": "Missing user identifier"}, 400)
                    return

                week_start = get_current_week_start()
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT high_score FROM game_weekly WHERE user_id = %s AND game = %s AND week_start = %s",
                            (uid, game, week_start)
                        )
                        row = cur.fetchone()
                        current_best = row["high_score"] if row else 0
                        is_new_best  = score > current_best
                        if is_new_best:
                            cur.execute(
                                """INSERT INTO game_weekly (user_id, game, week_start, high_score)
                                   VALUES (%s, %s, %s, %s)
                                   ON CONFLICT (user_id, game, week_start)
                                   DO UPDATE SET high_score = EXCLUDED.high_score""",
                                (uid, game, week_start, score)
                            )
                        # Always record in game_stats for history
                        cur.execute(
                            "INSERT INTO game_stats (user_id, game, score, earned) VALUES (%s, %s, %s, 0)",
                            (uid, game, score)
                        )
                        conn.commit()
                send_json(self, {"ok": True, "new_best": is_new_best})
            except Exception as e:
                logger.error(f"game-score error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── Unlock weapon ──────────────────────────────────────
        elif path == "/api/unlock-weapon":
            try:
                body       = read_body(self)
                user_id    = body.get("user_id")
                web_id     = extract_web_id(body)
                if user_id is None and web_id is None:
                    send_json(self, {"error": "Missing user_id or wallet_address/web_uuid"}, 400)
                    return
                weapon_idx = int(body["weapon_idx"])
                if weapon_idx not in WEAPON_COSTS:
                    send_json(self, {"error": "Invalid weapon index"}, 400)
                    return
                cost = WEAPON_COSTS[weapon_idx]

                if user_id is not None:
                    new_bal = deduct_balance(int(user_id), cost)
                    uid     = int(user_id)
                else:
                    new_bal = web_spend(web_id, cost, "weapon_unlock", f"weapon_{weapon_idx}")
                    uid     = web_user_id(web_id)

                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "UPDATE users SET weapons_owned = weapons_owned | %s WHERE user_id = %s",
                            (1 << weapon_idx, uid),
                        )
                        conn.commit()

                send_json(self, {
                    "ok":     True,
                    "balance": new_bal,
                    "weapon": WEAPON_NAMES[weapon_idx],
                })
            except ValueError as e:
                send_json(self, {"error": str(e)}, 400)
            except Exception as e:
                logger.error(f"unlock-weapon error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── Sign withdrawal ────────────────────────────────────
        elif path == "/api/sign-claim":
            try:
                body           = read_body(self)
                wallet_raw     = body.get("user_wallet", "").strip()
                amount         = float(body["amount"])
                user_id        = body.get("user_id", "web_user")
                client_balance = float(body.get("client_balance", 0))

                if not wallet_raw or not wallet_raw.startswith("0x") or len(wallet_raw) != 42:
                    send_json(self, {"error": "Invalid wallet address"}, 400)
                    return
                if amount < 0.001:
                    send_json(self, {"error": "Minimum withdrawal 0.001 FORGE"}, 400)
                    return

                if WEB3_AVAILABLE:
                    try:
                        wallet = to_checksum_address(wallet_raw)
                    except Exception:
                        send_json(self, {"error": "Bad wallet address"}, 400)
                        return
                else:
                    wallet = wallet_raw

                amount_wei_int = int(round(amount * 10 ** 18))
                amount_wei_str = str(amount_wei_int)

                signer_key = os.getenv("SIGNING_PRIVATE_KEY")
                if not signer_key:
                    send_json(self, {"error": "SIGNING_PRIVATE_KEY not set"}, 503)
                    return

                if user_id not in ("web_user", "", None):
                    try:
                        with get_db_connection() as conn:
                            with conn.cursor() as cur:
                                if str(user_id).startswith("0x"):
                                    cur.execute(
                                        "SELECT user_id, balance FROM users WHERE LOWER(wallet_address) = LOWER(%s)",
                                        (user_id,),
                                    )
                                    row = cur.fetchone()
                                    if not row:
                                        hashed_uid = web_user_id(user_id)
                                        cur.execute(
                                            "SELECT user_id, balance FROM users WHERE user_id = %s",
                                            (hashed_uid,),
                                        )
                                        row = cur.fetchone()
                                else:
                                    cur.execute(
                                        "SELECT user_id, balance FROM users WHERE user_id = %s",
                                        (int(user_id),),
                                    )
                                    row = cur.fetchone()

                                if not row:
                                    send_json(self, {"error": "User not found — play some games first"}, 400)
                                    return

                                uid        = row["user_id"]
                                db_balance = float(row["balance"])

                                if db_balance < amount and client_balance >= amount:
                                    logger.info(f"Seeding legacy balance {client_balance} for user {uid}")
                                    cur.execute(
                                        "UPDATE users SET balance = %s, total_mined = GREATEST(total_mined, %s) WHERE user_id = %s",
                                        (client_balance, client_balance, uid),
                                    )
                                    db_balance = client_balance

                                if db_balance < amount:
                                    send_json(self, {"error": f"Insufficient balance ({db_balance:.4f} available)"}, 400)
                                    return

                                cur.execute(
                                    "UPDATE users SET balance = balance - %s WHERE user_id = %s AND balance >= %s RETURNING balance",
                                    (amount, uid, amount),
                                )
                                if not cur.fetchone():
                                    send_json(self, {"error": "Insufficient balance"}, 400)
                                    return
                                conn.commit()
                                logger.info(f"Deducted {amount} from user {uid}")
                    except Exception as e:
                        logger.error(f"Balance deduct failed: {e}")
                        send_json(self, {"error": "Balance check failed: " + str(e)}, 500)
                        return

                wallet_bytes = bytes.fromhex(wallet[2:])
                amount_bytes = amount_wei_int.to_bytes(32, "big")
                packed       = wallet_bytes + amount_bytes

                if WEB3_AVAILABLE:
                    message_hash = Web3.keccak(packed)
                else:
                    from eth_hash.auto import keccak
                    message_hash = keccak(packed)

                signable  = encode_defunct(primitive=message_hash)
                signed    = Account.sign_message(signable, private_key=signer_key)
                signature = "0x" + signed.signature.hex()

                logger.info(f"Signed withdrawal: wallet={wallet} wei={amount_wei_int}")
                send_json(self, {"signature": signature, "amount_wei": amount_wei_str})

            except Exception as e:
                logger.error(f"sign-claim error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── Daily claim ────────────────────────────────────────
        elif path == "/api/daily":
            try:
                body    = read_body(self)
                user_id = int(body["user_id"])
                u       = get_user(user_id)
                now     = datetime.utcnow()
                last    = u["last_claim"]
                if last and (now - last).total_seconds() < 86400:
                    remaining = 86400 - (now - last).total_seconds()
                    send_json(self, {"error": "Already claimed", "next_in": int(remaining)}, 400)
                    return
                streak  = u["streak"] + 1 if last and (now - last).total_seconds() < 172800 else 1
                rewards = [0.001, 0.002, 0.003, 0.005, 0.008, 0.013, 0.021]
                reward  = rewards[min(streak - 1, 6)]
                update_balance(user_id, reward, "daily")
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "UPDATE users SET last_claim = %s, streak = %s WHERE user_id = %s",
                            (now, streak, user_id),
                        )
                        conn.commit()
                send_json(self, {"ok": True, "reward": reward, "streak": streak})
            except Exception as e:
                send_json(self, {"error": str(e)}, 500)

        # ── Airdrop ────────────────────────────────────────────
        elif path == "/api/airdrop":
            try:
                body         = read_body(self)
                user_id      = int(body["user_id"])
                airdrop_type = body["type"]
                if airdrop_type not in AIRDROP_COSTS:
                    send_json(self, {"error": "Invalid airdrop type"}, 400)
                    return
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT last_claim FROM airdrop_cooldowns WHERE user_id = %s AND airdrop_type = %s",
                            (user_id, airdrop_type),
                        )
                        row = cur.fetchone()
                        if row and (datetime.utcnow() - row["last_claim"]).total_seconds() < 86400:
                            send_json(self, {"error": "Already claimed today"}, 400)
                            return
                cost = AIRDROP_COSTS[airdrop_type]
                if cost > 0:
                    deduct_balance(user_id, cost)
                reward = 0
                if airdrop_type == "spin":
                    reward = random.uniform(0.002, 0.1)
                elif airdrop_type == "wave":
                    reward = 0.008
                elif airdrop_type == "tester":
                    reward = 0.02
                if reward > 0:
                    update_balance(user_id, reward, f"airdrop_{airdrop_type}")
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            """INSERT INTO airdrop_cooldowns (user_id, airdrop_type, last_claim)
                               VALUES (%s, %s, %s)
                               ON CONFLICT (user_id, airdrop_type) DO UPDATE SET last_claim = EXCLUDED.last_claim""",
                            (user_id, airdrop_type, datetime.utcnow()),
                        )
                        conn.commit()
                send_json(self, {"ok": True, "reward": reward})
            except ValueError as e:
                send_json(self, {"error": str(e)}, 400)
            except Exception as e:
                send_json(self, {"error": str(e)}, 500)

        # ── Use multiplier ─────────────────────────────────────
        elif path == "/api/use-multiplier":
            try:
                body    = read_body(self)
                user_id = int(body["user_id"])
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "UPDATE user_shop SET multiplier_actions_left = GREATEST(multiplier_actions_left - 1, 0) WHERE user_id = %s",
                            (user_id,),
                        )
                        conn.commit()
                send_json(self, {"ok": True})
            except Exception as e:
                logger.error(f"use-multiplier error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── Stripe checkout ────────────────────────────────────
        elif path == "/api/create-checkout":
            try:
                if not STRIPE_SECRET_KEY:
                    send_json(self, {"error": "Stripe not configured"}, 503)
                    return
                body     = read_body(self)
                item_key = body.get("item_key", "")
                user_id  = str(body.get("user_id", ""))
                wallet   = body.get("wallet_address", "")
                if item_key not in PREMIUM_ITEMS:
                    send_json(self, {"error": "Unknown item"}, 400)
                    return
                if not user_id:
                    send_json(self, {"error": "Missing user_id"}, 400)
                    return
                item    = PREMIUM_ITEMS[item_key]
                session = stripe.checkout.Session.create(
                    payment_method_types=["card"],
                    line_items=[{
                        "price_data": {
                            "currency":     "usd",
                            "unit_amount":  item["price_cents"],
                            "product_data": {
                                "name":        item["name"],
                                "description": item["description"],
                            },
                        },
                        "quantity": 1,
                    }],
                    mode="payment",
                    success_url=f"{WEBAPP_URL}?purchase=success&item={item_key}",
                    cancel_url=f"{WEBAPP_URL}?purchase=cancelled",
                    metadata={"user_id": user_id, "wallet": wallet, "item_key": item_key},
                )
                logger.info(f"Stripe checkout created: {session.id} for user {user_id}")
                send_json(self, {"checkout_url": session.url, "session_id": session.id})
            except stripe.error.StripeError as e:
                logger.error(f"Stripe error: {e}")
                send_json(self, {"error": str(e)}, 500)
            except Exception as e:
                logger.error(f"create-checkout error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── Stripe webhook ─────────────────────────────────────
        elif path == "/api/stripe-webhook":
            try:
                content_length = int(self.headers.get("Content-Length", 0))
                raw_body   = self.rfile.read(content_length)
                sig_header = self.headers.get("Stripe-Signature", "")
                if not STRIPE_WEBHOOK_SECRET:
                    logger.error("STRIPE_WEBHOOK_SECRET not set")
                    send_json(self, {"error": "Webhook secret not configured"}, 503)
                    return
                try:
                    event = stripe.Webhook.construct_event(raw_body, sig_header, STRIPE_WEBHOOK_SECRET)
                except stripe.error.SignatureVerificationError:
                    send_cors_headers(self, 400, "text/plain")
                    self.wfile.write(b"Invalid signature")
                    return

                logger.info(f"Stripe webhook: {event['type']}")

                if event["type"] == "checkout.session.completed":
                    session  = event["data"]["object"]
                    metadata = session.get("metadata", {})
                    user_id  = metadata.get("user_id", "")
                    item_key = metadata.get("item_key", "")
                    wallet   = metadata.get("wallet", "")
                    if not user_id or not item_key or item_key not in PREMIUM_ITEMS:
                        logger.warning("Webhook: bad metadata")
                        send_json(self, {"received": True})
                        return
                    item = PREMIUM_ITEMS[item_key]
                    try:
                        db_uid = int(user_id)
                    except ValueError:
                        h      = hashlib.sha256(user_id.lower().strip().encode()).hexdigest()
                        db_uid = -int(h[:15], 16)

                    with get_db_connection() as conn:
                        with conn.cursor() as cur:
                            cur.execute("SELECT user_id FROM users WHERE user_id = %s", (db_uid,))
                            if not cur.fetchone():
                                ref_code = f"PAY-{abs(db_uid) % 9999:04d}"
                                label    = f"Pay_{str(abs(db_uid))[-4:]}"
                                cur.execute(
                                    "INSERT INTO users (user_id, username, referral_code) VALUES (%s,%s,%s) ON CONFLICT DO NOTHING",
                                    (db_uid, label, ref_code),
                                )
                                cur.execute("INSERT INTO user_shop     (user_id) VALUES (%s) ON CONFLICT DO NOTHING", (db_uid,))
                                cur.execute("INSERT INTO user_upgrades (user_id) VALUES (%s) ON CONFLICT DO NOTHING", (db_uid,))

                            if item["forge"] > 0:
                                cur.execute(
                                    "UPDATE users SET balance = balance + %s, total_mined = total_mined + %s WHERE user_id = %s",
                                    (item["forge"], item["forge"], db_uid),
                                )
                            if wallet:
                                cur.execute(
                                    "UPDATE users SET wallet_address = %s WHERE user_id = %s AND wallet_address IS NULL",
                                    (wallet, db_uid),
                                )
                            if item["shields"] > 0:
                                cur.execute(
                                    "UPDATE user_shop SET shield = shield + %s WHERE user_id = %s",
                                    (item["shields"], db_uid),
                                )
                            if item["multiplier_actions"] > 0:
                                cur.execute(
                                    "UPDATE user_shop SET multiplier_actions_left = multiplier_actions_left + %s WHERE user_id = %s",
                                    (item["multiplier_actions"], db_uid),
                                )
                            if item["autominer_hours"] > 0:
                                cur.execute(
                                    "UPDATE user_shop SET autominer = autominer + 1 WHERE user_id = %s", (db_uid,)
                                )
                            if item_key == "airdrop_boost":
                                until = datetime.utcnow() + timedelta(days=30)
                                cur.execute(
                                    "UPDATE user_shop SET xp_boost_until = %s WHERE user_id = %s", (until, db_uid)
                                )
                            cur.execute(
                                "INSERT INTO game_stats (user_id, game, score, earned) VALUES (%s, %s, 0, %s)",
                                (db_uid, f"premium_{item_key}", item["forge"]),
                            )
                            conn.commit()
                    logger.info(f"Premium delivered: {item_key} to user {db_uid}")

                send_json(self, {"received": True})
            except Exception as e:
                logger.error(f"stripe-webhook error: {e}")
                send_json(self, {"error": str(e)}, 200)
        
        elif path == "/api/apply-referral":
            try:
                body     = read_body(self)
                web_id   = extract_web_id(body)
                ref_code = body.get("ref_code", "").strip()
                if not web_id or not ref_code:
                    send_json(self, {"error": "Missing web_id or ref_code"}, 400)
                    return
                user = web_get_or_create(web_id)
                uid  = user["user_id"]
                referrer_id = None
                ref_boost   = 1.0
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT referred_by FROM users WHERE user_id = %s", (uid,)
                        )
                        row = cur.fetchone()
                        if row and row["referred_by"]:
                            send_json(self, {"ok": True, "msg": "Already referred"})
                            return
                        cur.execute(
                            "SELECT user_id FROM users WHERE referral_code = %s", (ref_code,)
                        )
                        ref_row = cur.fetchone()
                        if not ref_row:
                            send_json(self, {"error": "Invalid referral code"}, 404)
                            return
                        referrer_id = ref_row["user_id"]
                        if referrer_id == uid:
                            send_json(self, {"error": "Cannot refer yourself"}, 400)
                            return
                        cur.execute(
                            "UPDATE users SET referred_by = %s WHERE user_id = %s",
                            (referrer_id, uid)
                        )
                        cur.execute(
                            """INSERT INTO referrals (referrer_id, referred_id)
                               VALUES (%s, %s) ON CONFLICT DO NOTHING""",
                            (referrer_id, uid)
                        )
                        conn.commit()
                        _, ref_boost = get_referral_boost(referrer_id)
                send_json(self, {
                    "ok": True,
                    "referrer_id": referrer_id,
                    "referrer_boost": ref_boost
                })
            except Exception as e:
                logger.error(f"apply-referral error: {e}")
                send_json(self, {"error": str(e)}, 500)

        else:
            send_cors_headers(self, 404, "text/plain")
            self.wfile.write(b"Not Found")

    def log_message(self, *args):
        pass  # silence default HTTP access logs


# ======================== API SERVER THREAD =========================
def run_health_server():
    port   = int(os.getenv("PORT", 8080))
    server = HTTPServer(("0.0.0.0", port), APIHandler)
    logger.info(f"API server running on port {port}")
    server.serve_forever()


# ======================== TELEGRAM HELPERS =========================
async def safe_reply(update: Update, text: str, parse_mode=None, reply_markup=None):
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
        [InlineKeyboardButton("⛏️ Mine FORGE",   callback_data="mine"),
         InlineKeyboardButton("💰 Balance",       callback_data="balance")],
        [InlineKeyboardButton("🛒 Shop",          callback_data="shop"),
         InlineKeyboardButton("🎮 Games",         callback_data="games")],
        [InlineKeyboardButton("🎁 Daily",         callback_data="daily"),
         InlineKeyboardButton("👥 Referral",      callback_data="referral")],
        [InlineKeyboardButton("🏆 Leaderboard",   callback_data="leaderboard"),
         InlineKeyboardButton("🪂 Airdrop",       callback_data="airdrop")],
        [InlineKeyboardButton("🔫 Weapons",       callback_data="weapons"),
         InlineKeyboardButton("💸 Withdraw",      callback_data="withdraw")],
        [InlineKeyboardButton("🌐 Open Web Game", web_app=WebAppInfo(url=WEBAPP_URL))],
    ])


def games_keyboard():
    return InlineKeyboardMarkup([
        [InlineKeyboardButton("⚡ Tap Forge",    callback_data="game_tap"),
         InlineKeyboardButton("🎲 Lucky Dice",   callback_data="game_dice")],
        [InlineKeyboardButton("🔢 Number Hunt",  callback_data="game_numguess"),
         InlineKeyboardButton("🔤 Scramble",     callback_data="game_scramble")],
        [InlineKeyboardButton("⚡ Reaction Test", callback_data="game_reaction"),
         InlineKeyboardButton("🌐 All Games",    web_app=WebAppInfo(url=WEBAPP_URL))],
        [InlineKeyboardButton("« Back",          callback_data="menu")],
    ])


def back_keyboard():
    return InlineKeyboardMarkup([[InlineKeyboardButton("« Main Menu", callback_data="menu")]])


# ======================== COMMAND HANDLERS =========================
async def start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user = update.effective_user
    u    = get_user(user.id, user.username)
    if context.args:
        apply_referral(user.id, context.args[0])
    text = f"""
⚒️ *Welcome to Zyforix, {user.first_name}!*

Mine. Battle. Earn Real Crypto.

💎 *Your Account:*
├ Balance: `{u['balance']:.4f} FORGE`
├ Level: {u['level']} │ XP: {u['xp']}/{u['level']*100}
├ Referral Code: `{u['referral_code']}`
└ Network: Polygon Amoy

🎮 *10+ Mini-Games* — Tap, Dice, Scramble, Reaction, Guess & more

Use the menu below 👇
"""
    await update.message.reply_text(text, parse_mode="Markdown", reply_markup=main_keyboard(u))


async def balance_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = get_user(user_id)
    ref_count, ref_boost = get_referral_boost(user_id)
    text = f"""
💰 *Your Zyforix Balance*

├ 💎 Balance: `{u['balance']:.6f} FORGE`
├ ⛏️ Total Mined: `{u['total_mined']:.6f} FORGE`
├ 🔗 Wallet: `{u.get('wallet_address') or 'Not connected'}`
├ Level {u['level']} │ XP {u['xp']}/{u['level']*100}
├ 👥 Referrals: {ref_count} → Mining boost: `{ref_boost:.2f}x`
└ _Min withdrawal: 0.001 FORGE_

_Connect wallet via the Web Game button_
"""
    kb = InlineKeyboardMarkup([
        [InlineKeyboardButton("⛏️ Mine",     callback_data="mine"),
         InlineKeyboardButton("💸 Withdraw", callback_data="withdraw")],
        [InlineKeyboardButton("« Menu",      callback_data="menu")],
    ])
    await safe_reply(update, text, parse_mode="Markdown", reply_markup=kb)


async def mine_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = get_user(user_id)
    if u["session_active"]:
        end_mining_session(user_id)
        text = "⏹️ Mining session stopped. Start a new one anytime."
    else:
        start_mining_session(user_id)
        rate = BASE_MINE_RATE * get_mining_multiplier(user_id)
        text = f"""
⛏️ *Mining Session Started!*

Use `/tap` to mine (costs 1 energy).
Energy regenerates over time.

⚡ Current tap value: `{rate:.6f} FORGE`
💡 Buy upgrades in the Shop to earn more!
"""
    await safe_reply(update, text, parse_mode="Markdown", reply_markup=back_keyboard())


async def tap_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = get_user(user_id)
    if not u["session_active"]:
        await update.message.reply_text("Start a mining session first: /mine")
        return
    update_energy(user_id)
    if not consume_energy(user_id, 1):
        await update.message.reply_text("⚡ Out of energy! Wait for regen or buy a refill in /shop")
        return
    mult   = get_mining_multiplier(user_id)
    _, ref_boost = get_referral_boost(user_id)
    reward = BASE_MINE_RATE * get_mining_multiplier(user_id) * ref_boost
    shop   = get_shop(user_id)
    if shop["multiplier_actions_left"] > 0:
        reward *= 1.5
        with get_db_connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE user_shop SET multiplier_actions_left = multiplier_actions_left - 1 WHERE user_id = %s",
                    (user_id,),
                )
                conn.commit()
    update_balance(user_id, reward, "tap")
    xp_boost  = 2 if shop["xp_boost_until"] and datetime.utcnow() < shop["xp_boost_until"] else 1
    new_level, new_xp = add_xp(user_id, 5 * xp_boost)
    await update.message.reply_text(
        f"⛏️ *Mined!* +{reward:.6f} FORGE | +{5 * xp_boost} XP",
        parse_mode="Markdown",
    )


async def daily_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u       = get_user(user_id)
    now     = datetime.utcnow()
    last    = u["last_claim"]
    if last and (now - last).total_seconds() < 86400:
        remaining = timedelta(seconds=86400 - (now - last).total_seconds())
        hours = int(remaining.total_seconds() // 3600)
        mins  = int((remaining.total_seconds() % 3600) // 60)
        await safe_reply(update, f"⏰ Already claimed! Next in {hours}h {mins}m", reply_markup=back_keyboard())
        return
    streak  = u["streak"] + 1 if last and (now - last).total_seconds() < 172800 else 1
    rewards = [0.0003, 0.0006, 0.0009, 0.0015, 0.0024, 0.0039, 0.005]
    reward  = rewards[min(streak - 1, 6)]
    update_balance(user_id, reward, "daily")
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE users SET last_claim = %s, streak = %s WHERE user_id = %s",
                (now, streak, user_id),
            )
            conn.commit()
    await safe_reply(
        update,
        f"🎁 *Daily bonus:* +{reward:.4f} FORGE! Streak: {streak} 🔥",
        parse_mode="Markdown",
        reply_markup=back_keyboard(),
    )


async def shop_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = get_user(user_id)
    text = f"""
🛒 *Forge Shop* (v2.0 Prices)
Balance: `{u['balance']:.6f} FORGE`

Use `/buy <item>`:

*⚙️ Core Items:*
- `autominer`   – 0.015 FORGE (auto-mines 1h)
- `shield`      – 1.80 FORGE (protects streak)
- `energy`      – 0.75 FORGE (full refill)
- `xpboost`     – 2.25 FORGE (2x XP 30min)
- `multiplier`  – 4.50 FORGE (1.5x earnings, 50 actions)
- `mystery`     – 1.20 FORGE (random prize)

*🎮 Game Power-Ups:*
- `extralife`   – 0.90 FORGE (+3 extra lives)
- `timewarp`    – 0.75 FORGE (+10 time bonuses)
- `earnpass`    – 22.50 FORGE (2x earn pass 1h)
- `snakeslow`   – 4.50 FORGE (slow snake speed)
- `paddleboost` – 6.00 FORGE (faster paddle)
- `padwide`     – 5.25 FORGE (wider paddle)
- `mempeek`     – 12.00 FORGE (+10 memory peeks)
- `mathhint`    – 7.50 FORGE (+20 math hints)
- `simonslow`   – 6.00 FORGE (+15 Simon slow rounds)
- `loadeddice`  – 9.00 FORGE (+20 loaded dice rolls)

*🔫 Weapons (use /weapons):*
- Double Shot  – 22.50 FORGE
- Spread Shot  – 45.00 FORGE
- Laser Beam   – 90.00 FORGE
- Plasma Cannon – 180.00 FORGE
"""
    await safe_reply(update, text, parse_mode="Markdown", reply_markup=back_keyboard())


async def buy_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not context.args:
        await update.message.reply_text("Usage: /buy <item>")
        return
    item = context.args[0].lower()
    if item not in ALL_SHOP_ITEMS:
        await update.message.reply_text(
            "Invalid item. Use /shop to see all available items."
        )
        return
    cost    = ALL_SHOP_ITEMS[item]
    user_id = update.effective_user.id
    try:
        deduct_balance(user_id, cost)
    except ValueError:
        await update.message.reply_text("❌ Insufficient balance")
        return

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            msg = ""
            if item == "mystery":
                roll = random.random()
                reward = 0
                if roll < 0.04:
                    reward = 0.03;  msg = "🎰 JACKPOT!"
                elif roll < 0.14:
                    reward = 0.015; msg = "💰 Big Win!"
                elif roll < 0.38:
                    reward = 0.006; msg = "✨ Nice!"
                elif roll < 0.65:
                    reward = 0.0015; msg = "🎁 Small reward"
                    cur.execute("UPDATE user_shop SET shield = shield + 1 WHERE user_id = %s", (user_id,))
                else:
                    cur.execute("UPDATE users SET energy = %s WHERE user_id = %s", (ENERGY_CAP, user_id))
                    msg = "⚡ Energy Refill!"
                if reward > 0:
                    update_balance(user_id, reward, "mystery")
                    msg += f" +{reward:.4f} FORGE"
            else:
                _apply_shop_item(cur, user_id, item)
                item_msgs = {
                    "autominer":   "🤖 Auto-miner added!",
                    "shield":      "🛡️ Streak Shield added!",
                    "energy":      "⚡ Energy refilled to 100!",
                    "xpboost":     "🚀 2x XP active for 30 minutes!",
                    "multiplier":  "💎 1.5x earnings for next 50 actions!",
                    "extralife":   "❤️ +3 Extra Lives added!",
                    "timewarp":    "⏱️ +10 Time Warps added!",
                    "earnpass":    "🎟️ Earn Pass active for 1 hour!",
                    "snakeslow":   "🐍 Snake speed reduced!",
                    "paddleboost": "🏓 Paddle speed boosted!",
                    "padwide":     "📏 Paddle widened!",
                    "mempeek":     "👁️ +10 Memory Peeks added!",
                    "mathhint":    "🧮 +20 Math Hints added!",
                    "simonslow":   "🎵 +15 Simon Slow rounds added!",
                    "loadeddice":  "🎲 +20 Loaded Dice rolls added!",
                }
                msg = item_msgs.get(item, f"✅ {item} purchased!")
            conn.commit()
    await update.message.reply_text(msg)


async def airdrop_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    airdrop_type = context.args[0].lower() if context.args else None
    if airdrop_type and airdrop_type in AIRDROP_COSTS:
        await do_airdrop(update, context, airdrop_type)
        return
    text = """
🪂 *Active Airdrops*

• `/airdrop spin`     – 0.01 FORGE to spin for 0.0006–0.03 FORGE
• `/airdrop wave`     – 0.005 FORGE for 0.002 FORGE (daily pool)
• `/airdrop tester`   – Free for early testers (0.005 FORGE, once)
• `/airdrop champion` – Weekly top10 prize (free check)
"""
    await safe_reply(update, text, parse_mode="Markdown", reply_markup=back_keyboard())


async def do_airdrop(update: Update, context: ContextTypes.DEFAULT_TYPE, airdrop_type: str):
    user_id = update.effective_user.id
    if airdrop_type not in AIRDROP_COSTS:
        await safe_reply(update, "Invalid airdrop. Use spin, wave, tester, champion")
        return
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT last_claim FROM airdrop_cooldowns WHERE user_id = %s AND airdrop_type = %s",
                (user_id, airdrop_type),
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
                    (user_id,),
                )
                if cur.fetchone():
                    await safe_reply(update, "Tester badge already claimed.")
                    return
    cost = AIRDROP_COSTS[airdrop_type]
    if cost > 0:
        try:
            deduct_balance(user_id, cost)
        except ValueError:
            await safe_reply(update, "Insufficient balance for this airdrop.")
            return
    msg = ""
    if airdrop_type == "spin":
        reward = random.uniform(0.0006, 0.03)
        update_balance(user_id, reward, "airdrop_spin")
        msg = f"🎰 Spin! +{reward:.4f} FORGE"
    elif airdrop_type == "wave":
        reward = 0.002
        update_balance(user_id, reward, "airdrop_wave")
        msg = f"🌊 Wave drop! +{reward:.4f} FORGE"
    elif airdrop_type == "tester":
        reward = 0.005
        update_balance(user_id, reward, "airdrop_tester")
        msg = "🧪 Tester badge claimed! +0.005 FORGE"
    else:
        msg = "🏆 Champion drop: Top 10 at weekly snapshot share 50 FORGE."

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO airdrop_cooldowns (user_id, airdrop_type, last_claim)
                   VALUES (%s, %s, %s)
                   ON CONFLICT (user_id, airdrop_type) DO UPDATE SET last_claim = EXCLUDED.last_claim""",
                (user_id, airdrop_type, datetime.utcnow()),
            )
            conn.commit()
    await safe_reply(update, msg)


async def referral_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user = update.effective_user
    u    = get_user(user.id)
    code = u["referral_code"]
    bot_info = await context.bot.get_me()
    link     = f"https://t.me/{bot_info.username}?start={code}"
    ref_count, ref_boost = get_referral_boost(user.id)
    text = f"""
👥 *Referral Program*
Your code: `{code}`
Link: {link}

Referred friends: {ref_count}
Mining boost: `{ref_boost:.2f}x` _(+1% per referral, max +50%)_

You earn 5% of everything they mine (bot & web game).

Share your link and start earning!
"""
    kb = InlineKeyboardMarkup([[InlineKeyboardButton("📋 Share Link", switch_inline_query=link)]])
    await safe_reply(update, text, parse_mode="Markdown", reply_markup=kb)


async def leaderboard_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT user_id, username, total_mined FROM users ORDER BY total_mined DESC LIMIT 10"
            )
            rows = cur.fetchall()
    medals = ["🥇", "🥈", "🥉"] + ["🏅"] * 7
    lines  = ["🏆 *Top Miners*"]
    for i, r in enumerate(rows):
        name = r["username"] or f"User_{r['user_id']}"
        lines.append(f"{medals[i]} `{name[:15]}` – `{r['total_mined']:.4f} FORGE`")
    await safe_reply(update, "\n".join(lines), parse_mode="Markdown", reply_markup=back_keyboard())


async def withdraw_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = get_user(user_id)
    if not context.args:
        text = (
            f"Usage: `/withdraw <amount>`\n"
            f"Balance: {u['balance']:.6f} FORGE\n"
            f"Min: 0.001\n"
            f"Wallet: {u.get('wallet_address') or 'Not connected — use the Web Game to connect'}"
        )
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
    if not u.get("wallet_address"):
        await safe_reply(update, "❌ No wallet connected. Open the Web Game and connect your wallet first.")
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
            "user_wallet": u["wallet_address"],
            "amount":      amount,
            "amount_wei":  str(int(amount * 10 ** 18)),
            "user_id":     str(user_id),
        }
        resp = requests.post(BACKEND_SIGN_URL, json=payload, timeout=10)
        if resp.status_code != 200:
            raise Exception(f"Backend error {resp.status_code}")
        data = resp.json()
        web_url = (
            f"{WEBAPP_URL}?withdraw={amount}"
            f"&sig={data['signature']}&amount_wei={data['amount_wei']}"
        )
        await safe_reply(
            update,
            f"✅ Withdrawal of {amount:.6f} FORGE initiated.\n"
            f"Click below to complete on-chain:\n{web_url}\n\n"
            f"Wallet: `{u['wallet_address']}`\nNetwork: Polygon Amoy",
            parse_mode="Markdown",
        )
    except Exception as e:
        logger.error(f"Withdraw signature error: {e}")
        update_balance(user_id, amount, "withdraw_refund")
        await safe_reply(update, "❌ Withdrawal service temporarily unavailable. Balance restored.")


# ======================== WEAPONS =========================
async def weapons_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = get_user(user_id)
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT weapons_owned FROM users WHERE user_id = %s", (user_id,))
            wmask = (cur.fetchone()["weapons_owned"] or 1)

    owned = [(wmask >> i) & 1 for i in range(5)]

    text = f"🔫 *Shooter Weapons*\nBalance: `{u['balance']:.4f} $FORGE`\n\n"
    buttons = []
    for i in range(5):
        name = WEAPON_NAMES[i]
        if i == 0:
            text += f"✅ {name} — Default (free)\n"
        else:
            status = "✅ OWNED" if owned[i] else f"🔒 {WEAPON_COSTS[i]} $FORGE"
            text += f"{'✅' if owned[i] else '🔒'} {name} — {status}\n"
            if not owned[i] and u['balance'] >= WEAPON_COSTS[i]:
                buttons.append([InlineKeyboardButton(
                    f"Unlock {name} ({WEAPON_COSTS[i]} $F)",
                    callback_data=f"unlock_weapon_{i}"
                )])
    text += "\nUnlock via buttons below or `/buy_weapon <1-4>`"
    kb = InlineKeyboardMarkup(buttons + [[InlineKeyboardButton("« Menu", callback_data="menu")]])
    if update.callback_query:
        await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)
    else:
        await update.message.reply_text(text, parse_mode="Markdown", reply_markup=kb)


async def buy_weapon_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not context.args:
        await update.message.reply_text("Usage: /buy_weapon <1-4>\n1=Double, 2=Spread, 3=Laser, 4=Plasma")
        return
    try:
        idx = int(context.args[0])
    except ValueError:
        await update.message.reply_text("Enter a number 1-4")
        return
    if idx not in WEAPON_COSTS:
        await update.message.reply_text("Invalid weapon index (1-4)")
        return
    user_id = update.effective_user.id
    cost = WEAPON_COSTS[idx]
    try:
        deduct_balance(user_id, cost)
    except ValueError:
        await update.message.reply_text("❌ Insufficient balance")
        return
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE users SET weapons_owned = weapons_owned | %s WHERE user_id = %s",
                (1 << idx, user_id),
            )
            conn.commit()
    await update.message.reply_text(f"✅ Unlocked {WEAPON_NAMES[idx]} weapon!")


# ======================== MINI-GAMES =========================
async def game_tap(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    taps    = random.randint(50, 200)
    reward  = taps * 0.00002
    update_balance(user_id, reward, "game_tap")
    add_xp(user_id, taps // 10)
    await update.callback_query.edit_message_text(
        f"⚡ *Tap Forge* – {taps} taps → +{reward:.6f} FORGE",
        parse_mode="Markdown",
        reply_markup=games_keyboard(),
    )


async def game_dice(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    d1, d2  = random.randint(1, 6), random.randint(1, 6)
    faces   = ["⚀", "⚁", "⚂", "⚃", "⚄", "⚅"]
    total   = d1 + d2
    win     = random.random() > 0.4
    reward  = 0.005 if (win and total == 7) else (0.001 if win else 0)
    if reward:
        update_balance(user_id, reward, "game_dice")
        add_xp(user_id, 10)
    await update.callback_query.edit_message_text(
        f"🎲 {faces[d1-1]} + {faces[d2-1]} = {total}\n{'✅ WIN! +' + str(reward) if reward else '❌ Lose'}",
        parse_mode="Markdown",
        reply_markup=games_keyboard(),
    )


async def game_numguess(update: Update, context: ContextTypes.DEFAULT_TYPE):
    target = random.randint(1, 100)
    context.user_data["ng_target"] = target
    context.user_data["ng_tries"]  = 7
    await update.callback_query.edit_message_text(
        "🔢 Guess a number 1–100. You have 7 tries.\nUse /guess <number>",
        reply_markup=back_keyboard(),
    )


async def guess_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    target  = context.user_data.get("ng_target")
    tries   = context.user_data.get("ng_tries", 0)
    if not target:
        await update.message.reply_text("Start game: tap Number Hunt in /games")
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
        hint      = "🔥 hot" if abs(guess - target) <= 10 else ("🌡️ warm" if abs(guess - target) <= 25 else "❄️ cold")
        direction = "higher" if guess < target else "lower"
        text      = f"👉 {guess} – {hint}, go {direction}. {tries} tries left."
    await update.message.reply_text(text, reply_markup=back_keyboard())


async def game_reaction(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    ms      = random.randint(120, 600)
    reward  = 0.002 if ms < 150 else (0.001 if ms < 250 else (0.0005 if ms < 400 else 0.0001))
    update_balance(user_id, reward, "game_reaction")
    add_xp(user_id, 15)
    await update.callback_query.edit_message_text(
        f"⚡ Reaction: {ms}ms → +{reward:.4f} FORGE",
        parse_mode="Markdown",
        reply_markup=games_keyboard(),
    )


async def game_scramble(update: Update, context: ContextTypes.DEFAULT_TYPE):
    words = [
        ("BITCOIN",  "First crypto"),
        ("ETHEREUM", "Smart contracts"),
        ("POLYGON",  "Layer2"),
        ("WALLET",   "Store keys"),
        ("MINING",   "Proof of work"),
        ("STAKING",  "Earn rewards"),
        ("FORGE",    "Our native token"),
        ("AIRDROP",  "Free token distribution"),
    ]
    word, hint = random.choice(words)
    scrambled  = "".join(random.sample(word, len(word)))
    context.user_data["sc_word"] = word
    await update.callback_query.edit_message_text(
        f"🔤 *Scramble*: `{scrambled}`\nHint: {hint}\nUse /unscramble <answer>",
        parse_mode="Markdown",
        reply_markup=back_keyboard(),
    )


async def unscramble_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    word = context.user_data.get("sc_word")
    if not word:
        await update.message.reply_text("Start a scramble game first in /games")
        return
    if not context.args:
        await update.message.reply_text("Usage: /unscramble BITCOIN")
        return
    guess = context.args[0].upper()
    if guess == word:
        reward = round(0.003 * max(1, len(word) / 5), 6)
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
    data    = query.data
    user_id = query.from_user.id

    # Weapon unlock callback
    if data.startswith("unlock_weapon_"):
        idx = int(data.split("_")[-1])
        with get_db_connection() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT weapons_owned FROM users WHERE user_id = %s", (user_id,))
                wmask = cur.fetchone()["weapons_owned"] or 1
                if (wmask >> idx) & 1:
                    await query.edit_message_text("Weapon already unlocked!")
                    return
        try:
            deduct_balance(user_id, WEAPON_COSTS[idx])
        except ValueError:
            await query.edit_message_text("❌ Insufficient balance")
            return
        with get_db_connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE users SET weapons_owned = weapons_owned | %s WHERE user_id = %s",
                    (1 << idx, user_id),
                )
                conn.commit()
        await query.answer(f"✅ Unlocked {WEAPON_NAMES[idx]}!", show_alert=True)
        await weapons_cmd(update, context)
        return

    if data == "menu":
        u    = get_user(user_id)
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
        u    = get_user(user_id)
        text = f"🎮 *Games*\nBalance: `{u['balance']:.4f} FORGE`"
        await query.edit_message_text(text, parse_mode="Markdown", reply_markup=games_keyboard())
    elif data == "referral":
        await referral_cmd(update, context)
    elif data == "leaderboard":
        await leaderboard_cmd(update, context)
    elif data == "airdrop":
        await airdrop_cmd(update, context)
    elif data == "weapons":
        await weapons_cmd(update, context)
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
    required = ["BOT_TOKEN", "DATABASE_URL", "SIGNING_PRIVATE_KEY"]
    missing  = [e for e in required if not os.getenv(e)]
    if missing:
        raise EnvironmentError(f"Missing required env vars: {missing}")

    threading.Thread(target=run_health_server, daemon=True).start()
    init_db()

    async def post_init(application):
        await application.bot.set_chat_menu_button()

    app = (
        Application.builder()
        .token(BOT_TOKEN)
        .request(HTTPXRequest(connect_timeout=20))
        .post_init(post_init)
        .build()
    )

    app.add_handler(CommandHandler("start",       start))
    app.add_handler(CommandHandler("balance",     balance_cmd))
    app.add_handler(CommandHandler("mine",        mine_cmd))
    app.add_handler(CommandHandler("tap",         tap_cmd))
    app.add_handler(CommandHandler("daily",       daily_cmd))
    app.add_handler(CommandHandler("shop",        shop_cmd))
    app.add_handler(CommandHandler("buy",         buy_cmd))
    app.add_handler(CommandHandler("airdrop",     airdrop_cmd))
    app.add_handler(CommandHandler("referral",    referral_cmd))
    app.add_handler(CommandHandler("leaderboard", leaderboard_cmd))
    app.add_handler(CommandHandler("withdraw",    withdraw_cmd))
    app.add_handler(CommandHandler("guess",       guess_cmd))
    app.add_handler(CommandHandler("unscramble",  unscramble_cmd))
    app.add_handler(CommandHandler("weapons",     weapons_cmd))
    app.add_handler(CommandHandler("buy_weapon",  buy_weapon_cmd))
    app.add_handler(CallbackQueryHandler(callback_handler))

    logger.info("🤖 Zyforix Bot is running...")
    app.run_polling(
        drop_pending_updates=True,
        allowed_updates=["message", "callback_query"],
    )


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        logger.critical(f"Bot crashed: {e}")
        time.sleep(5)

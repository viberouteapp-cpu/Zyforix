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

class DecimalEncoder(json.JSONEncoder):
    def default(self, obj):
        if isinstance(obj, Decimal):
            return float(obj)
        if isinstance(obj, datetime):
            return obj.isoformat()
        return super().default(obj)

# web3 + eth_utils — needed for withdrawal signing only
try:
    from eth_utils import to_checksum_address
    from web3 import Web3
    WEB3_AVAILABLE = True
except ImportError:
    WEB3_AVAILABLE = False

load_dotenv()

# ======================== CONFIG =========================
BOT_TOKEN = os.getenv("BOT_TOKEN")
DATABASE_URL = os.getenv("DATABASE_URL")
BACKEND_SIGN_URL = os.getenv("BACKEND_SIGN_URL")
SIGNING_PRIVATE_KEY = os.getenv("SIGNING_PRIVATE_KEY", "")
STRIPE_SECRET_KEY     = os.getenv("STRIPE_SECRET_KEY", "")
STRIPE_WEBHOOK_SECRET = os.getenv("STRIPE_WEBHOOK_SECRET", "")
if STRIPE_SECRET_KEY:
    stripe.api_key = STRIPE_SECRET_KEY

_missing = [k for k, v in {"BOT_TOKEN": BOT_TOKEN, "DATABASE_URL": DATABASE_URL}.items() if not v]
if _missing:
    raise EnvironmentError(f"Missing required environment variable(s): {', '.join(_missing)}")

WEBAPP_URL = "https://zyforix.com"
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
PREMIUM_ITEMS = {
    "starter": {
        "name":             "Forge Starter Pack",
        "price_cents":      499,          # $4.99 USD
        "forge":            50.0,
        "autominer_hours":  3,
        "shields":          5,
        "multiplier_actions": 0,
        "description":      "50 $FORGE + 3hr Auto-Miner + 5 Streak Shields",
    },
    "mega_miner": {
        "name":             "Mega Miner Bundle",
        "price_cents":      999,          # $9.99 USD
        "forge":            200.0,
        "autominer_hours":  24,
        "shields":          0,
        "multiplier_actions": 0,
        "description":      "200 $FORGE + 24hr Auto-Miner + 2× XP Boosts",
    },
    "whale": {
        "name":             "Whale Pack",
        "price_cents":      2999,         # $29.99 USD
        "forge":            500.0,
        "autominer_hours":  168,          # 7 days
        "shields":          10,
        "multiplier_actions": 150,
        "description":      "500 $FORGE + 7-day Auto-Miner + Whale Badge",
    },
    "airdrop_boost": {
        "name":             "Airdrop Multiplier",
        "price_cents":      799,          # $7.99 USD
        "forge":            0.0,
        "autominer_hours":  0,
        "shields":          0,
        "multiplier_actions": 0,         # handled separately via xp_boost flag
        "description":      "3× all airdrop rewards for 30 days",
    },
    "topup_20": {
        "name":             "$FORGE Top-Up 20",
        "price_cents":      199,          # $1.99 USD
        "forge":            20.0,
        "autominer_hours":  0,
        "shields":          0,
        "multiplier_actions": 0,
        "description":      "20 $FORGE direct balance top-up",
    },
    "vip": {
        "name":             "VIP Season Pass",
        "price_cents":      4999,         # $49.99 USD
        "forge":            1000.0,
        "autominer_hours":  720,          # 30 days
        "shields":          20,
        "multiplier_actions": 300,
        "description":      "1000 $FORGE + 30-day Auto-Miner + VIP perks",
    },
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

# ======================== DATABASE =========================
def get_db_connection():
    url = DATABASE_URL
    if "sslmode" not in url:
        url += "?sslmode=require"
    return psycopg2.connect(url, cursor_factory=RealDictCursor)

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
            result = cur.fetchone()
            if result is None:
                raise ValueError(f"User {user_id} not found")
            new_bal = result["balance"]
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
            row = cur.fetchone()
            if not row:
                raise ValueError("User not found")
            if row["balance"] < amount:
                raise ValueError("Insufficient balance")
            cur.execute("UPDATE users SET balance = balance - %s WHERE user_id = %s", (amount, user_id))
            conn.commit()
            return row["balance"] - amount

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

# ======================== WEB USER HELPERS =========================
# Web users (no Telegram) are identified by wallet address OR a localStorage UUID.
# We convert their string ID into a stable NEGATIVE bigint so it never
# collides with real Telegram user IDs (which are always positive).

def web_user_id(web_id: str) -> int:
    """Convert wallet address or UUID string → stable negative bigint."""
    h = hashlib.sha256(web_id.lower().strip().encode()).hexdigest()
    numeric = int(h[:15], 16)   # max ~1.15e18, well within bigint range
    return -numeric              # negative = web user

def web_get_or_create(web_id: str) -> dict:
    """Get or create a user row for a web user. Returns full user dict."""
    uid = web_user_id(web_id)
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM users WHERE user_id = %s", (uid,))
            user = cur.fetchone()
            if not user:
                # Build a readable username from the identifier
                if web_id.startswith("0x") and len(web_id) == 42:
                    label = f"Web_{web_id[-4:]}"
                else:
                    label = f"Web_{web_id[:8]}"
                ref_code = f"WEB-{abs(uid) % 9999:04d}"
                cur.execute(
                    """INSERT INTO users (user_id, username, referral_code)
                       VALUES (%s, %s, %s)
                       ON CONFLICT (user_id) DO NOTHING""",
                    (uid, label, ref_code)
                )
                cur.execute(
                    "INSERT INTO user_shop (user_id) VALUES (%s) ON CONFLICT DO NOTHING",
                    (uid,)
                )
                cur.execute(
                    "INSERT INTO user_upgrades (user_id) VALUES (%s) ON CONFLICT DO NOTHING",
                    (uid,)
                )
                conn.commit()
                cur.execute("SELECT * FROM users WHERE user_id = %s", (uid,))
                user = cur.fetchone()
            return dict(user)

def web_earn(web_id: str, amount: float, game: str, xp: int = 10) -> dict:
    """Credit earnings for a web user. Returns {balance, xp, level}."""
    user = web_get_or_create(web_id)
    uid = user["user_id"]
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """UPDATE users
                   SET balance     = balance + %s,
                       total_mined = total_mined + %s,
                       xp          = xp + %s
                   WHERE user_id = %s
                   RETURNING balance, xp, level""",
                (amount, amount, xp, uid)
            )
            row = cur.fetchone()
            # Server-side level-up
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
                    (new_level, new_xp, uid)
                )
            cur.execute(
                "INSERT INTO game_stats (user_id, game, score, earned) VALUES (%s, %s, 0, %s)",
                (uid, game, amount)
            )
            conn.commit()
            return {"balance": float(row["balance"]), "xp": new_xp, "level": new_level}

def web_spend(web_id: str, amount: float, reason: str, item: str = "") -> float:
    """Deduct balance for a web user and apply shop effects. Returns new balance."""
    user = web_get_or_create(web_id)
    uid  = user["user_id"]
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE users SET balance = balance - %s WHERE user_id = %s AND balance >= %s RETURNING balance",
                (amount, uid, amount)
            )
            row = cur.fetchone()
            if not row:
                raise ValueError("Insufficient balance")
            new_bal = float(row["balance"])

            # Apply shop item effects server-side (mirrors /api/spend Telegram logic)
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
                    (uid,)
                )
            elif item.startswith("upgrade_"):
                utype = item.replace("upgrade_", "")
                if utype in ("pickaxe", "drill", "laser"):
                    cur.execute(
                        f"UPDATE user_upgrades SET {utype} = {utype} + 1 WHERE user_id = %s",
                        (uid,)
                    )

            cur.execute(
                "INSERT INTO game_stats (user_id, game, score, earned) VALUES (%s, %s, 0, %s)",
                (uid, reason, -amount)
            )
            conn.commit()
            return new_bal

def web_full_state(web_id: str) -> dict:
    """Return full user state (user + shop + upgrades) for web frontend."""
    user = web_get_or_create(web_id)
    uid  = user["user_id"]
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """SELECT u.*,
                          s.autominer, s.shield, s.xp_boost_until, s.multiplier_actions_left,
                          ug.pickaxe, ug.drill, ug.laser
                   FROM users u
                   LEFT JOIN user_shop     s  ON s.user_id  = u.user_id
                   LEFT JOIN user_upgrades ug ON ug.user_id = u.user_id
                   WHERE u.user_id = %s""",
                (uid,)
            )
            row = dict(cur.fetchone())
    return {
        "user_id":        row["user_id"],
        "balance":        float(row["balance"] or 0),
        "total_mined":    float(row["total_mined"] or 0),
        "xp":             int(row["xp"] or 0),
        "level":          int(row["level"] or 1),
        "energy":         float(row["energy"] or 100),
        "wallet_address": row.get("wallet_address"),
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
        }
    }

# ======================== CORS HELPER =========================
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

def extract_web_id(body: dict) -> str | None:
    """
    Returns the best web identifier from a POST body.
    Wallet address takes priority over UUID (more stable / links TG account).
    """
    wallet = body.get("wallet_address", "").strip()
    uuid   = body.get("web_uuid", "").strip()
    if wallet and wallet.startswith("0x") and len(wallet) == 42:
        return wallet
    if uuid:
        return uuid
    return None

# ======================== HTTP SERVER =========================
class APIHandler(BaseHTTPRequestHandler):

    def do_OPTIONS(self):
        send_cors_headers(self)

    def do_GET(self):
        parsed = urlparse(self.path)
        path   = parsed.path
        params = parse_qs(parsed.query)

        if path in ("/", "/health"):
            send_cors_headers(self, 200, "text/plain")
            self.wfile.write(b"OK")

        # ── Telegram user lookup (existing) ──────────────────────
        elif path.startswith("/api/user/"):
            try:
                identifier = path.split("/api/user/")[1].split("?")[0]
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        if identifier.startswith("0x"):
                            cur.execute(
                                "SELECT * FROM users WHERE LOWER(wallet_address) = LOWER(%s)",
                                (identifier,)
                            )
                        else:
                            cur.execute("SELECT * FROM users WHERE user_id = %s", (int(identifier),))
                        user = cur.fetchone()
                if not user:
                    send_json(self, {"error": "User not found"}, 404)
                    return
                u    = dict(user)
                ups  = get_upgrades(u["user_id"])
                shop = get_shop(u["user_id"])
                send_json(self, {
                    "user_id":       u["user_id"],
                    "username":      u["username"],
                    "wallet_address": u["wallet_address"],
                    "balance":       u["balance"],
                    "total_mined":   u["total_mined"],
                    "xp":            u["xp"],
                    "level":         u["level"],
                    "energy":        u["energy"],
                    "session_active": u["session_active"],
                    "referral_code": u["referral_code"],
                    "streak":        u["streak"],
                    "upgrades": {k: v for k, v in ups.items() if k != "user_id"},
                    "shop": {
                        "autominer":               shop["autominer"],
                        "shield":                  shop["shield"],
                        "multiplier_actions_left": shop["multiplier_actions_left"],
                        "xp_boost_until":          shop["xp_boost_until"].isoformat() if shop["xp_boost_until"] else None,
                    }
                })
            except Exception as e:
                logger.error(f"GET /api/user error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── NEW: Web user state lookup ────────────────────────────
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
                state = web_full_state(web_id)
                send_json(self, state)
            except Exception as e:
                logger.error(f"GET /api/web-user error: {e}")
                send_json(self, {"error": str(e)}, 500)
                elif path == "/api/stats":
            try:
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        # Total players
                        cur.execute("SELECT COUNT(*) as total_players FROM users")
                        total_players = cur.fetchone()["total_players"]

                        # Total FORGE earned (sum of total_mined)
                        cur.execute("SELECT COALESCE(SUM(total_mined), 0) as total_earned FROM users")
                        total_earned = float(cur.fetchone()["total_earned"])

                        # Total FORGE withdrawn (sum of reward_claims.amount)
                        cur.execute("SELECT COALESCE(SUM(amount), 0) as total_withdrawn FROM reward_claims")
                        total_withdrawn = float(cur.fetchone()["total_withdrawn"])

                        # Number of game modes (static or from game_stats)
                        cur.execute("SELECT COUNT(DISTINCT game) as game_modes FROM game_stats")
                        game_modes = cur.fetchone()["game_modes"] or 10

                        # Average withdrawal time – optional, keep static 3s for now
                        avg_withdraw_seconds = 3

                        send_json(self, {
                            "totalPlayers": total_players,
                            "totalForgeEarned": total_earned,
                            "totalForgeWithdrawn": total_withdrawn,
                            "gameModes": game_modes,
                            "avgWithdrawTime": avg_withdraw_seconds
                        })
            except Exception as e:
                logger.error(f"/api/stats error: {e}")
                send_json(self, {"error": str(e)}, 500)
        # ── Leaderboard (existing + fixed to show real balances) ──
        elif path.startswith("/api/leaderboard"):
            try:
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        # Order by GREATEST(total_mined, balance) so web users
                        # who earned via balance show on the board too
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
         
   
        else:
            send_cors_headers(self, 404, "text/plain")
            self.wfile.write(b"Not Found")

    def do_POST(self):
        parsed = urlparse(self.path)
        path   = parsed.path

        # ── Set wallet address (Telegram user) ───────────────────
        if path == "/api/set-wallet":
            try:
                body    = read_body(self)
                user_id = int(body["user_id"])
                wallet  = body["wallet"].strip()
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "UPDATE users SET wallet_address = %s WHERE user_id = %s",
                            (wallet, user_id)
                        )
                        conn.commit()
                send_json(self, {"ok": True})
            except Exception as e:
                logger.error(f"set-wallet error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── NEW: Set wallet for web user (links UUID → wallet) ────
        elif path == "/api/web-set-wallet":
            try:
                body           = read_body(self)
                wallet_address = body.get("wallet_address", "").strip()
                web_uuid       = body.get("web_uuid",       "").strip()
                if not wallet_address or not wallet_address.startswith("0x"):
                    send_json(self, {"error": "Missing valid wallet_address"}, 400)
                    return
                # Source ID: prefer UUID (so we can migrate its balance),
                # fall back to wallet itself (idempotent)
                source_id = web_uuid if web_uuid else wallet_address
                uid = web_user_id(source_id)
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "UPDATE users SET wallet_address = %s WHERE user_id = %s",
                            (wallet_address, uid)
                        )
                        conn.commit()
                send_json(self, {"ok": True})
            except Exception as e:
                logger.error(f"web-set-wallet error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── Earn tokens (Telegram user) ──────────────────────────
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

        # ── NEW: Earn tokens (web user) ───────────────────────────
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
                result = web_earn(web_id, amount, game, xp)
                send_json(self, {"ok": True, **result})
            except Exception as e:
                logger.error(f"web-earn error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── Spend tokens (Telegram user) ─────────────────────────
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
                        if item == "autominer":
                            cur.execute("UPDATE user_shop SET autominer = autominer + 1 WHERE user_id = %s", (user_id,))
                        elif item == "shield":
                            cur.execute("UPDATE user_shop SET shield = shield + 1 WHERE user_id = %s", (user_id,))
                        elif item == "energy":
                            cur.execute("UPDATE users SET energy = %s WHERE user_id = %s", (ENERGY_CAP, user_id))
                        elif item == "xpboost":
                            until = datetime.utcnow() + timedelta(minutes=30)
                            cur.execute("UPDATE user_shop SET xp_boost_until = %s WHERE user_id = %s", (until, user_id))
                        elif item == "multiplier":
                            cur.execute(
                                "UPDATE user_shop SET multiplier_actions_left = multiplier_actions_left + 50 WHERE user_id = %s",
                                (user_id,)
                            )
                        elif item.startswith("upgrade_"):
                            upgrade_type = item.replace("upgrade_", "")
                            if upgrade_type in ["pickaxe", "drill", "laser"]:
                                cur.execute(
                                    f"UPDATE user_upgrades SET {upgrade_type} = {upgrade_type} + 1 WHERE user_id = %s",
                                    (user_id,)
                                )
                        conn.commit()

                send_json(self, {"ok": True, "balance": new_bal})
            except ValueError as e:
                send_json(self, {"error": str(e)}, 400)
            except Exception as e:
                logger.error(f"spend error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── NEW: Spend tokens (web user) ──────────────────────────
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

        # ── Sign withdrawal ───────────────────────────────────────
        elif path == "/api/sign-claim":
            try:
                body       = read_body(self)
                wallet_raw = body.get("user_wallet", "").strip()
                amount     = float(body["amount"])
                user_id    = body.get("user_id", "web_user")
                # client_balance: frontend passes this so backend can verify/seed if DB is empty
                client_balance = float(body.get("client_balance", 0))

                if not wallet_raw or not wallet_raw.startswith("0x") or len(wallet_raw) != 42:
                    send_json(self, {"error": "Invalid wallet address"}, 400)
                    return
                if amount < 0.001:
                    send_json(self, {"error": "Minimum withdrawal 0.001 FORGE"}, 400)
                    return

                # Convert to EIP-55 checksum address
                if WEB3_AVAILABLE:
                    try:
                        wallet = to_checksum_address(wallet_raw)
                    except Exception:
                        send_json(self, {"error": "Bad wallet address"}, 400)
                        return
                else:
                    # Fallback: use as-is (ethers.js on frontend already checksums it)
                    wallet = wallet_raw

                # amount_wei must be exact integer — no floats
                amount_wei_int = int(round(amount * 10**18))
                amount_wei_str = str(amount_wei_int)

                signer_private_key = os.getenv("SIGNING_PRIVATE_KEY")
                if not signer_private_key:
                    send_json(self, {"error": "SIGNING_PRIVATE_KEY not set in environment"}, 503)
                    return

                # Deduct balance first (prevents double-spend)
                if user_id not in ("web_user", "", None):
                    try:
                        with get_db_connection() as conn:
                            with conn.cursor() as cur:
                                # user_id can be a wallet address (0x...) or a Telegram numeric ID
                                if str(user_id).startswith("0x"):
                                    # Web user — try wallet_address column first
                                    cur.execute(
                                        "SELECT user_id, balance FROM users WHERE LOWER(wallet_address) = LOWER(%s)",
                                        (user_id,)
                                    )
                                    row = cur.fetchone()
                                    if not row:
                                        # Fall back to the negative hash ID used by web_get_or_create
                                        hashed_uid = web_user_id(user_id)
                                        cur.execute(
                                            "SELECT user_id, balance FROM users WHERE user_id = %s",
                                            (hashed_uid,)
                                        )
                                        row = cur.fetchone()
                                else:
                                    cur.execute(
                                        "SELECT user_id, balance FROM users WHERE user_id = %s",
                                        (int(user_id),)
                                    )
                                    row = cur.fetchone()

                                if not row:
                                    send_json(self, {"error": "User not found — play some games first to build balance"}, 400)
                                    return

                                uid = row["user_id"]
                                db_balance = float(row["balance"])

                                # If DB balance is 0 but client reports a higher balance,
                                # this means earnings were from before patch3 (local-only).
                                # Seed the DB with client_balance so withdrawal can proceed.
                                if db_balance < amount and client_balance >= amount:
                                    logger.info(f"Seeding legacy balance {client_balance} for user {uid}")
                                    cur.execute(
                                        "UPDATE users SET balance = %s, total_mined = GREATEST(total_mined, %s) WHERE user_id = %s",
                                        (client_balance, client_balance, uid)
                                    )
                                    db_balance = client_balance

                                if db_balance < amount:
                                    send_json(self, {"error": f"Insufficient balance ({db_balance:.4f} available)"}, 400)
                                    return

                                cur.execute(
                                    "UPDATE users SET balance = balance - %s WHERE user_id = %s AND balance >= %s RETURNING balance",
                                    (amount, uid, amount)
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

                # Sign exactly what ForgeRewards.claimReward verifies:
                #   bytes32 messageHash = keccak256(abi.encodePacked(msg.sender, amount));
                #   bytes32 ethSigned   = MessageHashUtils.toEthSignedMessageHash(messageHash);
                #
                # abi.encodePacked(address, uint256) = 20 bytes + 32 bytes
                wallet_bytes = bytes.fromhex(wallet[2:])           # 20 bytes
                amount_bytes = amount_wei_int.to_bytes(32, 'big')  # uint256, big-endian
                packed       = wallet_bytes + amount_bytes

                # keccak256(packed) using web3 (required) or eth_account's built-in
                if WEB3_AVAILABLE:
                    message_hash = Web3.keccak(packed)
                else:
                    # Pure-python keccak via eth_hash (bundled with eth-account)
                    from eth_hash.auto import keccak
                    message_hash = keccak(packed)

                # eth_account applies the EIP-191 prefix (\x19Ethereum Signed Message:\n32)
                signable  = encode_defunct(primitive=message_hash)
                signed    = Account.sign_message(signable, private_key=signer_private_key)
                signature = "0x" + signed.signature.hex()

                logger.info(f"Signed: wallet={wallet} wei={amount_wei_int} sig={signature[:20]}...")
                send_json(self, {"signature": signature, "amount_wei": amount_wei_str})
            except Exception as e:
                logger.error(f"sign-claim error: {e}")
                send_json(self, {"error": str(e)}, 500)

        # ── Daily claim ───────────────────────────────────────────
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
                            (now, streak, user_id)
                        )
                        conn.commit()
                send_json(self, {"ok": True, "reward": reward, "streak": streak})
            except Exception as e:
                send_json(self, {"error": str(e)}, 500)

        # ── Airdrop ───────────────────────────────────────────────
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
                            (user_id, airdrop_type)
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
                            (user_id, airdrop_type, datetime.utcnow())
                        )
                        conn.commit()

                send_json(self, {"ok": True, "reward": reward})
            except ValueError as e:
                send_json(self, {"error": str(e)}, 400)
            except Exception as e:
                send_json(self, {"error": str(e)}, 500)

        # ── Use multiplier action ─────────────────────────────────
        elif path == "/api/use-multiplier":
            try:
                body    = read_body(self)
                user_id = int(body["user_id"])
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "UPDATE user_shop SET multiplier_actions_left = GREATEST(multiplier_actions_left - 1, 0) WHERE user_id = %s",
                            (user_id,)
                        )
                        conn.commit()
                send_json(self, {"ok": True})
            except Exception as e:
                logger.error(f"use-multiplier error: {e}")
                send_json(self, {"error": str(e)}, 500)
         # ── Create Stripe Checkout Session ───────────────────────
        elif path == "/api/create-checkout":
            try:
                if not STRIPE_SECRET_KEY:
                    send_json(self, {"error": "Stripe not configured"}, 503)
                    return
 
                body        = read_body(self)
                item_key    = body.get("item_key", "")
                user_id     = str(body.get("user_id", ""))
                wallet      = body.get("wallet_address", "")
 
                if item_key not in PREMIUM_ITEMS:
                    send_json(self, {"error": "Unknown item"}, 400)
                    return
                if not user_id:
                    send_json(self, {"error": "Missing user_id"}, 400)
                    return
 
                item = PREMIUM_ITEMS[item_key]
 
                # Build success / cancel URLs
                success_url = f"{WEBAPP_URL}?purchase=success&item={item_key}"
                cancel_url  = f"{WEBAPP_URL}?purchase=cancelled"
 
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
                    success_url=success_url,
                    cancel_url=cancel_url,
                    # Store identifiers in metadata so webhook can deliver items
                    metadata={
                        "user_id":    user_id,
                        "wallet":     wallet,
                        "item_key":   item_key,
                    },
                    # Pre-fill customer email if we had it (optional)
                    # customer_email="...",
                )
 
                logger.info(f"Stripe checkout created: {session.id} for user {user_id} item {item_key}")
                send_json(self, {"checkout_url": session.url, "session_id": session.id})
 
            except stripe.error.StripeError as e:
                logger.error(f"Stripe error: {e}")
                send_json(self, {"error": str(e)}, 500)
            except Exception as e:
                logger.error(f"create-checkout error: {e}")
                send_json(self, {"error": str(e)}, 500)
 
        # ── Stripe Webhook — deliver items after payment ──────────
        elif path == "/api/stripe-webhook":
            try:
                content_length = int(self.headers.get("Content-Length", 0))
                raw_body = self.rfile.read(content_length)
                sig_header = self.headers.get("Stripe-Signature", "")

                if not STRIPE_WEBHOOK_SECRET:
                    logger.error("STRIPE_WEBHOOK_SECRET not set")
                    send_json(self, {"error": "Webhook secret not configured"}, 503)
                    return

                try:
                    event = stripe.Webhook.construct_event(
                        raw_body, sig_header, STRIPE_WEBHOOK_SECRET
                    )
                except stripe.error.SignatureVerificationError as e:
                    logger.warning(f"Stripe webhook signature failed: {e}")
                    send_cors_headers(self, 400, "text/plain")
                    self.wfile.write(b"Invalid signature")
                    return

                logger.info(f"Stripe webhook received: {event['type']}")

                if event["type"] == "checkout.session.completed":
                    session  = event["data"]["object"]
                    metadata = session.get("metadata", {})
                    user_id  = metadata.get("user_id", "")
                    item_key = metadata.get("item_key", "")
                    wallet   = metadata.get("wallet", "")

                    if not user_id or not item_key:
                        logger.warning("Webhook missing user_id or item_key in metadata")
                        send_json(self, {"received": True})
                        return

                    if item_key not in PREMIUM_ITEMS:
                        logger.warning(f"Unknown item_key in webhook: {item_key}")
                        send_json(self, {"received": True})
                        return

                    item = PREMIUM_ITEMS[item_key]
                    logger.info(f"Delivering {item_key} to user {user_id}")

                    # Determine the DB user_id
                    try:
                        db_uid = int(user_id)
                    except ValueError:
                        h = hashlib.sha256(user_id.lower().strip().encode()).hexdigest()
                        db_uid = -int(h[:15], 16)

                    with get_db_connection() as conn:
                        with conn.cursor() as cur:
                            cur.execute("SELECT user_id FROM users WHERE user_id = %s", (db_uid,))
                            if not cur.fetchone():
                                ref_code = f"PAY-{abs(db_uid) % 9999:04d}"
                                label    = f"Pay_{str(abs(db_uid))[-4:]}"
                                cur.execute(
                                    "INSERT INTO users (user_id, username, referral_code) VALUES (%s,%s,%s) ON CONFLICT DO NOTHING",
                                    (db_uid, label, ref_code)
                                )
                                cur.execute(
                                    "INSERT INTO user_shop (user_id) VALUES (%s) ON CONFLICT DO NOTHING",
                                    (db_uid,)
                                )
                                cur.execute(
                                    "INSERT INTO user_upgrades (user_id) VALUES (%s) ON CONFLICT DO NOTHING",
                                    (db_uid,)
                                )

                            if item["forge"] > 0:
                                cur.execute(
                                    "UPDATE users SET balance = balance + %s, total_mined = total_mined + %s WHERE user_id = %s",
                                    (item["forge"], item["forge"], db_uid)
                                )

                            if wallet:
                                cur.execute(
                                    "UPDATE users SET wallet_address = %s WHERE user_id = %s AND wallet_address IS NULL",
                                    (wallet, db_uid)
                                )

                            if item["shields"] > 0:
                                cur.execute(
                                    "UPDATE user_shop SET shield = shield + %s WHERE user_id = %s",
                                    (item["shields"], db_uid)
                                )

                            if item["multiplier_actions"] > 0:
                                cur.execute(
                                    "UPDATE user_shop SET multiplier_actions_left = multiplier_actions_left + %s WHERE user_id = %s",
                                    (item["multiplier_actions"], db_uid)
                                )

                            if item["autominer_hours"] > 0:
                                cur.execute(
                                    "UPDATE user_shop SET autominer = autominer + 1 WHERE user_id = %s",
                                    (db_uid,)
                                )

                            if item_key == "airdrop_boost":
                                until = datetime.utcnow() + timedelta(days=30)
                                cur.execute(
                                    "UPDATE user_shop SET xp_boost_until = %s WHERE user_id = %s",
                                    (until, db_uid)
                                )

                            cur.execute(
                                "INSERT INTO game_stats (user_id, game, score, earned) VALUES (%s, %s, 0, %s)",
                                (db_uid, f"premium_{item_key}", item["forge"])
                            )
                            conn.commit()

                    logger.info(f"✅ Premium delivery complete: {item_key} → user {db_uid}")

                send_json(self, {"received": True})

            except Exception as e:
                logger.error(f"stripe-webhook error: {e}")
                send_json(self, {"error": str(e)}, 200)
        else:
            send_cors_headers(self, 404, "text/plain")
            self.wfile.write(b"Not Found")

    def log_message(self, *args):
        pass  # silence HTTP logs

def run_health_server():
    port = int(os.getenv("PORT", 8080))
    server = HTTPServer(("0.0.0.0", port), APIHandler)
    logger.info(f"API server running on port {port}")
    server.serve_forever()

# ======================== TELEGRAM HELPER =========================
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
⚒️ *Welcome to Zyforix, {user.first_name}!*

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
💰 *Your Zyforix Balance*

├ 💎 Balance: `{u['balance']:.6f} FORGE`
├ ⛏️ Total Mined: `{u['total_mined']:.6f} FORGE`
├ 🔗 Wallet: `{u.get('wallet_address') or 'Not connected'}`
└ Level {u['level']} │ XP {u['xp']}/{u['level']*100}

_Min withdrawal: 0.001 FORGE_
_Connect wallet via the Web Game button_
"""
    kb = InlineKeyboardMarkup([
        [InlineKeyboardButton("⛏️ Mine", callback_data="mine"),
         InlineKeyboardButton("💸 Withdraw", callback_data="withdraw")],
        [InlineKeyboardButton("« Menu", callback_data="menu")],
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
        text = f"""
⛏️ *Mining Session Started!*

Use `/tap` to mine (costs 1 energy).
Energy regenerates over time.

⚡ Current tap value: `{BASE_MINE_RATE * get_mining_multiplier(user_id):.6f} FORGE`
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
                conn.commit()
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
            conn.commit()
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
• `autominer` – 0.05 FORGE (auto-mines 1h)
• `shield` – 0.03 FORGE (protects streak)
• `energy` – 0.01 FORGE (full refill)
• `xpboost` – 0.04 FORGE (2x XP 30min)
• `multiplier` – 0.08 FORGE (1.5x earnings 50 actions)
• `mystery` – 0.02 FORGE (random prize)
"""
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
                msg = "🤖 Auto-miner added!"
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
                    reward = 0.1; msg = "🎰 JACKPOT!"
                elif roll < 0.14:
                    reward = 0.05; msg = "💰 Big Win!"
                elif roll < 0.38:
                    reward = 0.02; msg = "✨ Nice!"
                elif roll < 0.65:
                    reward = 0.005; msg = "🎁 Small reward"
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
            conn.commit()

    await update.message.reply_text(msg)

async def airdrop_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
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
        msg = "🏆 Champion drop: Top 10 at weekly snapshot share 50 FORGE."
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
You earn 5% of everything they mine (both bot & web game).

Share your link and start earning!
"""
    kb = InlineKeyboardMarkup([[InlineKeyboardButton("📋 Share Link", switch_inline_query=link)]])
    await safe_reply(update, text, parse_mode="Markdown", reply_markup=kb)

async def leaderboard_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT user_id, username, total_mined FROM users ORDER BY total_mined DESC LIMIT 10")
            rows = cur.fetchall()
    medals = ["🥇", "🥈", "🥉"] + ["🏅"] * 7
    lines = ["🏆 *Top Miners*"]
    for i, r in enumerate(rows):
        name = r["username"] or f"User_{r['user_id']}"
        lines.append(f"{medals[i]} `{name[:15]}` – `{r['total_mined']:.4f} FORGE`")
    await safe_reply(update, "\n".join(lines), parse_mode="Markdown", reply_markup=back_keyboard())

async def withdraw_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = get_user(user_id)
    if not context.args:
        text = f"Usage: `/withdraw <amount>`\nBalance: {u['balance']:.6f} FORGE\nMin 0.001\nWallet: {u.get('wallet_address') or 'Not connected — use the Web Game to connect'}"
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
            f"Wallet: `{u['wallet_address']}`\nNetwork: Polygon Amoy",
            parse_mode="Markdown"
        )
    except Exception as e:
        logger.error(f"Withdraw signature error: {e}")
        update_balance(user_id, amount, "withdraw_refund")
        await safe_reply(update, "❌ Withdrawal service temporarily unavailable. Balance restored.")

# ======================== MINI-GAMES =========================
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
        await update.message.reply_text("Start a scramble game first in /games")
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
    async def post_init(application):
        await application.bot.set_chat_menu_button()  # resets to default
    
    app = (
        Application.builder()
        .token(BOT_TOKEN)
        .request(HTTPXRequest(connect_timeout=20))
        .post_init(post_init)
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
    logger.info("🤖 Zyforix Bot is running...")
    app.run_polling(drop_pending_updates=True)

if __name__ == "__main__":
    main()

"""All runtime configuration, read once from the environment."""
from __future__ import annotations

import os
from decimal import Decimal

from dotenv import load_dotenv

load_dotenv()


def _env(name: str, default: str = "") -> str:
    return os.getenv(name, default).strip()


def _dec(name: str, default: str) -> Decimal:
    return Decimal(_env(name, default))


# ── core ─────────────────────────────────────────────────────────────
DATABASE_URL = _env("DATABASE_URL")
SESSION_SECRET = _env("SESSION_SECRET")            # long random string; signs login tokens
SESSION_TTL_SECONDS = int(_env("SESSION_TTL_SECONDS", str(7 * 24 * 3600)))
ENV = _env("ENV", "production")                     # "development" relaxes a few checks

# Public URL of this backend (e.g. https://zyforix-backend.onrender.com). Used for the
# Telegram webhook so the bot wakes Render's free tier instead of dying when it sleeps.
PUBLIC_URL = _env("PUBLIC_URL") or _env("RENDER_EXTERNAL_URL")
WEBAPP_URL = _env("WEBAPP_URL", "https://zyforix.com")

ALLOWED_ORIGINS = [o.strip() for o in _env(
    "ALLOWED_ORIGINS",
    "https://zyforix.com,https://www.zyforix.com,https://zyforix.vercel.app",
).split(",") if o.strip()]

# ── Telegram ─────────────────────────────────────────────────────────
BOT_TOKEN = _env("BOT_TOKEN")
TELEGRAM_WEBHOOK_SECRET = _env("TELEGRAM_WEBHOOK_SECRET")   # random string, letters/digits/_-
TELEGRAM_INITDATA_MAX_AGE = int(_env("TELEGRAM_INITDATA_MAX_AGE", str(24 * 3600)))

# ── chain / claims ───────────────────────────────────────────────────
CHAIN_ID = int(_env("CHAIN_ID", "80002"))           # Polygon Amoy
RPC_URL = _env("RPC_URL", "https://rpc-amoy.polygon.technology")
REWARDS_CONTRACT_ADDRESS = _env("REWARDS_CONTRACT_ADDRESS")
SIGNING_PRIVATE_KEY = _env("SIGNING_PRIVATE_KEY")   # NEW key; must match ForgeRewards.signer
CLAIM_TTL_SECONDS = int(_env("CLAIM_TTL_SECONDS", "1800"))
MIN_WITHDRAW = _dec("MIN_WITHDRAW", "0.01")
MAX_WITHDRAW_PER_DAY = _dec("MAX_WITHDRAW_PER_DAY", "100")

# ── economy limits (server is the only source of truth for balances) ─
DAILY_EARN_CAP = _dec("DAILY_EARN_CAP", "3")        # $FORGE per user per UTC day from gameplay
MINUTE_EARN_CAP = _dec("MINUTE_EARN_CAP", "0.5")    # burst limit
REFERRAL_PERCENT = _dec("REFERRAL_PERCENT", "0.05")

# ── Arena ────────────────────────────────────────────────────────────
# Secret that makes daily-challenge levels unpredictable. Set once; changing it changes today's level.
DAILY_SECRET = _env("DAILY_SECRET") or SESSION_SECRET
DAILY_ATTEMPTS = int(_env("DAILY_ATTEMPTS", "3"))
DAILY_PRIZE_SCALE = _dec("DAILY_PRIZE_SCALE", "1")      # × [10,6,4,3,2,1,1,1,1,1] $FORGE per game per day
MIN_DAILY_PLAYERS = int(_env("MIN_DAILY_PLAYERS", "3"))  # no prizes for a game/day with fewer players
WEEKLY_FORGE_POOL = _dec("WEEKLY_FORGE_POOL", "2000")    # hard ceiling on league prizes per week
BOT_USERNAME = _env("BOT_USERNAME", "ZyforixGameBot")    # for t.me/<bot>?startapp=duel_… links
ADMIN_TOKEN = _env("ADMIN_TOKEN")                        # enables /api/admin/* when set

# ── Stripe (optional) ────────────────────────────────────────────────
STRIPE_SECRET_KEY = _env("STRIPE_SECRET_KEY")
STRIPE_WEBHOOK_SECRET = _env("STRIPE_WEBHOOK_SECRET")


def missing_required() -> list[str]:
    required = {"DATABASE_URL": DATABASE_URL, "SESSION_SECRET": SESSION_SECRET}
    return [k for k, v in required.items() if not v]


def claims_enabled() -> bool:
    return bool(SIGNING_PRIVATE_KEY and REWARDS_CONTRACT_ADDRESS)

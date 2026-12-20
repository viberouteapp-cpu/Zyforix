"""Server-authoritative game economy.

Two currencies:
  * Coins  — soft, off-chain, earned by playing, spent in the shop. Never withdrawable.
  * $FORGE — `users.balance`. Only enters through capped prize pools (daily challenge,
             weekly leagues — see arena.py), Stripe bundles, and referral cuts of prizes.
             Withdrawable on-chain.

Every change goes through credit/debit (FORGE) or credit_coins/debit_coins, which
write a `ledger` row. Prices and rewards are decided here, never by the client.
"""
from __future__ import annotations

import hashlib
import random
import re
import secrets
import threading
import time
from datetime import date, datetime, timedelta, timezone
from decimal import ROUND_DOWN, Decimal

from . import config


def _utcnow():
    """Naive UTC (DB columns are TIMESTAMP without tz)."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


D = Decimal
Q18 = D("0.000000000000000001")
Q4 = D("0.0001")


def q(x) -> Decimal:
    return D(str(x)).quantize(Q18, rounding=ROUND_DOWN)


def qc(x) -> Decimal:
    return D(str(x)).quantize(Q4, rounding=ROUND_DOWN)


class GameError(Exception):
    """Expected, user-facing error (insufficient balance, cooldown, …)."""

    def __init__(self, msg: str, status: int = 400):
        super().__init__(msg)
        self.status = status


# ── price lists in Coins (the web game shows the same numbers) ───────
UPGRADE_COSTS = {
    "pickaxe": [D(100), D(250), D(500), D(1000), D(2000)],
    "drill":   [D(200), D(450), D(900), D(1800), D(4000)],
    "laser":   [D(500), D(1100), D(2200), D(4400), D(10000)],
}
SHOP_ITEMS = {
    "autominer": D(100), "shield": D(500), "energy": D(200), "xpboost": D(600),
    "multiplier": D(1200), "mystery": D(300), "extralife": D(250), "timewarp": D(200),
    "earnpass": D(6000), "snakeslow": D(1200), "paddleboost": D(1600), "padwide": D(1400),
    "mempeek": D(3000), "mathhint": D(2000), "simonslow": D(1600), "loadeddice": D(2400),
}
STACK_LIMITS = {"snakeslow": 5, "paddleboost": 3, "padwide": 4}
CONSUMABLES = {"extralife", "timewarp", "snakeslow", "paddleboost", "padwide",
               "mempeek", "mathhint", "simonslow", "loadeddice", "shield", "autominer"}
ITEM_GRANTS = {
    "autominer": 1, "shield": 1, "extralife": 3, "timewarp": 10, "snakeslow": 1, "paddleboost": 1,
    "padwide": 1, "mempeek": 10, "mathhint": 20, "simonslow": 15, "loadeddice": 20,
}
WEAPON_COSTS = {1: D(3000), 2: D(6000), 3: D(12000), 4: D(25000)}
WEAPON_NAMES = {0: "Single", 1: "Double", 2: "Spread", 3: "Laser", 4: "Plasma"}

AIRDROP_COSTS = {"spin": D(100), "wave": D(0), "champion": D(0), "tester": D(0)}

# Cosmetic skins. Coin skins can be bought anywhere; Stars skins inside Telegram;
# pass skins are unlocked while a Forge Pass is active. Skins never change gameplay.
SKINS = {
    "snake_classic": {"game": "snake", "name": "Classic", "coins": 0},
    "snake_neon":    {"game": "snake", "name": "Neon Viper", "coins": 3000},
    "snake_gold":    {"game": "snake", "name": "Golden Python", "stars": 50},
    "snake_pixel":   {"game": "snake", "name": "Pixel Prism", "pass": True},
    "ship_classic":  {"game": "shooter", "name": "Classic", "coins": 0},
    "ship_crimson":  {"game": "shooter", "name": "Crimson Hawk", "coins": 3000},
    "ship_stealth":  {"game": "shooter", "name": "Stealth Wing", "stars": 50},
    "ship_aurora":   {"game": "shooter", "name": "Aurora", "pass": True},
    "tetris_classic": {"game": "tetris", "name": "Classic", "coins": 0},
    "tetris_pastel": {"game": "tetris", "name": "Pastel", "coins": 3000},
    "tetris_retro":  {"game": "tetris", "name": "Handheld Green", "stars": 50},
    "tetris_galaxy": {"game": "tetris", "name": "Galaxy", "pass": True},
}

GAMES = {"shooter", "snake", "tetris", "pong", "breakout", "minesweeper", "memory", "reaction",
         "scramble", "dice", "numguess", "simon", "mathblitz", "mining"}

# Arcade earnings: the 14 casual games report amounts on the old $FORGE scale; the
# server converts them to Coins (× COIN_RATE) and caps them. Arcade games run on the
# player's device, so they only ever pay Coins — never $FORGE.
COIN_RATE = D(10000)
EARN_SOURCES = {                 # max per event BEFORE conversion, multipliers included
    "mine_tap": D("0.0007"), "autominer": D("0.0002"),
    "memory_pair": D("0.0015"), "simon_round": D("0.005"),
}
DEFAULT_GAME_CAP = D("0.25")
MAX_COUNT = {"mine_tap": 150, "autominer": 120}
DAILY_COIN_CAP = D(20000)
MINUTE_COIN_CAP = D(5000)
PASS_COIN_BONUS = D("1.25")

_SLUG = re.compile(r"[^a-z0-9_]+")


def slug(s: str, default: str = "game") -> str:
    s = _SLUG.sub("_", (s or "").lower()).strip("_")[:32]
    return s or default


# ── identity helpers ────────────────────────────────────────────────
def web_user_id(address: str) -> int:
    """Stable negative id for wallet-only accounts (same formula as v1)."""
    h = hashlib.sha256(address.lower().strip().encode()).hexdigest()
    return -int(h[:15], 16)


def ensure_user(cur, user_id: int, username: str | None = None) -> dict:
    cur.execute("SELECT * FROM users WHERE user_id = %s", (user_id,))
    row = cur.fetchone()
    if row:
        if username and row["username"] != username and user_id > 0:
            cur.execute("UPDATE users SET username = %s WHERE user_id = %s", (username, user_id))
        return row
    prefix = "FORGE" if user_id > 0 else "WEB"
    code = f"{prefix}-{secrets.token_hex(3).upper()}"
    cur.execute(
        """INSERT INTO users (user_id, username, referral_code) VALUES (%s, %s, %s)
           ON CONFLICT (user_id) DO NOTHING""",
        (user_id, (username or f"Player_{str(abs(user_id))[-4:]}")[:32], code),
    )
    cur.execute("INSERT INTO user_shop (user_id) VALUES (%s) ON CONFLICT DO NOTHING", (user_id,))
    cur.execute("INSERT INTO user_upgrades (user_id) VALUES (%s) ON CONFLICT DO NOTHING", (user_id,))
    cur.execute("SELECT * FROM users WHERE user_id = %s", (user_id,))
    return cur.fetchone()


def user_for_wallet(cur, address: str) -> int:
    cur.execute("SELECT user_id FROM users WHERE wallet_address = %s ORDER BY user_id DESC LIMIT 1", (address,))
    row = cur.fetchone()
    if row:
        return row["user_id"]
    uid = web_user_id(address)
    ensure_user(cur, uid, f"0x…{address[-4:]}")
    cur.execute("UPDATE users SET wallet_address = %s WHERE user_id = %s", (address, uid))
    return uid


def link_wallet(cur, user_id: int, address: str) -> None:
    """Attach a verified wallet to a Telegram account (merging a web-only account if any)."""
    cur.execute("SELECT user_id, balance, total_mined, coins FROM users WHERE wallet_address = %s FOR UPDATE", (address,))
    for h in cur.fetchall():
        if h["user_id"] == user_id:
            continue
        if h["user_id"] > 0:
            raise GameError("This wallet is already linked to another Telegram account", 409)
        cur.execute("UPDATE users SET balance = 0, total_mined = 0, coins = 0, wallet_address = NULL WHERE user_id = %s",
                    (h["user_id"],))
        if h["balance"] > 0:
            cur.execute("INSERT INTO ledger (user_id, delta, reason) VALUES (%s, %s, %s)",
                        (h["user_id"], -h["balance"], f"merged_into:{user_id}"))
            credit(cur, user_id, h["balance"], f"merged_from:{h['user_id']}", mined=False)
        if h["coins"] > 0:
            credit_coins(cur, user_id, h["coins"], f"merged_from:{h['user_id']}", boost=False)
        cur.execute("UPDATE users SET total_mined = total_mined + %s WHERE user_id = %s", (h["total_mined"], user_id))
    cur.execute("UPDATE users SET wallet_address = %s WHERE user_id = %s", (address, user_id))


def mark_active(cur, user_id: int) -> None:
    cur.execute("INSERT INTO user_activity (user_id, day) VALUES (%s, CURRENT_DATE) ON CONFLICT DO NOTHING", (user_id,))


# ── ledger primitives ───────────────────────────────────────────────
def credit(cur, user_id: int, amount, reason: str, *, mined: bool = True) -> Decimal:
    """Credit $FORGE."""
    amount = q(amount)
    if amount <= 0:
        cur.execute("SELECT balance FROM users WHERE user_id = %s", (user_id,))
        return cur.fetchone()["balance"]
    cur.execute(
        """UPDATE users SET balance = balance + %s, total_mined = total_mined + %s
           WHERE user_id = %s RETURNING balance""",
        (amount, amount if mined else D(0), user_id),
    )
    row = cur.fetchone()
    if not row:
        raise GameError("User not found", 404)
    cur.execute("INSERT INTO ledger (user_id, delta, reason, currency) VALUES (%s, %s, %s, 'forge')",
                (user_id, amount, reason))
    return row["balance"]


def debit(cur, user_id: int, amount, reason: str) -> Decimal:
    """Debit $FORGE."""
    amount = q(amount)
    if amount <= 0:
        raise GameError("Invalid amount")
    cur.execute("UPDATE users SET balance = balance - %s WHERE user_id = %s AND balance >= %s RETURNING balance",
                (amount, user_id, amount))
    row = cur.fetchone()
    if not row:
        raise GameError(f"Insufficient $FORGE (need {amount.normalize()})", 402)
    cur.execute("INSERT INTO ledger (user_id, delta, reason, currency) VALUES (%s, %s, %s, 'forge')",
                (user_id, -amount, reason))
    return row["balance"]


def pass_active(cur, user_id: int) -> bool:
    cur.execute("SELECT pass_until FROM users WHERE user_id = %s", (user_id,))
    row = cur.fetchone()
    return bool(row and row["pass_until"] and row["pass_until"] > _utcnow())


def credit_coins(cur, user_id: int, amount, reason: str, *, boost: bool = True) -> Decimal:
    amount = qc(amount)
    if boost and amount > 0 and pass_active(cur, user_id):
        amount = qc(amount * PASS_COIN_BONUS)
    if amount <= 0:
        cur.execute("SELECT coins FROM users WHERE user_id = %s", (user_id,))
        return cur.fetchone()["coins"]
    cur.execute("UPDATE users SET coins = coins + %s WHERE user_id = %s RETURNING coins", (amount, user_id))
    row = cur.fetchone()
    if not row:
        raise GameError("User not found", 404)
    cur.execute("INSERT INTO ledger (user_id, delta, reason, currency) VALUES (%s, %s, %s, 'coins')",
                (user_id, amount, reason))
    return row["coins"]


def debit_coins(cur, user_id: int, amount, reason: str) -> Decimal:
    amount = qc(amount)
    if amount <= 0:
        cur.execute("SELECT coins FROM users WHERE user_id = %s", (user_id,))
        return cur.fetchone()["coins"]
    cur.execute("UPDATE users SET coins = coins - %s WHERE user_id = %s AND coins >= %s RETURNING coins",
                (amount, user_id, amount))
    row = cur.fetchone()
    if not row:
        raise GameError(f"Not enough Coins (need {int(amount):,})", 402)
    cur.execute("INSERT INTO ledger (user_id, delta, reason, currency) VALUES (%s, %s, %s, 'coins')",
                (user_id, -amount, reason))
    return row["coins"]


def add_xp(cur, user_id: int, xp: int) -> tuple[int, int]:
    xp = max(0, min(int(xp), 5000))
    cur.execute("SELECT xp, level FROM users WHERE user_id = %s FOR UPDATE", (user_id,))
    row = cur.fetchone()
    new_xp, level = row["xp"] + xp, row["level"]
    while new_xp >= level * 100:
        new_xp -= level * 100
        level += 1
    cur.execute("UPDATE users SET xp = %s, level = %s WHERE user_id = %s", (new_xp, level, user_id))
    return level, new_xp


# ── Arcade earning (Coins, batched, capped) ─────────────────────────
_minute_lock = threading.Lock()
_minute: dict[int, tuple[float, Decimal]] = {}


def _minute_room(user_id: int, want: Decimal) -> Decimal:
    now = time.time()
    with _minute_lock:
        start, used = _minute.get(user_id, (now, D(0)))
        if now - start >= 60:
            start, used = now, D(0)
        grant = max(D(0), min(want, MINUTE_COIN_CAP - used))
        _minute[user_id] = (start, used + grant)
        return grant


def coin_room_today(cur, user_id: int) -> tuple[Decimal, Decimal]:
    """(coins earned today from capped sources, room left)."""
    cur.execute(
        """INSERT INTO earn_daily (user_id, day, earned, coins) VALUES (%s, CURRENT_DATE, 0, 0)
           ON CONFLICT (user_id, day) DO UPDATE SET coins = earn_daily.coins RETURNING coins""",
        (user_id,),
    )
    today = cur.fetchone()["coins"]
    return today, max(D(0), DAILY_COIN_CAP - today)


def grant_capped_coins(cur, user_id: int, coins: Decimal, reason: str) -> tuple[Decimal, bool]:
    """Credit Coins subject to the per-minute and per-day caps. Returns (granted, capped)."""
    _, room = coin_room_today(cur, user_id)
    grant = qc(_minute_room(user_id, min(coins, room)))
    if grant > 0:
        cur.execute("UPDATE earn_daily SET coins = coins + %s WHERE user_id = %s AND day = CURRENT_DATE", (grant, user_id))
        credit_coins(cur, user_id, grant, reason)
        _referral_coin_cut(cur, user_id, grant)
    return grant, grant < qc(coins)


def earn_batch(cur, user_id: int, items: list[dict]) -> dict:
    total, xp_total = D(0), 0
    for it in items[:50]:
        source = slug(str(it.get("source", "")))
        count = max(1, min(int(it.get("count", 1) or 1), MAX_COUNT.get(source, 5)))
        try:
            amount = max(D(0), D(str(it.get("amount", 0))))
        except Exception:  # noqa: BLE001
            continue
        total += min(amount, EARN_SOURCES.get(source, DEFAULT_GAME_CAP) * count)
        xp_total += max(0, min(int(float(it.get("xp", 0) or 0)), 100 * count))
    grant, capped = grant_capped_coins(cur, user_id, qc(total * COIN_RATE), "arcade")
    level, xp = add_xp(cur, user_id, xp_total)
    mark_active(cur, user_id)
    cur.execute("SELECT coins, balance FROM users WHERE user_id = %s", (user_id,))
    u = cur.fetchone()
    today, _ = coin_room_today(cur, user_id)
    return {"credited": grant, "capped": capped, "coins": u["coins"], "balance": u["balance"],
            "level": level, "xp": xp, "coins_today": today, "coin_cap": DAILY_COIN_CAP}


def _referral_coin_cut(cur, user_id: int, amount: Decimal) -> None:
    cur.execute("SELECT referred_by FROM users WHERE user_id = %s", (user_id,))
    row = cur.fetchone()
    if row and row["referred_by"]:
        cut = qc(amount * config.REFERRAL_PERCENT)
        if cut > 0:
            credit_coins(cur, row["referred_by"], cut, f"referral:{user_id}", boost=False)


def referral_forge_cut(cur, user_id: int, amount: Decimal) -> None:
    """Referrer earns 5% of $FORGE prizes their friends win."""
    cur.execute("SELECT referred_by FROM users WHERE user_id = %s", (user_id,))
    row = cur.fetchone()
    if row and row["referred_by"]:
        cut = q(amount * config.REFERRAL_PERCENT)
        if cut > 0:
            credit(cur, row["referred_by"], cut, f"referral_prize:{user_id}")
            cur.execute("UPDATE referrals SET reward_earned = reward_earned + %s WHERE referred_id = %s", (cut, user_id))


def mining_multiplier(cur, user_id: int) -> Decimal:
    cur.execute("SELECT pickaxe, drill, laser FROM user_upgrades WHERE user_id = %s", (user_id,))
    u = cur.fetchone() or {"pickaxe": 0, "drill": 0, "laser": 0}
    mult = min(D(5), 1 + u["pickaxe"] * D("0.4") + u["drill"] * D("0.6") + u["laser"] * D(1))
    return mult * referral_boost(cur, user_id)[1]


def mine_tap(cur, user_id: int) -> dict:
    """One tap from the Telegram bot (server computes the reward)."""
    cur.execute("SELECT * FROM users WHERE user_id = %s FOR UPDATE", (user_id,))
    u = cur.fetchone()
    if not u["session_active"]:
        raise GameError("Start a mining session first: /mine")
    now = _utcnow()
    energy = min(100.0, float(u["energy"] or 0) + (now - u["last_energy_update"]).total_seconds() * 0.1)
    if energy < 1:
        raise GameError("⚡ Out of energy! Wait for regen or buy a refill in /shop")
    cur.execute("UPDATE users SET energy = %s, last_energy_update = %s WHERE user_id = %s", (energy - 1, now, user_id))
    reward = D("0.00003") * mining_multiplier(cur, user_id)
    cur.execute("SELECT multiplier_actions_left FROM user_shop WHERE user_id = %s", (user_id,))
    if (cur.fetchone() or {}).get("multiplier_actions_left", 0) > 0:
        reward *= D("1.5")
        cur.execute("UPDATE user_shop SET multiplier_actions_left = multiplier_actions_left - 1 WHERE user_id = %s", (user_id,))
    return earn_batch(cur, user_id, [{"source": "mine_tap", "amount": reward, "xp": 5}])


def referral_boost(cur, user_id: int) -> tuple[int, Decimal]:
    cur.execute("SELECT COUNT(*) AS n FROM users WHERE referred_by = %s", (user_id,))
    n = int(cur.fetchone()["n"])
    return n, 1 + min(D(n) * D("0.01"), D("0.5"))


# ── spending (Coins) ────────────────────────────────────────────────
def buy_upgrade(cur, user_id: int, kind: str) -> dict:
    if kind not in UPGRADE_COSTS:
        raise GameError("Unknown upgrade")
    cur.execute(f"SELECT {kind} AS lvl FROM user_upgrades WHERE user_id = %s FOR UPDATE", (user_id,))
    lvl = cur.fetchone()["lvl"]
    if lvl >= 5:
        raise GameError("Max level")
    cost = UPGRADE_COSTS[kind][lvl]
    coins = debit_coins(cur, user_id, cost, f"upgrade:{kind}")
    cur.execute(f"UPDATE user_upgrades SET {kind} = {kind} + 1 WHERE user_id = %s", (user_id,))
    return {"coins": coins, "level": lvl + 1, "cost": cost}


def buy_item(cur, user_id: int, item: str) -> dict:
    if item not in SHOP_ITEMS:
        raise GameError("Unknown item")
    cur.execute("SELECT * FROM user_shop WHERE user_id = %s FOR UPDATE", (user_id,))
    shop = cur.fetchone()
    if item in STACK_LIMITS and shop[item] >= STACK_LIMITS[item]:
        raise GameError("Already at max level")
    cost = SHOP_ITEMS[item]
    debit_coins(cur, user_id, cost, f"shop:{item}")
    now = _utcnow()
    result: dict = {"item": item, "cost": cost}
    if item == "energy":
        cur.execute("UPDATE users SET energy = 100, last_energy_update = %s WHERE user_id = %s", (now, user_id))
    elif item == "xpboost":
        cur.execute("UPDATE user_shop SET xp_boost_until = %s WHERE user_id = %s", (now + timedelta(minutes=30), user_id))
    elif item == "multiplier":
        cur.execute("UPDATE user_shop SET multiplier_actions_left = multiplier_actions_left + 50 WHERE user_id = %s", (user_id,))
    elif item == "earnpass":
        cur.execute("UPDATE user_shop SET earn_pass_until = %s WHERE user_id = %s", (now + timedelta(hours=1), user_id))
    elif item == "mystery":
        result.update(_mystery(cur, user_id))
    else:
        cur.execute(f"UPDATE user_shop SET {item} = {item} + %s WHERE user_id = %s", (ITEM_GRANTS[item], user_id))
    cur.execute("SELECT coins FROM users WHERE user_id = %s", (user_id,))
    result["coins"] = cur.fetchone()["coins"]
    return result


def _mystery(cur, user_id: int) -> dict:
    roll = random.random()
    if roll < 0.04:
        reward, msg = D(1500), "🎰 JACKPOT!"
    elif roll < 0.14:
        reward, msg = D(700), "💰 Big Win!"
    elif roll < 0.38:
        reward, msg = D(300), "✨ Nice Roll!"
    elif roll < 0.65:
        cur.execute("UPDATE user_shop SET shield = shield + 1 WHERE user_id = %s", (user_id,))
        return {"prize": "shield", "message": "🛡️ Free Shield!", "reward": D(0)}
    else:
        cur.execute("UPDATE users SET energy = 100 WHERE user_id = %s", (user_id,))
        return {"prize": "energy", "message": "⚡ Energy Refill!", "reward": D(0)}
    credit_coins(cur, user_id, reward, "mystery", boost=False)
    return {"prize": "coins", "message": msg, "reward": reward}


def use_item(cur, user_id: int, item: str) -> int:
    if item not in CONSUMABLES:
        raise GameError("Not a consumable")
    cur.execute(f"UPDATE user_shop SET {item} = GREATEST({item} - 1, 0) WHERE user_id = %s RETURNING {item} AS left",
                (user_id,))
    return cur.fetchone()["left"]


def unlock_weapon(cur, user_id: int, idx: int) -> dict:
    if idx not in WEAPON_COSTS:
        raise GameError("Invalid weapon")
    cur.execute("SELECT weapons_owned FROM users WHERE user_id = %s FOR UPDATE", (user_id,))
    mask = cur.fetchone()["weapons_owned"] or 1
    if (mask >> idx) & 1:
        raise GameError("Weapon already unlocked")
    coins = debit_coins(cur, user_id, WEAPON_COSTS[idx], f"weapon:{idx}")
    cur.execute("UPDATE users SET weapons_owned = weapons_owned | %s WHERE user_id = %s", (1 << idx, user_id))
    return {"coins": coins, "weapon": WEAPON_NAMES[idx]}


# ── cosmetics ───────────────────────────────────────────────────────
def owned_skins(cur, user_id: int) -> set[str]:
    cur.execute("SELECT sku FROM user_items WHERE user_id = %s", (user_id,))
    owned = {r["sku"] for r in cur.fetchall()}
    owned |= {k for k, v in SKINS.items() if v.get("coins") == 0}
    if pass_active(cur, user_id):
        owned |= {k for k, v in SKINS.items() if v.get("pass")}
    return owned


def grant_item(cur, user_id: int, sku: str, source: str) -> None:
    cur.execute("INSERT INTO user_items (user_id, sku, source) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING",
                (user_id, sku, source))


def buy_skin(cur, user_id: int, sku: str) -> dict:
    skin = SKINS.get(sku)
    if not skin or not skin.get("coins"):
        raise GameError("This skin isn't sold for Coins")
    if sku in owned_skins(cur, user_id):
        raise GameError("You already own this skin")
    debit_coins(cur, user_id, skin["coins"], f"skin:{sku}")
    grant_item(cur, user_id, sku, "coins")
    return equip_skin(cur, user_id, sku)


def equip_skin(cur, user_id: int, sku: str) -> dict:
    skin = SKINS.get(sku)
    if not skin:
        raise GameError("Unknown skin")
    if sku not in owned_skins(cur, user_id):
        raise GameError("You don't own this skin", 403)
    cur.execute("UPDATE users SET equipped = COALESCE(equipped, '{}'::jsonb) || jsonb_build_object(%s::text, %s::text) "
                "WHERE user_id = %s RETURNING equipped", (skin["game"], sku, user_id))
    return {"equipped": cur.fetchone()["equipped"]}


# ── daily bonus / airdrops (Coins) ──────────────────────────────────
def daily_bonus(cur, user_id: int) -> dict:
    cur.execute("SELECT last_claim, streak FROM users WHERE user_id = %s FOR UPDATE", (user_id,))
    u = cur.fetchone()
    now = _utcnow()
    last = u["last_claim"]
    if last and (now - last).total_seconds() < 86400:
        raise GameError(f"Already claimed. Next in {int((86400 - (now - last).total_seconds()) // 3600)}h", 429)
    streak = (u["streak"] or 0) + 1 if last and (now - last).total_seconds() < 172800 else 1
    reward = [D(30), D(60), D(90), D(150), D(240), D(390), D(500)][min(streak, 7) - 1]
    credit_coins(cur, user_id, reward, "daily")
    cur.execute("UPDATE users SET last_claim = %s, streak = %s WHERE user_id = %s", (now, streak, user_id))
    mark_active(cur, user_id)
    return {"reward": reward, "streak": streak, "currency": "coins"}


def airdrop(cur, user_id: int, kind: str) -> dict:
    if kind not in AIRDROP_COSTS:
        raise GameError("Unknown airdrop")
    cur.execute("SELECT last_claim FROM airdrop_cooldowns WHERE user_id = %s AND airdrop_type = %s FOR UPDATE",
                (user_id, kind))
    row = cur.fetchone()
    now = _utcnow()
    if row and kind == "tester":
        raise GameError("Tester badge already claimed", 429)
    if row and (now - row["last_claim"]).total_seconds() < 86400:
        raise GameError("Already claimed today", 429)
    cost = AIRDROP_COSTS[kind]
    if cost > 0:
        debit_coins(cur, user_id, cost, f"airdrop_cost:{kind}")
    reward, msg = D(0), ""
    if kind == "spin":
        r = random.random()
        reward = D(300) if r < 0.04 else D(150) if r < 0.18 else D(60) if r < 0.6 else D(20)
        msg = "🎰 Spin"
    elif kind == "wave":
        reward, msg = D(20), "🌊 Wave"
    elif kind == "tester":
        reward, msg = D(50), "🧪 Tester Badge"
    else:
        msg = "🏆 Champion drops are now the weekly Arena leagues — play today's challenge!"
    cur.execute("SELECT airdrop_boost_until FROM user_shop WHERE user_id = %s", (user_id,))
    boost = (cur.fetchone() or {}).get("airdrop_boost_until")
    if reward > 0 and boost and boost > now:
        reward *= 3
    if reward > 0:
        credit_coins(cur, user_id, reward, f"airdrop:{kind}", boost=False)
    cur.execute(
        """INSERT INTO airdrop_cooldowns (user_id, airdrop_type, last_claim) VALUES (%s, %s, %s)
           ON CONFLICT (user_id, airdrop_type) DO UPDATE SET last_claim = EXCLUDED.last_claim""",
        (user_id, kind, now),
    )
    return {"reward": reward, "message": msg, "currency": "coins"}


# ── arcade scores (unverified → bragging rights only, no prizes) ─────
def week_start(d: date | None = None) -> date:
    d = d or datetime.now(timezone.utc).date()
    return d - timedelta(days=d.weekday())


def submit_score(cur, user_id: int, game: str, score: int) -> dict:
    game = slug(game)
    if game not in GAMES:
        raise GameError("Unknown game")
    score = int(score)
    if score <= 0 or score > 10_000_000:
        raise GameError("Invalid score")
    ws = week_start()
    cur.execute(
        """INSERT INTO game_weekly (user_id, game, week_start, high_score) VALUES (%s, %s, %s, %s)
           ON CONFLICT (user_id, game, week_start)
           DO UPDATE SET high_score = GREATEST(game_weekly.high_score, EXCLUDED.high_score)
           RETURNING high_score""",
        (user_id, game, ws, score),
    )
    row = cur.fetchone()
    cur.execute("INSERT INTO game_stats (user_id, game, score, earned) VALUES (%s, %s, %s, 0)", (user_id, game, score))
    return {"new_best": row["high_score"] == score, "best": row["high_score"]}


def leaderboard(cur) -> list[dict]:
    cur.execute("""SELECT user_id, username, total_mined, level, league_tier FROM users
                   ORDER BY total_mined DESC, level DESC LIMIT 10""")
    return cur.fetchall()


def game_leaderboard(cur, game: str) -> list[dict]:
    cur.execute(
        """SELECT u.user_id, u.username, w.high_score AS score FROM game_weekly w
           JOIN users u ON u.user_id = w.user_id
           WHERE w.game = %s AND w.week_start = %s ORDER BY w.high_score DESC LIMIT 10""",
        (slug(game), week_start()),
    )
    return cur.fetchall()


def my_game_score(cur, user_id: int, game: str) -> int:
    cur.execute("SELECT high_score FROM game_weekly WHERE user_id = %s AND game = %s AND week_start = %s",
                (user_id, slug(game), week_start()))
    row = cur.fetchone()
    return row["high_score"] if row else 0


# ── referrals ───────────────────────────────────────────────────────
def apply_referral(cur, user_id: int, code: str) -> dict:
    code = (code or "").strip().upper()
    cur.execute("SELECT referred_by, created_at FROM users WHERE user_id = %s FOR UPDATE", (user_id,))
    me = cur.fetchone()
    if me["referred_by"]:
        return {"ok": True, "msg": "Already referred"}
    if me["created_at"] and me["created_at"] < _utcnow() - timedelta(days=7):
        raise GameError("Referral codes can only be used in your first 7 days")
    cur.execute("SELECT user_id, referred_by FROM users WHERE UPPER(referral_code) = %s", (code,))
    ref = cur.fetchone()
    if not ref:
        raise GameError("Invalid referral code", 404)
    if ref["user_id"] == user_id or ref["referred_by"] == user_id:
        raise GameError("You can't use that code")
    cur.execute("UPDATE users SET referred_by = %s WHERE user_id = %s", (ref["user_id"], user_id))
    cur.execute("INSERT INTO referrals (referrer_id, referred_id) VALUES (%s, %s) ON CONFLICT DO NOTHING",
                (ref["user_id"], user_id))
    return {"ok": True, "referrer_id": ref["user_id"]}


# ── views ───────────────────────────────────────────────────────────
def _iso(ts):
    return ts.replace(tzinfo=timezone.utc).isoformat() if ts else None


TIER_NAMES = ["Bronze", "Silver", "Gold", "Platinum", "Diamond"]


def full_state(cur, user_id: int) -> dict:
    cur.execute(
        """SELECT u.*, s.*, ug.pickaxe, ug.drill, ug.laser FROM users u
           LEFT JOIN user_shop s ON s.user_id = u.user_id
           LEFT JOIN user_upgrades ug ON ug.user_id = u.user_id
           WHERE u.user_id = %s""",
        (user_id,),
    )
    r = cur.fetchone()
    if not r:
        raise GameError("User not found", 404)
    ref_count, ref_boost = referral_boost(cur, user_id)
    today, _ = coin_room_today(cur, user_id)
    cur.execute("SELECT airdrop_type, last_claim FROM airdrop_cooldowns WHERE user_id = %s", (user_id,))
    cooldowns = {a["airdrop_type"]: _iso(a["last_claim"]) for a in cur.fetchall()}
    mask = r["weapons_owned"] or 1
    return {
        "user_id": str(user_id),        # string: web ids exceed JS's safe-integer range
        "username": r["username"],
        "wallet_address": r["wallet_address"],
        "balance": r["balance"],        # $FORGE
        "coins": r["coins"],
        "total_mined": r["total_mined"],
        "xp": r["xp"], "level": r["level"],
        "energy": r["energy"],
        "streak": r["streak"],
        "referral_code": r["referral_code"],
        "referral_count": ref_count,
        "referral_boost": ref_boost,
        "weapons_owned": [(mask >> i) & 1 for i in range(5)],
        "upgrades": {"pickaxe": r["pickaxe"] or 0, "drill": r["drill"] or 0, "laser": r["laser"] or 0},
        "shop": {
            **{k: r.get(k) or 0 for k in ("autominer", "shield", "extralife", "timewarp", "snakeslow",
                                          "paddleboost", "padwide", "mempeek", "mathhint", "simonslow", "loadeddice")},
            "multiplier_actions_left": r.get("multiplier_actions_left") or 0,
            "xp_boost_until": _iso(r.get("xp_boost_until")),
            "earn_pass_until": _iso(r.get("earn_pass_until")),
            "airdrop_boost_until": _iso(r.get("airdrop_boost_until")),
        },
        "airdrops": cooldowns,
        "coins_today": today, "coin_cap": DAILY_COIN_CAP,
        "league_tier": r["league_tier"], "league_name": TIER_NAMES[r["league_tier"]],
        "pass_until": _iso(r["pass_until"]),
        "skins_owned": sorted(owned_skins(cur, user_id)),
        "equipped": r["equipped"] or {},
    }


def public_stats(cur) -> dict:
    cur.execute("SELECT COUNT(*) AS n FROM users")
    n = cur.fetchone()["n"]
    cur.execute("SELECT COALESCE(SUM(amount),0) AS w FROM claims WHERE status = 'paid'")
    w = cur.fetchone()["w"]
    cur.execute("SELECT COALESCE(SUM(delta),0) AS p FROM ledger WHERE currency = 'forge' AND (reason LIKE 'daily_prize:%%' OR reason LIKE 'league_prize:%%')")
    prizes = cur.fetchone()["p"]
    cur.execute("SELECT COUNT(*) AS r FROM runs WHERE status = 'verified'")
    runs = cur.fetchone()["r"]
    return {"totalPlayers": n, "totalForgeEarned": prizes, "totalForgeWithdrawn": w,
            "verifiedRuns": runs, "gameModes": 14, "avgWithdrawTime": 3}

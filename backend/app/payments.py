"""Stripe premium bundles. The buyer is taken from the session token, never the request body,
and each Stripe event is processed at most once."""
from __future__ import annotations

import logging
import secrets
from datetime import datetime, timedelta, timezone
from decimal import Decimal as D

import stripe

from . import config
from .economy import GameError, credit


def _utcnow():
    """Naive UTC (DB columns are TIMESTAMP without tz)."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


log = logging.getLogger("zyforix.payments")

PREMIUM_ITEMS = {
    "starter":       {"name": "Forge Starter Pack", "price_cents": 499, "forge": D(50), "autominer": 1, "shields": 5, "multiplier_actions": 0,
                      "description": "50 $FORGE + 3hr Auto-Miner + 5 Streak Shields"},
    "mega_miner":    {"name": "Mega Miner Bundle", "price_cents": 999, "forge": D(200), "autominer": 1, "shields": 0, "multiplier_actions": 0,
                      "description": "200 $FORGE + 24hr Auto-Miner + 2x XP Boosts"},
    "whale":         {"name": "Whale Pack", "price_cents": 2999, "forge": D(500), "autominer": 1, "shields": 10, "multiplier_actions": 150,
                      "description": "500 $FORGE + 7-day Auto-Miner + Whale Badge"},
    "airdrop_boost": {"name": "Airdrop Multiplier", "price_cents": 799, "forge": D(0), "autominer": 0, "shields": 0, "multiplier_actions": 0,
                      "description": "3x all airdrop rewards for 30 days"},
    "topup_20":      {"name": "$FORGE Top-Up 20", "price_cents": 199, "forge": D(20), "autominer": 0, "shields": 0, "multiplier_actions": 0,
                      "description": "20 $FORGE direct balance top-up"},
    "vip":           {"name": "VIP Season Pass", "price_cents": 4999, "forge": D(1000), "autominer": 1, "shields": 20, "multiplier_actions": 300,
                      "description": "1000 $FORGE + 30-day Auto-Miner + VIP perks"},
}


def enabled() -> bool:
    return bool(config.STRIPE_SECRET_KEY)


def create_checkout(user_id: int, item_key: str) -> dict:
    if not enabled():
        raise GameError("Payments are not configured", 503)
    item = PREMIUM_ITEMS.get(item_key)
    if not item:
        raise GameError("Unknown item")
    stripe.api_key = config.STRIPE_SECRET_KEY
    session = stripe.checkout.Session.create(
        mode="payment",
        line_items=[{"quantity": 1, "price_data": {
            "currency": "usd", "unit_amount": item["price_cents"],
            "product_data": {"name": item["name"], "description": item["description"]},
        }}],
        success_url=f"{config.WEBAPP_URL}/?purchase=success&item={item_key}",
        cancel_url=f"{config.WEBAPP_URL}/?purchase=cancelled",
        client_reference_id=str(user_id),
        metadata={"user_id": str(user_id), "item_key": item_key},
    )
    return {"checkout_url": session.url, "session_id": session.id}


def handle_webhook(payload: bytes, sig_header: str, tx_factory) -> None:
    if not config.STRIPE_WEBHOOK_SECRET:
        raise GameError("Webhook secret not configured", 503)
    try:
        event = stripe.Webhook.construct_event(payload, sig_header, config.STRIPE_WEBHOOK_SECRET)
    except Exception as e:  # noqa: BLE001
        raise GameError("Invalid signature") from e
    event = event.to_dict() if hasattr(event, "to_dict") else dict(event)   # stripe>=12 objects aren't dicts
    if event["type"] != "checkout.session.completed":
        return
    session = event["data"]["object"]
    if session.get("payment_status") not in (None, "paid", "no_payment_required"):
        return
    meta = session.get("metadata") or {}
    item = PREMIUM_ITEMS.get(meta.get("item_key", ""))
    try:
        uid = int(meta.get("user_id", ""))
    except ValueError:
        log.warning("stripe: bad metadata %s", meta)
        return
    if not item:
        return
    with tx_factory() as cur:
        cur.execute("INSERT INTO stripe_events (id) VALUES (%s) ON CONFLICT DO NOTHING RETURNING id", (event["id"],))
        if not cur.fetchone():
            return  # duplicate delivery
        cur.execute("SELECT 1 FROM users WHERE user_id = %s", (uid,))
        if not cur.fetchone():
            log.error("stripe: unknown user %s for event %s", uid, event["id"])
            return
        if item["forge"] > 0:
            credit(cur, uid, item["forge"], f"stripe:{meta['item_key']}:{session.get('id')}", mined=False)
        cur.execute(
            """UPDATE user_shop SET shield = shield + %s, autominer = autominer + %s,
                      multiplier_actions_left = multiplier_actions_left + %s WHERE user_id = %s""",
            (item["shields"], item["autominer"], item["multiplier_actions"], uid),
        )
        if meta["item_key"] == "airdrop_boost":
            cur.execute("UPDATE user_shop SET airdrop_boost_until = %s WHERE user_id = %s",
                        (_utcnow() + timedelta(days=30), uid))
    log.info("stripe: delivered %s to %s", meta["item_key"], uid)


# ── Telegram Stars (required by Telegram for digital goods inside Mini Apps) ──
# Stars sell Coins, cosmetics and the Forge Pass — never $FORGE.
STAR_PRODUCTS = {
    "coins_5k":   {"title": "5,000 Coins", "description": "Coins for the Forge Shop", "stars": 50, "coins": 5000},
    "coins_30k":  {"title": "30,000 Coins", "description": "Best value Coin pack", "stars": 250, "coins": 30000},
    "forge_pass": {"title": "Forge Pass · 30 days", "description": "+25% Coins, 3 exclusive skins, pass badge",
                   "stars": 300, "pass_days": 30},
    "skin:snake_gold":   {"title": "Golden Python skin", "description": "Snake cosmetic", "stars": 50, "skin": "snake_gold"},
    "skin:ship_stealth": {"title": "Stealth Wing skin", "description": "Shooter cosmetic", "stars": 50, "skin": "ship_stealth"},
    "skin:tetris_retro": {"title": "Handheld Green skin", "description": "Tetris cosmetic", "stars": 50, "skin": "tetris_retro"},
}


async def create_star_invoice(bot, user_id: int, sku: str) -> str:
    from telegram import LabeledPrice
    p = STAR_PRODUCTS.get(sku)
    if not p:
        raise GameError("Unknown product")
    payload = f"{user_id}|{sku}|{secrets.token_hex(4)}"
    return await bot.create_invoice_link(
        title=p["title"], description=p["description"], payload=payload,
        provider_token="", currency="XTR", prices=[LabeledPrice(p["title"], p["stars"])],
    )


def check_star_payload(payload: str, from_user_id: int, total_amount: int, currency: str) -> tuple[int, str]:
    try:
        uid_s, sku, _ = payload.split("|")
        uid = int(uid_s)
    except ValueError as e:
        raise GameError("Bad payload") from e
    p = STAR_PRODUCTS.get(sku)
    if not p or uid != from_user_id or currency != "XTR" or total_amount != p["stars"]:
        raise GameError("Payment details don't match")
    return uid, sku


def deliver_star_purchase(cur, user_id: int, sku: str, charge_id: str, stars: int) -> bool:
    """Idempotent: Telegram may resend the payment update."""
    from .economy import credit_coins, grant_item
    cur.execute("""INSERT INTO star_payments (charge_id, user_id, sku, stars) VALUES (%s,%s,%s,%s)
                   ON CONFLICT DO NOTHING RETURNING charge_id""", (charge_id, user_id, sku, stars))
    if not cur.fetchone():
        return False
    p = STAR_PRODUCTS[sku]
    if p.get("coins"):
        credit_coins(cur, user_id, p["coins"], f"stars:{sku}:{charge_id}", boost=False)
    if p.get("pass_days"):
        cur.execute("""UPDATE users SET pass_until = GREATEST(COALESCE(pass_until, NOW() AT TIME ZONE 'utc'),
                       NOW() AT TIME ZONE 'utc') + make_interval(days => %s) WHERE user_id = %s""",
                    (p["pass_days"], user_id))
    if p.get("skin"):
        grant_item(cur, user_id, p["skin"], f"stars:{charge_id}")
    log.info("stars: delivered %s to %s (%s)", sku, user_id, charge_id)
    return True

"""HTTP API used by the web game and the Telegram Mini App."""
from __future__ import annotations

import time
from collections import defaultdict, deque
from decimal import Decimal

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field

from . import admin, arena, auth, claims, config, db, economy, payments
from .auth import AuthError, CurrentUser


router = APIRouter()


# ── tiny in-memory rate limiter (one Render instance) ───────────────
_hits: dict[str, deque] = defaultdict(deque)


def rate_limit(key: str, limit: int, per: float = 60.0) -> None:
    now = time.time()
    q = _hits[key]
    while q and now - q[0] > per:
        q.popleft()
    if len(q) >= limit:
        raise HTTPException(429, "Too many requests, slow down")
    q.append(now)


def ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for", "")
    return fwd.split(",")[0].strip() or (request.client.host if request.client else "?")


# ── public ──────────────────────────────────────────────────────────
@router.get("/api/config")
def public_config():
    return {
        "chain_id": config.CHAIN_ID,
        "rewards_contract": config.REWARDS_CONTRACT_ADDRESS or None,
        "withdrawals_enabled": config.claims_enabled(),
        "payments_enabled": payments.enabled(),
        "coin_cap": economy.DAILY_COIN_CAP,
        "shop": {k: v for k, v in economy.SHOP_ITEMS.items()},
        "upgrades": economy.UPGRADE_COSTS, "weapons": economy.WEAPON_COSTS,
        "skins": economy.SKINS, "star_products": payments.STAR_PRODUCTS,
        "arena": {g: {"tick_ms": v["tick_ms"], "max_ticks": v["max_ticks"]} for g, v in arena.GAMES.items()},
        "daily_attempts": config.DAILY_ATTEMPTS,
        "min_withdraw": config.MIN_WITHDRAW,
        "max_withdraw_per_day": config.MAX_WITHDRAW_PER_DAY,
    }


@router.get("/api/stats")
def stats():
    with db.tx() as cur:
        return economy.public_stats(cur)


@router.get("/api/leaderboard")
def leaderboard():
    with db.tx() as cur:
        return economy.leaderboard(cur)


@router.get("/api/game-leaderboard")
def game_leaderboard(game: str):
    with db.tx() as cur:
        return economy.game_leaderboard(cur, game)


# ── auth ────────────────────────────────────────────────────────────
class TelegramLogin(BaseModel):
    init_data: str = Field(max_length=4096)


class WalletLogin(BaseModel):
    address: str
    signature: str = Field(max_length=200)


@router.post("/api/auth/telegram")
def login_telegram(body: TelegramLogin, request: Request):
    rate_limit(f"auth:{ip(request)}", 30)
    try:
        tg = auth.verify_telegram_init_data(body.init_data)
    except AuthError as e:
        raise HTTPException(401, str(e)) from e
    uid = int(tg["id"])
    with db.tx() as cur:
        economy.ensure_user(cur, uid, tg.get("username") or tg.get("first_name"))
        economy.mark_active(cur, uid)
        state = economy.full_state(cur, uid)
    return {"token": auth.make_token(uid, "telegram"), "state": state}


@router.get("/api/auth/nonce")
def wallet_nonce(address: str, request: Request, purpose: str = "login"):
    rate_limit(f"nonce:{ip(request)}", 30)
    try:
        return {"message": auth.issue_nonce(address, "link" if purpose == "link" else "login")}
    except AuthError as e:
        raise HTTPException(400, str(e)) from e


@router.post("/api/auth/wallet")
def login_wallet(body: WalletLogin, request: Request):
    rate_limit(f"auth:{ip(request)}", 30)
    try:
        address = auth.verify_wallet_signature(body.address, body.signature)
    except AuthError as e:
        raise HTTPException(401, str(e)) from e
    with db.tx() as cur:
        uid = economy.user_for_wallet(cur, address)
        economy.mark_active(cur, uid)
        state = economy.full_state(cur, uid)
    return {"token": auth.make_token(uid, "wallet"), "state": state}


@router.post("/api/wallet/link")
def link_wallet(body: WalletLogin, user=CurrentUser):
    """Telegram player proves ownership of a wallet to receive withdrawals there."""
    try:
        address = auth.verify_wallet_signature(body.address, body.signature)
    except AuthError as e:
        raise HTTPException(401, str(e)) from e
    with db.tx() as cur:
        economy.link_wallet(cur, user["user_id"], address)
        return economy.full_state(cur, user["user_id"])


# ── player ──────────────────────────────────────────────────────────
@router.get("/api/me")
def me(user=CurrentUser):
    with db.tx() as cur:
        return economy.full_state(cur, user["user_id"])


class EarnItem(BaseModel):
    source: str = Field(max_length=40)
    amount: Decimal = Field(ge=0, le=1000)
    xp: float = 0
    count: int = 1


class EarnBody(BaseModel):
    items: list[EarnItem] = Field(max_length=50)
    mult_used: int = Field(default=0, ge=0, le=500)   # 1.5x multiplier charges spent client-side


@router.post("/api/earn")
def earn(body: EarnBody, user=CurrentUser):
    rate_limit(f"earn:{user['user_id']}", 40)
    with db.tx() as cur:
        if body.mult_used:
            cur.execute("""UPDATE user_shop SET multiplier_actions_left = GREATEST(multiplier_actions_left - %s, 0)
                           WHERE user_id = %s""", (body.mult_used, user["user_id"]))
        return economy.earn_batch(cur, user["user_id"], [i.model_dump() for i in body.items])


class ScoreBody(BaseModel):
    game: str
    score: int


@router.post("/api/score")
def score(body: ScoreBody, user=CurrentUser):
    rate_limit(f"score:{user['user_id']}", 30)
    with db.tx() as cur:
        return economy.submit_score(cur, user["user_id"], body.game, body.score)


@router.get("/api/score")
def my_score(game: str, user=CurrentUser):
    with db.tx() as cur:
        return {"score": economy.my_game_score(cur, user["user_id"], game)}


class ItemBody(BaseModel):
    item: str


@router.post("/api/shop/buy")
def shop_buy(body: ItemBody, user=CurrentUser):
    with db.tx() as cur:
        res = economy.buy_item(cur, user["user_id"], body.item)
        res["state"] = economy.full_state(cur, user["user_id"])
        return res


@router.post("/api/shop/use")
def shop_use(body: ItemBody, user=CurrentUser):
    with db.tx() as cur:
        return {"left": economy.use_item(cur, user["user_id"], body.item)}


class UpgradeBody(BaseModel):
    kind: str


@router.post("/api/upgrade")
def upgrade(body: UpgradeBody, user=CurrentUser):
    with db.tx() as cur:
        return economy.buy_upgrade(cur, user["user_id"], body.kind)


class WeaponBody(BaseModel):
    idx: int


@router.post("/api/weapon")
def weapon(body: WeaponBody, user=CurrentUser):
    with db.tx() as cur:
        return economy.unlock_weapon(cur, user["user_id"], body.idx)


@router.post("/api/daily")
def daily(user=CurrentUser):
    with db.tx() as cur:
        return economy.daily_bonus(cur, user["user_id"])


class AirdropBody(BaseModel):
    type: str


@router.post("/api/airdrop")
def do_airdrop(body: AirdropBody, user=CurrentUser):
    with db.tx() as cur:
        res = economy.airdrop(cur, user["user_id"], body.type)
        cur.execute("SELECT coins FROM users WHERE user_id = %s", (user["user_id"],))
        res["coins"] = cur.fetchone()["coins"]
        return res


class ReferralBody(BaseModel):
    code: str = Field(max_length=40)


@router.post("/api/referral")
def referral(body: ReferralBody, user=CurrentUser):
    with db.tx() as cur:
        return economy.apply_referral(cur, user["user_id"], body.code)


# ── withdrawals ─────────────────────────────────────────────────────
class WithdrawBody(BaseModel):
    amount: Decimal = Field(gt=0, le=1_000_000)


@router.post("/api/withdraw")
def withdraw(body: WithdrawBody, user=CurrentUser):
    rate_limit(f"withdraw:{user['user_id']}", 5)
    with db.tx() as cur:
        return claims.create_withdrawal(cur, user["user_id"], body.amount)


@router.get("/api/withdraw")
def withdraw_status(user=CurrentUser):
    with db.tx() as cur:
        return {"open": claims.open_voucher(cur, user["user_id"]), "history": claims.history(cur, user["user_id"])}


class SubmittedBody(BaseModel):
    claim_id: int
    tx_hash: str


@router.post("/api/withdraw/submitted")
def withdraw_submitted(body: SubmittedBody, user=CurrentUser):
    with db.tx() as cur:
        claims.mark_submitted(cur, user["user_id"], body.claim_id, body.tx_hash)
    return {"ok": True}


# ── payments ────────────────────────────────────────────────────────
class CheckoutBody(BaseModel):
    item_key: str


@router.post("/api/checkout")
def checkout(body: CheckoutBody, user=CurrentUser):
    rate_limit(f"checkout:{user['user_id']}", 10)
    return payments.create_checkout(user["user_id"], body.item_key)


@router.post("/api/stripe-webhook")
async def stripe_webhook(request: Request, stripe_signature: str = Header(default="")):
    payload = await request.body()
    payments.handle_webhook(payload, stripe_signature, db.tx)
    return {"received": True}


# ── Arena ───────────────────────────────────────────────────────────
class RunStart(BaseModel):
    game: str
    mode: str
    duel_id: str | None = Field(default=None, max_length=20)


@router.post("/api/run/start")
def run_start(body: RunStart, user=CurrentUser):
    rate_limit(f"run:{user['user_id']}", 30)
    with db.tx() as cur:
        return arena.start_run(cur, user["user_id"], body.game, body.mode, body.duel_id)


class RunFinish(BaseModel):
    run_id: str = Field(max_length=40)
    score: int
    inputs: list[list[int]] = Field(max_length=40000)


@router.post("/api/run/finish")
def run_finish(body: RunFinish, user=CurrentUser):
    rate_limit(f"finish:{user['user_id']}", 30)
    return arena.finish_run(db.tx, user["user_id"], body.run_id, body.inputs, body.score)


@router.get("/api/daily-challenge")
def daily_challenge(authorization: str = Header(default="")):
    uid = None
    if authorization.lower().startswith("bearer "):
        try:
            uid = auth.read_token(authorization[7:].strip())["user_id"]
        except auth.AuthError:
            uid = None
    with db.tx() as cur:
        return arena.daily_view(cur, uid)


@router.get("/api/league")
def league(user=CurrentUser):
    with db.tx() as cur:
        return arena.league_view(cur, user["user_id"])


class DuelBody(BaseModel):
    game: str


@router.post("/api/duel")
def duel_create(body: DuelBody, user=CurrentUser):
    rate_limit(f"duel:{user['user_id']}", 10)
    with db.tx() as cur:
        return arena.create_duel(cur, user["user_id"], body.game)


@router.get("/api/duels")
def duels_mine(user=CurrentUser):
    with db.tx() as cur:
        return arena.my_duels(cur, user["user_id"])


@router.get("/api/duel/{duel_id}")
def duel_get(duel_id: str, authorization: str = Header(default="")):
    uid = None
    if authorization.lower().startswith("bearer "):
        try:
            uid = auth.read_token(authorization[7:].strip())["user_id"]
        except auth.AuthError:
            pass
    with db.tx() as cur:
        return arena.duel_view(cur, duel_id[:20], uid)


@router.get("/api/replay/{run_id}")
def replay(run_id: str):
    with db.tx() as cur:
        return arena.get_replay(cur, run_id[:40])


# ── cosmetics & Stars ───────────────────────────────────────────────
class SkuBody(BaseModel):
    sku: str = Field(max_length=40)


@router.post("/api/cosmetics/buy")
def cosmetics_buy(body: SkuBody, user=CurrentUser):
    with db.tx() as cur:
        economy.buy_skin(cur, user["user_id"], body.sku)
        return economy.full_state(cur, user["user_id"])


@router.post("/api/cosmetics/equip")
def cosmetics_equip(body: SkuBody, user=CurrentUser):
    with db.tx() as cur:
        return economy.equip_skin(cur, user["user_id"], body.sku)


@router.post("/api/stars/invoice")
async def stars_invoice(body: SkuBody, request: Request, user=CurrentUser):
    if user["kind"] != "telegram" or user["user_id"] <= 0:
        raise HTTPException(400, "Stars purchases are available inside Telegram")
    tg = getattr(request.app.state, "tg", None)
    if not tg:
        raise HTTPException(503, "Telegram bot not configured")
    rate_limit(f"stars:{user['user_id']}", 20)
    return {"link": await payments.create_star_invoice(tg.bot, user["user_id"], body.sku)}


# ── admin ───────────────────────────────────────────────────────────
@router.get("/api/admin/metrics", dependencies=[Depends(admin.require_admin)])
def admin_metrics():
    with db.tx() as cur:
        return admin.metrics(cur)


@router.get("/api/admin/top-runs", dependencies=[Depends(admin.require_admin)])
def admin_top_runs():
    with db.tx() as cur:
        return admin.suspicious_runs(cur)


class RejectBody(BaseModel):
    reason: str = Field(max_length=200)


@router.post("/api/admin/runs/{run_id}/reject", dependencies=[Depends(admin.require_admin)])
def admin_reject(run_id: str, body: RejectBody):
    with db.tx() as cur:
        return arena.reject_run(cur, run_id, body.reason)

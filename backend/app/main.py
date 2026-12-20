"""Zyforix backend: FastAPI API + Telegram bot + background jobs, in one process.

Run locally:   uvicorn app.main:app --reload
On Render:     see render.yaml
"""
from __future__ import annotations

import asyncio
import hmac
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.encoders import jsonable_encoder
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from telegram import Update

from . import api, arena, bot, claims, config, db
from .economy import GameError

logging.basicConfig(format="%(asctime)s %(name)s %(levelname)s %(message)s", level=logging.INFO)
logging.getLogger("httpx").setLevel(logging.WARNING)
log = logging.getLogger("zyforix")


def _check_schema() -> None:
    with db.tx() as cur:
        cur.execute("""SELECT data_type FROM information_schema.columns
                       WHERE table_name = 'users' AND column_name = 'balance'""")
        t = cur.fetchone()["data_type"]
    if t != "numeric":
        raise RuntimeError(
            "Database is still on the Season 1 schema (float balances). "
            "Run `python -m app.migrate season2 --yes` once, then restart."
        )
    with db.tx() as cur:
        cur.execute("""CREATE UNIQUE INDEX IF NOT EXISTS users_wallet_unique
                       ON users (wallet_address) WHERE wallet_address IS NOT NULL""")


async def _jobs() -> None:
    while True:
        try:
            r = await asyncio.to_thread(claims.reconcile, db.tx)
            if r.get("paid") or r.get("refunded"):
                log.info("reconcile: %s", r)

            def _arena():
                with db.tx() as cur:
                    daily = arena.pay_daily_prizes(cur)
                with db.tx() as cur:
                    weeks = arena.close_league_weeks(cur)
                with db.tx() as cur:
                    cur.execute("UPDATE duels SET status = 'expired' WHERE status = 'open' AND expires_at < NOW()")
                return daily, weeks
            daily, weeks = await asyncio.to_thread(_arena)
            if daily or weeks:
                log.info("arena payouts: daily=%s leagues=%s", daily, weeks)
        except Exception:  # noqa: BLE001
            log.exception("background job failed")
        await asyncio.sleep(120)


@asynccontextmanager
async def lifespan(app: FastAPI):
    missing = config.missing_required()
    if missing:
        raise RuntimeError(f"Missing env vars: {missing}")
    db.init_schema()
    _check_schema()
    if not config.claims_enabled():
        log.warning("REWARDS_CONTRACT_ADDRESS / SIGNING_PRIVATE_KEY not set — withdrawals disabled")

    tg = bot.build()
    app.state.tg = tg
    if tg:
        await tg.initialize()
        await tg.start()
        if config.PUBLIC_URL and config.TELEGRAM_WEBHOOK_SECRET:
            url = f"{config.PUBLIC_URL.rstrip('/')}/telegram/webhook"
            await tg.bot.set_webhook(url, secret_token=config.TELEGRAM_WEBHOOK_SECRET,
                                     allowed_updates=["message", "callback_query", "pre_checkout_query"], drop_pending_updates=True)
            log.info("Telegram webhook set: %s", url)
        else:
            await tg.bot.delete_webhook()
            await tg.updater.start_polling(allowed_updates=["message", "callback_query", "pre_checkout_query"])
            log.info("Telegram bot polling (set PUBLIC_URL + TELEGRAM_WEBHOOK_SECRET for webhook mode)")

    jobs = asyncio.create_task(_jobs())
    yield
    jobs.cancel()
    if tg:
        if tg.updater and tg.updater.running:
            await tg.updater.stop()
        await tg.stop()
        await tg.shutdown()
    db.close()


app = FastAPI(title="Zyforix API", version="2.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=config.ALLOWED_ORIGINS + (["http://localhost:5173", "http://localhost:8000", "http://127.0.0.1:8000"]
                                            if config.ENV == "development" else []),
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)
app.include_router(api.router)


@app.exception_handler(GameError)
async def game_error(_: Request, e: GameError):
    return JSONResponse({"error": str(e)}, status_code=e.status)


@app.exception_handler(HTTPException)
async def http_error(_: Request, e: HTTPException):
    return JSONResponse({"error": e.detail}, status_code=e.status_code)


@app.exception_handler(Exception)
async def unhandled(_: Request, e: Exception):
    log.exception("unhandled error")
    return JSONResponse({"error": "Server error"}, status_code=500)   # never leak internals


@app.get("/")
@app.get("/health")
def health():
    return {"ok": True}


@app.post("/telegram/webhook")
async def telegram_webhook(request: Request, x_telegram_bot_api_secret_token: str = Header(default="")):
    if not config.TELEGRAM_WEBHOOK_SECRET or not hmac.compare_digest(
            x_telegram_bot_api_secret_token, config.TELEGRAM_WEBHOOK_SECRET):
        raise HTTPException(403, "forbidden")
    tg = request.app.state.tg
    if tg:
        await tg.process_update(Update.de_json(await request.json(), tg.bot))
    return {"ok": True}


_ = jsonable_encoder  # Decimal → float in JSON responses is handled by FastAPI's encoder

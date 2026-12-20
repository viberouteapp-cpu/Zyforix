import hashlib
import hmac
import json
import time
from decimal import Decimal

import psycopg
import pytest
from eth_account import Account
from eth_account.messages import encode_defunct, encode_typed_data

from app import claims, config, db
from conftest import BOT_TOKEN, SIGNER_KEY, TEST_DB, tg_init_data


def wallet_login(client, acct, purpose="login", token=None):
    msg = client.get("/api/auth/nonce", params={"address": acct.address, "purpose": purpose}).json()["message"]
    sig = acct.sign_message(encode_defunct(text=msg)).signature.hex()
    if purpose == "link":
        return client.post("/api/wallet/link", json={"address": acct.address, "signature": sig},
                           headers={"Authorization": f"Bearer {token}"})
    return client.post("/api/auth/wallet", json={"address": acct.address, "signature": sig})


def H(tok):
    return {"Authorization": f"Bearer {tok}"}


def give(uid, amount):
    """Give $FORGE."""
    with db.tx() as cur:
        cur.execute("UPDATE users SET balance = balance + %s WHERE user_id = %s", (Decimal(amount), int(uid)))


def give_coins(uid, amount):
    with db.tx() as cur:
        cur.execute("UPDATE users SET coins = coins + %s WHERE user_id = %s", (Decimal(amount), int(uid)))


@pytest.fixture()
def tg(client, monkeypatch):
    monkeypatch.setattr(config, "BOT_TOKEN", BOT_TOKEN)
    r = client.post("/api/auth/telegram", json={"init_data": tg_init_data(777)})
    assert r.status_code == 200, r.text
    return r.json()["token"]


# ── the v1 exploits are gone ─────────────────────────────────────────
def test_old_unauthenticated_endpoints_are_gone(client):
    for path in ("/api/sign-claim", "/api/set-wallet", "/api/web-earn", "/api/spend"):
        assert client.post(path, json={"user_id": "web_user", "amount": 1e40}).status_code in (404, 405)


def test_earn_requires_login(client):
    assert client.post("/api/earn", json={"items": [{"source": "snake", "amount": 1}]}).status_code == 401
    assert client.post("/api/earn", json={"items": []}, headers=H("garbage")).status_code == 401


def test_arcade_earns_coins_never_forge_and_is_capped(client, tg):
    r = client.post("/api/earn", headers=H(tg), json={"items": [{"source": "snake", "amount": 999}]}).json()
    assert Decimal(str(r["credited"])) == Decimal("2500")          # per-event cap (0.25 × 10,000)
    assert Decimal(str(r["balance"])) == 0                          # arcade never pays $FORGE
    for _ in range(5):
        client.post("/api/earn", headers=H(tg), json={"items": [{"source": "snake", "amount": 0.25}]})
    me = client.get("/api/me", headers=H(tg)).json()
    assert Decimal(str(me["coins"])) == Decimal("5000")             # per-minute cap
    from app import economy
    for _ in range(20):
        economy._minute.clear()
        client.post("/api/earn", headers=H(tg), json={"items": [{"source": "snake", "amount": 0.25}] * 3})
    me = client.get("/api/me", headers=H(tg)).json()
    assert Decimal(str(me["coins"])) == Decimal("20000")            # daily cap
    assert Decimal(str(me["balance"])) == 0


# ── Telegram auth ────────────────────────────────────────────────────
def test_telegram_login_rejects_forged_and_expired(client, monkeypatch):
    monkeypatch.setattr(config, "BOT_TOKEN", BOT_TOKEN)
    assert client.post("/api/auth/telegram", json={"init_data": tg_init_data(1, bot_token="999:OTHER")}).status_code == 401
    old = tg_init_data(1, auth_date=int(time.time()) - 3 * 86400)
    assert client.post("/api/auth/telegram", json={"init_data": old}).status_code == 401
    tampered = tg_init_data(1).replace("%22id%22%3A1", "%22id%22%3A2")
    assert client.post("/api/auth/telegram", json={"init_data": tampered}).status_code == 401


# ── wallet auth ──────────────────────────────────────────────────────
def test_wallet_login_and_nonce_cannot_be_reused(client):
    a = Account.create()
    r = wallet_login(client, a)
    assert r.status_code == 200 and r.json()["state"]["wallet_address"] == a.address.lower()
    # replaying the same signature fails (nonce consumed)
    msg = client.get("/api/auth/nonce", params={"address": a.address}).json()["message"]
    sig = a.sign_message(encode_defunct(text=msg)).signature.hex()
    assert client.post("/api/auth/wallet", json={"address": a.address, "signature": sig}).status_code == 200
    assert client.post("/api/auth/wallet", json={"address": a.address, "signature": sig}).status_code == 401


def test_wallet_login_rejects_someone_elses_signature(client):
    victim, attacker = Account.create(), Account.create()
    msg = client.get("/api/auth/nonce", params={"address": victim.address}).json()["message"]
    sig = attacker.sign_message(encode_defunct(text=msg)).signature.hex()
    assert client.post("/api/auth/wallet", json={"address": victim.address, "signature": sig}).status_code == 401


def test_link_wallet_merges_web_account_and_blocks_double_link(client, tg, monkeypatch):
    a = Account.create()
    web = wallet_login(client, a).json()
    give(web["state"]["user_id"], "2")
    r = wallet_login(client, a, "link", tg)
    assert r.status_code == 200, r.text
    assert Decimal(str(r.json()["balance"])) == Decimal("2")
    assert r.json()["wallet_address"] == a.address.lower()
    # logging in with the wallet now opens the Telegram account
    assert wallet_login(client, a).json()["state"]["user_id"] == "777"
    # a different Telegram user cannot take the same wallet
    other = client.post("/api/auth/telegram", json={"init_data": tg_init_data(888, "bob")}).json()["token"]
    assert wallet_login(client, a, "link", other).status_code == 409


# ── shop uses server prices ──────────────────────────────────────────
def test_shop_prices_and_limits(client, tg):
    assert client.post("/api/shop/buy", headers=H(tg), json={"item": "earnpass"}).status_code == 402
    give_coins(777, "6000")
    r = client.post("/api/shop/buy", headers=H(tg), json={"item": "padwide"}).json()
    assert Decimal(str(r["coins"])) == Decimal("4600")
    give_coins(777, "10000")
    for _ in range(3):
        client.post("/api/shop/buy", headers=H(tg), json={"item": "padwide"})
    assert client.post("/api/shop/buy", headers=H(tg), json={"item": "padwide"}).status_code == 400
    assert client.post("/api/shop/buy", headers=H(tg), json={"item": "free_money"}).status_code == 400
    give_coins(777, "6000")
    assert client.post("/api/weapon", headers=H(tg), json={"idx": 2}).json()["weapon"] == "Spread"
    assert client.get("/api/me", headers=H(tg)).json()["weapons_owned"][2] == 1
    assert client.post("/api/weapon", headers=H(tg), json={"idx": 2}).status_code == 400
    give_coins(777, "100")
    r = client.post("/api/upgrade", headers=H(tg), json={"kind": "pickaxe"}).json()
    assert r["level"] == 1 and Decimal(str(r["cost"])) == Decimal("100")
    assert Decimal(str(client.get("/api/me", headers=H(tg)).json()["balance"])) == 0   # FORGE untouched


def test_airdrop_cooldown_and_daily(client, tg):
    assert client.post("/api/airdrop", headers=H(tg), json={"type": "wave"}).status_code == 200
    assert client.post("/api/airdrop", headers=H(tg), json={"type": "wave"}).status_code == 429
    r = client.post("/api/daily", headers=H(tg)).json()
    assert r["currency"] == "coins" and Decimal(str(r["reward"])) == 30
    assert client.post("/api/daily", headers=H(tg)).status_code == 429


def test_scores_only_for_known_games(client, tg):
    assert client.post("/api/score", headers=H(tg), json={"game": "snake", "score": 50}).json()["new_best"]
    assert not client.post("/api/score", headers=H(tg), json={"game": "snake", "score": 10}).json()["new_best"]
    assert client.post("/api/score", headers=H(tg), json={"game": "junk_mode_104", "score": 5}).status_code == 400
    assert client.get("/api/game-leaderboard", params={"game": "snake"}).json()[0]["score"] == 50


# ── withdrawals ──────────────────────────────────────────────────────
def recover_voucher(v):
    msg = {"types": claims.CLAIM_TYPES, "primaryType": "Claim",
           "domain": {"name": "ForgeRewards", "version": "2", "chainId": v["chain_id"], "verifyingContract": v["contract"]},
           "message": {"to": v["wallet"], "amount": int(v["amount_wei"]), "claimId": v["claim_id"], "deadline": v["deadline"]}}
    return Account.recover_message(encode_typed_data(full_message=msg), signature=v["signature"])


def test_withdraw_flow_and_refund(client, monkeypatch):
    a = Account.create()
    tok = wallet_login(client, a).json()["token"]
    uid = client.get("/api/me", headers=H(tok)).json()["user_id"]
    assert client.post("/api/withdraw", headers=H(tok), json={"amount": 1}).status_code == 402
    give(uid, "5")
    v = client.post("/api/withdraw", headers=H(tok), json={"amount": "1.5"}).json()
    assert recover_voucher(v) == Account.from_key(SIGNER_KEY).address
    assert v["wallet"].lower() == a.address.lower() and v["amount_wei"] == str(15 * 10**17)
    assert Decimal(str(client.get("/api/me", headers=H(tok)).json()["balance"])) == Decimal("3.5")
    # only one open voucher at a time, and it can be resumed
    assert client.post("/api/withdraw", headers=H(tok), json={"amount": 1}).status_code == 409
    assert client.get("/api/withdraw", headers=H(tok)).json()["open"]["claim_id"] == v["claim_id"]

    # not claimed on-chain and past deadline → refunded
    with db.tx() as cur:
        cur.execute("UPDATE claims SET deadline = 1 WHERE id = %s", (v["claim_id"],))
    assert claims.reconcile(db.tx, checker=lambda cid: False) == {"paid": 0, "refunded": 1}
    assert Decimal(str(client.get("/api/me", headers=H(tok)).json()["balance"])) == Decimal("5")
    assert claims.reconcile(db.tx, checker=lambda cid: False) == {"paid": 0, "refunded": 0}

    # claimed on-chain → paid, counted in stats
    v2 = client.post("/api/withdraw", headers=H(tok), json={"amount": 2}).json()
    client.post("/api/withdraw/submitted", headers=H(tok), json={"claim_id": v2["claim_id"], "tx_hash": "0x" + "a" * 64})
    assert claims.reconcile(db.tx, checker=lambda cid: True) == {"paid": 1, "refunded": 0}
    assert Decimal(str(client.get("/api/stats").json()["totalForgeWithdrawn"])) == Decimal("2")


def test_reconcile_never_refunds_when_rpc_fails(client):
    a = Account.create()
    tok = wallet_login(client, a).json()["token"]
    uid = client.get("/api/me", headers=H(tok)).json()["user_id"]
    give(uid, "1")
    v = client.post("/api/withdraw", headers=H(tok), json={"amount": 1}).json()
    with db.tx() as cur:
        cur.execute("UPDATE claims SET deadline = 1 WHERE id = %s", (v["claim_id"],))

    def boom(_):
        raise ConnectionError("rpc down")
    assert claims.reconcile(db.tx, checker=boom)["refunded"] == 0
    assert Decimal(str(client.get("/api/me", headers=H(tok)).json()["balance"])) == Decimal("0")


def test_withdraw_needs_verified_wallet(client, tg):
    give(777, "5")
    assert client.post("/api/withdraw", headers=H(tg), json={"amount": 1}).status_code == 409


# ── Stripe ───────────────────────────────────────────────────────────
def test_stripe_webhook_is_idempotent(client, tg, monkeypatch):
    monkeypatch.setattr(config, "STRIPE_WEBHOOK_SECRET", "whsec_test")
    event = {"id": "evt_1", "object": "event", "type": "checkout.session.completed",
             "data": {"object": {"id": "cs_1", "object": "checkout.session", "payment_status": "paid",
                                 "metadata": {"user_id": "777", "item_key": "topup_20"}}}}
    body = json.dumps(event)

    def post():
        t = int(time.time())
        sig = hmac.new(b"whsec_test", f"{t}.{body}".encode(), hashlib.sha256).hexdigest()
        return client.post("/api/stripe-webhook", content=body, headers={"Stripe-Signature": f"t={t},v1={sig}"})
    assert post().status_code == 200
    assert post().status_code == 200
    assert Decimal(str(client.get("/api/me", headers=H(tg)).json()["balance"])) == Decimal("20")
    bad = client.post("/api/stripe-webhook", content=body, headers={"Stripe-Signature": "t=1,v1=00"})
    assert bad.status_code == 400


# ── Season 2 migration on a copy of the v1 schema ────────────────────
V1_SCHEMA = """
CREATE TABLE users (user_id BIGINT PRIMARY KEY, username TEXT, wallet_address TEXT,
  balance DOUBLE PRECISION DEFAULT 0, total_mined DOUBLE PRECISION DEFAULT 0, xp INTEGER DEFAULT 0,
  level INTEGER DEFAULT 1, energy DOUBLE PRECISION DEFAULT 100, last_energy_update TIMESTAMP DEFAULT NOW(),
  mining_session_start TIMESTAMP, session_active BOOLEAN DEFAULT FALSE, referral_code TEXT UNIQUE,
  referred_by BIGINT, last_claim TIMESTAMP, streak INTEGER DEFAULT 0, weapons_owned INTEGER DEFAULT 1,
  created_at TIMESTAMP DEFAULT NOW());
CREATE TABLE referrals (referrer_id BIGINT, referred_id BIGINT PRIMARY KEY, reward_earned DOUBLE PRECISION DEFAULT 0);
INSERT INTO users (user_id, username, wallet_address, balance, total_mined, xp, level, referral_code)
VALUES (1, 'whale', '0xAAA', 1e40, 1e40, 50, 7, 'FORGE-1'), (2, 'bob', '0xAAA', 3.2, 4, 10, 2, 'FORGE-2'),
       (-5, 'web', '0xbbb', 0.5, 0.5, 0, 1, 'WEB-5');
CREATE TABLE game_stats (user_id BIGINT, game TEXT, score INTEGER, earned DOUBLE PRECISION, played_at TIMESTAMP DEFAULT NOW());
INSERT INTO game_stats (user_id, game, score, earned) VALUES
  (2, 'premium_whale', 0, 500), (2, 'premium_topup_20', 0, 20),   -- real purchases
  (1, 'premium_vip', 0, 10), (1, 'snake', 0, 5);                  -- forged label via old /api/earn
"""


def test_season2_migration(fresh_db):
    with psycopg.connect(TEST_DB, autocommit=True) as c:
        c.execute(V1_SCHEMA)
    from app import migrate, main
    with pytest.raises(RuntimeError, match="Season 1 schema"):
        db.init_schema()
        main._check_schema()
    migrate.season2()
    main._check_schema()
    with db.tx() as cur:
        cur.execute("SELECT * FROM users ORDER BY user_id")
        rows = cur.fetchall()
        assert all(r["wallet_address"] is None for r in rows)
        bal = {r["user_id"]: r["balance"] for r in rows}
        assert bal == {-5: 0, 1: 0, 2: Decimal("520")}                  # only real purchases restored
        whale = next(r for r in rows if r["user_id"] == 1)
        assert whale["level"] == 7 and whale["xp"] == 50                # progress kept
        cur.execute("SELECT balance FROM season1_snapshot WHERE user_id = 1")
        assert cur.fetchone()["balance"] == 1e40                       # history kept
    migrate.season2()  # second run is a no-op
    with db.tx() as cur:
        cur.execute("SELECT balance FROM users WHERE user_id = 2")
        assert cur.fetchone()["balance"] == Decimal("520")

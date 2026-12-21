"""Core API: auth, Coins economy, shop, withdrawals, Stripe (ported from the Python backend's suite)."""
import hashlib
import hmac
import json
import time
from decimal import Decimal

from eth_account import Account
from eth_account.messages import encode_defunct, encode_typed_data

from conftest import BOT_TOKEN, CONTRACT, SIGNER_KEY, STUB, jobs, sql, tg_init_data

CLAIM_TYPES = {
    "EIP712Domain": [{"name": "name", "type": "string"}, {"name": "version", "type": "string"},
                     {"name": "chainId", "type": "uint256"}, {"name": "verifyingContract", "type": "address"}],
    "Claim": [{"name": "to", "type": "address"}, {"name": "amount", "type": "uint256"},
              {"name": "claimId", "type": "uint256"}, {"name": "deadline", "type": "uint256"}],
}


def H(tok):
    return {"Authorization": f"Bearer {tok}"}


def give(uid, amount):
    sql("UPDATE users SET balance = balance + %s WHERE user_id = %s", (Decimal(amount), int(uid)))


def give_coins(uid, amount):
    sql("UPDATE users SET coins = coins + %s WHERE user_id = %s", (Decimal(amount), int(uid)))


def wallet_login(client, acct, purpose="login", token=None):
    msg = client.get("/api/auth/nonce", params={"address": acct.address, "purpose": purpose}).json()["message"]
    sig = acct.sign_message(encode_defunct(text=msg)).signature.hex()
    if purpose == "link":
        return client.post("/api/wallet/link", json={"address": acct.address, "signature": sig}, headers=H(token))
    return client.post("/api/auth/wallet", json={"address": acct.address, "signature": sig})


def tg_login(client, uid=777, name="alice"):
    r = client.post("/api/auth/telegram", json={"init_data": tg_init_data(uid, name)})
    assert r.status_code == 200, r.text
    return r.json()["token"]


def test_health_and_config(client):
    assert client.get("/health").json() == {"ok": True}
    cfg = client.get("/api/config").json()
    assert cfg["withdrawals_enabled"] and cfg["skins"]["snake_neon"]["coins"] == 3000


def test_old_v1_endpoints_are_gone(client):
    for path in ("/api/sign-claim", "/api/set-wallet", "/api/web-earn", "/api/spend"):
        assert client.post(path, json={"user_id": "web_user", "amount": 1e40}).status_code == 404


def test_earn_requires_login(client):
    assert client.post("/api/earn", json={"items": [{"source": "snake", "amount": 1}]}).status_code == 401
    assert client.post("/api/earn", json={"items": []}, headers=H("garbage")).status_code == 401


def test_arcade_earns_coins_never_forge_and_is_capped(client):
    tg = tg_login(client)
    r = client.post("/api/earn", headers=H(tg), json={"items": [{"source": "snake", "amount": 5000}]})
    assert r.status_code == 422                                     # absurd amounts are refused outright
    r = client.post("/api/earn", headers=H(tg), json={"items": [{"source": "snake", "amount": 999}]}).json()
    assert Decimal(str(r["credited"])) == 2500 and r["balance"] == 0  # per-event cap, never $FORGE
    for _ in range(5):
        client.post("/api/earn", headers=H(tg), json={"items": [{"source": "snake", "amount": 0.25}]})
    assert Decimal(str(client.get("/api/me", headers=H(tg)).json()["coins"])) == 5000       # per-minute cap
    for _ in range(20):
        sql("UPDATE earn_daily SET minute_start = NULL")
        client.post("/api/earn", headers=H(tg), json={"items": [{"source": "snake", "amount": 0.25}] * 3})
    me = client.get("/api/me", headers=H(tg)).json()
    assert Decimal(str(me["coins"])) == 20000 and me["balance"] == 0                       # daily cap


def test_telegram_login_rejects_forged_and_expired(client):
    assert client.post("/api/auth/telegram", json={"init_data": tg_init_data(1, bot_token="999:OTHER")}).status_code == 401
    old = tg_init_data(1, auth_date=int(time.time()) - 3 * 86400)
    assert client.post("/api/auth/telegram", json={"init_data": old}).status_code == 401
    tampered = tg_init_data(1).replace("%22id%22%3A1", "%22id%22%3A2")
    assert client.post("/api/auth/telegram", json={"init_data": tampered}).status_code == 401


def test_wallet_login_and_nonce_cannot_be_reused(client):
    a = Account.create()
    r = wallet_login(client, a)
    assert r.status_code == 200 and r.json()["state"]["wallet_address"] == a.address.lower()
    msg = client.get("/api/auth/nonce", params={"address": a.address}).json()["message"]
    sig = a.sign_message(encode_defunct(text=msg)).signature.hex()
    assert client.post("/api/auth/wallet", json={"address": a.address, "signature": sig}).status_code == 200
    assert client.post("/api/auth/wallet", json={"address": a.address, "signature": sig}).status_code == 401


def test_wallet_login_rejects_someone_elses_signature(client):
    victim, attacker = Account.create(), Account.create()
    msg = client.get("/api/auth/nonce", params={"address": victim.address}).json()["message"]
    sig = attacker.sign_message(encode_defunct(text=msg)).signature.hex()
    assert client.post("/api/auth/wallet", json={"address": victim.address, "signature": sig}).status_code == 401


def test_web_user_id_matches_v1_formula(client):
    a = Account.create()
    uid = wallet_login(client, a).json()["state"]["user_id"]
    assert int(uid) == -int(hashlib.sha256(a.address.lower().encode()).hexdigest()[:15], 16)


def test_link_wallet_merges_web_account_and_blocks_double_link(client):
    tg = tg_login(client)
    a = Account.create()
    web = wallet_login(client, a).json()
    give(web["state"]["user_id"], "2")
    give_coins(web["state"]["user_id"], "40")
    r = wallet_login(client, a, "link", tg)
    assert r.status_code == 200, r.text
    assert Decimal(str(r.json()["balance"])) == 2 and Decimal(str(r.json()["coins"])) == 40
    assert wallet_login(client, a).json()["state"]["user_id"] == "777"
    other = tg_login(client, 888, "bob")
    assert wallet_login(client, a, "link", other).status_code == 409


def test_shop_prices_and_limits(client):
    tg = tg_login(client)
    assert client.post("/api/shop/buy", headers=H(tg), json={"item": "earnpass"}).status_code == 402
    give_coins(777, "6000")
    assert Decimal(str(client.post("/api/shop/buy", headers=H(tg), json={"item": "padwide"}).json()["coins"])) == 4600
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
    assert r["level"] == 1 and r["cost"] == 100
    assert client.post("/api/upgrade", headers=H(tg), json={"kind": "pickaxe; DROP TABLE users"}).status_code == 400
    assert client.post("/api/shop/use", headers=H(tg), json={"item": "padwide"}).json()["left"] == 3


def test_airdrop_cooldown_and_daily(client):
    tg = tg_login(client)
    assert client.post("/api/airdrop", headers=H(tg), json={"type": "wave"}).status_code == 200
    assert client.post("/api/airdrop", headers=H(tg), json={"type": "wave"}).status_code == 429
    r = client.post("/api/daily", headers=H(tg)).json()
    assert r["currency"] == "coins" and r["reward"] == 30
    assert client.post("/api/daily", headers=H(tg)).status_code == 429


def test_scores_only_for_known_games(client):
    tg = tg_login(client)
    assert client.post("/api/score", headers=H(tg), json={"game": "snake", "score": 50}).json()["new_best"]
    assert not client.post("/api/score", headers=H(tg), json={"game": "snake", "score": 10}).json()["new_best"]
    assert client.post("/api/score", headers=H(tg), json={"game": "junk_mode_104", "score": 5}).status_code == 400
    assert client.get("/api/game-leaderboard", params={"game": "snake"}).json()[0]["score"] == 50


def test_referral(client):
    ana = tg_login(client, 101, "ana")
    code = client.get("/api/me", headers=H(ana)).json()["referral_code"]
    ben = tg_login(client, 102, "ben")
    assert client.post("/api/referral", headers=H(ben), json={"code": code}).json()["referrer_id"] == "101"
    assert client.post("/api/referral", headers=H(ana), json={"code": "NOPE"}).status_code == 404
    # nothing is paid while the referral is still pending (the new player hasn't qualified yet)
    client.post("/api/earn", headers=H(ben), json={"items": [{"source": "snake", "amount": 0.1}]})
    assert Decimal(str(client.get("/api/me", headers=H(ana)).json()["coins"])) == 0
    sql("UPDATE referrals SET status = 'qualified' WHERE referred_id = 102")
    client.post("/api/earn", headers=H(ben), json={"items": [{"source": "pong", "amount": 0.1}]})
    assert Decimal(str(client.get("/api/me", headers=H(ana)).json()["coins"])) == 50      # 5% of 1000 once qualified


# ── withdrawals ──────────────────────────────────────────────────────
def recover_voucher(v):
    msg = {"types": CLAIM_TYPES, "primaryType": "Claim",
           "domain": {"name": "ForgeRewards", "version": "2", "chainId": v["chain_id"], "verifyingContract": v["contract"]},
           "message": {"to": v["wallet"], "amount": int(v["amount_wei"]), "claimId": v["claim_id"], "deadline": v["deadline"]}}
    return Account.recover_message(encode_typed_data(full_message=msg), signature=v["signature"])


def test_withdraw_flow_and_refund(client):
    a = Account.create()
    tok = wallet_login(client, a).json()["token"]
    uid = client.get("/api/me", headers=H(tok)).json()["user_id"]
    assert client.post("/api/withdraw", headers=H(tok), json={"amount": 1}).status_code == 402
    give(uid, "5")
    v = client.post("/api/withdraw", headers=H(tok), json={"amount": "1.5"}).json()
    assert recover_voucher(v) == Account.from_key(SIGNER_KEY).address
    assert v["wallet"].lower() == a.address.lower() and v["amount_wei"] == str(15 * 10**17)
    assert v["claim_id"] > 1_700_000_000_000                         # sequence starts at a timestamp
    assert Decimal(str(client.get("/api/me", headers=H(tok)).json()["balance"])) == Decimal("3.5")
    assert client.post("/api/withdraw", headers=H(tok), json={"amount": 1}).status_code == 409
    assert client.get("/api/withdraw", headers=H(tok)).json()["open"]["claim_id"] == v["claim_id"]

    sql("UPDATE claims SET deadline = 1 WHERE id = %s", (v["claim_id"],))
    STUB["claimed"] = False
    assert jobs(client, "reconcile")["reconcile"] == {"paid": 0, "refunded": 1}
    assert Decimal(str(client.get("/api/me", headers=H(tok)).json()["balance"])) == 5
    assert jobs(client, "reconcile")["reconcile"] == {"paid": 0, "refunded": 0}

    v2 = client.post("/api/withdraw", headers=H(tok), json={"amount": 2}).json()
    client.post("/api/withdraw/submitted", headers=H(tok), json={"claim_id": v2["claim_id"], "tx_hash": "0x" + "a" * 64})
    STUB["claimed"] = True
    assert jobs(client, "reconcile")["reconcile"] == {"paid": 1, "refunded": 0}
    assert client.get("/api/stats").json()["totalForgeWithdrawn"] == 2


def test_reconcile_never_refunds_when_rpc_fails(client):
    a = Account.create()
    tok = wallet_login(client, a).json()["token"]
    give(client.get("/api/me", headers=H(tok)).json()["user_id"], "1")
    v = client.post("/api/withdraw", headers=H(tok), json={"amount": 1}).json()
    sql("UPDATE claims SET deadline = 1 WHERE id = %s", (v["claim_id"],))
    STUB["claimed"] = "error"
    assert jobs(client, "reconcile")["reconcile"]["refunded"] == 0
    assert client.get("/api/me", headers=H(tok)).json()["balance"] == 0


def test_withdraw_needs_verified_wallet(client):
    tg = tg_login(client)
    give(777, "5")
    assert client.post("/api/withdraw", headers=H(tg), json={"amount": 1}).status_code == 409


def test_jobs_and_admin_need_tokens(client):
    assert client.post("/api/jobs/run", json={}).status_code == 403
    assert client.get("/api/admin/metrics").status_code == 403
    assert client.post("/api/telegram/webhook", json={}).status_code == 403


def test_stripe_webhook_is_idempotent(client):
    tg = tg_login(client)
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
    me = client.get("/api/me", headers=H(tg)).json()
    assert Decimal(str(me["balance"])) == 0 and Decimal(str(me["coins"])) == 4000      # legacy $FORGE bundles now deliver Coins only
    assert client.post("/api/stripe-webhook", content=body, headers={"Stripe-Signature": "t=1,v1=00"}).status_code == 400

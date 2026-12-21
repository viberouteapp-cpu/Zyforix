"""Role-based admin console, audit trail, treasury approvals, and the $FORGE migration eligibility ledger."""
from datetime import datetime, timedelta, timezone

from eth_abi import encode
from eth_account import Account
from eth_account.messages import encode_defunct
from eth_utils import keccak

from conftest import sql
from test_api import H, tg_login

ADM = {"X-Admin-Token": "adm"}


def admin_login(client, acct):
    msg = client.get(f"/api/auth/nonce?address={acct.address}&purpose=admin").json()["message"]
    assert "admin console" in msg
    sig = acct.sign_message(encode_defunct(text=msg)).signature.hex()
    return client.post("/api/admin/login", json={"address": acct.address, "signature": "0x" + sig.removeprefix("0x")})


def grant(acct, role):
    sql("INSERT INTO admin_roles (wallet_address, role) VALUES (%s, %s) ON CONFLICT (wallet_address) DO UPDATE SET role = EXCLUDED.role",
        (acct.address.lower(), role))


def test_roles_limit_what_each_admin_can_do(client):
    nobody, mod, owner = Account.create(), Account.create(), Account.create()
    assert admin_login(client, nobody).status_code == 403
    grant(mod, "moderator"); grant(owner, "owner")
    m = admin_login(client, mod).json()
    assert m["role"] == "moderator" and "content" not in m["perms"]
    mt = H(m["token"])
    assert client.get("/api/admin/me", headers=mt).json()["role"] == "moderator"
    assert client.get("/api/me", headers=mt).status_code == 401                         # admin sessions can't play
    q = {"id": "x_q", "period": "daily", "title": "Test", "descr": "Test quest", "metric": "plays_today", "goal": 1}
    assert client.post("/api/admin/quests", headers=mt, json=q).status_code == 403
    assert client.get("/api/admin/treasury", headers=mt).status_code == 403
    tg_login(client, 701, "zed")
    assert client.post("/api/admin/users/701/flag", headers=mt, json={"flag": "bot pattern"}).status_code == 200
    assert client.get("/api/admin/users?q=zed", headers=mt).json()[0]["risk_flag"] == "bot pattern"
    # the action is audited under the moderator's wallet
    a = client.get("/api/admin/audit", headers=ADM).json()
    assert any(e["actor"] == mod.address.lower() and e["action"] == "POST /api/admin/users/701/flag" for e in a)
    # owner manages roles; revocation applies immediately to existing sessions
    ot = H(admin_login(client, owner).json()["token"])
    assert client.post("/api/admin/roles", headers=ot, json={"wallet": mod.address, "role": "none"}).status_code == 200
    assert client.get("/api/admin/me", headers=mt).status_code == 403
    assert client.post("/api/admin/roles", headers=ot, json={"wallet": owner.address, "role": "none"}).status_code == 422   # not yourself
    assert client.post("/api/admin/roles", headers=ot, json={"wallet": "nope", "role": "admin"}).status_code == 422


def test_treasury_needs_a_second_person_and_two_for_big_or_onchain(client):
    a, b, c = Account.create(), Account.create(), Account.create()
    for x in (a, b, c):
        grant(x, "finance")
    ta, tb, tc = (H(admin_login(client, x).json()["token"]) for x in (a, b, c))
    r = client.post("/api/admin/treasury/entries", headers=ta, json={"kind": "income", "source": "sponsorship", "amount_usd": 500, "memo": "Acme sponsorship"}).json()
    assert r["required_approvals"] == 1
    assert client.post(f"/api/admin/treasury/entries/{r['id']}/decide", headers=ta, json={"decision": "approve"}).status_code == 403   # not your own
    assert client.post(f"/api/admin/treasury/entries/{r['id']}/decide", headers=tb, json={"decision": "approve"}).json()["status"] == "approved"
    assert client.post("/api/admin/treasury/entries", headers=ta, json={"kind": "allocation", "category": "liquidity", "amount_usd": 100,
                                                                        "memo": "LP"}).status_code == 422          # liquidity must be an on-chain multisig move
    big = client.post("/api/admin/treasury/entries", headers=ta, json={"kind": "allocation", "category": "marketing", "amount_usd": 2000, "memo": "Q1 ads"}).json()
    assert big["required_approvals"] == 2
    assert client.post(f"/api/admin/treasury/entries/{big['id']}/decide", headers=tb, json={"decision": "approve"}).json()["status"] == "pending"
    assert client.post(f"/api/admin/treasury/entries/{big['id']}/decide", headers=tb, json={"decision": "approve"}).status_code == 409
    assert client.post(f"/api/admin/treasury/entries/{big['id']}/decide", headers=tc, json={"decision": "approve"}).json()["status"] == "approved"
    sql("""INSERT INTO purchases (provider, provider_ref, user_id, sku, kind, currency, amount_minor, usd_cents, fee_cents)
           VALUES ('stripe', 'in_x', NULL, 'plus_month', 'subscription', 'usd', 499, 499, 44), ('stars', 'ch_x', NULL, 'vip_30', 'subscription', 'xtr', 500, 650, 0)""")
    s = client.get("/api/admin/treasury", headers=ta).json()
    assert s["totals"] == {"gross": 499 + 650 + 50000, "fees": 44, "refunds": 0, "net": 499 + 650 + 50000 - 44}
    assert s["by_source"] == {"memberships": 499, "telegram_stars": 650, "sponsorship": 50000}
    mkt = [c for c in s["categories"] if c["id"] == "marketing"][0]
    assert mkt["allocated_cents"] == 200000
    rep = client.get(f"/api/admin/treasury/report?month={datetime.now(timezone.utc):%Y-%m}", headers=ta).json()
    assert rep["sales"]["gross"] == 1149 and rep["other_income"] == 50000 and rep["csv"].startswith("type,")
    assert client.post("/api/admin/treasury/targets", headers=ta, json={"targets": {"operating": 50}}).status_code == 422   # must total 100%


def leaf(index, account, amount):
    return keccak(keccak(encode(["uint256", "address", "uint256"], [index, account, amount])))


def verify(proof, root, lf):
    h = lf
    for p in proof:
        p = bytes.fromhex(p[2:])
        h = keccak(min(h, p) + max(h, p))
    return "0x" + h.hex() == root


def test_migration_eligibility_snapshot_review_and_merkle_proof(client):
    ana, ben = tg_login(client, 711, "ana"), tg_login(client, 712, "ben")
    wa, wb = Account.create(), Account.create()
    sql("UPDATE users SET wallet_address = %s WHERE user_id = 711", (wa.address.lower(),))
    sql("UPDATE users SET wallet_address = %s WHERE user_id = 712", (wb.address.lower(),))
    sql("INSERT INTO reward_pools (id, name, kind, budget) VALUES ('trivia', 'Trivia', 'trivia', 100), ('acme', 'Acme', 'sponsor', 100) ON CONFLICT DO NOTHING")
    rows = [(711, 10, "daily_prize:1"), (711, 5, "pool:trivia:trivia_week:2026-12-14"), (711, 50, "stripe:whale:cs_1"),
            (711, 1, "referral_prize:9"), (711, 3, "pool:acme:quest:x"), (712, 20, "league_prize:1"),
            (-999, 2, "daily_prize:2"), (-999, -2, "merged_into:711"), (711, 2, "merged_from:-999")]
    sql("INSERT INTO users (user_id, username, referral_code) VALUES (-999, 'web', 'WEB-1') ON CONFLICT DO NOTHING")
    for uid, d, reason in rows:
        sql("INSERT INTO ledger (user_id, delta, reason, currency, created_at) VALUES (%s, %s, %s, 'forge', NOW() - INTERVAL '2 days')", (uid, d, reason))
    me = client.get("/api/migration/me", headers=H(ana)).json()
    assert me["eligible"] == 17 and me["excluded"] == 54                     # 10 + 5 + 2 (merged) eligible; purchased, referral, sponsor excluded
    assert me["breakdown"]["purchased"] == {"amount": 50, "eligible": False} and me["ratio"] is None
    assert "not a guaranteed entitlement" in me["disclaimer"]
    # can't approve the programme without legal/supply/security sign-off and published terms
    assert client.post("/api/admin/migration/config", headers=ADM, json={"status": "approved"}).status_code == 409
    cfg = {"ratio_num": 1, "ratio_den": 1, "cutoff_at": (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat(), "mainnet_cap": 1000,
           "announcement_url": "https://zyforix.com/early-players.html", "legal_ok": True, "supply_ok": True, "security_ok": True}
    assert client.post("/api/admin/migration/config", headers=ADM, json=cfg).status_code == 200
    assert client.post("/api/admin/migration/config", headers=ADM, json={"status": "approved"}).json()["status"] == "approved"
    sql("UPDATE users SET risk_flag = 'duplicate?' WHERE user_id = 712")
    snap = client.post("/api/admin/migration/snapshot", headers=ADM, json={"final": True}).json()
    assert snap["totals"]["in_review"] == 1 and snap["totals"]["leaves"] == 1 and snap["merkle_root"]
    allocs = client.get(f"/api/admin/migration/snapshots/{snap['id']}?status=review", headers=ADM).json()
    assert allocs[0]["user_id"] == "712" and "flagged:duplicate?" in allocs[0]["fraud"]
    # player appeals, admin approves after review, a new final snapshot includes them
    ben_me = client.get("/api/migration/me", headers=H(ben)).json()
    assert ben_me["snapshot"]["status"] == "review"
    ap = client.post("/api/migration/appeal", headers=H(ben), json={"message": "This is my only account, please review."}).json()
    assert client.post("/api/migration/appeal", headers=H(ben), json={"message": "Second appeal while one is open"}).status_code == 409
    assert client.post(f"/api/admin/migration/appeals/{ap['id']}", headers=ADM, json={"decision": "accepted", "response": "Checked, approved."}).status_code == 200
    assert client.post(f"/api/admin/migration/snapshots/{snap['id']}/review/712", headers=ADM, json={"decision": "approved"}).status_code == 200
    snap2 = client.post("/api/admin/migration/snapshot", headers=ADM, json={"final": True}).json()
    assert snap2["totals"]["leaves"] == 2 and snap2["merkle_root"] != snap["merkle_root"]
    # claims need the reviewed contract first, then proofs verify against the root
    assert client.get("/api/migration/proof", headers=H(ana)).status_code == 409
    assert client.post("/api/admin/migration/config", headers=ADM, json={"status": "claims_open"}).status_code == 409
    client.post("/api/admin/migration/config", headers=ADM, json={"claim_contract": "0x" + "cd" * 20, "claim_chain_id": 137})
    assert client.post("/api/admin/migration/config", headers=ADM, json={"status": "claims_open"}).json()["status"] == "claims_open"
    for tok, wallet, amount in ((ana, wa.address, 17), (ben, wb.address, 20)):
        p = client.get("/api/migration/proof", headers=H(tok)).json()
        assert int(p["amount_wei"]) == amount * 10**18 and p["account"].lower() == wallet.lower()
        assert verify(p["proof"], snap2["merkle_root"], leaf(p["index"], wallet, int(p["amount_wei"])))
    # terms are locked once claims are open
    assert client.post("/api/admin/migration/config", headers=ADM, json={"ratio_num": 10}).status_code == 409
    assert client.post("/api/admin/migration/snapshot", headers=ADM, json={"final": True}).status_code == 409
    pub = client.get("/api/migration/status").json()
    assert pub["claims_open"] and pub["ratio"] == {"num": 1, "den": 1}


def test_migration_scales_down_to_the_mainnet_cap(client):
    for uid in (721, 722):
        tg_login(client, uid, f"u{uid}")
        sql("UPDATE users SET wallet_address = %s WHERE user_id = %s", (Account.create().address.lower(), uid))
        sql("INSERT INTO ledger (user_id, delta, reason, currency, created_at) VALUES (%s, 100, 'daily_prize:1', 'forge', NOW() - INTERVAL '1 day')", (uid,))
    client.post("/api/admin/migration/config", headers=ADM, json={"ratio_num": 1, "ratio_den": 1, "mainnet_cap": 50,
        "cutoff_at": (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat(), "announcement_url": "https://zyforix.com/x",
        "legal_ok": True, "supply_ok": True, "security_ok": True, "status": "approved"})
    s = client.post("/api/admin/migration/snapshot", headers=ADM, json={"final": True}).json()
    assert s["totals"]["mainnet"] == 50 and s["totals"]["scaled"] == 0.25
    sim = client.get("/api/admin/migration", headers=ADM).json()["simulation"]
    assert sim["eligible_test_forge"] == 200 and [r["fits_cap"] for r in sim["ratios"]] == [False, True, True, True]


def test_growth_analytics_shape(client):
    tg_login(client, 731, "gus")
    g = client.get("/api/admin/growth", headers=ADM).json()
    for k in ("activity", "retention", "referrals_30d", "revenue_30d", "acquisition_cost_30d", "attribution", "reward_issuance_30d", "trivia_7d"):
        assert k in g
    assert g["activity"]["total_users"] == 1 and g["attribution"][0]["source"] == "telegram"

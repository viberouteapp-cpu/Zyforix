"""Premium memberships, Coin/cosmetic packs, refunds, Stars passes, sponsored campaigns, stats history, admin audit."""
import hashlib
import hmac
import json
import time
from decimal import Decimal

from conftest import STUB, sql, tg_update
from test_api import H, tg_login

ADM = {"X-Admin-Token": "adm"}


def hook(client, event):
    body = json.dumps(event)
    t = int(time.time())
    sig = hmac.new(b"whsec_test", f"{t}.{body}".encode(), hashlib.sha256).hexdigest()
    r = client.post("/api/stripe-webhook", content=body, headers={"Stripe-Signature": f"t={t},v1={sig}"})
    assert r.status_code == 200, r.text
    return r


def ev(eid, typ, obj):
    return {"id": eid, "object": "event", "type": typ, "data": {"object": obj}}


def test_store_sells_no_forge_and_one_time_packs_deliver_once(client):
    store = client.get("/api/store").json()
    assert all("forge" not in i for i in store["items"].values()) and set(store["tiers"]) == {"plus", "vip"}
    assert all("forge" not in p for p in store["star_products"].values())
    tok = tg_login(client, 601, "ana")
    obj = {"id": "cs_pack", "object": "checkout.session", "mode": "payment", "payment_status": "paid", "amount_total": 199,
           "payment_intent": "pi_pack", "metadata": {"user_id": "601", "item_key": "coins_10k"}}
    hook(client, ev("evt_p1", "checkout.session.completed", obj))
    hook(client, ev("evt_p1", "checkout.session.completed", obj))             # retried event → delivered once
    me = client.get("/api/me", headers=H(tok)).json()
    assert me["coins"] == 10000 and me["balance"] == 0
    p = sql("SELECT sku, usd_cents, fee_cents, fee_estimated, status FROM purchases")
    assert p == [("coins_10k", 199, 36, True, "paid")]
    # full refund takes the Coins back and marks the purchase
    hook(client, ev("evt_p2", "charge.refunded", {"id": "ch_1", "object": "charge", "payment_intent": "pi_pack", "amount_refunded": 199}))
    assert client.get("/api/me", headers=H(tok)).json()["coins"] == 0
    assert sql("SELECT status, refunded_cents FROM purchases")[0] == ("refunded", 199)


def test_subscription_lifecycle_grants_and_removes_perks(client):
    tok = tg_login(client, 611, "vee")
    assert client.post("/api/profile", headers=H(tok), json={"avatar": "trophy"}).status_code == 403   # VIP avatar locked
    meta = {"user_id": "611", "tier": "vip", "interval": "month"}
    hook(client, ev("evt_s1", "checkout.session.completed", {"id": "cs_sub", "object": "checkout.session", "mode": "subscription",
                                                             "payment_status": "paid", "customer": "cus_1", "subscription": "sub_1", "metadata": meta}))
    end = int(time.time()) + 30 * 86400
    hook(client, ev("evt_s2", "customer.subscription.updated", {"id": "sub_1", "object": "subscription", "status": "active", "customer": "cus_1",
                                                                "current_period_end": end, "cancel_at_period_end": False, "metadata": meta}))
    hook(client, ev("evt_s3", "invoice.paid", {"id": "in_1", "object": "invoice", "amount_paid": 999, "billing_reason": "subscription_create",
                                               "subscription_details": {"metadata": meta}, "lines": {"data": [{"period": {"end": end}}]}}))
    m = client.get("/api/membership", headers=H(tok)).json()
    assert m["tier"] == "vip" and m["purchases"][0]["sku"] == "vip_month"
    me = client.get("/api/me", headers=H(tok)).json()
    assert {"snake_plasma", "ship_phoenix", "tetris_sunset"} <= set(me["skins_owned"]) and me["membership"]["tier"] == "vip"
    assert client.post("/api/profile", headers=H(tok), json={"avatar": "trophy", "theme": "sunset"}).status_code == 200
    assert client.get("/api/stats/me?days=400", headers=H(tok)).json()["days"] == 400
    assert client.get("/api/daily-arcade", headers=H(tok)).json()["personal_goals"]["slots"] == 5
    # cancellation from Stripe ends the membership
    hook(client, ev("evt_s4", "customer.subscription.deleted", {"id": "sub_1", "object": "subscription", "status": "canceled", "customer": "cus_1",
                                                                "current_period_end": end, "metadata": meta}))
    assert client.get("/api/membership", headers=H(tok)).json()["tier"] is None
    assert "ship_phoenix" not in client.get("/api/me", headers=H(tok)).json()["skins_owned"]
    assert client.get("/api/stats/me?days=400", headers=H(tok)).json()["days"] == 7
    assert client.post("/api/profile", headers=H(tok), json={"theme": "sunset"}).status_code == 403


def test_redirect_alone_grants_nothing_and_bad_signatures_fail(client):
    tok = tg_login(client, 621, "ria")
    client.get("/?purchase=success&plan=vip")       # the success page is just a page
    assert client.get("/api/membership", headers=H(tok)).json()["tier"] is None
    body = json.dumps(ev("evt_x", "checkout.session.completed", {"mode": "subscription", "payment_status": "paid",
                                                                   "metadata": {"user_id": "621", "tier": "vip"}}))
    assert client.post("/api/stripe-webhook", content=body, headers={"Stripe-Signature": "t=1,v1=00"}).status_code == 400
    assert client.get("/api/membership", headers=H(tok)).json()["tier"] is None


def test_stars_membership_pass_and_admin_refund(client):
    tok = tg_login(client, 631, "sol")
    client.post("/api/stars/invoice", headers=H(tok), json={"sku": "plus_30"})
    inv = [b for m, b in STUB["tg"] if m == "createInvoiceLink"][-1]
    assert inv["prices"][0]["amount"] == 250
    upd = {"update_id": 9, "message": {"message_id": 5, "chat": {"id": 631, "type": "private"}, "from": {"id": 631, "first_name": "Sol"},
                                       "successful_payment": {"currency": "XTR", "total_amount": 250, "invoice_payload": inv["payload"],
                                                              "telegram_payment_charge_id": "ch-plus"}}}
    tg_update(client, upd)
    m = client.get("/api/membership", headers=H(tok)).json()
    assert m["tier"] == "plus"
    assert client.get("/api/stats/me?days=400", headers=H(tok)).json()["days"] == 90
    pid = client.get("/api/admin/purchases", headers=ADM).json()[0]["id"]
    assert client.post(f"/api/admin/purchases/{pid}/refund", headers=ADM).json()["status"] == "refunded"
    assert any(mth == "refundStarPayment" for mth, _ in STUB["tg"])
    assert client.get("/api/membership", headers=H(tok)).json()["tier"] is None
    audit = client.get("/api/admin/audit", headers=ADM).json()
    assert audit[0]["action"] == f"POST /api/admin/purchases/{pid}/refund" and audit[0]["actor"] == "admin-token"


def test_sponsored_campaign_needs_approval_before_prizes(client):
    tok = tg_login(client, 641, "kai")
    assert client.post("/api/admin/pools", headers=ADM, json={"id": "acme-pool", "name": "Acme prizes", "kind": "sponsor", "budget": 10}).status_code == 200
    base = {"id": "acme", "sponsor_name": "Acme", "title": "Acme Quiz Week", "descr": "Sponsored trivia week", "starts_at": "2020-01-01T00:00:00Z",
            "ends_at": "2099-01-01T00:00:00Z", "pool_id": "acme-pool", "status": "active", "brand_color": "#ff8800", "link_url": "https://acme.example"}
    assert client.post("/api/admin/campaigns", headers=ADM, json={**base, "link_url": "javascript:alert(1)"}).status_code == 422
    assert client.post("/api/admin/campaigns", headers=ADM, json=base).status_code == 200
    q = {"id": "d_acme", "period": "daily", "title": "Acme quiz", "descr": "Finish today's trivia", "metric": "trivia_done_today", "goal": 1,
         "forge": 2, "pool_id": "acme-pool", "campaign_id": "acme"}
    assert client.post("/api/admin/quests", headers=ADM, json=q).status_code == 200
    sql("INSERT INTO trivia_attempts (user_id, day, idx, finished_at) VALUES (641, CURRENT_DATE, 5, NOW())")
    r = client.post("/api/quests/claim", headers=H(tok), json={"id": "d_acme"}).json()
    assert r["reward"]["forge"] == 0                                   # prizes not approved yet → nothing from the sponsor pool
    client.post("/api/admin/campaigns", headers=ADM, json={**base, "prizes_approved": True})
    sql("DELETE FROM mission_claims")
    assert client.post("/api/quests/claim", headers=H(tok), json={"id": "d_acme"}).json()["reward"]["forge"] == 2
    # tracking + report
    camp = client.get("/api/campaigns").json()
    assert camp[0]["disclosure"] == "Sponsored by Acme"
    for _ in range(2):
        client.post("/api/campaigns/acme/event", json={"kind": "impression"}, headers={"X-Forwarded-For": "9.9.9.9", "User-Agent": "u"})
    client.post("/api/campaigns/acme/event", json={"kind": "click"}, headers={"X-Forwarded-For": "9.9.9.9", "User-Agent": "u"})
    rep = client.get("/api/admin/campaigns/acme/report", headers=ADM).json()
    assert rep["impressions"] == 1 and rep["clicks"] == 1 and rep["ctr"] == 1 and rep["participants"] == 1
    assert rep["rewards"]["test_forge_paid"] == 2 and rep["quests"][0]["completions"] == 1

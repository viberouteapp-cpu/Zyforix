"""Paystack: checkout, both webhook signatures, amount/currency checks, deliver once, return-from-checkout,
passes, refunds and test mode."""
import hashlib
import hmac
import json
import time

from conftest import STUB, sql
from test_api import H, tg_login
from test_premium import ADM

SECRET, WHSEC = "sk_test_paystack", "whsec_paystack_test"


def tx(ref, uid, sku, amount, currency="NGN", status="success", domain="test", fees=14200, tid=1):
    return {"id": tid, "reference": ref, "amount": amount, "currency": currency, "status": status, "domain": domain, "fees": fees,
            "metadata": {"user_id": str(uid), "sku": sku}}


def post(client, event, data, how="v2", t=None, tamper=False):
    body = json.dumps({"event": event, "data": data})
    t = t or int(time.time())
    if how == "v2":
        sig = hmac.new(WHSEC.encode(), f"{t}.{body}".encode(), hashlib.sha512).hexdigest()
        hdr = {"Paystack-Signature": f"t={t},v1=whk_test01:{'0' * 128 if tamper else sig}"}
    else:
        sig = hmac.new(SECRET.encode(), body.encode(), hashlib.sha512).hexdigest()
        hdr = {"X-Paystack-Signature": "0" * 128 if tamper else sig}
    return client.post("/api/paystack-webhook", content=body, headers={**hdr, "Content-Type": "application/json"})


def coins(client, tok):
    return client.get("/api/me", headers=H(tok)).json()["coins"]


def test_store_lists_naira_prices_and_checkout_starts(client):
    tok = tg_login(client, 801, "ada")
    ps = client.get("/api/store").json()["paystack"]
    assert ps["enabled"] and ps["currency"] == "NGN" and ps["items"]["coins_10k"]["minor"] == 280000
    assert ps["items"]["vip_30"] == {"name": "VIP · 30 days", "minor": 1400000, "kind": "pass", "tier": "vip", "days": 30}
    assert all("forge" not in k for k in ps["items"])
    bad = client.post("/api/paystack/checkout", headers=H(tok), json={"sku": "coins_10k", "email": "nope"})
    assert bad.status_code == 422
    r = client.post("/api/paystack/checkout", headers=H(tok), json={"sku": "coins_10k", "email": "ada@example.com"}).json()
    assert r["authorization_url"].startswith("https://checkout.paystack.com/")
    m, path, body = STUB["paystack"][-1]
    assert path == "/transaction/initialize" and body["amount"] == 280000 and body["currency"] == "NGN"
    assert body["metadata"]["user_id"] == "801" and "provider=paystack" in body["callback_url"] and body["reference"] == r["reference"]


def test_signed_charge_delivers_once_and_bad_signatures_are_refused(client):
    tok = tg_login(client, 802, "bo")
    d = tx("zyf-ref-0001", 802, "coins_10k", 280000)
    assert post(client, "charge.success", d, tamper=True).status_code == 401
    assert post(client, "charge.success", d, how="legacy", tamper=True).status_code == 401
    assert post(client, "charge.success", d, t=int(time.time()) - 900).status_code == 401      # replayed / stale
    assert coins(client, tok) == 0
    assert post(client, "charge.success", d).status_code == 200
    assert post(client, "charge.success", d).status_code == 200                                 # retried event
    assert post(client, "charge.success", {**d, "id": 2}, how="legacy").status_code == 200      # same reference, older header
    assert coins(client, tok) == 10000
    row = sql("SELECT provider, sku, currency, amount_minor, usd_cents, fee_cents, test_mode, status FROM purchases")
    assert row == [("paystack", "coins_10k", "ngn", 280000, 200, 10, True, "paid")]


def test_wrong_amount_currency_or_status_is_not_delivered(client):
    tok = tg_login(client, 803, "cy")
    post(client, "charge.success", tx("zyf-ref-low", 803, "coins_100k", 100))
    post(client, "charge.success", tx("zyf-ref-usd", 803, "coins_10k", 280000, currency="USD", tid=2))
    post(client, "charge.success", tx("zyf-ref-fail", 803, "coins_10k", 280000, status="failed", tid=3))
    post(client, "charge.success", tx("zyf-ref-forge", 803, "forge_100", 280000, tid=4))
    assert coins(client, tok) == 0 and sql("SELECT COUNT(*) FROM purchases")[0][0] == 0


def test_returning_from_checkout_delivers_and_only_for_the_owner(client):
    tok = tg_login(client, 804, "di")
    other = tg_login(client, 805, "ed")
    STUB["ps_tx"]["zyf-ref-back"] = tx("zyf-ref-back", 804, "vip_30", 1400000)
    assert client.post("/api/paystack/verify", headers=H(other), json={"reference": "zyf-ref-back"}).status_code == 403
    r = client.post("/api/paystack/verify", headers=H(tok), json={"reference": "zyf-ref-back"}).json()
    assert r == {"status": "paid", "sku": "vip_30"}
    m = client.get("/api/membership", headers=H(tok)).json()
    assert m["tier"] == "vip"
    # the webhook arriving afterwards doesn't deliver again
    post(client, "charge.success", STUB["ps_tx"]["zyf-ref-back"])
    assert sql("SELECT COUNT(*) FROM purchases")[0][0] == 1
    assert sql("SELECT source, tier, (period_end - NOW() > INTERVAL '29 days') FROM memberships WHERE user_id = 804") == [("paystack", "vip", True)]


def test_admin_refund_then_processed_webhook_takes_it_back(client):
    tok = tg_login(client, 806, "fe")
    post(client, "charge.success", tx("zyf-ref-ref", 806, "coins_35k", 700000))
    pid = sql("SELECT id FROM purchases")[0][0]
    r = client.post(f"/api/admin/purchases/{pid}/refund", headers=ADM, json={})
    assert r.status_code == 200, r.text
    assert STUB["paystack"][-1][1] == "/refund" and STUB["paystack"][-1][2]["transaction"] == "zyf-ref-ref"
    assert sql("SELECT status FROM purchases")[0][0] == "refund_pending" and coins(client, tok) == 35000
    post(client, "refund.processed", {"id": 77, "status": "processed", "transaction_reference": "zyf-ref-ref", "amount": "700000", "currency": "NGN"})
    assert coins(client, tok) == 0
    assert sql("SELECT status, refunded_minor FROM purchases") == [("refunded", 700000)]


def test_refunded_pass_ends_the_membership(client):
    tok = tg_login(client, 807, "gi")
    post(client, "charge.success", tx("zyf-ref-pass", 807, "plus_30", 700000))
    assert client.get("/api/membership", headers=H(tok)).json()["tier"] == "plus"
    post(client, "refund.processed", {"id": 78, "status": "processed", "transaction_reference": "zyf-ref-pass", "amount": "700000"})
    assert client.get("/api/membership", headers=H(tok)).json()["tier"] is None


def test_live_payments_count_as_revenue_test_ones_do_not(client):
    tg_login(client, 808, "ha")
    post(client, "charge.success", tx("zyf-ref-live", 808, "coins_10k", 280000, domain="live"))
    post(client, "charge.success", tx("zyf-ref-test", 808, "coins_10k", 280000, domain="test", tid=9))
    assert sql("SELECT provider_ref, test_mode FROM purchases ORDER BY id") == [("zyf-ref-live", False), ("zyf-ref-test", True)]
    month = sql("SELECT to_char(NOW(), 'YYYY-MM')")[0][0]
    assert client.get(f"/api/admin/treasury/report?month={month}", headers=ADM).json()["sales"]["gross"] == 200

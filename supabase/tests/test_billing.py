"""Plan changes never create a second subscription; test-mode card payments never count as revenue."""
from conftest import STUB, sql
from test_api import H, tg_login
from test_premium import ADM, ev, hook


def subscribe(client, uid, tier="plus", sub="sub_A", live=False):
    obj = {"id": f"cs_{sub}", "object": "checkout.session", "mode": "subscription", "payment_status": "paid", "amount_total": 499,
           "customer": "cus_test", "subscription": sub, "metadata": {"user_id": str(uid), "tier": tier, "interval": "month"}}
    e = ev(f"evt_{sub}", "checkout.session.completed", obj); e["livemode"] = live
    hook(client, e)


def test_second_plan_changes_the_subscription_instead_of_adding_one(client):
    tok = tg_login(client, 701, "ana")
    subscribe(client, 701)
    # same plan again: refused, no checkout
    r = client.post("/api/membership/checkout", headers=H(tok), json={"tier": "plus", "interval": "month"})
    assert r.status_code == 409 and "already have" in r.json()["error"]
    # another plan: asks first, nothing sent to Stripe yet
    r = client.post("/api/membership/checkout", headers=H(tok), json={"tier": "vip", "interval": "month"}).json()
    assert r["change_required"]["from"]["tier"] == "plus" and r["change_required"]["to"]["tier"] == "vip" and STUB["stripe"] == []
    # confirmed: the existing subscription is updated in place with proration; no checkout session
    r = client.post("/api/membership/checkout", headers=H(tok), json={"tier": "vip", "interval": "month", "confirm_change": True})
    assert r.status_code == 200 and r.json() == {"changed": True, "tier": "vip", "interval": "month"}, r.text
    calls = [(m, p) for m, p, _ in STUB["stripe"]]
    assert ("GET", "/v1/subscriptions/sub_A") in calls and ("POST", "/v1/products") in calls and ("POST", "/v1/subscriptions/sub_A") in calls
    assert not any(p.startswith("/v1/checkout") for _, p in calls)
    upd = [f for m, p, f in STUB["stripe"] if m == "POST" and p == "/v1/subscriptions/sub_A"][0]
    assert upd["proration_behavior"] == "always_invoice" and upd["items[0][id]"] == "si_test"
    assert upd["items[0][price_data][unit_amount]"] == "999" and upd["metadata[tier]"] == "vip"
    rows = sql("SELECT tier, status, stripe_subscription FROM memberships WHERE user_id = 701 ORDER BY tier")
    assert rows == [("plus", "canceled", None), ("vip", "active", "sub_A")]
    assert client.get("/api/membership", headers=H(tok)).json()["tier"] == "vip"
    # the product is reused next time
    client.post("/api/membership/checkout", headers=H(tok), json={"tier": "vip", "interval": "year", "confirm_change": True})
    assert [p for m, p, _ in STUB["stripe"] if p == "/v1/products"].__len__() == 1


def test_subscription_webhook_after_a_plan_change_keeps_one_row(client):
    tg_login(client, 702, "ben")
    subscribe(client, 702, sub="sub_B")
    hook(client, ev("evt_b2", "customer.subscription.updated", {"id": "sub_B", "object": "subscription", "status": "active", "customer": "cus_test",
         "current_period_end": 4102444800, "metadata": {"user_id": "702", "tier": "vip", "interval": "month"}}))
    rows = sql("SELECT tier, status, stripe_subscription FROM memberships WHERE user_id = 702 ORDER BY tier")
    assert rows == [("plus", "canceled", None), ("vip", "active", "sub_B")]


def test_test_mode_payments_are_flagged_and_left_out_of_revenue(client):
    tg_login(client, 703, "cy")
    obj = {"id": "cs_t", "object": "checkout.session", "mode": "payment", "payment_status": "paid", "amount_total": 199,
           "payment_intent": "pi_t", "metadata": {"user_id": "703", "item_key": "coins_10k"}}
    e = ev("evt_t", "checkout.session.completed", obj); e["livemode"] = False; hook(client, e)
    obj2 = {**obj, "id": "cs_l", "payment_intent": "pi_l"}
    e2 = ev("evt_l", "checkout.session.completed", obj2); e2["livemode"] = True; hook(client, e2)
    assert sql("SELECT provider_ref, test_mode FROM purchases ORDER BY id") == [("cs_t", True), ("cs_l", False)]
    month = sql("SELECT to_char(NOW(), 'YYYY-MM')")[0][0]
    rep = client.get(f"/api/admin/treasury/report?month={month}", headers=ADM)
    assert rep.status_code == 200, rep.text
    assert rep.json()["sales"]["gross"] == 199          # only the live payment counts


def test_staff_badge_is_public_and_server_set(client):
    tok = tg_login(client, 4242, "devplayer")
    assert client.get("/api/me", headers=H(tok)).json()["staff"] is None
    sql("UPDATE users SET staff = 'dev', level = 99 WHERE user_id = 4242")
    assert client.get("/api/me", headers=H(tok)).json()["staff"] == "dev"
    top = client.get("/api/leaderboard?by=level").json()
    assert top[0]["username"] == "devplayer" and top[0]["staff"] == "dev"

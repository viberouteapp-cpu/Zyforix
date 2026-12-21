"""Referrals 2.0 (qualification, caps, milestones, fraud holds), click/share tracking, friend challenges."""
from decimal import Decimal

from conftest import jobs, sql, tg_init_data
from test_api import H, tg_login
from test_arena import full_run

ADM = {"X-Admin-Token": "adm"}


def coins(uid):
    return Decimal(str(sql("SELECT coins FROM users WHERE user_id = %s", (uid,))[0][0]))


def login_from(client, uid, name, ip, attribution=None):
    r = client.post("/api/auth/telegram", json={"init_data": tg_init_data(uid, name), "attribution": attribution or {}},
                    headers={"X-Forwarded-For": ip})
    assert r.status_code == 200, r.text
    return r.json()["token"]


def make_active(uid, days=3, plays=10, verified=True, age_hours=72):
    sql("UPDATE users SET created_at = NOW() - make_interval(hours => %s) WHERE user_id = %s", (age_hours, uid))
    for d in range(days):
        sql("INSERT INTO user_activity (user_id, day) VALUES (%s, CURRENT_DATE - %s) ON CONFLICT DO NOTHING", (uid, d))
    for _ in range(plays):
        sql("INSERT INTO game_stats (user_id, game, score, earned) VALUES (%s, 'pong', 1, 0)", (uid,))
    if verified:
        sql("INSERT INTO trivia_attempts (user_id, day, idx, finished_at) VALUES (%s, CURRENT_DATE, 5, NOW()) ON CONFLICT DO NOTHING", (uid,))


def test_referral_qualifies_only_after_real_play_and_pays_milestone_once(client):
    ana = login_from(client, 401, "ana", "10.0.0.1")
    code = client.get("/api/me", headers=H(ana)).json()["referral_code"]
    ben = login_from(client, 402, "ben", "10.0.0.2", {"source": "whatsapp", "campaign": "launch"})
    r = client.post("/api/referral", headers=H(ben), json={"code": code, "source": "whatsapp", "campaign": "launch"}).json()
    assert r["status"] == "pending"
    # not enough play yet: stays pending, no boost, no milestone
    make_active(402, days=2, plays=10)
    assert jobs(client, "referrals")["referrals"]["qualified"] == 0
    assert client.get("/api/me", headers=H(ana)).json()["referral_boost"] == 1
    make_active(402, days=3, plays=0, verified=True)
    out = jobs(client, "referrals")["referrals"]
    assert out["qualified"] == 1 and out["milestones"] == {"401": [1]}
    assert coins(401) == 250
    me = client.get("/api/me", headers=H(ana)).json()
    assert me["referral_count"] == 1 and me["referral_boost"] == 1.01
    jobs(client, "referrals")
    assert coins(401) == 250                                   # milestone paid once
    d = client.get("/api/referrals", headers=H(ana)).json()
    assert d["stats"]["registrations"] == 1 and d["stats"]["qualified"] == 1 and d["stats"]["rewards_coins"] == 250
    assert d["milestones"][0]["paid"] and not d["milestones"][1]["reached"]
    assert d["referred"][0]["name"] != "ben" and d["referred"][0]["status"] == "qualified"     # names are masked
    stats = client.get("/api/admin/referrals", headers=ADM).json()
    assert any(r["campaign"] == "launch" and r["qualified"] == 1 for r in stats["registrations"])


def test_same_network_referral_is_held_for_review(client):
    ana = login_from(client, 411, "ana", "10.9.9.9")
    code = client.get("/api/me", headers=H(ana)).json()["referral_code"]
    alt = login_from(client, 412, "alt", "10.9.9.9")
    assert client.post("/api/referral", headers=H(alt), json={"code": code}).json()["status"] == "under_review"
    assert sql("SELECT status, fraud_flags FROM referrals WHERE referred_id = 412")[0] == ("held", ["same_network"])
    make_active(412)
    assert jobs(client, "referrals")["referrals"]["qualified"] == 0          # held referrals never auto-qualify
    assert coins(411) == 0
    held = client.get("/api/admin/referrals", headers=ADM).json()["held_for_review"]
    assert held[0]["referred_id"] == "412"
    assert client.post("/api/admin/referrals/412/review", headers=ADM, json={"decision": "approve"}).status_code == 200
    assert jobs(client, "referrals")["referrals"]["qualified"] == 1
    assert client.post("/api/admin/referrals/412/review", headers=ADM, json={"decision": "reject"}).status_code == 404


def test_referral_coin_cut_is_capped_per_friend(client):
    tg_login(client, 421, "ana")
    ben = tg_login(client, 422, "ben")
    sql("INSERT INTO referrals (referrer_id, referred_id, status, coins_earned) VALUES (421, 422, 'qualified', 1990)")
    sql("UPDATE users SET referred_by = 421 WHERE user_id = 422")
    client.post("/api/earn", headers=H(ben), json={"items": [{"source": "snake", "amount": 0.1}]})
    assert coins(421) == 10                                    # only up to the 2,000 cap
    client.post("/api/earn", headers=H(ben), json={"items": [{"source": "pong", "amount": 0.1}]})
    assert coins(421) == 10


def test_clicks_are_deduplicated_and_shares_pay_nothing(client):
    ana = tg_login(client, 431, "ana")
    code = client.get("/api/me", headers=H(ana)).json()["referral_code"]
    for _ in range(3):
        client.post("/api/ref/click", json={"code": code, "channel": "whatsapp"}, headers={"X-Forwarded-For": "1.2.3.4", "User-Agent": "a"})
    client.post("/api/ref/click", json={"code": code, "channel": "x"}, headers={"X-Forwarded-For": "5.6.7.8", "User-Agent": "b"})
    assert client.post("/api/ref/click", json={"code": "NOPE"}).json() == {"ok": False}
    d = client.get("/api/referrals", headers=H(ana)).json()
    assert d["stats"]["clicks"] == 2
    before = coins(431)
    assert client.post("/api/share", headers=H(ana), json={"what": "referral", "ref": code, "channel": "telegram"}).json() == {"ok": True}
    assert client.post("/api/share", json={"what": "hack", "ref": "x"}).status_code == 422
    assert coins(431) == before
    assert not sql("SELECT 1 FROM share_events WHERE visitor LIKE %s", ('1.2.3.4%',))             # raw IPs never stored


def test_friend_challenge_with_message_views_and_achievement(client):
    ana, ben = tg_login(client, 441, "ana"), tg_login(client, 442, "ben")
    d = client.post("/api/duel", headers=H(ana), json={"game": "snake", "message": "bet you <b>can't</b>"}).json()
    assert d["message"] == "bet you bcan't/b" and d["creator_avatar"] == "ship" and d["views"] == 0
    full_run(client, ana, game="snake", mode="duel", duel_id=d["id"])
    client.get(f"/api/duel/{d['id']}", headers={"X-Forwarded-For": "7.7.7.7", "User-Agent": "z"})
    client.get(f"/api/duel/{d['id']}", headers={"X-Forwarded-For": "7.7.7.7", "User-Agent": "z"})
    assert client.get(f"/api/duel/{d['id']}", headers=H(ana)).json()["views"] == 1
    full_run(client, ben, game="snake", mode="duel", duel_id=d["id"], style=1)
    p = client.get("/api/progress", headers=H(ben)).json()
    assert any(a["id"] == "challenge_accepted" and a["unlocked"] for a in p["achievements"])


def test_first_touch_attribution_is_kept(client):
    login_from(client, 451, "ana", "10.1.1.1", {"source": "x", "campaign": "spring"})
    login_from(client, 451, "ana", "10.1.1.2", {"source": "whatsapp", "campaign": "other"})
    row = sql("SELECT acq_source, acq_campaign, signup_ip_hash <> last_ip_hash FROM users WHERE user_id = 451")[0]
    assert row == ("x", "spring", True)

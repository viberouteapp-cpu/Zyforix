"""Progression: missions, achievements, streaks, profile — all server-derived and claim-once."""
from datetime import date, timedelta

from conftest import sql
from test_api import H, tg_login
from test_arena import full_run


def coins(uid):
    return float(sql("SELECT coins FROM users WHERE user_id = %s", (uid,))[0][0])


def test_progress_requires_login(client):
    assert client.get("/api/progress").status_code == 401
    assert client.post("/api/missions/claim", json={"id": "d_variety"}).status_code == 401


def test_missions_complete_from_real_play_and_pay_once(client):
    tok = tg_login(client, 201, "mia")
    p = client.get("/api/progress", headers=H(tok)).json()
    m = {x["id"]: x for x in p["missions"]["daily"]}
    assert m["d_variety"]["progress"] == 0 and not m["d_variety"]["done"]
    # can't claim before it's done
    assert client.post("/api/missions/claim", headers=H(tok), json={"id": "d_variety"}).status_code == 409
    for g in ["pong", "dice", "memory"]:
        assert client.post("/api/score", headers=H(tok), json={"game": g, "score": 5}).status_code == 200
    p = client.get("/api/progress", headers=H(tok)).json()
    m = {x["id"]: x for x in p["missions"]["daily"]}
    assert m["d_variety"]["done"] and m["d_puzzle"]["done"]       # memory counts as a brain game
    before = coins(201)
    r = client.post("/api/missions/claim", headers=H(tok), json={"id": "d_variety"})
    assert r.status_code == 200 and r.json()["reward"]["coins"] == 150
    assert coins(201) == before + 150
    # second claim in the same day is refused and pays nothing
    assert client.post("/api/missions/claim", headers=H(tok), json={"id": "d_variety"}).status_code == 409
    assert coins(201) == before + 150
    assert client.post("/api/missions/claim", headers=H(tok), json={"id": "nope"}).status_code == 404


def test_daily_challenge_mission_needs_a_verified_run(client):
    tok = tg_login(client, 202, "nik")
    # a rejected (tampered) run does not count
    full_run(client, tok, "snake", "daily", tamper=999999)
    m = {x["id"]: x for x in client.get("/api/progress", headers=H(tok)).json()["missions"]["daily"]}
    assert not m["d_challenge"]["done"]
    full_run(client, tok, "snake", "daily")
    p = client.get("/api/progress", headers=H(tok)).json()
    m = {x["id"]: x for x in p["missions"]["daily"]}
    assert m["d_challenge"]["done"] and m["d_best"]["done"]
    ach = {a["id"]: a for a in p["achievements"]}
    assert ach["first_game"]["unlocked"]


def test_achievement_rewards_are_granted_once(client):
    tok = tg_login(client, 203, "ola")
    sql("INSERT INTO duels (id, game, seed, creator_id, opponent_id, winner_id, status, expires_at) VALUES ('dx1','snake',1,203,204,203,'done',NOW())")
    before = coins(203)
    p = client.get("/api/progress", headers=H(tok)).json()
    assert "duel_victor" in p["unlocked_now"]
    assert coins(203) == before + 200
    p2 = client.get("/api/progress", headers=H(tok)).json()
    assert p2["unlocked_now"] == [] and coins(203) == before + 200


def test_streak_forgives_one_gap(client):
    tok = tg_login(client, 205, "pat")
    today = date.today()
    # active today, missed yesterday, active the 6 days before that -> gap bridged
    for d in [0] + list(range(2, 8)):
        sql("INSERT INTO user_activity (user_id, day) VALUES (205, %s) ON CONFLICT DO NOTHING", (today - timedelta(days=d),))
    s = client.get("/api/progress", headers=H(tok)).json()["streak"]
    assert s["current"] == 7 and s["bridged"] == 1 and s["played_today"]
    # two missed days in a row break it
    sql("DELETE FROM user_activity WHERE user_id = 205 AND day = %s", (today - timedelta(days=2),))
    s = client.get("/api/progress", headers=H(tok)).json()["streak"]
    assert s["current"] == 1


def test_profile_avatar_and_title_are_validated(client):
    tok = tg_login(client, 206, "quin")
    assert client.post("/api/profile", headers=H(tok), json={"avatar": "crab"}).json()["avatar"] == "crab"
    assert client.post("/api/profile", headers=H(tok), json={"avatar": "<script>"}).status_code == 400
    # title must belong to an unlocked achievement
    assert client.post("/api/profile", headers=H(tok), json={"title": "Duel Legend"}).status_code == 403
    client.post("/api/score", headers=H(tok), json={"game": "pong", "score": 3})
    client.get("/api/progress", headers=H(tok))
    assert client.post("/api/profile", headers=H(tok), json={"title": "First Game"}).json()["title"] == "First Game"
    me = client.get("/api/me", headers=H(tok)).json()
    assert me["avatar"] == "crab" and me["title"] == "First Game"

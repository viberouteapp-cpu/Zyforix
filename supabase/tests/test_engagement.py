"""Daily Arcade: trivia, configurable quests, personal goals, community goals and budgeted pools."""
from datetime import date, timedelta

from conftest import jobs, sql
from test_api import H, tg_login

ADM = {"X-Admin-Token": "adm"}


def coins(uid):
    return float(sql("SELECT coins FROM users WHERE user_id = %s", (uid,))[0][0])


def forge(uid):
    return float(sql("SELECT balance FROM users WHERE user_id = %s", (uid,))[0][0])


def correct_shown_index(client, tok, q):
    """Test helper: look up the real answer server-side and find where it sits in this player's shuffled choices."""
    text = sql("SELECT choices->>answer FROM trivia_questions WHERE question = %s", (q["question"],))[0][0]
    return q["choices"].index(text)


def play_trivia(client, tok, right=5):
    out = None
    for i in range(5):
        q = client.post("/api/trivia/next", headers=H(tok)).json()
        assert q["idx"] == i and len(q["choices"]) == 4 and "answer" not in q
        good = correct_shown_index(client, tok, q)
        pick = good if i < right else (good + 1) % 4
        out = client.post("/api/trivia/answer", headers=H(tok), json={"idx": i, "choice": pick}).json()
        assert out["correct"] == (i < right) and out["correct_choice"] == good
    return out


def test_trivia_needs_login_and_is_server_graded_once_a_day(client):
    st = client.get("/api/trivia").json()
    assert st["questions"] == 5 and st["attempt"] is None and len(st["sets"]) == 5
    assert [s["difficulty"] for s in st["sets"]] == [1, 1, 2, 2, 3]          # difficulty progression
    assert client.post("/api/trivia/next").status_code == 401
    tok = tg_login(client, 301, "quinn")
    before = coins(301)
    last = play_trivia(client, tok, right=5)
    assert last["done"] and last["correct_total"] == 5
    assert last["rewards"] == {"coins": 5 * 20 + 100, "xp": 10 + 50}
    assert coins(301) == before + 200
    # a second attempt today is refused and pays nothing
    assert client.post("/api/trivia/next", headers=H(tok)).status_code == 409
    assert client.post("/api/trivia/answer", headers=H(tok), json={"idx": 4, "choice": 0}).status_code == 409
    assert coins(301) == before + 200
    st = client.get("/api/trivia", headers=H(tok)).json()
    assert st["attempt"]["finished"] and st["streak"] == 1
    assert st["leaderboard"]["daily"][0]["me"] and st["leaderboard"]["daily"][0]["correct"] == 5


def test_trivia_rejects_out_of_order_answers_and_shuffles_per_player(client):
    a, b = tg_login(client, 302, "rhea"), tg_login(client, 303, "sam")
    qa = client.post("/api/trivia/next", headers=H(a)).json()
    qb = client.post("/api/trivia/next", headers=H(b)).json()
    assert qa["question"] == qb["question"]                       # same questions for everyone...
    # answering a question you haven't been served, or twice, is refused
    assert client.post("/api/trivia/answer", headers=H(a), json={"idx": 1, "choice": 0}).status_code == 409
    assert client.post("/api/trivia/answer", headers=H(a), json={"idx": 0, "choice": 0}).status_code == 200
    assert client.post("/api/trivia/answer", headers=H(a), json={"idx": 0, "choice": 0}).status_code == 409
    # ...but each player's choice order is their own (check across several questions to avoid a coincidence)
    orders = set()
    for uid in range(310, 318):
        t = tg_login(client, uid, f"p{uid}")
        orders.add(tuple(client.post("/api/trivia/next", headers=H(t)).json()["choices"]))
    assert len(orders) > 1


def test_trivia_timeout_counts_as_a_miss(client):
    tok = tg_login(client, 304, "tia")
    q = client.post("/api/trivia/next", headers=H(tok)).json()
    sql("UPDATE trivia_attempts SET served_at = NOW() - INTERVAL '60 seconds' WHERE user_id = 304")
    good = correct_shown_index(client, tok, q)
    r = client.post("/api/trivia/answer", headers=H(tok), json={"idx": 0, "choice": good}).json()
    assert r["timed_out"] and not r["correct"] and r["points"] == 0
    # leaving a question open too long auto-skips it on the next request
    client.post("/api/trivia/next", headers=H(tok))
    sql("UPDATE trivia_attempts SET served_at = NOW() - INTERVAL '60 seconds' WHERE user_id = 304")
    nxt = client.post("/api/trivia/next", headers=H(tok)).json()
    assert nxt["idx"] == 2
    assert sql("SELECT answers FROM trivia_attempts WHERE user_id = 304")[0][0] == [-1, -1]


def test_weekly_trivia_championship_pays_from_the_pool_once(client):
    last_week = date.today() - timedelta(days=7)
    toks = {uid: tg_login(client, uid, f"q{uid}") for uid in range(320, 326)}
    for i, uid in enumerate(toks):
        sql("INSERT INTO trivia_attempts (user_id, day, idx, correct, score, finished_at) VALUES (%s, %s, 5, 5, %s, NOW())",
            (uid, last_week, 1000 - i * 10))
    out = jobs(client, "trivia")["trivia"]
    assert out[0]["players"] == 6 and out[0]["paid"] == 3
    assert [forge(u) for u in (320, 321, 322, 323)] == [5, 3, 2, 0]
    assert float(sql("SELECT spent FROM reward_pools WHERE id = 'trivia'")[0][0]) == 10
    jobs(client, "trivia")                                         # idempotent
    assert forge(320) == 5
    # payouts are tagged so the migration ledger can tell earned prizes apart
    assert sql("SELECT reason FROM ledger WHERE user_id = 320 AND currency = 'forge'")[0][0].startswith("pool:trivia:trivia_week:")


def test_quests_come_from_the_database_and_admins_can_add_one(client):
    tok = tg_login(client, 330, "uma")
    arcade = client.get("/api/daily-arcade", headers=H(tok)).json()
    ids = [q["id"] for q in arcade["quests"]["daily"]]
    assert "d_trivia" in ids and "d_variety" in ids
    # admin adds a quest that also pays test $FORGE from a funded pool
    assert client.post("/api/admin/pools", json={"id": "quest", "name": "Quests", "kind": "quest", "budget": 1}, headers=ADM).status_code == 200
    r = client.post("/api/admin/quests", headers=ADM, json={"id": "d_two_trivia", "period": "daily", "title": "Two right", "descr": "Get 2 trivia answers right",
                                                            "metric": "trivia_correct_today", "goal": 2, "coins": 50, "xp": 10, "forge": 0.75})
    assert r.status_code == 200, r.text
    # validation: weekly metric on a daily quest, unknown cosmetic, bad goal
    assert client.post("/api/admin/quests", headers=ADM, json={"id": "x1", "period": "daily", "title": "abc", "descr": "abc", "metric": "plays_week", "goal": 1}).status_code == 422
    assert client.post("/api/admin/quests", headers=ADM, json={"id": "x2", "period": "daily", "title": "abc", "descr": "abc", "metric": "plays_today", "goal": 0}).status_code == 422
    assert client.post("/api/admin/quests", json={"id": "x3"}).status_code == 403
    play_trivia(client, tok, right=2)
    r = client.post("/api/quests/claim", headers=H(tok), json={"id": "d_two_trivia"})
    assert r.status_code == 200 and r.json()["reward"]["forge"] == 0.75
    assert client.post("/api/quests/claim", headers=H(tok), json={"id": "d_two_trivia"}).status_code == 409
    # the pool only had 1 $FORGE: a second player gets the rest, a third gets XP/Coins but no $FORGE
    for uid in (331, 332):
        t = tg_login(client, uid, f"u{uid}")
        play_trivia(client, t, right=2)
        assert client.post("/api/quests/claim", headers=H(t), json={"id": "d_two_trivia"}).status_code == 200
    assert forge(331) == 0.25 and forge(332) == 0
    assert float(sql("SELECT spent FROM reward_pools WHERE id = 'quest'")[0][0]) == 1
    # the trivia quest is done too
    assert client.post("/api/quests/claim", headers=H(tok), json={"id": "d_trivia"}).status_code == 200


def test_flagged_accounts_get_no_pooled_forge(client):
    tok = tg_login(client, 335, "vic")
    client.post("/api/admin/pools", json={"id": "quest", "name": "Quests", "kind": "quest", "budget": 5}, headers=ADM)
    client.post("/api/admin/quests", headers=ADM, json={"id": "d_one", "period": "daily", "title": "One", "descr": "Finish trivia",
                                                        "metric": "trivia_done_today", "goal": 1, "forge": 1})
    assert client.post("/api/admin/users/335/flag", headers=ADM, json={"flag": "duplicate account"}).status_code == 200
    play_trivia(client, tok, right=0)
    assert client.post("/api/quests/claim", headers=H(tok), json={"id": "d_one"}).json()["reward"]["forge"] == 0
    assert forge(335) == 0


def test_pool_budget_cannot_drop_below_spent(client):
    client.post("/api/admin/pools", json={"id": "quest", "name": "Quests", "kind": "quest", "budget": 2}, headers=ADM)
    sql("UPDATE reward_pools SET spent = 1.5 WHERE id = 'quest'")
    assert client.post("/api/admin/pools", json={"id": "quest", "name": "Quests", "kind": "quest", "budget": 1}, headers=ADM).status_code == 422


def test_personal_goals(client):
    tok = tg_login(client, 340, "wes")
    a = client.get("/api/daily-arcade", headers=H(tok)).json()
    assert a["personal_goals"]["slots_left"] == 3
    assert client.post("/api/goals", headers=H(tok), json={"template": "trivia_days", "target": 9}).status_code == 422
    r = client.post("/api/goals", headers=H(tok), json={"template": "trivia_days", "target": 1})
    assert r.status_code == 200 and r.json()["slots_left"] == 2
    assert client.post("/api/goals", headers=H(tok), json={"template": "trivia_days", "target": 2}).status_code == 409
    play_trivia(client, tok, right=1)
    g = client.get("/api/daily-arcade", headers=H(tok)).json()["personal_goals"]["items"][0]
    assert g["completed"] and g["just_completed"]
    g = client.get("/api/daily-arcade", headers=H(tok)).json()["personal_goals"]["items"][0]
    assert g["completed"] and not g["just_completed"]            # XP is granted once
    # score goals must beat your current best
    assert client.post("/api/goals", headers=H(tok), json={"template": "snake_score", "target": 10}).status_code == 422
    assert client.post("/api/goals", headers=H(tok), json={"template": "snake_score", "target": 300}).status_code == 200
    gid = client.get("/api/daily-arcade", headers=H(tok)).json()["personal_goals"]["items"][1]["id"]
    assert client.post("/api/goals/remove", headers=H(tok), json={"id": gid}).status_code == 200


def test_community_goal_progress_caps_and_payout(client):
    toks = {uid: tg_login(client, uid, f"c{uid}") for uid in (350, 351, 352)}
    sql("UPDATE users SET created_at = NOW() - INTERVAL '10 days'")
    assert client.post("/api/admin/goals", headers=ADM, json={
        "id": "g-test", "title": "Test goal", "descr": "Play games", "metric": "games_played", "target": 20,
        "starts_at": "2020-01-01T00:00:00Z", "ends_at": "2099-01-01T00:00:00Z", "forge_total": 9, "per_user_cap": 5,
        "coins": 100, "xp": 50, "min_contribution": 3, "daily_cap": 10}).status_code == 200
    # forge_total above the pool's remaining budget is refused
    assert client.post("/api/admin/goals", headers=ADM, json={
        "id": "g-big", "title": "Too big", "descr": "x" * 5, "metric": "games_played", "target": 5,
        "starts_at": "2020-01-01T00:00:00Z", "ends_at": "2099-01-01T00:00:00Z", "forge_total": 99999}).status_code == 422
    for uid in (350, 351):
        for d in (2, 1):
            for _ in range(15):     # 15 a day, but only 10 a day count
                sql("INSERT INTO game_stats (user_id, game, score, earned, played_at) VALUES (%s, 'pong', 1, 0, NOW() - make_interval(days => %s))", (uid, d))
    sql("INSERT INTO game_stats (user_id, game, score, earned) VALUES (352, 'pong', 1, 0)")      # below min contribution
    goal = [g for g in client.get("/api/community", headers=H(toks[350])).json() if g["id"] == "g-test"][0]
    assert goal["progress"] == 41 and goal["participants"] == 3 and goal["my_contribution"] == 20 and goal["pct"] == 100
    sql("UPDATE community_goals SET ends_at = NOW() - INTERVAL '1 minute' WHERE id = 'g-test'")
    out = [g for g in jobs(client, "community")["community"] if g["id"] == "g-test"][0]
    assert out["status"] == "succeeded" and out["eligible"] == 2 and out["rewarded"] == 2
    assert forge(350) == 4.5 and forge(351) == 4.5 and forge(352) == 0             # 9 split by contribution, under the cap
    jobs(client, "community")
    assert forge(350) == 4.5
    p = client.get("/api/progress", headers=H(toks[350])).json()
    assert any(a["id"] == "community_legend" and a["unlocked"] for a in p["achievements"])


def test_daily_arcade_guest_view(client):
    a = client.get("/api/daily-arcade").json()
    assert a["signed_in"] is False and a["trivia"]["questions"] == 5 and a["community"][0]["id"] == "s2-kickoff"

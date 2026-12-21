"""Public data behind the supporting pages: /api/stats, /api/leaderboard (both views), /api/league/top."""
from conftest import sql
from test_api import H
from test_arena import full_run, players  # noqa: F401  (fixture)


def test_public_stats_count_prizes_and_activity(client, players):
    full_run(client, players["ana"])
    uid = sql("SELECT user_id FROM users ORDER BY user_id LIMIT 1")[0][0]
    sql("INSERT INTO ledger (user_id, currency, delta, reason) VALUES (%s, 'forge', 2, 'pool:trivia:week'), (%s, 'forge', 3, 'daily_prize:x:snake:1'), (%s, 'forge', 9, 'admin:grant')", (uid, uid, uid))
    s = client.get("/api/stats").json()
    assert s["totalPlayers"] >= 2 and s["verifiedRuns"] == 1 and s["gameModes"] == 14
    assert s["totalForgeEarned"] == 5                      # prizes and pools only; manual grants don't count
    assert s["activePlayers7d"] >= 1 and "triviaRounds" in s


def test_leaderboard_views_hide_flagged_accounts(client, players):
    a, b = (sql("SELECT user_id FROM users ORDER BY user_id")[i][0] for i in (0, 1))
    sql("UPDATE users SET total_mined = 5, level = 2 WHERE user_id = %s", (a,))
    sql("UPDATE users SET total_mined = 9, level = 7, risk_flag = 'dupe' WHERE user_id = %s", (b,))
    forge = client.get("/api/leaderboard").json()
    assert [r["user_id"] for r in forge] == [str(a)] and forge[0]["league_name"] == "Bronze"
    level = client.get("/api/leaderboard?by=level").json()
    assert str(b) not in [r["user_id"] for r in level] and level[0]["level"] >= 1 and "xp" in level[0]


def test_league_top_is_public_and_grouped_by_tier(client, players):
    full_run(client, players["ana"])
    L = client.get("/api/league/top").json()
    assert [t["name"] for t in L["tiers"]] == ["Diamond", "Platinum", "Gold", "Silver", "Bronze"]
    bronze = L["tiers"][-1]
    assert bronze["prizes"] == [3, 2, 1] and bronze["top"][0]["points"] > 0 and "user_id" not in bronze["top"][0]
    assert L["players"] >= 1 and L["pool_cap"] > 0 and 0 < L["ends_in"] <= 7 * 86400

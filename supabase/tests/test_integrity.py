"""Ledger is append-only; suspicious Arena runs are flagged; flagged or large prizes wait for an admin."""
from decimal import Decimal

import psycopg
import pytest

from conftest import jobs, sql
from test_api import H
from test_arena import full_run, players  # noqa: F401  (fixture)

ADM = {"X-Admin-Token": "adm"}


def admin_headers(client):
    return ADM


def bal(client, tok):
    return Decimal(str(client.get("/api/me", headers=H(tok)).json()["balance"]))


def test_ledger_rows_cannot_be_changed_or_deleted(client, players):
    full_run(client, players["ana"])
    assert sql("SELECT COUNT(*) FROM ledger")[0][0] > 0
    for q in ("UPDATE ledger SET delta = delta * 100", "DELETE FROM ledger"):
        with pytest.raises(psycopg.Error, match="append-only"):
            sql(q)
    sql("INSERT INTO admin_audit (actor, action) VALUES ('t', 'test')")
    with pytest.raises(psycopg.Error, match="append-only"):
        sql("UPDATE admin_audit SET actor = 'x'")


def test_identical_inputs_from_another_player_are_flagged(client, players):
    _, _, a = full_run(client, players["ana"])
    _, _, b = full_run(client, players["ben"])          # same seed, same style -> same inputs
    assert a["status"] == b["status"] == "verified"
    rows = dict(sql("SELECT u.username, r.flags FROM runs r JOIN users u USING (user_id) WHERE r.status = 'verified'"))
    assert "duplicate_inputs" not in rows["ana"] and "duplicate_inputs" in rows["ben"]
    assert sql("SELECT review FROM runs r JOIN users u USING (user_id) WHERE u.username = 'ben'")[0][0] == "pending"


def test_flagged_winner_is_held_then_paid_after_review(client, players):
    full_run(client, players["ana"])
    full_run(client, players["cy"])
    sql("UPDATE runs SET review = NULL, flags = '{}'")   # ana and cy count as clean
    full_run(client, players["ben"])                    # copies ana -> flagged
    sql("UPDATE daily_best SET day = CURRENT_DATE - 1")
    jobs(client, "daily")
    holds = sql("SELECT u.username, h.status, h.why FROM prize_holds h JOIN users u USING (user_id)")
    assert [(h[0], h[1]) for h in holds] == [("ben", "held")] and "duplicate_inputs" in holds[0][2]
    assert bal(client, players["ben"]) == 0 and bal(client, players["ana"]) > 0

    adm = admin_headers(client)
    q = client.get("/api/admin/reviews", headers=adm).json()
    hold, run = q["holds"][0], q["runs"][0]
    assert client.post(f"/api/admin/holds/{hold['id']}/decide", headers=adm, json={"action": "pay"}).status_code == 400   # run still pending
    assert client.post(f"/api/admin/runs/{run['id']}/clear", headers=adm).status_code == 200
    r = client.post(f"/api/admin/holds/{hold['id']}/decide", headers=adm, json={"action": "pay"})
    assert r.status_code == 200 and r.json()["status"] == "paid"
    assert bal(client, players["ben"]) == Decimal(str(hold["amount"]))
    assert client.post(f"/api/admin/holds/{hold['id']}/decide", headers=adm, json={"action": "pay"}).status_code == 404   # once only
    assert sql("SELECT COUNT(*) FROM admin_audit WHERE action LIKE '%%holds%%'")[0][0] >= 1


def test_rejecting_a_flagged_run_forfeits_its_held_prize(client, players):
    full_run(client, players["ana"])
    full_run(client, players["cy"])
    sql("UPDATE runs SET review = NULL, flags = '{}'")
    full_run(client, players["ben"])
    sql("UPDATE daily_best SET day = CURRENT_DATE - 1")
    sql("UPDATE runs SET day = CURRENT_DATE - 1")
    jobs(client, "daily")
    adm = admin_headers(client)
    run = client.get("/api/admin/reviews", headers=adm).json()["runs"][0]
    assert client.post(f"/api/admin/runs/{run['id']}/reject", headers=adm, json={"reason": "copied run"}).status_code == 200
    assert sql("SELECT status FROM prize_holds")[0][0] == "forfeited"
    assert bal(client, players["ben"]) == 0


def test_flagged_account_prizes_are_held_and_large_prizes_wait(client, players):
    for n in ["ana", "ben", "cy"]:
        full_run(client, players[n])
    sql("UPDATE runs SET review = NULL, flags = '{}'")
    sql("UPDATE users SET risk_flag = 'dupe' WHERE user_id = 101")
    sql("UPDATE daily_best SET day = CURRENT_DATE - 1")
    jobs(client, "daily")
    held = sql("SELECT user_id, why FROM prize_holds")
    assert [h[0] for h in held] == [101] and held[0][1].startswith("account flagged")


def test_anomaly_rules():
    import subprocess, json, pathlib
    root = pathlib.Path(__file__).resolve().parents[2]
    code = """
      import { anomalies } from "./supabase/functions/api/arena.ts";
      const turns = (n, gap) => Array.from({ length: n * 2 }, (_, i) => i % 2 ? [0, gap] : [4, 1]);   // a turn, then a pause
      const tetrisHold = Array.from({ length: 300 }, (_, i) => [i % 2 ? 0 : 1, 1]);                 // held LEFT auto-repeat
      const rotates = Array.from({ length: 400 }, (_, i) => [i % 2 ? 0 : 16, 1]);                   // a rotate every 2 ticks
      const steer = Array.from({ length: 2000 }, (_, i) => [i % 3, 1]);                              // finger jitter, 20 ms ticks
      console.log(JSON.stringify({
        botSnake: anomalies("snake", 300, 1000, turns(400, 1)),     // 400 turns in 50 s = 8/s
        humanSnake: anomalies("snake", 300, 1000, turns(150, 5)),   // 3 turns/s
        tetrisHold: anomalies("tetris", 500, 600, tetrisHold),
        tetrisBot: anomalies("tetris", 500, 400, rotates),          // 200 rotates in 20 s = 10/s
        steer: anomalies("shooter", 500, 2000, steer),
        big: anomalies("snake", 1800, 1000, turns(150, 5)),
      }));"""
    out = subprocess.run(["deno", "eval", "--ext=ts", code], cwd=root, capture_output=True, text=True,
                         env={**__import__("os").environ, "DENO_NO_UPDATE_CHECK": "1"})
    assert out.returncode == 0, out.stderr
    r = json.loads(out.stdout.strip().splitlines()[-1])
    assert r["botSnake"] == ["move_rate"] and r["humanSnake"] == []
    assert r["tetrisHold"] == [] and r["tetrisBot"] == ["move_rate"]
    assert r["steer"] == []                       # noisy finger steering is never flagged
    assert r["big"] == ["exceptional_score"]


def test_mystery_box_odds_published_match_the_server():
    import pathlib, re
    root = pathlib.Path(__file__).resolve().parents[2]
    ts = (root / "supabase/functions/api/economy.ts").read_text()
    table = re.findall(r'\{ p: ([0-9.]+), prize: "(\w+)"(?:, coins: (\d+))?', ts[ts.index("MYSTERY_ODDS"):])
    assert abs(sum(float(p) for p, _, _ in table) - 1) < 1e-9
    html = (root / "index.html").read_text()
    shown = html[html.index("Random in-game prize. Odds:"):][:200]
    for p, prize, coins in table:
        pct = f"{round(float(p) * 100)}%"
        label = f"{int(coins):,} Coins" if coins else {"shield": "Streak Shield", "energy": "Energy Refill"}[prize]
        assert f"{pct} {label}" in shown, (pct, label, shown)

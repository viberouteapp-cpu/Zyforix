"""Arena: verified runs, daily challenge, leagues, duels, cosmetics, Stars."""
import json
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path

import pytest
from py_mini_racer import MiniRacer

from app import arena, config, db, economy, payments
from conftest import BOT_TOKEN, tg_init_data
from test_api import H, give_coins

ENGINE = (Path(__file__).parents[2] / "js" / "engines" / "zy-engines.js").read_text()

# Bots that play inside V8 and return a real recorded run.
BOT = """
function play(game, seed, style) {
  const Z = ZyEngines, IN = Z.IN, E = Z.games[game], st = E.init(seed >>> 0), inputs = [];
  let r = (seed ^ 0x9e3779b9) >>> 0; const rnd = () => (r = (Math.imul(r, 1664525) + 1013904223) >>> 0) / 4294967296;
  while (!st.over && st.tick < E.MAX_TICKS && inputs.length < 4000) {
    let v = 0;
    if (game === 'snake' && st.wait === 1) {
      const h = st.body[0], f = st.food;
      const dirs = [[0,-1,IN.UP],[1,0,IN.RIGHT],[0,1,IN.DOWN],[-1,0,IN.LEFT]];
      const ok = d => { const x = h[0]+d[0], y = h[1]+d[1];
        return x>=0 && y>=0 && x<20 && y<20 && !st.body.slice(0,-1).some(p=>p[0]===x&&p[1]===y) && !st.walls.some(p=>p[0]===x&&p[1]===y); };
      const o = dirs.filter(ok).sort((a,b)=>(Math.abs(h[0]+a[0]-f[0])+Math.abs(h[1]+a[1]-f[1]))-(Math.abs(h[0]+b[0]-f[0])+Math.abs(h[1]+b[1]-f[1])));
      v = o.length ? o[style % o.length][2] : 0;
    } else if (game === 'tetris') { const x = rnd(); v = x<.05?IN.LEFT:x<.1?IN.RIGHT:x<.13?IN.ROTATE:x<.15?IN.DROP:0; }
    else if (game === 'shooter') { const x = rnd(); v = x<.45?IN.LEFT:x<.9?IN.RIGHT:0; }
    inputs.push(v); E.step(st, v);
  }
  return JSON.stringify({ rle: Z.encode(inputs), score: st.score, ticks: st.tick });
}
"""


def play(game, seed, style=0):
    with MiniRacer() as ctx:
        ctx.eval(ENGINE)
        ctx.eval(BOT)
        return json.loads(ctx.eval(f"play({json.dumps(game)}, {seed}, {style})"))


def login(client, uid, name):
    r = client.post("/api/auth/telegram", json={"init_data": tg_init_data(uid, name)})
    assert r.status_code == 200, r.text
    return r.json()["token"]


@pytest.fixture()
def players(client, monkeypatch):
    monkeypatch.setattr(config, "BOT_TOKEN", BOT_TOKEN)
    return {n: login(client, uid, n) for uid, n in [(101, "ana"), (102, "ben"), (103, "cy"), (104, "dee")]}


def age_run(run_id, seconds):
    """Pretend the run started `seconds` ago (the real-time check needs it)."""
    with db.tx() as cur:
        cur.execute("UPDATE runs SET started_at = NOW() - make_interval(secs => %s) WHERE id = %s", (seconds, run_id))


def full_run(client, tok, game="snake", mode="daily", style=0, duel_id=None, tamper=None):
    s = client.post("/api/run/start", headers=H(tok), json={"game": game, "mode": mode, "duel_id": duel_id})
    assert s.status_code == 200, s.text
    s = s.json()
    run = play(game, s["seed"], style)
    age_run(s["run_id"], run["ticks"] * s["tick_ms"] / 1000 + 1)
    score = run["score"] if tamper is None else tamper
    r = client.post("/api/run/finish", headers=H(tok), json={"run_id": s["run_id"], "score": score, "inputs": run["rle"]})
    assert r.status_code == 200, r.text
    return s, run, r.json()


def test_backend_engine_copy_matches_frontend():
    assert (Path(arena.__file__).parent / "zy-engines.js").read_text() == ENGINE


def test_daily_seed_is_shared_and_secret_keyed(client, players):
    a = client.post("/api/run/start", headers=H(players["ana"]), json={"game": "snake", "mode": "daily"}).json()
    b = client.post("/api/run/start", headers=H(players["ben"]), json={"game": "snake", "mode": "daily"}).json()
    t = client.post("/api/run/start", headers=H(players["ana"]), json={"game": "tetris", "mode": "daily"}).json()
    assert a["seed"] == b["seed"] != t["seed"]
    assert a["seed"] == arena.daily_seed(date.today(), "snake")
    assert arena.daily_seed(date.today() + timedelta(days=1), "snake") != a["seed"]


def test_verified_run_pays_coins_and_ranks(client, players):
    _, run, r = full_run(client, players["ana"])
    assert r["status"] == "verified" and r["score"] == run["score"] > 0
    assert r["daily"]["rank"] == 1 and r["daily"]["new_best"]
    assert Decimal(str(r["coins"])) == min(Decimal(800), Decimal(run["score"]))
    assert Decimal(str(r["balance"])) == 0                     # no $FORGE until prizes are paid
    assert r["league"]["points"] == min(1000, run["score"] * 1000 // 600)
    view = client.get("/api/daily-challenge", headers=H(players["ana"])).json()
    assert view["games"]["snake"]["attempts_left"] == 2 and view["games"]["snake"]["top"][0]["me"]


@pytest.mark.parametrize("game", ["tetris", "shooter"])
def test_other_games_verify(client, players, game):
    _, run, r = full_run(client, players["ben"], game=game)
    assert r["status"] == "verified" and r["score"] == run["score"]


def test_cheats_are_rejected(client, players):
    # 1. claiming a higher score than the inputs produce
    _, run, r = full_run(client, players["ana"], tamper=999999)
    assert r["status"] == "rejected" and r["reason"] == "score_mismatch"
    # 2. submitting instantly (simulated offline, faster than real time)
    s = client.post("/api/run/start", headers=H(players["ben"]), json={"game": "snake", "mode": "daily"}).json()
    run = play("snake", s["seed"])
    r = client.post("/api/run/finish", headers=H(players["ben"]),
                    json={"run_id": s["run_id"], "score": run["score"], "inputs": run["rle"]}).json()
    assert r["status"] == "rejected" and r["reason"] == "too_fast"
    # 3. garbage inputs
    s = client.post("/api/run/start", headers=H(players["cy"]), json={"game": "snake", "mode": "daily"}).json()
    r = client.post("/api/run/finish", headers=H(players["cy"]),
                    json={"run_id": s["run_id"], "score": 0, "inputs": [[999, 5]]}).json()
    assert r["reason"] == "unreadable_inputs"
    # 4. resubmitting / someone else's run
    assert client.post("/api/run/finish", headers=H(players["cy"]),
                       json={"run_id": s["run_id"], "score": 0, "inputs": []}).status_code == 409
    assert client.post("/api/run/finish", headers=H(players["dee"]),
                       json={"run_id": s["run_id"], "score": 0, "inputs": []}).status_code == 404
    # rejected runs don't appear on the board
    top = client.get("/api/daily-challenge").json()["games"]["snake"]["top"]
    assert top == []


def test_three_daily_attempts_then_practice_only(client, players):
    for _ in range(3):
        assert client.post("/api/run/start", headers=H(players["ana"]), json={"game": "tetris", "mode": "daily"}).status_code == 200
    assert client.post("/api/run/start", headers=H(players["ana"]), json={"game": "tetris", "mode": "daily"}).status_code == 429
    p1 = client.post("/api/run/start", headers=H(players["ana"]), json={"game": "tetris", "mode": "practice"}).json()
    p2 = client.post("/api/run/start", headers=H(players["ana"]), json={"game": "tetris", "mode": "practice"}).json()
    assert p1["seed"] != p2["seed"]


def test_daily_prizes_paid_once_with_referral_cut(client, players):
    with db.tx() as cur:   # cy was referred by ana
        cur.execute("UPDATE users SET referred_by = 101 WHERE user_id = 103")
        cur.execute("INSERT INTO referrals (referrer_id, referred_id) VALUES (101, 103)")
    scores = {}
    for name in ["ana", "ben", "cy"]:          # same level + same bot → equal scores; earlier finish ranks higher
        _, run, r = full_run(client, players[name], style=0)
        scores[name] = r["score"]
    assert min(scores.values()) > 0
    with db.tx() as cur:
        cur.execute("UPDATE daily_best SET day = CURRENT_DATE - 1")
        assert arena.pay_daily_prizes(cur) == 3
    with db.tx() as cur:
        assert arena.pay_daily_prizes(cur) == 0
    order = ["ana", "ben", "cy"]
    bal = {n: Decimal(str(client.get("/api/me", headers=H(players[n])).json()["balance"])) for n in scores}
    prize = dict(zip(order, [Decimal(10), Decimal(6), Decimal(4)]))
    cut = prize["cy"] * Decimal("0.05")
    assert bal["ana"] == prize["ana"] + cut and bal["ben"] == prize["ben"] and bal["cy"] == prize["cy"]


def test_zero_scores_never_win(client, players):
    for name in ["ana", "ben", "cy"]:
        s = client.post("/api/run/start", headers=H(players[name]), json={"game": "snake", "mode": "daily"}).json()
        age_run(s["run_id"], 10)
        run = play("snake", s["seed"], 99)   # bot that turns into a wall → 0 points
        client.post("/api/run/finish", headers=H(players[name]), json={"run_id": s["run_id"], "score": run["score"], "inputs": run["rle"]})
    with db.tx() as cur:
        cur.execute("UPDATE daily_best SET day = CURRENT_DATE - 1")
        assert arena.pay_daily_prizes(cur) == 0


def test_no_daily_prizes_below_min_players(client, players):
    full_run(client, players["ana"])
    with db.tx() as cur:
        cur.execute("UPDATE daily_best SET day = CURRENT_DATE - 1")
        assert arena.pay_daily_prizes(cur) == 0


def test_league_week_closes_with_prizes_promotion_and_pool_cap(client, players, monkeypatch):
    for i, n in enumerate(["ana", "ben", "cy", "dee"]):
        full_run(client, players[n], style=i)
        full_run(client, players[n], game="shooter")
    lg = client.get("/api/league", headers=H(players["ana"])).json()
    assert lg["joined"] and lg["group_size"] == 4 and lg["tier_name"] == "Bronze"
    pts = {r["username"]: r["points"] for r in lg["standings"]}
    order = sorted(pts, key=lambda n: -pts[n])
    with db.tx() as cur:   # move the week into the past
        cur.execute("UPDATE league_groups SET week_start = week_start - 7")
        cur.execute("UPDATE league_members SET week_start = week_start - 7")
    monkeypatch.setattr(config, "WEEKLY_FORGE_POOL", Decimal("3"))    # table says 3+2+1 = 6 → scaled ×0.5
    with db.tx() as cur:
        summary = arena.close_league_weeks(cur)
    assert list(summary.values())[0]["forge"] == 3.0
    with db.tx() as cur:
        assert arena.close_league_weeks(cur) == {}
        cur.execute("SELECT username, balance, league_tier FROM users WHERE user_id BETWEEN 101 AND 104")
        rows = {r["username"]: r for r in cur.fetchall()}
    assert rows[order[0]]["balance"] == Decimal("1.5") and rows[order[2]]["balance"] == Decimal("0.5")
    assert all(rows[n]["league_tier"] == 1 for n in order)          # top 5 of a 4-player group promote


def test_duel_flow(client, players):
    d = client.post("/api/duel", headers=H(players["ana"]), json={"game": "snake"}).json()
    assert d["status"] == "open" and "duel_" in d["link_telegram"]
    _, _, ra = full_run(client, players["ana"], mode="duel", duel_id=d["id"], style=0)
    seen = client.get(f"/api/duel/{d['id']}", headers=H(players["ben"])).json()
    assert seen["creator_score"] == "played"                        # hidden until both play
    _, _, rb = full_run(client, players["ben"], mode="duel", duel_id=d["id"], style=1)
    res = rb["duel"]
    assert res["status"] == "done" and res["creator_score"] == ra["score"] and res["opponent_score"] == rb["score"]
    # one attempt each, and nobody else can take it
    assert client.post("/api/run/start", headers=H(players["ana"]),
                       json={"game": "snake", "mode": "duel", "duel_id": d["id"]}).status_code == 410
    d2 = client.post("/api/duel", headers=H(players["ana"]), json={"game": "tetris"}).json()
    client.post("/api/run/start", headers=H(players["ben"]), json={"game": "tetris", "mode": "duel", "duel_id": d2["id"]})
    assert client.post("/api/run/start", headers=H(players["cy"]),
                       json={"game": "tetris", "mode": "duel", "duel_id": d2["id"]}).status_code == 409
    assert client.post("/api/run/start", headers=H(players["ben"]),
                       json={"game": "tetris", "mode": "duel", "duel_id": d2["id"]}).status_code == 409
    coins = {n: Decimal(str(client.get("/api/me", headers=H(players[n])).json()["coins"])) for n in ("ana", "ben")}
    if ra["score"] != rb["score"]:
        assert sorted(coins.values()) == [Decimal(50), Decimal(200)]


def test_replays_public_for_daily_not_practice(client, players):
    s, run, r = full_run(client, players["ana"])
    rep = client.get(f"/api/replay/{s['run_id']}").json()
    assert rep["seed"] == s["seed"] and rep["inputs"] == run["rle"] and rep["username"] == "ana"
    p, _, _ = full_run(client, players["ana"], mode="practice")
    assert client.get(f"/api/replay/{p['run_id']}").status_code == 404


def test_admin_reject_recomputes_board(client, players, monkeypatch):
    s1, _, r1 = full_run(client, players["ana"], style=0)
    s2, _, r2 = full_run(client, players["ana"], style=1)
    best = max(r1["score"], r2["score"])
    best_run = s1["run_id"] if r1["score"] >= r2["score"] else s2["run_id"]
    other = min(r1["score"], r2["score"])
    monkeypatch.setattr(config, "ADMIN_TOKEN", "adm")
    assert client.post(f"/api/admin/runs/{best_run}/reject", json={"reason": "x"}).status_code == 403
    assert client.post(f"/api/admin/runs/{best_run}/reject", json={"reason": "tool-assisted"},
                       headers={"X-Admin-Token": "adm"}).status_code == 200
    v = client.get("/api/daily-challenge", headers=H(players["ana"])).json()["games"]["snake"]
    assert v["best"] == other and best >= other
    lg = client.get("/api/league", headers=H(players["ana"])).json()
    assert lg["standings"][0]["points"] == min(1000, other * 1000 // 600)
    m = client.get("/api/admin/metrics", headers={"X-Admin-Token": "adm"}).json()
    assert m["dau"][-1]["dau"] >= 1 and "retention" in m


def test_cosmetics_and_stars(client, players):
    tok = players["ana"]
    assert client.post("/api/cosmetics/equip", headers=H(tok), json={"sku": "snake_gold"}).status_code == 403
    assert client.post("/api/cosmetics/buy", headers=H(tok), json={"sku": "snake_neon"}).status_code == 402
    give_coins(101, 3000)
    st = client.post("/api/cosmetics/buy", headers=H(tok), json={"sku": "snake_neon"}).json()
    assert "snake_neon" in st["skins_owned"] and st["equipped"]["snake"] == "snake_neon"
    assert client.post("/api/cosmetics/buy", headers=H(tok), json={"sku": "snake_gold"}).status_code == 400  # Stars-only
    # Stars payment delivery (what the bot does on successful_payment) is idempotent
    uid, sku = payments.check_star_payload("101|forge_pass|ab", 101, 300, "XTR")
    with pytest.raises(economy.GameError):
        payments.check_star_payload("101|forge_pass|ab", 102, 300, "XTR")      # someone else's invoice
    with pytest.raises(economy.GameError):
        payments.check_star_payload("101|forge_pass|ab", 101, 1, "XTR")        # wrong price
    with db.tx() as cur:
        assert payments.deliver_star_purchase(cur, uid, sku, "charge-1", 300)
    with db.tx() as cur:
        assert not payments.deliver_star_purchase(cur, uid, sku, "charge-1", 300)
    me = client.get("/api/me", headers=H(tok)).json()
    assert me["pass_until"] and {"snake_pixel", "ship_aurora", "tetris_galaxy"} <= set(me["skins_owned"])
    with db.tx() as cur:
        before = economy.credit_coins(cur, 101, 0, "x")
        after = economy.credit_coins(cur, 101, 100, "test")
    assert after - before == Decimal(125)                           # pass: +25% Coins
    # Stars invoices only for Telegram sessions
    from eth_account import Account
    from test_api import wallet_login
    wtok = wallet_login(client, Account.create()).json()["token"]
    assert client.post("/api/stars/invoice", headers=H(wtok), json={"sku": "coins_5k"}).status_code == 400

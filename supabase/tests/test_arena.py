"""Arena, leagues, duels, cosmetics, Stars and the Telegram bot — against the Edge Function."""
import hashlib
import hmac
import json
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path

import pytest
from eth_account import Account
from py_mini_racer import MiniRacer

from conftest import ROOT, SESSION_SECRET, STUB, jobs, sql, tg_init_data, tg_update
from test_api import H, give_coins, tg_login, wallet_login

ENGINE = (ROOT / "js" / "engines" / "zy-engines.js").read_text()
BOT = (Path(__file__).parent / "bot_player.js").read_text()


def play(game, seed, style=0, opts=None):
    with MiniRacer() as ctx:
        ctx.eval(ENGINE)
        ctx.eval(BOT)
        return json.loads(ctx.eval(f"play({json.dumps(game)}, {seed}, {style}, {json.dumps(opts)})"))


def daily_seed(day, game):
    mac = hmac.new(SESSION_SECRET.encode(), f"{day.isoformat()}:{game}".encode(), hashlib.sha256).digest()
    return int.from_bytes(mac[:4], "big")


@pytest.fixture()
def players(client):
    return {n: tg_login(client, uid, n) for uid, n in [(101, "ana"), (102, "ben"), (103, "cy"), (104, "dee")]}


def full_run(client, tok, game="snake", mode="daily", style=0, duel_id=None, tamper=None, age=True, accept=False):
    s = client.post("/api/run/start", headers=H(tok), json={"game": game, "mode": mode, "duel_id": duel_id, "accept_stake": accept})
    assert s.status_code == 200, s.text
    s = s.json()
    run = play(game, s["seed"], style, s.get("engine_opts"))   # the rules the server says apply to this run
    if age:
        sql("UPDATE runs SET started_at = NOW() - make_interval(secs => %s) WHERE id = %s",
            (run["ticks"] * s["tick_ms"] / 1000 + 1, s["run_id"]))
    r = client.post("/api/run/finish", headers=H(tok),
                    json={"run_id": s["run_id"], "score": run["score"] if tamper is None else tamper, "inputs": run["rle"]})
    assert r.status_code == 200, r.text
    return s, run, r.json()


def test_shooter_pickups_follow_the_run_day(client, players):
    """Pickups (shields, weapon upgrades, NO AMMO) apply to Arena Shooter runs from 2026-12-23; the server replays each run
    under the rules of its own day, so earlier runs and replays are unchanged."""
    tok = players["ana"]
    s = client.post("/api/run/start", headers=H(tok), json={"game": "shooter", "mode": "practice"}).json()
    sql("UPDATE runs SET day = '2026-12-23' WHERE id = %s", (s["run_id"],))
    new = play("shooter", s["seed"], opts={"pickups": True})
    old = play("shooter", s["seed"])
    assert new["score"] != old["score"]          # the pickups changed the game
    sql("UPDATE runs SET started_at = NOW() - make_interval(secs => %s) WHERE id = %s", (new["ticks"] * s["tick_ms"] / 1000 + 1, s["run_id"]))
    r = client.post("/api/run/finish", headers=H(tok), json={"run_id": s["run_id"], "score": new["score"], "inputs": new["rle"]})
    assert r.status_code == 200 and r.json()["status"] == "verified" and r.json()["score"] == new["score"], r.text
    # a run on an earlier day keeps the original rules
    s2 = client.post("/api/run/start", headers=H(tok), json={"game": "shooter", "mode": "practice"}).json()
    sql("UPDATE runs SET day = '2026-12-22' WHERE id = %s", (s2["run_id"],))
    old2 = play("shooter", s2["seed"])
    sql("UPDATE runs SET started_at = NOW() - make_interval(secs => %s) WHERE id = %s", (old2["ticks"] * s2["tick_ms"] / 1000 + 1, s2["run_id"]))
    r = client.post("/api/run/finish", headers=H(tok), json={"run_id": s2["run_id"], "score": old2["score"], "inputs": old2["rle"]})
    assert r.status_code == 200 and r.json()["status"] == "verified" and r.json()["score"] == old2["score"], r.text


def test_engine_copies_are_identical():
    shared = (ROOT / "supabase" / "functions" / "api" / "zy-engines.js").read_text()
    assert shared == ENGINE


def test_daily_seed_is_shared_and_secret_keyed(client, players):
    a = client.post("/api/run/start", headers=H(players["ana"]), json={"game": "snake", "mode": "daily"}).json()
    b = client.post("/api/run/start", headers=H(players["ben"]), json={"game": "snake", "mode": "daily"}).json()
    t = client.post("/api/run/start", headers=H(players["ana"]), json={"game": "tetris", "mode": "daily"}).json()
    assert a["seed"] == b["seed"] != t["seed"]
    assert a["seed"] == daily_seed(date.today(), "snake")          # same HMAC as the Python backend


def test_verified_run_pays_coins_and_ranks(client, players):
    _, run, r = full_run(client, players["ana"])
    assert r["status"] == "verified" and r["score"] == run["score"] > 0
    assert r["daily"]["rank"] == 1 and r["daily"]["new_best"]
    assert r["coins"] == min(800, run["score"]) and r["balance"] == 0
    assert r["league"]["points"] == min(1000, run["score"] * 1000 // 600)
    v = client.get("/api/daily-challenge", headers=H(players["ana"])).json()
    assert v["games"]["snake"]["attempts_left"] == 2 and v["games"]["snake"]["top"][0]["me"]


@pytest.mark.parametrize("game", ["tetris", "shooter"])
def test_other_games_verify(client, players, game):
    _, run, r = full_run(client, players["ben"], game=game)
    assert r["status"] == "verified" and r["score"] == run["score"]


def test_cheats_are_rejected(client, players):
    _, _, r = full_run(client, players["ana"], tamper=999999)
    assert r["status"] == "rejected" and r["reason"] == "score_mismatch"
    _, _, r = full_run(client, players["ben"], age=False)
    assert r["status"] == "rejected" and r["reason"] == "too_fast"
    s = client.post("/api/run/start", headers=H(players["cy"]), json={"game": "snake", "mode": "daily"}).json()
    r = client.post("/api/run/finish", headers=H(players["cy"]), json={"run_id": s["run_id"], "score": 0, "inputs": [[999, 5]]}).json()
    assert r["reason"] == "unreadable_inputs"
    assert client.post("/api/run/finish", headers=H(players["cy"]), json={"run_id": s["run_id"], "score": 0, "inputs": []}).status_code == 409
    assert client.post("/api/run/finish", headers=H(players["dee"]), json={"run_id": s["run_id"], "score": 0, "inputs": []}).status_code == 404
    assert client.get("/api/daily-challenge").json()["games"]["snake"]["top"] == []


def test_three_daily_attempts_then_practice_only(client, players):
    for _ in range(3):
        assert client.post("/api/run/start", headers=H(players["ana"]), json={"game": "tetris", "mode": "daily"}).status_code == 200
    assert client.post("/api/run/start", headers=H(players["ana"]), json={"game": "tetris", "mode": "daily"}).status_code == 429
    p1 = client.post("/api/run/start", headers=H(players["ana"]), json={"game": "tetris", "mode": "practice"}).json()
    p2 = client.post("/api/run/start", headers=H(players["ana"]), json={"game": "tetris", "mode": "practice"}).json()
    assert p1["seed"] != p2["seed"]


def test_daily_prizes_paid_once_with_referral_cut(client, players):
    sql("UPDATE users SET referred_by = 101 WHERE user_id = 103")
    sql("INSERT INTO referrals (referrer_id, referred_id, status) VALUES (101, 103, 'qualified')")
    for name in ["ana", "ben", "cy"]:
        full_run(client, players[name])
    sql("UPDATE runs SET review = NULL, flags = '{}'")   # the test bot plays identically; that's not under test here
    sql("UPDATE daily_best SET day = CURRENT_DATE - 1")
    assert jobs(client, "daily")["daily"] == 3
    assert jobs(client, "daily")["daily"] == 0
    bal = {n: Decimal(str(client.get("/api/me", headers=H(players[n])).json()["balance"])) for n in ["ana", "ben", "cy"]}
    assert bal == {"ana": Decimal(10) + Decimal("0.2"), "ben": Decimal(6), "cy": Decimal(4)}


def test_zero_scores_never_win(client, players):
    for uid in (101, 102, 103):
        sql("INSERT INTO daily_best (day, game, user_id, score, run_id) VALUES (CURRENT_DATE - 1, 'snake', %s, 0, %s)", (uid, f"r{uid}"))
    assert jobs(client, "daily")["daily"] == 0


def test_league_week_closes_with_prizes_promotion_and_pool_cap(client, players):
    for i, n in enumerate(["ana", "ben", "cy", "dee"]):
        full_run(client, players[n], style=i)
        full_run(client, players[n], game="shooter")
    sql("UPDATE runs SET review = NULL, flags = '{}'")
    lg = client.get("/api/league", headers=H(players["ana"])).json()
    assert lg["joined"] and lg["group_size"] == 4 and lg["tier_name"] == "Bronze"
    order = [r["username"] for r in lg["standings"]]
    sql("UPDATE league_groups SET week_start = week_start - 7")
    sql("UPDATE league_members SET week_start = week_start - 7")
    summary = jobs(client, "league")["league"]
    assert list(summary.values())[0]["forge"] == 3.0                 # 3+2+1 = 6 scaled to WEEKLY_FORGE_POOL=3
    assert jobs(client, "league")["league"] == {}
    rows = {r[0]: (r[1], r[2]) for r in sql("SELECT username, balance, league_tier FROM users WHERE user_id BETWEEN 101 AND 104")}
    assert rows[order[0]][0] == Decimal("1.5") and rows[order[2]][0] == Decimal("0.5")
    assert all(rows[n][1] == 1 for n in order)


def test_duel_flow(client, players):
    d = client.post("/api/duel", headers=H(players["ana"]), json={"game": "snake"}).json()
    assert d["status"] == "open" and "start=duel_" in d["link_telegram"]
    _, _, ra = full_run(client, players["ana"], mode="duel", duel_id=d["id"], style=0)
    assert client.get(f"/api/duel/{d['id']}", headers=H(players["ben"])).json()["creator_score"] == "played"
    _, _, rb = full_run(client, players["ben"], mode="duel", duel_id=d["id"], style=1)
    res = rb["duel"]
    assert res["status"] == "done" and res["creator_score"] == ra["score"] and res["opponent_score"] == rb["score"]
    assert client.post("/api/run/start", headers=H(players["ana"]), json={"game": "snake", "mode": "duel", "duel_id": d["id"]}).status_code == 410
    d2 = client.post("/api/duel", headers=H(players["ana"]), json={"game": "tetris"}).json()
    client.post("/api/run/start", headers=H(players["ben"]), json={"game": "tetris", "mode": "duel", "duel_id": d2["id"]})
    assert client.post("/api/run/start", headers=H(players["cy"]), json={"game": "tetris", "mode": "duel", "duel_id": d2["id"]}).status_code == 409
    assert client.post("/api/run/start", headers=H(players["ben"]), json={"game": "tetris", "mode": "duel", "duel_id": d2["id"]}).status_code == 409
    if ra["score"] != rb["score"]:
        coins = sorted(Decimal(str(client.get("/api/me", headers=H(players[n])).json()["coins"])) for n in ("ana", "ben"))
        assert coins == [50, 200]
    assert len(client.get("/api/duels", headers=H(players["ana"])).json()) == 2


def coins_of(client, tok):
    return Decimal(str(client.get("/api/me", headers=H(tok)).json()["coins"]))


def test_duel_wagers(client, players):
    """Coins wagers: the stake is locked on creation, matched on accept, the winner takes the pot (no VIP bonus),
    a tie refunds, and an expired duel pays whoever finished (or refunds when nobody accepted)."""
    ana, ben, cy = players["ana"], players["ben"], players["cy"]
    sql("UPDATE users SET coins = 1000 WHERE username IN ('ana','ben','cy')")
    # bounds and balance checks
    for bad in (10, 6000, 99.5, "lots"):
        assert client.post("/api/duel", headers=H(ana), json={"game": "snake", "stake": bad}).status_code == 422
    assert client.post("/api/duel", headers=H(ana), json={"game": "snake", "stake": 5000}).status_code == 402
    d = client.post("/api/duel", headers=H(ana), json={"game": "snake", "stake": 300, "message": "easy money"}).json()
    assert d["stake"] == 300 and d["pot"] == 300 and coins_of(client, ana) == 700
    _, _, ra = full_run(client, ana, mode="duel", duel_id=d["id"], style=0)
    # the friend must accept the stake explicitly, and can't without the Coins
    r = client.post("/api/run/start", headers=H(ben), json={"game": "snake", "mode": "duel", "duel_id": d["id"]})
    assert r.status_code == 402 and "match the stake" in r.text
    sql("UPDATE users SET coins = 100 WHERE username = 'cy'")
    assert client.post("/api/run/start", headers=H(cy), json={"game": "snake", "mode": "duel", "duel_id": d["id"], "accept_stake": True}).status_code == 402
    assert client.get(f"/api/duel/{d['id']}", headers=H(cy)).json()["opponent"] is None      # the failed accept left nothing behind
    _, _, rb = full_run(client, ben, mode="duel", duel_id=d["id"], style=1, accept=True)
    res = rb["duel"]; assert res["status"] == "done" and res["pot"] == 600
    base = {"win": 200, "lose": 50, "tie": 100}
    a, b = coins_of(client, ana), coins_of(client, ben)
    if ra["score"] > rb["score"]: assert (a, b) == (700 + 600 + base["win"], 700 + base["lose"])
    elif rb["score"] > ra["score"]: assert (a, b) == (700 + base["lose"], 700 + 600 + base["win"])
    else: assert (a, b) == (1000 + base["tie"], 1000 + base["tie"])
    pots = sql("SELECT reason, delta FROM ledger WHERE reason LIKE %s ORDER BY id", (f"duel_%:{d['id']}",))
    assert [p[0].split(":")[0] for p in pots].count("duel_stake") == 2

    # expiry: creator finished, the friend accepted but never finished -> creator takes the pot
    sql("UPDATE users SET coins = 1000 WHERE username IN ('ana','ben')")
    e1 = client.post("/api/duel", headers=H(ana), json={"game": "tetris", "stake": 200}).json()
    full_run(client, ana, game="tetris", mode="duel", duel_id=e1["id"])
    assert client.post("/api/run/start", headers=H(ben), json={"game": "tetris", "mode": "duel", "duel_id": e1["id"], "accept_stake": True}).status_code == 200
    # nobody accepts -> stake back
    e2 = client.post("/api/duel", headers=H(ana), json={"game": "snake", "stake": 100}).json()
    assert coins_of(client, ana) == 700 and coins_of(client, ben) == 800
    sql("UPDATE duels SET expires_at = NOW() - INTERVAL '1 minute' WHERE id IN (%s, %s)", (e1["id"], e2["id"]))
    jobs(client, "housekeeping")
    assert coins_of(client, ana) == 700 + 400 + 100 and coins_of(client, ben) == 800
    assert client.get(f"/api/duel/{e1['id']}", headers=H(ana)).json()["status"] == "expired"
    jobs(client, "housekeeping")                                       # settling twice pays nothing more
    assert coins_of(client, ana) == 1200


def test_quick_match(client, players):
    """Random opponents: you're paired with someone who already played the same game and stake, never the same
    person twice in a day, and only 10 random matches a day earn the base duel Coins."""
    ana, ben, cy = players["ana"], players["ben"], players["cy"]
    sql("UPDATE users SET coins = 1000 WHERE username IN ('ana','ben','cy')")
    q = lambda tok, st=100, g="snake": client.post("/api/quickmatch", headers=H(tok), json={"game": g, "stake": st})
    a = q(ana).json(); assert a["matched"] is False and a["duel"]["kind"] == "random" and coins_of(client, ana) == 900
    assert q(cy).json()["matched"] is False                   # ana hasn't played yet, so cy waits too
    _, _, ra = full_run(client, ana, mode="duel", duel_id=a["duel"]["id"])
    assert q(ben, 250).json()["matched"] is False              # different stake: no match
    b = q(ben).json(); assert b["matched"] is True and b["duel"]["id"] == a["duel"]["id"] and b["duel"]["creator"] == "ana"
    _, _, rb = full_run(client, ben, mode="duel", duel_id=b["duel"]["id"])
    assert rb["duel"]["status"] == "done"
    # same pair isn't matched again the same day
    a2 = q(ana).json(); full_run(client, ana, mode="duel", duel_id=a2["duel"]["id"])
    assert q(ben).json()["matched"] is False
    assert q(ben).status_code == 200 and q(ben).status_code == 429   # 3 waiting at most (250, 100, 100)
    # daily cap on the base reward
    for i in range(10):
        sql("INSERT INTO duels (id, game, seed, creator_id, opponent_id, status, kind, expires_at) "
            "SELECT %s, 'snake', 1, user_id, NULL, 'done', 'random', NOW() FROM users WHERE username = 'dee'", (f"cap{i}",))
    sql("UPDATE users SET coins = 1000 WHERE username = 'dee'")
    d = q(players["dee"]).json(); assert d["matched"] is True and d["duel"]["id"] == a2["duel"]["id"]
    before = coins_of(client, players["dee"])
    _, _, rd = full_run(client, players["dee"], mode="duel", duel_id=a2["duel"]["id"])
    after = coins_of(client, players["dee"])
    won = rd["duel"]["you_won"]
    assert after - before == (200 if won else 0 if rd["duel"]["winner"] else 100)   # pot only (2×100) if won, no base Coins


def test_replays_public_for_daily_not_practice(client, players):
    s, run, _ = full_run(client, players["ana"])
    rep = client.get(f"/api/replay/{s['run_id']}").json()
    assert rep["seed"] == s["seed"] and rep["inputs"] == run["rle"] and rep["username"] == "ana"
    p, _, _ = full_run(client, players["ana"], mode="practice")
    assert client.get(f"/api/replay/{p['run_id']}").status_code == 404


def test_admin_reject_recomputes_board(client, players):
    s1, _, r1 = full_run(client, players["ana"], style=0)
    s2, _, r2 = full_run(client, players["ana"], style=1)
    best_run, other = (s1["run_id"], r2["score"]) if r1["score"] >= r2["score"] else (s2["run_id"], r1["score"])
    assert client.post(f"/api/admin/runs/{best_run}/reject", json={"reason": "x"}).status_code == 403
    assert client.post(f"/api/admin/runs/{best_run}/reject", json={"reason": "tool-assisted"}, headers={"X-Admin-Token": "adm"}).status_code == 200
    assert client.get("/api/daily-challenge", headers=H(players["ana"])).json()["games"]["snake"]["best"] == other
    assert client.get("/api/league", headers=H(players["ana"])).json()["standings"][0]["points"] == min(1000, other * 1000 // 600)
    m = client.get("/api/admin/metrics", headers={"X-Admin-Token": "adm"}).json()
    assert m["dau"][-1]["dau"] >= 1 and m["retention"][0]["size"] == 4


def test_cosmetics(client, players):
    tok = players["ana"]
    assert client.post("/api/cosmetics/equip", headers=H(tok), json={"sku": "snake_gold"}).status_code == 403
    assert client.post("/api/cosmetics/buy", headers=H(tok), json={"sku": "snake_neon"}).status_code == 402
    give_coins(101, 3000)
    st = client.post("/api/cosmetics/buy", headers=H(tok), json={"sku": "snake_neon"}).json()
    assert "snake_neon" in st["skins_owned"] and st["equipped"]["snake"] == "snake_neon"
    assert client.post("/api/cosmetics/buy", headers=H(tok), json={"sku": "snake_gold"}).status_code == 400


# ── Telegram bot & Stars through the webhook ─────────────────────────
def msg(uid, text, update_id=1):
    return {"update_id": update_id, "message": {"message_id": 5, "chat": {"id": uid, "type": "private"},
                                                "from": {"id": uid, "first_name": "Ana", "username": "ana"}, "text": text}}


def test_stars_invoice_checkout_and_delivery(client, players):
    tok = players["ana"]
    assert client.post("/api/stars/invoice", headers=H(tok), json={"sku": "vip_30"}).json()["link"].startswith("https://t.me/")
    inv = [b for m, b in STUB["tg"] if m == "createInvoiceLink"][-1]
    assert inv["currency"] == "XTR" and inv["prices"][0]["amount"] == 500
    # pre-checkout: right user/price → ok; someone else → refused
    tg_update(client, {"update_id": 2, "pre_checkout_query": {"id": "pc1", "from": {"id": 101}, "currency": "XTR",
                                                             "total_amount": 500, "invoice_payload": inv["payload"]}})
    tg_update(client, {"update_id": 3, "pre_checkout_query": {"id": "pc2", "from": {"id": 102}, "currency": "XTR",
                                                             "total_amount": 500, "invoice_payload": inv["payload"]}})
    # The Forge Pass is retired: no new invoices, and pre-checkout refuses an old link...
    assert client.post("/api/stars/invoice", headers=H(tok), json={"sku": "forge_pass"}).status_code == 400
    payload = "101|forge_pass|abcd1234"
    tg_update(client, {"update_id": 6, "pre_checkout_query": {"id": "pc3", "from": {"id": 101}, "currency": "XTR",
                                                             "total_amount": 300, "invoice_payload": payload}})
    answers = {b["pre_checkout_query_id"]: b["ok"] for m, b in STUB["tg"] if m == "answerPreCheckoutQuery"}
    assert answers == {"pc1": True, "pc2": False, "pc3": False}
    # ...but a payment Telegram already took is still delivered
    paid = msg(101, "", 4)
    paid["message"]["successful_payment"] = {"currency": "XTR", "total_amount": 300, "invoice_payload": payload,
                                             "telegram_payment_charge_id": "ch-1"}
    tg_update(client, paid)
    tg_update(client, {**paid, "update_id": 5})                       # Telegram retries → delivered once
    me = client.get("/api/me", headers=H(tok)).json()
    assert me["pass_until"] and {"snake_pixel", "ship_aurora", "tetris_galaxy"} <= set(me["skins_owned"])
    assert sql("SELECT COUNT(*) FROM star_payments")[0][0] == 1
    r = client.post("/api/daily", headers=H(tok)).json()               # pass gives +25% Coins
    assert r["reward"] == 30 and Decimal(str(client.get("/api/me", headers=H(tok)).json()["coins"])) == Decimal("37.5")
    wtok = wallet_login(client, Account.create()).json()["token"]
    assert client.post("/api/stars/invoice", headers=H(wtok), json={"sku": "coins_5k"}).status_code == 400


def test_bot_commands(client):
    tg_update(client, msg(555, "/start"))
    sent = [b for m, b in STUB["tg"] if m == "sendMessage"]
    assert "Welcome to Zyforix" in sent[-1]["text"] and sent[-1]["reply_markup"]["inline_keyboard"][0][0]["web_app"]
    assert sql("SELECT username FROM users WHERE user_id = 555")[0][0] == "ana"
    tg_update(client, msg(555, "/start duel_abc123", 2))
    assert "challenged to a duel" in [b for m, b in STUB["tg"] if m == "sendMessage"][-1]["text"]
    tg_update(client, msg(555, "/daily", 3))
    assert "Daily bonus" in [b for m, b in STUB["tg"] if m == "sendMessage"][-1]["text"]
    tg_update(client, msg(555, "/mine", 4))
    tg_update(client, msg(555, "/tap", 5))
    assert "Coins" in [b for m, b in STUB["tg"] if m == "sendMessage"][-1]["text"]
    cbq = {"update_id": 6, "callback_query": {"id": "cq", "data": "game_numguess", "from": {"id": 555, "first_name": "Ana"},
                                             "message": {"message_id": 9, "chat": {"id": 555}}}}
    tg_update(client, cbq)
    target = sql("SELECT value FROM bot_state WHERE user_id = 555 AND key = 'ng'")[0][0][0]
    tg_update(client, msg(555, f"/guess {target}", 7))
    assert "Correct" in [b for m, b in STUB["tg"] if m == "sendMessage"][-1]["text"]
    assert any(m == "answerCallbackQuery" for m, _ in STUB["tg"])
    assert Decimal(str(sql("SELECT coins FROM users WHERE user_id = 555")[0][0])) > 30


def test_telegram_setup_registers_webhook_and_commands(client):
    r = client.post("/api/admin/telegram/setup", headers={"X-Admin-Token": "adm"}).json()
    assert r["webhook"].endswith("/telegram/webhook")
    methods = [m for m, _ in STUB["tg"]]
    assert "setWebhook" in methods and "setMyCommands" in methods
    menu = [b for m, b in STUB["tg"] if m == "setChatMenuButton"][-1]["menu_button"]
    assert menu["type"] == "web_app" and menu["web_app"]["url"].startswith("https://")
    assert len([b for m, b in STUB["tg"] if m == "setMyShortDescription"][-1]["short_description"]) <= 120
    assert len([b for m, b in STUB["tg"] if m == "setMyDescription"][-1]["description"]) <= 512
    hook = [b for m, b in STUB["tg"] if m == "setWebhook"][-1]
    assert hook["secret_token"] == "hook-secret" and "pre_checkout_query" in hook["allowed_updates"]

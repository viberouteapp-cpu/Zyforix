"""Server-side auto-miner: bought in time blocks, mines Coins while away, pays only up to the daily Coin cap."""
from conftest import sql
from test_api import H, tg_login


def me(client, tok):
    return client.get("/api/me", headers=H(tok)).json()


def test_autominer_mines_while_away_and_respects_caps(client):
    tok = tg_login(client, 9100, "idle")
    uid = 9100
    sql(f"UPDATE users SET coins = 5000 WHERE user_id = {uid}")
    a = me(client, tok)["autominer"]
    assert a["active"] is False and a["pending"] == 0 and a["per_hour"] == 324

    r = client.post("/api/shop/buy", headers=H(tok), json={"item": "autominer"}).json()
    assert r["autominer"]["active"] is True and r["coins"] == 4900
    xp_before = me(client, tok)["xp"]

    # 30 minutes later: half an hour of mining at 324 Coins/hour, no XP, no session or tapping needed
    sql(f"UPDATE user_shop SET autominer_from = autominer_from - INTERVAL '30 minutes' WHERE user_id = {uid}")
    assert 161 <= me(client, tok)["autominer"]["pending"] <= 163
    c = client.post("/api/autominer/collect", headers=H(tok)).json()
    assert 161 <= c["credited"] <= 163 and c["capped"] is False and c["autominer"]["pending"] < 1
    assert me(client, tok)["xp"] == xp_before
    assert client.post("/api/autominer/collect", headers=H(tok)).json()["credited"] < 1   # nothing twice

    # Buying more extends the same run; at most 48 hours can be queued, and a refused purchase costs nothing
    coins = me(client, tok)["coins"]
    assert client.post("/api/shop/buy", headers=H(tok), json={"item": "autominer24"}).status_code == 200
    r = client.post("/api/shop/buy", headers=H(tok), json={"item": "autominer24"})
    assert r.status_code == 409 and abs(me(client, tok)["coins"] - (coins - 1800)) < 1

    # Expired time only pays up to its end
    sql(f"UPDATE user_shop SET autominer_from = NOW() - INTERVAL '3 hours', autominer_until = NOW() - INTERVAL '1 hour' WHERE user_id = {uid}")
    a = me(client, tok)["autominer"]
    assert a["active"] is False and 647 <= a["pending"] <= 649

    # Daily cap: only the room left today is paid; the rest stays pending for tomorrow
    sql(f"UPDATE earn_daily SET coins = 20000 - 100 WHERE user_id = {uid} AND day = CURRENT_DATE")
    c = client.post("/api/autominer/collect", headers=H(tok)).json()
    assert c["credited"] == 100 and c["capped"] is True and 547 <= c["autominer"]["pending"] <= 549


def test_old_autominer_item_is_no_longer_a_consumable(client):
    tok = tg_login(client, 9101, "legacy")
    assert client.post("/api/shop/use", headers=H(tok), json={"item": "autominer"}).status_code == 400

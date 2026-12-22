"""Turn-based chess and draughts matches: stakes, turns, server-checked moves, endings, timeouts and refunds."""
from conftest import jobs, sql
from test_arena import H, coins_of, players  # noqa: F401


def test_chess_match_with_stake(client, players):
    ana, ben = players["ana"], players["ben"]
    sql("UPDATE users SET coins = 1000 WHERE username IN ('ana','ben')")
    m = client.post("/api/match", headers=H(ana), json={"game": "chess", "stake": 200, "color": "white", "message": "fool"}).json()["match"]
    assert m["status"] == "open" and m["you"] == "white" and coins_of(client, ana) == 800
    assert client.post(f"/api/match/{m['id']}/join", headers=H(ana), json={"accept_stake": True}).status_code == 409   # own challenge
    assert client.post(f"/api/match/{m['id']}/join", headers=H(ben), json={}).status_code == 402
    m = client.post(f"/api/match/{m['id']}/join", headers=H(ben), json={"accept_stake": True}).json()
    assert m["status"] == "active" and m["you"] == "black" and m["pot"] == 400 and coins_of(client, ben) == 800
    mv = lambda tok, move, ply: client.post(f"/api/match/{m['id']}/move", headers=H(tok), json={"move": move, "ply": ply})
    assert mv(ben, "e5", 0).status_code == 409                 # not your turn
    assert mv(ana, "e5", 0).status_code == 422                 # illegal for White
    assert mv(ana, "f3", 0).json()["turn"] == "black"
    assert mv(ben, "e5", 0).status_code == 409                 # stale ply
    mv(ben, "e5", 1); mv(ana, "g4", 2)
    r = mv(ben, "Qh4#", 3).json()
    assert r["status"] == "done" and r["result"] == "black" and r["reason"] == "checkmate" and r["you_won"] is True
    assert coins_of(client, ben) == 1200 and coins_of(client, ana) == 800    # pot only: under 10 moves earns no base Coins
    assert mv(ana, "a3", 4).status_code == 410


def test_random_draughts_resign_draw_timeout_cancel(client, players):
    cy, dee, ana = players["cy"], players["dee"], players["ana"]
    a = client.post("/api/match", headers=H(cy), json={"game": "draughts", "kind": "random"}).json()
    assert a["matched"] is False
    b = client.post("/api/match", headers=H(dee), json={"game": "draughts", "kind": "random"}).json()
    assert b["matched"] is True and b["match"]["id"] == a["match"]["id"] and b["match"]["status"] == "active"
    mid = a["match"]["id"]; white = cy if a["match"]["you"] == "white" else dee; black = dee if white == cy else cy
    assert client.post(f"/api/match/{mid}/move", headers=H(white), json={"move": [32, 28], "ply": 0}).json()["turn"] == "black"
    assert client.post(f"/api/match/{mid}/move", headers=H(black), json={"move": [32, 28], "ply": 1}).status_code == 422
    assert client.post(f"/api/match/{mid}/move", headers=H(black), json={"move": "19-23", "ply": 1}).status_code == 200
    # compulsory capture: White must take 28x19
    assert client.post(f"/api/match/{mid}/move", headers=H(white), json={"move": [31, 27], "ply": 2}).status_code == 422
    r = client.post(f"/api/match/{mid}/move", headers=H(white), json={"move": [28, 19], "ply": 2}).json()
    assert r["moves"][-1] == [28, 19]
    # draw offer and accept
    assert client.post(f"/api/match/{mid}/draw", headers=H(black)).json()["draw_offer"] == "you"
    r = client.post(f"/api/match/{mid}/draw", headers=H(white)).json()
    assert r["status"] == "done" and r["result"] == "draw" and r["reason"] == "agreement"
    # resign
    m = client.post("/api/match", headers=H(cy), json={"game": "chess", "color": "black"}).json()["match"]
    client.post(f"/api/match/{m['id']}/join", headers=H(ana), json={})
    r = client.post(f"/api/match/{m['id']}/resign", headers=H(ana)).json()
    assert r["result"] == "black" and r["reason"] == "resignation"
    # timeout: White (to move) runs out of time and loses
    m = client.post("/api/match", headers=H(cy), json={"game": "chess", "color": "white"}).json()["match"]
    client.post(f"/api/match/{m['id']}/join", headers=H(ana), json={})
    sql("UPDATE board_matches SET turn_deadline = NOW() - INTERVAL '1 minute' WHERE id = %s", (m["id"],))
    jobs(client, "housekeeping")
    r = client.get(f"/api/match/{m['id']}", headers=H(cy)).json()
    assert r["status"] == "done" and r["result"] == "black" and r["reason"] == "time"
    # cancel an open challenge: stake back
    sql("UPDATE users SET coins = 500 WHERE username = 'cy'")
    m = client.post("/api/match", headers=H(cy), json={"game": "draughts", "stake": 300}).json()["match"]
    assert coins_of(client, cy) == 200
    assert client.post(f"/api/match/{m['id']}/cancel", headers=H(ana)).status_code == 409
    assert client.post(f"/api/match/{m['id']}/cancel", headers=H(cy)).json()["status"] == "cancelled" and coins_of(client, cy) == 500
    # untaken challenge expires with a refund
    m = client.post("/api/match", headers=H(cy), json={"game": "chess", "stake": 100}).json()["match"]
    sql("UPDATE board_matches SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = %s", (m["id"],))
    jobs(client, "housekeeping")
    assert coins_of(client, cy) == 500 and client.get(f"/api/match/{m['id']}").json()["status"] == "expired"
    assert len(client.get("/api/matches", headers=H(cy)).json()) >= 4

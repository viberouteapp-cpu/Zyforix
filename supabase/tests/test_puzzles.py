"""Daily chess and draughts puzzles: server-checked answers, 3 tries, Coins by try, answer shown when it's over."""
import json

from py_mini_racer import MiniRacer

from conftest import ROOT, sql
from test_arena import H, coins_of, players  # noqa: F401  (fixture)

SETS = json.loads((ROOT / "supabase" / "functions" / "api" / "puzzles.json").read_text())


def chess_solution(fen, key):
    """Play the key move, a legal reply, then find the mate (with chess.js, as the browser does)."""
    with MiniRacer() as ctx:
        ctx.eval("var window = this;")
        ctx.eval((ROOT / "js" / "vendor" / "chess.js").read_text())
        return json.loads(ctx.eval(f"""(() => {{ const c = new window.ZyChess({json.dumps(fen)}); const a = c.move({json.dumps(key)}).san;
            const r = c.moves()[0]; c.move(r); const m = c.moves().find(x => x.endsWith('#')); return JSON.stringify([a, r, m]); }})()"""))


def test_puzzles(client, players):
    ana = players["ana"]
    v = client.get("/api/puzzles").json()                       # guests can see today's puzzles
    assert v["chess"]["goal"] == "Mate in 2" and "solution" not in v["chess"] and v["draughts"]["goal"].startswith("Win ")
    ch = next(p for p in SETS["chess"] if p["fen"] == v["chess"]["fen"])
    dr = next(p for p in SETS["draughts"] if p["fen"] == v["draughts"]["fen"])
    assert client.post("/api/puzzles/solve", json={"game": "chess", "moves": []}).status_code == 401
    # chess: a wrong first try, then the right answer pays the 2nd-try reward
    good = chess_solution(ch["fen"], ch["key"])
    r = client.post("/api/puzzles/solve", headers=H(ana), json={"game": "chess", "moves": ["a3", "a6", "a4"]}).json()
    assert r["correct"] is False and r["tries_left"] == 2 and "solution" not in r
    before = coins_of(client, ana)
    r = client.post("/api/puzzles/solve", headers=H(ana), json={"game": "chess", "moves": good}).json()
    assert r["correct"] is True and r["coins"] == 200 and r["solution"] == ch["key"], r
    assert coins_of(client, ana) - before == 200
    assert client.post("/api/puzzles/solve", headers=H(ana), json={"game": "chess", "moves": good}).status_code == 409
    # draughts: the stored line solves it first time for 300
    ben = players["ben"]
    ours = [p for i, p in enumerate(dr["line"]) if i % 2 == 0]
    r = client.post("/api/puzzles/solve", headers=H(ben), json={"game": "draughts", "moves": ours}).json()
    assert r["correct"] is True and r["coins"] == 300, r
    # three wrong tries use it up and reveal the answer
    cy = players["cy"]
    for left in (2, 1, 0):
        r = client.post("/api/puzzles/solve", headers=H(cy), json={"game": "draughts", "moves": [[1, 2]]}).json()
        assert r["correct"] is False and r["tries_left"] == left
    assert r["solution"] == dr["line"]
    assert client.post("/api/puzzles/solve", headers=H(cy), json={"game": "draughts", "moves": ours}).status_code == 409
    v = client.get("/api/puzzles", headers=H(ana)).json()
    assert v["chess"]["solved"] is True and v["draughts"]["solved"] is False

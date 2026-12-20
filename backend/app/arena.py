"""Arena: server-verified competitive play.

Flow for every run:
  1. POST /api/run/start   → server picks the seed (same for everyone on the daily challenge)
  2. the browser plays the deterministic engine and records one input per tick
  3. POST /api/run/finish  → server replays the inputs in V8 with the same engine file
                              and only accepts the score the replay produces.

Only verified runs can win $FORGE, and $FORGE emission is bounded:
  * daily challenge: top 10 per game per day share DAILY_PRIZES × DAILY_PRIZE_SCALE
  * weekly leagues:  fixed prize table per tier, scaled down so the week's total
                     never exceeds WEEKLY_FORGE_POOL.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import secrets
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal as D
from pathlib import Path

from py_mini_racer import MiniRacer

from . import config
from .economy import (GameError, TIER_NAMES, add_xp, credit, credit_coins, grant_capped_coins,
                      mark_active, referral_forge_cut, week_start)

log = logging.getLogger("zyforix.arena")

ENGINE_PATH = Path(__file__).parent / "zy-engines.js"
_ENGINE_SRC = ENGINE_PATH.read_text()

GAMES = {
    #           ms/tick  max ticks  "par" score → 1000 league pts   coins per point   coin cap/run
    "snake":   {"tick_ms": 50, "max_ticks": 6000,  "par": 600,  "coin_rate": D("1"),    "coin_cap": D(800)},
    "tetris":  {"tick_ms": 50, "max_ticks": 24000, "par": 3000, "coin_rate": D("0.2"),  "coin_cap": D(800)},
    "shooter": {"tick_ms": 20, "max_ticks": 30000, "par": 1500, "coin_rate": D("0.4"),  "coin_cap": D(800)},
}
MODES = {"daily", "duel", "practice"}
DAILY_PRIZES = [10, 6, 4, 3, 2, 1, 1, 1, 1, 1]            # $FORGE, × DAILY_PRIZE_SCALE
LEAGUE_PRIZES = {0: [3, 2, 1], 1: [6, 4, 2], 2: [12, 8, 4], 3: [25, 15, 8], 4: [50, 30, 15]}
GROUP_SIZE, PROMOTE, DEMOTE = 30, 5, 5
DUEL_COINS = {"win": D(200), "lose": D(50), "tie": D(100)}


def _today() -> date:
    return datetime.now(timezone.utc).date()


def _now() -> datetime:
    return datetime.now(timezone.utc)


# ── seeds & verification ────────────────────────────────────────────
def daily_seed(day: date, game: str) -> int:
    """Secret-keyed so nobody can compute tomorrow's level in advance."""
    mac = hmac.new(config.DAILY_SECRET.encode(), f"{day.isoformat()}:{game}".encode(), hashlib.sha256).digest()
    return int.from_bytes(mac[:4], "big")


def replay(game: str, seed: int, inputs) -> dict | None:
    """Run the shared JS engine in a fresh, time-limited V8 context."""
    with MiniRacer() as ctx:
        ctx.eval(_ENGINE_SRC)
        out = ctx.eval(f"JSON.stringify(ZyEngines.replay({json.dumps(game)}, {int(seed)}, {json.dumps(inputs)}))",
                       timeout=4000)
    return json.loads(out) if out and out != "null" else None


# ── runs ────────────────────────────────────────────────────────────
def start_run(cur, user_id: int, game: str, mode: str, duel_id: str | None = None) -> dict:
    if game not in GAMES:
        raise GameError("Unknown Arena game")
    if mode not in MODES:
        raise GameError("Unknown mode")
    day = _today()
    attempts_left = None
    if mode == "daily":
        cur.execute("SELECT COUNT(*) AS n FROM runs WHERE user_id = %s AND day = %s AND game = %s AND mode = 'daily'",
                    (user_id, day, game))
        used = cur.fetchone()["n"]
        if used >= config.DAILY_ATTEMPTS:
            raise GameError(f"You've used all {config.DAILY_ATTEMPTS} attempts for today's {game.title()} challenge. "
                            "New level at 00:00 UTC — practice mode is unlimited.", 429)
        seed = daily_seed(day, game)
        attempts_left = config.DAILY_ATTEMPTS - used - 1
    elif mode == "duel":
        seed = _join_duel(cur, user_id, duel_id, game)
    else:
        cur.execute("SELECT COUNT(*) AS n FROM runs WHERE user_id = %s AND day = %s AND mode = 'practice'", (user_id, day))
        if cur.fetchone()["n"] >= 200:
            raise GameError("Practice limit reached for today", 429)
        seed = secrets.randbits(32)
    run_id = secrets.token_urlsafe(12)
    cur.execute("INSERT INTO runs (id, user_id, game, mode, seed, day, duel_id) VALUES (%s,%s,%s,%s,%s,%s,%s)",
                (run_id, user_id, game, mode, seed, day, duel_id))
    mark_active(cur, user_id)
    g = GAMES[game]
    return {"run_id": run_id, "game": game, "mode": mode, "seed": seed, "tick_ms": g["tick_ms"],
            "max_ticks": g["max_ticks"], "attempts_left": attempts_left, "duel_id": duel_id}


def finish_run(tx_factory, user_id: int, run_id: str, inputs, claimed_score: int) -> dict:
    with tx_factory() as cur:
        cur.execute("SELECT * FROM runs WHERE id = %s AND user_id = %s", (run_id, user_id))
        run = cur.fetchone()
    if not run:
        raise GameError("Run not found", 404)
    if run["status"] != "started":
        raise GameError("This run was already submitted", 409)
    g = GAMES[run["game"]]

    reason = None
    result = None
    try:
        result = replay(run["game"], run["seed"], inputs)
    except Exception as e:  # noqa: BLE001  (timeout or engine error)
        log.warning("replay failed for %s: %s", run_id, e)
    elapsed_ms = (_now() - run["started_at"]).total_seconds() * 1000
    if result is None:
        reason = "unreadable_inputs"
    elif int(claimed_score) != result["score"]:
        reason = "score_mismatch"
    elif elapsed_ms < result["ticks"] * g["tick_ms"] * 0.8 - 3000:
        reason = "too_fast"            # played faster than real time → not a human playing live
    elif elapsed_ms > g["max_ticks"] * g["tick_ms"] * 1.5 + 15 * 60 * 1000:
        reason = "expired"

    with tx_factory() as cur:
        cur.execute("SELECT status FROM runs WHERE id = %s FOR UPDATE", (run_id,))
        if cur.fetchone()["status"] != "started":
            raise GameError("This run was already submitted", 409)
        if reason:
            cur.execute("""UPDATE runs SET status = 'rejected', reason = %s, inputs = %s, finished_at = NOW(),
                           score = %s, ticks = %s WHERE id = %s""",
                        (reason, _inputs_json(inputs), (result or {}).get("score"), (result or {}).get("ticks"), run_id))
            log.warning("run %s rejected: %s (claimed %s, replay %s)", run_id, reason, claimed_score, result)
            return {"status": "rejected", "reason": reason,
                    "message": "This run couldn't be verified, so it doesn't count. If you think it's a mistake, contact support."}
        score, ticks = result["score"], result["ticks"]
        out: dict = {"status": "verified", "score": score, "game": run["game"], "mode": run["mode"]}

        # coins
        coins = min(g["coin_cap"], (D(score) * g["coin_rate"]).quantize(D(1)))
        if run["mode"] == "practice":
            coins, _ = grant_capped_coins(cur, user_id, coins, f"arena_practice:{run['game']}")
        elif run["mode"] == "daily":
            credit_coins(cur, user_id, coins, f"arena_daily:{run['game']}")
        else:
            coins = D(0)   # duels pay on resolution
        level, xp = add_xp(cur, user_id, 10 + min(90, score * 100 // g["par"]))
        cur.execute("""UPDATE runs SET status = 'verified', score = %s, ticks = %s, inputs = %s, coins = %s,
                       finished_at = NOW() WHERE id = %s""", (score, ticks, json.dumps(inputs), coins, run_id))
        out.update(coins=coins, level=level, xp=xp)

        if run["mode"] == "daily":
            out["daily"] = _record_daily(cur, user_id, run, score)
            out["league"] = _add_league_points(cur, user_id, run["day"], run["game"], score)
        elif run["mode"] == "duel":
            out["duel"] = _record_duel(cur, user_id, run["duel_id"], score)
        cur.execute("SELECT coins, balance FROM users WHERE user_id = %s", (user_id,))
        u = cur.fetchone()
        out.update(total_coins=u["coins"], balance=u["balance"])
        return out


def _inputs_json(inputs):
    try:
        s = json.dumps(inputs)
    except Exception:  # noqa: BLE001
        return None
    return s if len(s) < 200_000 else None


# ── daily challenge ─────────────────────────────────────────────────
def _record_daily(cur, user_id: int, run: dict, score: int) -> dict:
    cur.execute(
        """INSERT INTO daily_best (day, game, user_id, score, run_id) VALUES (%s,%s,%s,%s,%s)
           ON CONFLICT (day, game, user_id) DO UPDATE
             SET score = EXCLUDED.score, run_id = EXCLUDED.run_id, at = NOW()
             WHERE daily_best.score < EXCLUDED.score
           RETURNING score""",
        (run["day"], run["game"], user_id, score, run["id"]),
    )
    new_best = cur.fetchone() is not None
    best = _my_daily(cur, user_id, run["day"], run["game"])
    return {"new_best": new_best, **best}


def _my_daily(cur, user_id: int, day: date, game: str) -> dict:
    cur.execute("SELECT score, at FROM daily_best WHERE day = %s AND game = %s AND user_id = %s", (day, game, user_id))
    me = cur.fetchone()
    cur.execute("SELECT COUNT(*) AS n FROM daily_best WHERE day = %s AND game = %s", (day, game))
    players = cur.fetchone()["n"]
    if not me:
        return {"best": None, "rank": None, "players": players}
    cur.execute("""SELECT COUNT(*) AS n FROM daily_best WHERE day = %s AND game = %s
                   AND (score > %s OR (score = %s AND at < %s))""", (day, game, me["score"], me["score"], me["at"]))
    return {"best": me["score"], "rank": cur.fetchone()["n"] + 1, "players": players}


def daily_view(cur, user_id: int | None) -> dict:
    day = _today()
    tomorrow = datetime.combine(day + timedelta(days=1), datetime.min.time(), tzinfo=timezone.utc)
    games = {}
    for game in GAMES:
        cur.execute("""SELECT d.user_id, u.username, d.score, d.run_id FROM daily_best d JOIN users u USING (user_id)
                       WHERE d.day = %s AND d.game = %s ORDER BY d.score DESC, d.at LIMIT 10""", (day, game))
        top = [{"username": r["username"], "score": r["score"], "run_id": r["run_id"], "me": r["user_id"] == user_id}
               for r in cur.fetchall()]
        entry = {"top": top}
        if user_id is not None:
            cur.execute("SELECT COUNT(*) AS n FROM runs WHERE user_id = %s AND day = %s AND game = %s AND mode = 'daily'",
                        (user_id, day, game))
            entry["attempts_left"] = max(0, config.DAILY_ATTEMPTS - cur.fetchone()["n"])
            entry.update(_my_daily(cur, user_id, day, game))
        else:
            cur.execute("SELECT COUNT(*) AS n FROM daily_best WHERE day = %s AND game = %s", (day, game))
            entry["players"] = cur.fetchone()["n"]
        games[game] = entry
    return {"day": day.isoformat(), "ends_in": int((tomorrow - _now()).total_seconds()),
            "attempts": config.DAILY_ATTEMPTS,
            "prizes": [float(p * config.DAILY_PRIZE_SCALE) for p in DAILY_PRIZES],
            "min_players": config.MIN_DAILY_PLAYERS, "games": games}


def pay_daily_prizes(cur) -> int:
    """Pay finished days. Idempotent via daily_paid."""
    paid = 0
    cur.execute("""SELECT DISTINCT day, game FROM daily_best WHERE day < CURRENT_DATE
                   AND (day, game) NOT IN (SELECT day, game FROM daily_paid) ORDER BY day""")
    for dg in cur.fetchall():
        cur.execute("INSERT INTO daily_paid (day, game) VALUES (%s, %s) ON CONFLICT DO NOTHING RETURNING day",
                    (dg["day"], dg["game"]))
        if not cur.fetchone():
            continue
        cur.execute("SELECT user_id FROM daily_best WHERE day = %s AND game = %s AND score > 0 ORDER BY score DESC, at LIMIT 10",
                    (dg["day"], dg["game"]))
        winners = cur.fetchall()
        cur.execute("SELECT COUNT(*) AS n FROM daily_best WHERE day = %s AND game = %s", (dg["day"], dg["game"]))
        if cur.fetchone()["n"] < config.MIN_DAILY_PLAYERS:
            continue
        for rank, w in enumerate(winners):
            amount = D(DAILY_PRIZES[rank]) * config.DAILY_PRIZE_SCALE
            credit(cur, w["user_id"], amount, f"daily_prize:{dg['day']}:{dg['game']}:{rank + 1}")
            referral_forge_cut(cur, w["user_id"], amount)
            paid += 1
    return paid


# ── leagues ─────────────────────────────────────────────────────────
def _ensure_member(cur, user_id: int, week: date) -> dict:
    cur.execute("SELECT * FROM league_members WHERE week_start = %s AND user_id = %s", (week, user_id))
    m = cur.fetchone()
    if m:
        return m
    cur.execute("SELECT league_tier FROM users WHERE user_id = %s", (user_id,))
    tier = cur.fetchone()["league_tier"]
    cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (f"league:{week}:{tier}",))
    cur.execute("""SELECT g.id FROM league_groups g
                   WHERE g.week_start = %s AND g.tier = %s
                     AND (SELECT COUNT(*) FROM league_members m WHERE m.group_id = g.id) < %s
                   ORDER BY g.id LIMIT 1""", (week, tier, GROUP_SIZE))
    g = cur.fetchone()
    if not g:
        cur.execute("INSERT INTO league_groups (week_start, tier) VALUES (%s, %s) RETURNING id", (week, tier))
        g = cur.fetchone()
    cur.execute("""INSERT INTO league_members (week_start, user_id, group_id, tier) VALUES (%s,%s,%s,%s)
                   ON CONFLICT DO NOTHING""", (week, user_id, g["id"], tier))
    cur.execute("SELECT * FROM league_members WHERE week_start = %s AND user_id = %s", (week, user_id))
    return cur.fetchone()


def _points(game: str, score: int) -> int:
    return min(1000, score * 1000 // GAMES[game]["par"])


def _add_league_points(cur, user_id: int, day: date, game: str, score: int) -> dict:
    week = week_start(day)
    _ensure_member(cur, user_id, week)
    pts = _points(game, score)
    cur.execute("SELECT points FROM league_day_points WHERE user_id = %s AND day = %s AND game = %s FOR UPDATE",
                (user_id, day, game))
    old = cur.fetchone()
    delta = pts - (old["points"] if old else 0)
    if delta > 0:
        cur.execute("""INSERT INTO league_day_points (user_id, day, game, points) VALUES (%s,%s,%s,%s)
                       ON CONFLICT (user_id, day, game) DO UPDATE SET points = EXCLUDED.points""",
                    (user_id, day, game, pts))
        cur.execute("UPDATE league_members SET points = points + %s WHERE week_start = %s AND user_id = %s",
                    (delta, week, user_id))
    cur.execute("SELECT points, tier FROM league_members WHERE week_start = %s AND user_id = %s", (week, user_id))
    m = cur.fetchone()
    return {"gained": max(0, delta), "points": m["points"], "tier": TIER_NAMES[m["tier"]]}


def league_view(cur, user_id: int) -> dict:
    week = week_start()
    ends = datetime.combine(week + timedelta(days=7), datetime.min.time(), tzinfo=timezone.utc)
    cur.execute("SELECT league_tier FROM users WHERE user_id = %s", (user_id,))
    tier = cur.fetchone()["league_tier"]
    base = {"week_start": week.isoformat(), "ends_in": int((ends - _now()).total_seconds()),
            "tier": tier, "tier_name": TIER_NAMES[tier], "tiers": TIER_NAMES,
            "prizes": LEAGUE_PRIZES[tier], "promote": PROMOTE if tier < 4 else 0, "demote": DEMOTE if tier > 0 else 0,
            "pool_cap": float(config.WEEKLY_FORGE_POOL)}
    cur.execute("SELECT group_id FROM league_members WHERE week_start = %s AND user_id = %s", (week, user_id))
    m = cur.fetchone()
    if not m:
        return {**base, "joined": False, "standings": []}
    cur.execute("""SELECT m.user_id, u.username, m.points FROM league_members m JOIN users u USING (user_id)
                   WHERE m.group_id = %s ORDER BY m.points DESC, m.joined_at""", (m["group_id"],))
    rows = cur.fetchall()
    return {**base, "joined": True, "group_size": len(rows),
            "standings": [{"rank": i + 1, "username": r["username"], "points": r["points"], "me": r["user_id"] == user_id}
                          for i, r in enumerate(rows)]}


def close_league_weeks(cur) -> dict:
    """Pay prizes and move players between tiers for every finished week. Idempotent."""
    cur.execute("""SELECT DISTINCT week_start FROM league_groups WHERE week_start < %s
                   AND week_start NOT IN (SELECT week_start FROM league_paid) ORDER BY week_start""", (week_start(),))
    summary = {}
    for wk in [r["week_start"] for r in cur.fetchall()]:
        cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (f"close:{wk}",))
        cur.execute("SELECT 1 FROM league_paid WHERE week_start = %s", (wk,))
        if cur.fetchone():
            continue
        cur.execute("SELECT id, tier FROM league_groups WHERE week_start = %s", (wk,))
        plan, total = [], D(0)
        for g in cur.fetchall():
            cur.execute("""SELECT user_id, points FROM league_members WHERE group_id = %s
                           ORDER BY points DESC, joined_at""", (g["id"],))
            members = cur.fetchall()
            for rank, m in enumerate(members):
                prize = D(LEAGUE_PRIZES[g["tier"]][rank]) if rank < 3 and m["points"] > 0 else D(0)
                total += prize
                n = len(members)
                move = 0
                if g["tier"] < 4 and rank < PROMOTE and m["points"] > 0:
                    move = 1
                elif g["tier"] > 0 and n >= 10 and rank >= n - DEMOTE:
                    move = -1
                plan.append((m["user_id"], prize, move, g["tier"], rank + 1))
        scale = min(D(1), config.WEEKLY_FORGE_POOL / total) if total > 0 else D(1)
        for uid, prize, move, tier, rank in plan:
            if prize > 0:
                amount = (prize * scale).quantize(D("0.000001"))
                credit(cur, uid, amount, f"league_prize:{wk}:{TIER_NAMES[tier]}:{rank}")
                referral_forge_cut(cur, uid, amount)
            if move:
                cur.execute("UPDATE users SET league_tier = GREATEST(0, LEAST(4, league_tier + %s)) WHERE user_id = %s",
                            (move, uid))
        cur.execute("INSERT INTO league_paid (week_start, scale) VALUES (%s, %s)", (wk, scale))
        summary[wk.isoformat()] = {"players": len(plan), "forge": float(total * scale), "scale": float(scale)}
    return summary


# ── duels ───────────────────────────────────────────────────────────
def create_duel(cur, user_id: int, game: str) -> dict:
    if game not in GAMES:
        raise GameError("Unknown Arena game")
    cur.execute("SELECT COUNT(*) AS n FROM duels WHERE creator_id = %s AND status = 'open'", (user_id,))
    if cur.fetchone()["n"] >= 20:
        raise GameError("You have 20 open duels — wait for some to finish", 429)
    duel_id = secrets.token_urlsafe(6).replace("-", "x").replace("_", "y")
    cur.execute("""INSERT INTO duels (id, game, seed, creator_id, expires_at)
                   VALUES (%s, %s, %s, %s, NOW() + INTERVAL '48 hours')""", (duel_id, game, secrets.randbits(32), user_id))
    return duel_view(cur, duel_id, user_id)


def _join_duel(cur, user_id: int, duel_id: str | None, game: str) -> int:
    if not duel_id:
        raise GameError("Missing duel")
    cur.execute("SELECT * FROM duels WHERE id = %s FOR UPDATE", (duel_id,))
    d = cur.fetchone()
    if not d:
        raise GameError("Duel not found", 404)
    if d["game"] != game:
        raise GameError("Wrong game for this duel")
    if d["status"] != "open" or d["expires_at"] < _now():
        raise GameError("This duel is over", 410)
    if user_id != d["creator_id"]:
        if d["opponent_id"] is None:
            cur.execute("UPDATE duels SET opponent_id = %s WHERE id = %s", (user_id, duel_id))
        elif d["opponent_id"] != user_id:
            raise GameError("Someone already took this duel — challenge them back!", 409)
    cur.execute("SELECT 1 FROM runs WHERE duel_id = %s AND user_id = %s", (duel_id, user_id))
    if cur.fetchone():
        raise GameError("You already played this duel — one attempt each", 409)
    return d["seed"]


def _record_duel(cur, user_id: int, duel_id: str, score: int) -> dict:
    cur.execute("SELECT * FROM duels WHERE id = %s FOR UPDATE", (duel_id,))
    d = cur.fetchone()
    col = "creator_score" if user_id == d["creator_id"] else "opponent_score"
    cur.execute(f"UPDATE duels SET {col} = %s WHERE id = %s RETURNING *", (score, duel_id))
    d = cur.fetchone()
    if d["creator_score"] is not None and d["opponent_score"] is not None and d["status"] == "open":
        c, o = d["creator_score"], d["opponent_score"]
        winner = d["creator_id"] if c > o else d["opponent_id"] if o > c else None
        cur.execute("UPDATE duels SET status = 'done', winner_id = %s WHERE id = %s", (winner, duel_id))
        for uid in (d["creator_id"], d["opponent_id"]):
            reward = DUEL_COINS["tie"] if winner is None else DUEL_COINS["win"] if uid == winner else DUEL_COINS["lose"]
            credit_coins(cur, uid, reward, f"duel:{duel_id}")
    return duel_view(cur, duel_id, user_id)


def duel_view(cur, duel_id: str, user_id: int | None) -> dict:
    cur.execute("""SELECT d.*, c.username AS creator_name, o.username AS opponent_name FROM duels d
                   JOIN users c ON c.user_id = d.creator_id LEFT JOIN users o ON o.user_id = d.opponent_id
                   WHERE d.id = %s""", (duel_id,))
    d = cur.fetchone()
    if not d:
        raise GameError("Duel not found", 404)
    done = d["status"] == "done"
    mine = user_id in (d["creator_id"], d["opponent_id"])
    you = "creator" if user_id == d["creator_id"] else "opponent" if user_id == d["opponent_id"] else None
    def show(score, owner_is_me):   # hide the other score until both have played
        return score if (done or owner_is_me) else (None if score is None else "played")
    return {
        "id": d["id"], "game": d["game"], "status": "expired" if (d["status"] == "open" and d["expires_at"] < _now()) else d["status"],
        "creator": d["creator_name"], "opponent": d["opponent_name"], "you": you,
        "creator_score": show(d["creator_score"], you == "creator"),
        "opponent_score": show(d["opponent_score"], you == "opponent"),
        "winner": (d["creator_name"] if d["winner_id"] == d["creator_id"] else d["opponent_name"]) if d["winner_id"] else None,
        "you_won": mine and d["winner_id"] == user_id if done else None,
        "expires_at": d["expires_at"].isoformat(),
        "link_web": f"{config.WEBAPP_URL}/?duel={d['id']}",
        "link_telegram": f"https://t.me/{config.BOT_USERNAME}?start=duel_{d['id']}" if config.BOT_USERNAME else None,
    }


def my_duels(cur, user_id: int) -> list[dict]:
    cur.execute("""SELECT id FROM duels WHERE creator_id = %s OR opponent_id = %s
                   ORDER BY created_at DESC LIMIT 20""", (user_id, user_id))
    return [duel_view(cur, r["id"], user_id) for r in cur.fetchall()]


# ── public replays ──────────────────────────────────────────────────
def get_replay(cur, run_id: str) -> dict:
    cur.execute("""SELECT r.id, r.game, r.seed, r.inputs, r.score, r.day, r.mode, u.username FROM runs r
                   JOIN users u USING (user_id) WHERE r.id = %s AND r.status = 'verified' AND r.mode IN ('daily','duel')""",
                (run_id,))
    r = cur.fetchone()
    if not r:
        raise GameError("Replay not found", 404)
    r["day"] = r["day"].isoformat()
    return r


# ── admin ───────────────────────────────────────────────────────────
def reject_run(cur, run_id: str, why: str) -> dict:
    """Disqualify a verified run (e.g. obvious tool-assisted play) and recompute standings."""
    cur.execute("UPDATE runs SET status = 'rejected', reason = %s WHERE id = %s AND status = 'verified' RETURNING *",
                (f"admin:{why}"[:200], run_id))
    run = cur.fetchone()
    if not run:
        raise GameError("Verified run not found", 404)
    if run["mode"] == "daily":
        cur.execute("DELETE FROM daily_best WHERE day = %s AND game = %s AND user_id = %s",
                    (run["day"], run["game"], run["user_id"]))
        cur.execute("""SELECT id, score FROM runs WHERE user_id = %s AND day = %s AND game = %s AND mode = 'daily'
                       AND status = 'verified' ORDER BY score DESC, finished_at LIMIT 1""",
                    (run["user_id"], run["day"], run["game"]))
        nxt = cur.fetchone()
        if nxt:
            cur.execute("INSERT INTO daily_best (day, game, user_id, score, run_id) VALUES (%s,%s,%s,%s,%s)",
                        (run["day"], run["game"], run["user_id"], nxt["score"], nxt["id"]))
        new_pts = _points(run["game"], nxt["score"]) if nxt else 0
        cur.execute("SELECT points FROM league_day_points WHERE user_id = %s AND day = %s AND game = %s",
                    (run["user_id"], run["day"], run["game"]))
        old = cur.fetchone()
        if old:
            cur.execute("UPDATE league_day_points SET points = %s WHERE user_id = %s AND day = %s AND game = %s",
                        (new_pts, run["user_id"], run["day"], run["game"]))
            cur.execute("UPDATE league_members SET points = points - %s WHERE week_start = %s AND user_id = %s",
                        (old["points"] - new_pts, week_start(run["day"]), run["user_id"]))
    return {"ok": True, "run": run_id}

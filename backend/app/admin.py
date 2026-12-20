"""Admin: health-of-the-game metrics and run moderation. Enabled when ADMIN_TOKEN is set."""
from __future__ import annotations

import hmac

from fastapi import Header, HTTPException

from . import config


def require_admin(x_admin_token: str = Header(default="")) -> None:
    if not config.ADMIN_TOKEN or not hmac.compare_digest(x_admin_token, config.ADMIN_TOKEN):
        raise HTTPException(403, "forbidden")


def metrics(cur) -> dict:
    """Retention first: if players don't come back, nothing else matters."""
    cur.execute("""SELECT day, COUNT(*) AS dau FROM user_activity
                   WHERE day > CURRENT_DATE - 30 GROUP BY day ORDER BY day""")
    dau = [{"day": r["day"].isoformat(), "dau": r["dau"]} for r in cur.fetchall()]
    # cohort = first active day; D1/D7 = share of the cohort active 1 / 7 days later
    cur.execute("""
        WITH first AS (SELECT user_id, MIN(day) AS d0 FROM user_activity GROUP BY user_id)
        SELECT f.d0 AS cohort, COUNT(*) AS size,
               COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM user_activity a WHERE a.user_id = f.user_id AND a.day = f.d0 + 1)) AS d1,
               COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM user_activity a WHERE a.user_id = f.user_id AND a.day = f.d0 + 7)) AS d7,
               COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM user_activity a WHERE a.user_id = f.user_id AND a.day = f.d0 + 30)) AS d30
        FROM first f WHERE f.d0 > CURRENT_DATE - 45 GROUP BY f.d0 ORDER BY f.d0""")
    cohorts = [{"cohort": r["cohort"].isoformat(), "size": r["size"],
                "d1": round(r["d1"] / r["size"], 3), "d7": round(r["d7"] / r["size"], 3),
                "d30": round(r["d30"] / r["size"], 3)} for r in cur.fetchall()]
    cur.execute("""SELECT day, mode, status, COUNT(*) AS n FROM runs WHERE day > CURRENT_DATE - 14
                   GROUP BY day, mode, status ORDER BY day""")
    runs = [{**r, "day": r["day"].isoformat()} for r in cur.fetchall()]
    cur.execute("""SELECT reason, COUNT(*) AS n FROM runs WHERE status = 'rejected' AND day > CURRENT_DATE - 14
                   GROUP BY reason ORDER BY n DESC""")
    rejected = cur.fetchall()
    cur.execute("""SELECT date_trunc('week', created_at)::date AS week, SUM(stars) AS stars, COUNT(*) AS n
                   FROM star_payments WHERE NOT refunded GROUP BY 1 ORDER BY 1 DESC LIMIT 8""")
    stars = [{**r, "week": r["week"].isoformat()} for r in cur.fetchall()]
    cur.execute("""SELECT date_trunc('week', created_at)::date AS week,
                          SUM(delta) FILTER (WHERE reason LIKE 'daily_prize:%%') AS daily,
                          SUM(delta) FILTER (WHERE reason LIKE 'league_prize:%%') AS league,
                          SUM(delta) FILTER (WHERE reason LIKE 'stripe:%%') AS stripe,
                          SUM(delta) FILTER (WHERE reason LIKE 'referral_prize:%%') AS referral
                   FROM ledger WHERE currency = 'forge' AND delta > 0 GROUP BY 1 ORDER BY 1 DESC LIMIT 8""")
    forge = [{**r, "week": r["week"].isoformat()} for r in cur.fetchall()]
    return {"dau": dau, "retention": cohorts, "runs": runs, "rejected_reasons": rejected,
            "stars_revenue": stars, "forge_issued": forge, "weekly_forge_pool": config.WEEKLY_FORGE_POOL}


def suspicious_runs(cur, limit: int = 50) -> list[dict]:
    """Top daily runs to eyeball. Watch the replay; reject tool-assisted ones."""
    cur.execute("""SELECT d.day, d.game, d.score, d.run_id, u.username, r.ticks,
                          r.finished_at - r.started_at AS duration
                   FROM daily_best d JOIN users u USING (user_id) JOIN runs r ON r.id = d.run_id
                   WHERE d.day >= CURRENT_DATE - 2 ORDER BY d.day DESC, d.game, d.score DESC LIMIT %s""", (limit,))
    return [{**r, "day": r["day"].isoformat(), "duration": str(r["duration"])} for r in cur.fetchall()]

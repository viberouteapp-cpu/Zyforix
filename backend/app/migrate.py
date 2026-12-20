"""One-off migrations.

    python -m app.migrate season2 --yes

Season 2 reset (runs once; re-running is a no-op):
  1. Copies every user's Season 1 numbers into `season1_snapshot` (nothing is deleted).
  2. Zeroes $FORGE balances, total_mined, weekly scores and open airdrop cooldowns.
     Keeps accounts, usernames, XP, levels, referral codes and referral links.
  3. Clears all wallet links. In Season 1 anyone could set any user's wallet without
     proof, so every link must be re-verified with a signature.
  4. Converts money columns from float to NUMERIC(36,18).
"""
from __future__ import annotations

import sys
from decimal import Decimal

from . import db


def season2() -> None:
    db.init_schema()
    with db.tx() as cur:
        cur.execute("SELECT value FROM schema_flags WHERE name = 'season2'")
        if cur.fetchone():
            print("Season 2 migration already applied — nothing to do.")
            return
        cur.execute("CREATE TABLE IF NOT EXISTS season1_snapshot AS TABLE users WITH NO DATA")
        cur.execute("INSERT INTO season1_snapshot SELECT * FROM users")
        cur.execute("SELECT COUNT(*) AS n FROM season1_snapshot")
        n = cur.fetchone()["n"]
        cur.execute("UPDATE users SET balance = 0, total_mined = 0, wallet_address = NULL, season = 2, "
                    "session_active = FALSE, weapons_owned = 1")
        cur.execute("UPDATE user_upgrades SET pickaxe = 0, drill = 0, laser = 0")
        cur.execute("""UPDATE user_shop SET autominer = 0, shield = 0, xp_boost_until = NULL,
                       multiplier_actions_left = 0, extralife = 0, timewarp = 0, earn_pass_until = NULL,
                       snakeslow = 0, paddleboost = 0, padwide = 0, mempeek = 0, mathhint = 0,
                       simonslow = 0, loadeddice = 0""")
        cur.execute("DELETE FROM game_weekly")
        cur.execute("DELETE FROM airdrop_cooldowns WHERE airdrop_type <> 'tester'")
        cur.execute("UPDATE referrals SET reward_earned = 0")
        for col in ("balance", "total_mined"):
            cur.execute(f"ALTER TABLE users ALTER COLUMN {col} TYPE NUMERIC(36,18) USING 0")
            cur.execute(f"ALTER TABLE users ALTER COLUMN {col} SET DEFAULT 0")
            cur.execute(f"ALTER TABLE users ALTER COLUMN {col} SET NOT NULL")
        cur.execute("ALTER TABLE referrals ALTER COLUMN reward_earned TYPE NUMERIC(36,18) USING 0")
        cur.execute("""CREATE UNIQUE INDEX IF NOT EXISTS users_wallet_unique
                       ON users (wallet_address) WHERE wallet_address IS NOT NULL""")
        restored = _restore_paid_purchases(cur)
        cur.execute("INSERT INTO schema_flags (name, value) VALUES ('season2', 'applied')")
    print(f"Season 2 applied. {n} accounts snapshotted to season1_snapshot and reset; "
          f"Stripe purchases restored for {restored} accounts.")


def _restore_paid_purchases(cur) -> int:
    """Give back $FORGE that players paid for with Stripe in Season 1.

    The v1 webhook wrote one `game_stats` row per delivered purchase with
    game = 'premium_<item>' and earned = the $FORGE granted. Only the webhook could
    write those names (the old /api/earn and /api/spend wrote other game labels), but
    we still only accept the known item keys and their exact v1 amounts.
    Old /api/earn let a client pick its own label but capped amounts at 10, and every
    bundle grants 20 or more, so requiring the exact amount filters out forged rows.
    """
    v1_amounts = {"premium_starter": 50, "premium_mega_miner": 200, "premium_whale": 500,
                  "premium_topup_20": 20, "premium_vip": 1000}
    cur.execute("SELECT to_regclass('game_stats') IS NOT NULL AS ok")
    if not cur.fetchone()["ok"]:
        return 0
    cur.execute(
        """SELECT user_id, game, COUNT(*) AS n FROM game_stats
           WHERE game = ANY(%s)
             AND earned = CASE game WHEN 'premium_starter' THEN 50 WHEN 'premium_mega_miner' THEN 200
                                    WHEN 'premium_whale' THEN 500 WHEN 'premium_topup_20' THEN 20
                                    WHEN 'premium_vip' THEN 1000 END
           GROUP BY user_id, game""",
        (list(v1_amounts),),
    )
    totals: dict[int, Decimal] = {}
    for r in cur.fetchall():
        totals[r["user_id"]] = totals.get(r["user_id"], Decimal(0)) + Decimal(v1_amounts[r["game"]]) * r["n"]
    for uid, amount in totals.items():
        cur.execute("UPDATE users SET balance = balance + %s WHERE user_id = %s RETURNING user_id", (amount, uid))
        if cur.fetchone():
            cur.execute("INSERT INTO ledger (user_id, delta, reason) VALUES (%s, %s, 'season1_stripe_restore')",
                        (uid, amount))
    return len(totals)


def main(argv: list[str]) -> int:
    if len(argv) < 2 or argv[1] != "season2":
        print(__doc__)
        return 1
    if "--yes" not in argv:
        print("This resets every $FORGE balance. Re-run with --yes to confirm.")
        return 1
    season2()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

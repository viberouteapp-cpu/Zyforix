// Admin metrics and moderation (header X-Admin-Token = ADMIN_TOKEN).
import { config } from "./config.ts";
import { num, type Tx } from "./db.ts";
import { safeEqual } from "./auth.ts";

export const isAdmin = (h: string | undefined) => !!config.ADMIN_TOKEN && !!h && safeEqual(h, config.ADMIN_TOKEN);

export async function metrics(t: Tx) {
  const dau = await t`SELECT day, COUNT(*)::int AS dau FROM user_activity WHERE day > CURRENT_DATE - 30 GROUP BY day ORDER BY day`;
  const cohorts = await t`
    WITH first AS (SELECT user_id, MIN(day) AS d0 FROM user_activity GROUP BY user_id)
    SELECT f.d0 AS cohort, COUNT(*)::int AS size,
      COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM user_activity a WHERE a.user_id = f.user_id AND a.day = f.d0 + 1))::int AS d1,
      COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM user_activity a WHERE a.user_id = f.user_id AND a.day = f.d0 + 7))::int AS d7,
      COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM user_activity a WHERE a.user_id = f.user_id AND a.day = f.d0 + 30))::int AS d30
    FROM first f WHERE f.d0 > CURRENT_DATE - 45 GROUP BY f.d0 ORDER BY f.d0`;
  const runs = await t`SELECT day, mode, status, COUNT(*)::int AS n FROM runs WHERE day > CURRENT_DATE - 14 GROUP BY day, mode, status ORDER BY day`;
  const rejected = await t`SELECT reason, COUNT(*)::int AS n FROM runs WHERE status = 'rejected' AND day > CURRENT_DATE - 14 GROUP BY reason ORDER BY n DESC`;
  const stars = await t`SELECT date_trunc('week', created_at)::date::text AS week, SUM(stars)::int AS stars, COUNT(*)::int AS n
                        FROM star_payments WHERE NOT refunded GROUP BY 1 ORDER BY 1 DESC LIMIT 8`;
  const forge = await t`SELECT date_trunc('week', created_at)::date::text AS week,
                          SUM(delta) FILTER (WHERE reason LIKE 'daily_prize:%') AS daily,
                          SUM(delta) FILTER (WHERE reason LIKE 'league_prize:%') AS league,
                          SUM(delta) FILTER (WHERE reason LIKE 'stripe:%') AS stripe,
                          SUM(delta) FILTER (WHERE reason LIKE 'referral_prize:%') AS referral
                        FROM ledger WHERE currency = 'forge' AND delta > 0 GROUP BY 1 ORDER BY 1 DESC LIMIT 8`;
  const games = await t`SELECT played_at::date::text AS day, game, COUNT(*)::int AS plays, COUNT(DISTINCT user_id)::int AS players
                        FROM game_stats WHERE played_at > CURRENT_DATE - 14 GROUP BY 1, 2 ORDER BY 1 DESC, plays DESC`;
  const coins = await t`SELECT date_trunc('week', created_at)::date::text AS week,
                          SUM(delta) FILTER (WHERE delta > 0) AS issued, -SUM(delta) FILTER (WHERE delta < 0) AS spent
                        FROM ledger WHERE currency = 'coins' GROUP BY 1 ORDER BY 1 DESC LIMIT 8`;
  const missions = await t`SELECT mission_id, COUNT(*)::int AS claims FROM mission_claims WHERE claimed_at > NOW() - INTERVAL '14 days' GROUP BY 1 ORDER BY 2 DESC`;
  const wau = await t`SELECT COUNT(DISTINCT user_id)::int AS n FROM user_activity WHERE day > CURRENT_DATE - 7`;
  const mau = await t`SELECT COUNT(DISTINCT user_id)::int AS n FROM user_activity WHERE day > CURRENT_DATE - 30`;
  return {
    wau: wau[0].n, mau: mau[0].n, games_played: games, missions_claimed: missions,
    coins_flow: coins.map((c: any) => ({ week: c.week, issued: num(c.issued), spent: num(c.spent) })),
    dau, runs, rejected_reasons: rejected, stars_revenue: stars,
    retention: cohorts.map((c: any) => ({ cohort: c.cohort, size: c.size, d1: +(c.d1 / c.size).toFixed(3),
                                          d7: +(c.d7 / c.size).toFixed(3), d30: +(c.d30 / c.size).toFixed(3) })),
    forge_issued: forge.map((f: any) => ({ week: f.week, daily: num(f.daily), league: num(f.league), stripe: num(f.stripe), referral: num(f.referral) })),
    weekly_forge_pool: config.WEEKLY_FORGE_POOL.toNumber(),
  };
}

export async function topRuns(t: Tx) {
  return await t`SELECT d.day, d.game, d.score, d.run_id, u.username, r.ticks, (r.finished_at - r.started_at)::text AS duration
                 FROM daily_best d JOIN users u USING (user_id) JOIN runs r ON r.id = d.run_id
                 WHERE d.day >= CURRENT_DATE - 2 ORDER BY d.day DESC, d.game, d.score DESC LIMIT 50`;
}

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

// ── role-based access ────────────────────────────────────────────────
// Admins sign in with a wallet signature; the role is re-read from admin_roles on every request,
// so removing someone takes effect immediately. ADMIN_TOKEN remains a break-glass owner credential.
export const ROLES = ["owner", "admin", "moderator", "finance"] as const;
const PERMS: Record<string, string[]> = {
  owner: ["*"],
  admin: ["view", "content", "users", "referrals", "runs", "campaigns", "reports", "audit", "migration.view"],
  moderator: ["view", "users", "referrals", "runs", "reports"],
  finance: ["view", "reports", "purchases", "treasury", "memberships", "migration.view"],
};
export const can = (role: string, perm: string) => !!PERMS[role] && (PERMS[role].includes("*") || PERMS[role].includes(perm));
export const permsOf = (role: string) => PERMS[role] || [];

export async function roleOf(t: Tx, wallet: string): Promise<string | null> {
  const [r] = await t`SELECT role FROM admin_roles WHERE wallet_address = ${wallet.toLowerCase()}`;
  return r?.role ?? null;
}

export async function listRoles(t: Tx) {
  return await t`SELECT wallet_address, role, note, granted_by, created_at FROM admin_roles ORDER BY created_at`;
}
export async function setRole(t: Tx, wallet: unknown, role: unknown, note: unknown, actor: string) {
  if (typeof wallet !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(wallet)) throw new Error("wallet: 0x address");
  const w = wallet.toLowerCase();
  if (role === null || role === "none") {
    if (w === actor.toLowerCase()) throw new Error("You can't remove your own role");
    const [{ owners }] = await t`SELECT COUNT(*)::int AS owners FROM admin_roles WHERE role = 'owner' AND wallet_address <> ${w}`;
    const [cur] = await t`SELECT role FROM admin_roles WHERE wallet_address = ${w}`;
    if (cur?.role === "owner" && owners < 1) throw new Error("Keep at least one owner");
    await t`DELETE FROM admin_roles WHERE wallet_address = ${w}`;
    return { wallet: w, role: null };
  }
  if (!ROLES.includes(role as any)) throw new Error("role: " + ROLES.join(", "));
  await t`INSERT INTO admin_roles (wallet_address, role, note, granted_by) VALUES (${w}, ${role as string}, ${typeof note === "string" ? note.slice(0, 120) : null}, ${actor})
          ON CONFLICT (wallet_address) DO UPDATE SET role = EXCLUDED.role, note = EXCLUDED.note, granted_by = EXCLUDED.granted_by`;
  return { wallet: w, role };
}

// ── growth analytics ─────────────────────────────────────────────────
export async function growth(t: Tx) {
  const regs = await t`SELECT created_at::date::text AS day, COUNT(*)::int AS n, COALESCE(acq_source, 'unknown') AS source FROM users
                       WHERE created_at > NOW() - INTERVAL '30 days' GROUP BY 1, 3 ORDER BY 1`;
  const [act] = await t`SELECT
      (SELECT COUNT(DISTINCT user_id) FROM user_activity WHERE day = CURRENT_DATE)::int AS dau,
      (SELECT COUNT(DISTINCT user_id) FROM user_activity WHERE day > CURRENT_DATE - 7)::int AS wau,
      (SELECT COUNT(DISTINCT user_id) FROM user_activity WHERE day > CURRENT_DATE - 30)::int AS mau,
      (SELECT COUNT(*) FROM users)::int AS total_users`;
  const [ret] = await t`WITH first AS (SELECT user_id, MIN(day) AS d0 FROM user_activity GROUP BY user_id)
    SELECT
      AVG(CASE WHEN EXISTS (SELECT 1 FROM user_activity a WHERE a.user_id = f.user_id AND a.day = f.d0 + 1) THEN 1 ELSE 0 END) FILTER (WHERE f.d0 <= CURRENT_DATE - 1) AS d1,
      AVG(CASE WHEN EXISTS (SELECT 1 FROM user_activity a WHERE a.user_id = f.user_id AND a.day = f.d0 + 7) THEN 1 ELSE 0 END) FILTER (WHERE f.d0 <= CURRENT_DATE - 7) AS d7,
      AVG(CASE WHEN EXISTS (SELECT 1 FROM user_activity a WHERE a.user_id = f.user_id AND a.day = f.d0 + 30) THEN 1 ELSE 0 END) FILTER (WHERE f.d0 <= CURRENT_DATE - 30) AS d30
    FROM first f WHERE f.d0 > CURRENT_DATE - 120`;
  const [games] = await t`SELECT COUNT(*)::int AS plays, COUNT(DISTINCT user_id)::int AS players FROM (
      SELECT user_id FROM game_stats WHERE played_at > NOW() - INTERVAL '7 days' UNION ALL SELECT user_id FROM runs WHERE status = 'verified' AND finished_at > NOW() - INTERVAL '7 days') x`;
  const [quests] = await t`SELECT COUNT(*)::int AS claims, COUNT(DISTINCT user_id)::int AS players FROM mission_claims WHERE claimed_at > NOW() - INTERVAL '7 days'`;
  const [trivia] = await t`SELECT COUNT(*) FILTER (WHERE finished_at IS NOT NULL)::int AS finished, COUNT(DISTINCT user_id)::int AS players,
                                  COALESCE(AVG(correct) FILTER (WHERE finished_at IS NOT NULL), 0)::float AS avg_correct
                           FROM trivia_attempts WHERE day > CURRENT_DATE - 7`;
  const [refs] = await t`SELECT (SELECT COUNT(*) FROM share_events WHERE kind = 'ref_click' AND created_at > NOW() - INTERVAL '30 days')::int AS clicks,
                                COUNT(*)::int AS registrations, COUNT(*) FILTER (WHERE status = 'qualified')::int AS qualified
                         FROM referrals WHERE created_at > NOW() - INTERVAL '30 days'`;
  const shares = await t`SELECT split_part(ref, ':', 1) AS what, channel, COUNT(*)::int AS n FROM share_events
                         WHERE kind = 'share' AND created_at > NOW() - INTERVAL '30 days' GROUP BY 1, 2 ORDER BY 3 DESC`;
  const [money] = await t`SELECT COALESCE(SUM(usd_cents - refunded_cents), 0)::bigint AS revenue, COUNT(DISTINCT user_id)::int AS payers,
                                 COUNT(*) FILTER (WHERE kind = 'subscription')::int AS subs, COUNT(*) FILTER (WHERE kind = 'renewal')::int AS renewals
                          FROM purchases WHERE NOT test_mode AND created_at > NOW() - INTERVAL '30 days' AND status <> 'refunded'`;
  const [members] = await t`SELECT COUNT(DISTINCT user_id)::int AS n FROM memberships WHERE period_end > NOW() AND status <> 'refunded'`;
  const [mkt] = await t`SELECT COALESCE(SUM(amount_cents), 0)::bigint AS cents FROM treasury_entries WHERE kind = 'expense' AND category = 'marketing'
                        AND status = 'approved' AND occurred_on > CURRENT_DATE - 30`;
  const [newUsers] = await t`SELECT COUNT(*)::int AS n FROM users WHERE created_at > NOW() - INTERVAL '30 days'`;
  const rewards = await t`SELECT currency, CASE WHEN reason LIKE 'pool:%' THEN split_part(reason, ':', 1) || ':' || split_part(reason, ':', 2)
                                                ELSE split_part(reason, ':', 1) END AS source, SUM(delta) AS amount
                          FROM ledger WHERE delta > 0 AND created_at > NOW() - INTERVAL '30 days' GROUP BY 1, 2 ORDER BY 1, 3 DESC`;
  const attribution = await t`SELECT COALESCE(acq_source, 'unknown') AS source, COALESCE(acq_campaign, '') AS campaign, COUNT(*)::int AS users,
                                     COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM user_activity a WHERE a.user_id = u.user_id AND a.day > CURRENT_DATE - 7))::int AS active_7d,
                                     COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM purchases p WHERE p.user_id = u.user_id AND NOT p.test_mode))::int AS paying
                              FROM users u GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 50`;
  const pct = (a: number, b: number) => (b ? +(a / b).toFixed(4) : 0);
  return {
    activity: act, registrations_by_day: regs,
    retention: { d1: ret.d1 === null ? null : +Number(ret.d1).toFixed(3), d7: ret.d7 === null ? null : +Number(ret.d7).toFixed(3), d30: ret.d30 === null ? null : +Number(ret.d30).toFixed(3) },
    games_per_player_7d: pct(games.plays, games.players) * 1, quests_7d: quests, trivia_7d: { ...trivia, participation_of_wau: pct(trivia.players, act.wau) },
    referrals_30d: { ...refs, click_to_signup: pct(refs.registrations, refs.clicks), qualified_rate: pct(refs.qualified, refs.registrations) },
    shares_30d: shares,
    revenue_30d: { cents: Number(money.revenue), payers: money.payers, premium_conversion: pct(money.payers, act.mau),
                   arppu_cents: money.payers ? Math.round(Number(money.revenue) / money.payers) : 0, arpu_cents: act.mau ? Math.round(Number(money.revenue) / act.mau) : 0,
                   active_members: members.n, subscription_renewal_ratio: pct(money.renewals, money.subs + money.renewals) },
    acquisition_cost_30d: { marketing_cents: Number(mkt.cents), new_players: newUsers.n, cpa_cents: newUsers.n ? Math.round(Number(mkt.cents) / newUsers.n) : null },
    reward_issuance_30d: rewards.map((r: any) => ({ currency: r.currency, source: r.source, amount: num(r.amount) })),
    attribution,
  };
}

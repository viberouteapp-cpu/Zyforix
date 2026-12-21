// Sponsored campaigns (trivia, quests, featured games, community challenges) and per-player stats history.
// Sponsor-funded rewards come only from the campaign's own "sponsor" pool, and only after prizes_approved is set.
import { config } from "./config.ts";
import { GameError, num, type Tx } from "./db.ts";
import { GAMES } from "./economy.ts";
import { activeTier, tierRank } from "./payments.ts";

const bad = (m: string) => new GameError(m, 422);
const httpsUrl = (v: unknown, f: string) => {
  if (v === null || v === undefined || v === "") return null;
  try { const u = new URL(String(v)); if (u.protocol !== "https:") throw 0; return u.toString().slice(0, 500); } catch { throw bad(`${f}: must be an https:// link`); }
};
const text = (v: unknown, f: string, min: number, max: number) => {
  if (typeof v !== "string" || v.trim().length < min || v.trim().length > max) throw bad(`${f}: ${min}–${max} characters`);
  return v.trim();
};

export async function upsertCampaign(t: Tx, b: any) {
  const id = String(b.id || "");
  if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(id)) throw bad("id: 2–40 lowercase letters, digits, - or _");
  const starts = new Date(String(b.starts_at)), ends = new Date(String(b.ends_at));
  if (isNaN(+starts) || isNaN(+ends) || ends <= starts) throw bad("starts_at / ends_at: valid dates, end after start");
  const color = b.brand_color ? String(b.brand_color) : null;
  if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) throw bad("brand_color: #RRGGBB");
  const game = b.featured_game ? String(b.featured_game) : null;
  if (game && !GAMES.has(game)) throw bad("featured_game: unknown game");
  const status = String(b.status || "draft");
  if (!["draft", "active", "ended"].includes(status)) throw bad("status: draft, active or ended");
  const audience = { min_level: Math.max(0, Math.min(1000, Math.trunc(Number(b.audience?.min_level) || 0))),
                     platform: ["any", "telegram", "web"].includes(b.audience?.platform) ? b.audience.platform : "any" };
  let pool: string | null = null;
  if (b.pool_id) {
    const [p] = await t`SELECT id, kind, campaign_id FROM reward_pools WHERE id = ${String(b.pool_id)}`;
    if (!p) throw bad("pool_id: unknown pool");
    if (p.kind !== "sponsor" || (p.campaign_id && p.campaign_id !== id)) throw bad("pool_id: must be a sponsor pool for this campaign");
    await t`UPDATE reward_pools SET campaign_id = ${id} WHERE id = ${p.id}`;
    pool = p.id;
  }
  const row = { id, sponsor_name: text(b.sponsor_name, "sponsor_name", 2, 80), title: text(b.title, "title", 3, 80), descr: text(b.descr ?? b.desc, "descr", 3, 400),
                brand_color: color, logo_url: httpsUrl(b.logo_url, "logo_url"), link_url: httpsUrl(b.link_url, "link_url"),
                starts_at: starts.toISOString(), ends_at: ends.toISOString(), budget_usd: String(Math.max(0, Number(b.budget_usd) || 0)), pool_id: pool,
                audience: t.json(audience), rules: b.rules ? text(b.rules, "rules", 3, 2000) : null, featured_game: game,
                prizes_approved: b.prizes_approved === true, status };
  await t`INSERT INTO campaigns ${t(row)} ON CONFLICT (id) DO UPDATE SET sponsor_name = EXCLUDED.sponsor_name, title = EXCLUDED.title, descr = EXCLUDED.descr,
            brand_color = EXCLUDED.brand_color, logo_url = EXCLUDED.logo_url, link_url = EXCLUDED.link_url, starts_at = EXCLUDED.starts_at,
            ends_at = EXCLUDED.ends_at, budget_usd = EXCLUDED.budget_usd, pool_id = EXCLUDED.pool_id, audience = EXCLUDED.audience, rules = EXCLUDED.rules,
            featured_game = EXCLUDED.featured_game, prizes_approved = EXCLUDED.prizes_approved, status = EXCLUDED.status`;
  return { ...row, audience };
}

export async function listCampaigns(t: Tx) {
  return (await t`SELECT * FROM campaigns ORDER BY starts_at DESC LIMIT 100`).map((c: any) => ({ ...c, budget_usd: num(c.budget_usd) }));
}

/** Campaigns a player can see now (audience-filtered). */
export async function activeCampaigns(t: Tx, uid: string | null, platform: string) {
  const rows = await t`SELECT id, sponsor_name, title, descr, brand_color, logo_url, link_url, ends_at, featured_game, rules, audience
                       FROM campaigns WHERE status = 'active' AND starts_at <= NOW() AND ends_at > NOW() ORDER BY starts_at DESC LIMIT 5`;
  let level = 0;
  if (uid) level = (await t`SELECT level FROM users WHERE user_id = ${uid}`)[0]?.level || 0;
  return rows.filter((c: any) => level >= (c.audience?.min_level || 0) && (c.audience?.platform || "any") in { any: 1, [platform]: 1 })
    .map((c: any) => {
      const { audience: _a, ...rest } = c;
      return { ...rest, disclosure: `Sponsored by ${c.sponsor_name}` };
    });
}

async function vhash(ip: string, ua: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(config.SESSION_SECRET || "zyforix"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`c:${ip}:${ua}`)))].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function campaignEvent(t: Tx, id: string, kind: string, uid: string | null, ip: string, ua: string) {
  if (!["impression", "click"].includes(kind)) throw bad("kind: impression or click");
  const [c] = await t`SELECT 1 FROM campaigns WHERE id = ${id} AND status = 'active'`;
  if (!c) return { ok: false };
  await t`INSERT INTO campaign_events (campaign_id, kind, user_id, visitor) VALUES (${id}, ${kind}, ${uid}, ${await vhash(ip, ua)}) ON CONFLICT DO NOTHING`;
  return { ok: true };
}

/** Sponsor report: reach, engagement and rewards for one campaign. */
export async function campaignReport(t: Tx, id: string) {
  const [c] = await t`SELECT * FROM campaigns WHERE id = ${id}`;
  if (!c) throw new GameError("Campaign not found", 404);
  const [ev] = await t`SELECT COUNT(*) FILTER (WHERE kind = 'impression')::int AS impressions, COUNT(*) FILTER (WHERE kind = 'click')::int AS clicks,
                              COUNT(DISTINCT visitor) FILTER (WHERE kind = 'impression')::int AS reach
                       FROM campaign_events WHERE campaign_id = ${id}`;
  const quests = await t`SELECT q.id, q.title, COUNT(mc.user_id)::int AS completions, COUNT(DISTINCT mc.user_id)::int AS players
                         FROM quests q LEFT JOIN mission_claims mc ON mc.mission_id = q.id WHERE q.campaign_id = ${id} GROUP BY q.id, q.title`;
  const trivia = await t`SELECT d.day::text, COUNT(a.user_id)::int AS players, COUNT(a.finished_at)::int AS finished, COALESCE(AVG(a.correct), 0)::float AS avg_correct
                         FROM trivia_days d LEFT JOIN trivia_attempts a ON a.day = d.day WHERE d.campaign_id = ${id} GROUP BY d.day ORDER BY d.day`;
  const goals = await t`SELECT g.id, g.title, g.status, g.result FROM community_goals g WHERE g.campaign_id = ${id}`;
  const [paid] = c.pool_id ? await t`SELECT COALESCE(SUM(amount), 0) AS forge, COUNT(DISTINCT user_id)::int AS players FROM pool_payouts WHERE pool_id = ${c.pool_id}` : [{ forge: 0, players: 0 }];
  const daily = await t`SELECT day::text, COUNT(*) FILTER (WHERE kind = 'impression')::int AS impressions, COUNT(*) FILTER (WHERE kind = 'click')::int AS clicks
                        FROM campaign_events WHERE campaign_id = ${id} GROUP BY day ORDER BY day`;
  const participants = new Set<string>();
  for (const q of await t`SELECT DISTINCT mc.user_id::text FROM mission_claims mc JOIN quests q ON q.id = mc.mission_id WHERE q.campaign_id = ${id}`) participants.add(q.user_id);
  for (const a of await t`SELECT DISTINCT a.user_id::text FROM trivia_attempts a JOIN trivia_days d ON d.day = a.day WHERE d.campaign_id = ${id}`) participants.add(a.user_id);
  const completed = quests.reduce((s: number, q: any) => s + q.completions, 0) + trivia.reduce((s: number, d: any) => s + d.finished, 0);
  return { campaign: { ...c, budget_usd: num(c.budget_usd) }, impressions: ev.impressions, reach: ev.reach, clicks: ev.clicks,
           ctr: ev.impressions ? +(ev.clicks / ev.impressions).toFixed(4) : 0, participants: participants.size, completed_tasks: completed,
           quests, trivia_days: trivia, community_goals: goals, rewards: { test_forge_paid: num(paid.forge), players_rewarded: paid.players }, by_day: daily };
}

/** Is this sponsor pool allowed to pay right now? (approved prizes, campaign live) */
export async function sponsorPoolOpen(t: Tx, campaignId: string | null) {
  if (!campaignId) return false;
  const [c] = await t`SELECT prizes_approved, status, starts_at <= NOW() AND ends_at > NOW() - INTERVAL '14 days' AS live FROM campaigns WHERE id = ${campaignId}`;
  return !!(c && c.prizes_approved && c.status !== "draft" && c.live);
}

// ── personal stats history (window depends on membership) ─────────────
export async function playerStats(t: Tx, uid: string, wanted: number) {
  const rank = tierRank((await activeTier(t, uid)).tier);
  const maxDays = rank >= 2 ? 3650 : rank >= 1 ? 90 : 7;
  const days = Math.max(1, Math.min(maxDays, Math.trunc(wanted) || 7));
  const perDay = await t`WITH p AS (SELECT played_at::date AS d, game FROM game_stats WHERE user_id = ${uid} AND played_at > NOW() - make_interval(days => ${days})
                                    UNION ALL SELECT day, game FROM runs WHERE user_id = ${uid} AND status = 'verified' AND day > CURRENT_DATE - ${days}::int)
                         SELECT d::text AS day, COUNT(*)::int AS plays, COUNT(DISTINCT game)::int AS games FROM p GROUP BY d ORDER BY d`;
  const coins = await t`SELECT created_at::date::text AS day, SUM(delta) FILTER (WHERE delta > 0) AS earned, -SUM(delta) FILTER (WHERE delta < 0) AS spent
                        FROM ledger WHERE user_id = ${uid} AND currency = 'coins' AND created_at > NOW() - make_interval(days => ${days}) GROUP BY 1 ORDER BY 1`;
  const arena = await t`SELECT game, COUNT(*)::int AS runs, MAX(score)::int AS best, ROUND(AVG(score))::int AS avg FROM runs
                        WHERE user_id = ${uid} AND status = 'verified' AND day > CURRENT_DATE - ${days}::int GROUP BY game`;
  const bestOverTime = await t`SELECT game, day::text, MAX(score)::int AS best FROM runs WHERE user_id = ${uid} AND status = 'verified' AND day > CURRENT_DATE - ${days}::int
                               GROUP BY game, day ORDER BY day`;
  const trivia = await t`SELECT q.category, COUNT(*)::int AS answered, COUNT(*) FILTER (WHERE x.a = q.answer)::int AS correct
                         FROM trivia_attempts ta JOIN trivia_days td ON td.day = ta.day
                         CROSS JOIN LATERAL unnest(ta.answers) WITH ORDINALITY AS x(a, i)
                         JOIN trivia_questions q ON q.id = td.question_ids[x.i]
                         WHERE ta.user_id = ${uid} AND ta.day > CURRENT_DATE - ${days}::int GROUP BY q.category ORDER BY answered DESC`;
  return { days, max_days: maxDays, tier_rank: rank, per_day: perDay,
           coins: coins.map((c: any) => ({ day: c.day, earned: num(c.earned) || 0, spent: num(c.spent) || 0 })),
           arena, best_over_time: bestOverTime, trivia_by_category: trivia };
}

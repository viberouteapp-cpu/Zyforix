// Admin configuration for the Daily Arcade: quests, trivia questions and schedule, community goals, reward pools.
// Every field is validated here; nothing an admin types can make the server pay outside a pool's budget.
import { D, GameError, num, type Tx } from "./db.ts";
import { SKINS } from "./economy.ts";
import { ACHIEVEMENTS, QUEST_METRICS } from "./progress.ts";
import { COMMUNITY_METRICS } from "./engagement.ts";
import { TRIVIA_CATEGORIES } from "./trivia-bank.ts";
import { ensurePools, listPools, POOL_KINDS } from "./pools.ts";

const bad = (m: string) => new GameError(m, 422);
const slugId = (v: unknown, f = "id") => { if (typeof v !== "string" || !/^[a-z0-9][a-z0-9_-]{1,39}$/.test(v)) throw bad(`${f}: 2–40 lowercase letters, digits, - or _`); return v; };
const text = (v: unknown, f: string, min: number, max: number) => {
  if (typeof v !== "string" || v.trim().length < min || v.trim().length > max) throw bad(`${f}: ${min}–${max} characters`);
  return v.trim();
};
const int = (v: unknown, f: string, min: number, max: number) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${f}: whole number ${min}–${max}`);
  return n;
};
const dec = (v: unknown, f: string, min: number, max: number) => {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n < min || n > max) throw bad(`${f}: ${min}–${max}`);
  return String(n);
};
const date = (v: unknown, f: string) => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v))) throw bad(`${f}: YYYY-MM-DD`);
  return v;
};
const ts = (v: unknown, f: string) => {
  if (typeof v !== "string" || isNaN(Date.parse(v))) throw bad(`${f}: ISO date-time`);
  return new Date(v).toISOString();
};
const bool = (v: unknown, d = true) => (v === undefined ? d : v === true);

async function poolMustExist(t: Tx, id: string | null) {
  if (!id) return null;
  await ensurePools(t);
  const [p] = await t`SELECT id FROM reward_pools WHERE id = ${id}`;
  if (!p) throw bad("pool_id: unknown pool");
  return id;
}

// ── quests ──
export async function listQuests(t: Tx) {
  return { quests: (await t`SELECT * FROM quests ORDER BY period, sort, id`).map((q: any) => ({ ...q, forge: num(q.forge) })),
           metrics: QUEST_METRICS, cosmetics: Object.keys(SKINS), badges: ACHIEVEMENTS.map((a) => a.id) };
}
export async function upsertQuest(t: Tx, b: any) {
  const id = slugId(b.id);
  const period = b.period === "weekly" ? "weekly" : b.period === "daily" ? "daily" : (() => { throw bad("period: daily or weekly"); })();
  const metric = String(b.metric || "");
  if (!QUEST_METRICS[metric]) throw bad("metric: unknown");
  if (QUEST_METRICS[metric].period !== period) throw bad(`metric ${metric} is a ${QUEST_METRICS[metric].period} metric`);
  const forge = dec(b.forge, "forge", 0, 1000);
  const pool = await poolMustExist(t, Number(forge) > 0 ? String(b.pool_id || "quest") : (b.pool_id ? String(b.pool_id) : null));
  const cosmetic = b.cosmetic ? String(b.cosmetic) : null;
  if (cosmetic && !SKINS[cosmetic]) throw bad("cosmetic: unknown skin");
  const badge = b.badge ? String(b.badge) : null;
  if (badge && !ACHIEVEMENTS.some((a) => a.id === badge)) throw bad("badge: unknown achievement");
  const row = { id, period, title: text(b.title, "title", 3, 60), descr: text(b.descr ?? b.desc, "descr", 3, 160), metric,
                goal: int(b.goal, "goal", 1, 1_000_000), coins: int(b.coins ?? 0, "coins", 0, 5000), xp: int(b.xp ?? 0, "xp", 0, 2000),
                forge, pool_id: pool, cosmetic, badge, sort: int(b.sort ?? 100, "sort", 0, 10000), active: bool(b.active),
                starts_on: date(b.starts_on, "starts_on"), ends_on: date(b.ends_on, "ends_on"), campaign_id: b.campaign_id ? String(b.campaign_id) : null };
  if (row.starts_on && row.ends_on && row.ends_on < row.starts_on) throw bad("ends_on is before starts_on");
  await t`INSERT INTO quests ${t(row)} ON CONFLICT (id) DO UPDATE SET period = EXCLUDED.period, title = EXCLUDED.title, descr = EXCLUDED.descr,
            metric = EXCLUDED.metric, goal = EXCLUDED.goal, coins = EXCLUDED.coins, xp = EXCLUDED.xp, forge = EXCLUDED.forge, pool_id = EXCLUDED.pool_id,
            cosmetic = EXCLUDED.cosmetic, badge = EXCLUDED.badge, sort = EXCLUDED.sort, active = EXCLUDED.active, starts_on = EXCLUDED.starts_on,
            ends_on = EXCLUDED.ends_on, campaign_id = EXCLUDED.campaign_id`;
  return row;
}

// ── trivia ──
export async function listTrivia(t: Tx, category?: string, offset = 0) {
  const qs = category
    ? await t`SELECT * FROM trivia_questions WHERE category = ${category} ORDER BY id LIMIT 100 OFFSET ${offset}`
    : await t`SELECT * FROM trivia_questions ORDER BY id LIMIT 100 OFFSET ${offset}`;
  const counts = await t`SELECT category, difficulty, COUNT(*) FILTER (WHERE active)::int AS active, COUNT(*)::int AS total
                         FROM trivia_questions GROUP BY 1, 2 ORDER BY 1, 2`;
  const schedule = await t`SELECT day::text, question_ids, campaign_id FROM trivia_days WHERE day >= CURRENT_DATE - 7 ORDER BY day`;
  return { questions: qs, counts, schedule, categories: TRIVIA_CATEGORIES };
}
export async function upsertTrivia(t: Tx, b: any) {
  const category = String(b.category || "");
  if (!TRIVIA_CATEGORIES.includes(category)) throw bad("category: unknown");
  if (!Array.isArray(b.choices) || b.choices.length !== 4) throw bad("choices: exactly 4");
  const choices = b.choices.map((c: unknown, i: number) => text(c, `choices[${i}]`, 1, 120));
  if (new Set(choices.map((c: string) => c.toLowerCase())).size !== 4) throw bad("choices must all be different");
  const row = { category, difficulty: int(b.difficulty, "difficulty", 1, 3), question: text(b.question, "question", 10, 300),
                answer: int(b.answer, "answer", 0, 3), active: bool(b.active), campaign_id: b.campaign_id ? String(b.campaign_id) : null };
  if (b.id) {
    const id = int(b.id, "id", 1, 2 ** 31 - 1);
    // a question already used today can't have its answer changed mid-day
    const [used] = await t`SELECT 1 FROM trivia_days WHERE day = CURRENT_DATE AND ${id} = ANY(question_ids)`;
    if (used) throw new GameError("That question is live today; edit it tomorrow or retire it", 409);
    const upd = await t`UPDATE trivia_questions SET category = ${row.category}, difficulty = ${row.difficulty}, question = ${row.question},
                          choices = ${t.json(choices)}, answer = ${row.answer}, active = ${row.active}, campaign_id = ${row.campaign_id}
                        WHERE id = ${id} RETURNING id`;
    if (!upd.length) throw new GameError("Question not found", 404);
    return { id };
  }
  const [r] = await t`INSERT INTO trivia_questions (category, difficulty, question, choices, answer, active, campaign_id)
                      VALUES (${row.category}, ${row.difficulty}, ${row.question}, ${t.json(choices)}, ${row.answer}, ${row.active}, ${row.campaign_id})
                      ON CONFLICT (question) DO NOTHING RETURNING id`;
  if (!r) throw new GameError("That question already exists", 409);
  return { id: r.id };
}
export async function scheduleTrivia(t: Tx, b: any) {
  const day = date(b.day, "day");
  if (!day) throw bad("day required");
  const [{ today }] = await t`SELECT CURRENT_DATE::text AS today`;
  if (day <= today) throw new GameError("Only future days can be scheduled", 409);
  if (!Array.isArray(b.question_ids) || b.question_ids.length !== 5) throw bad("question_ids: exactly 5");
  const ids = b.question_ids.map((x: unknown) => int(x, "question_ids", 1, 2 ** 31 - 1));
  if (new Set(ids).size !== 5) throw bad("question_ids must be different");
  const found = await t`SELECT id FROM trivia_questions WHERE id = ANY(${ids}::int[]) AND active`;
  if (found.length !== 5) throw bad("every question must exist and be active");
  await t`INSERT INTO trivia_days (day, question_ids, campaign_id) VALUES (${day}, ${ids}, ${b.campaign_id ? String(b.campaign_id) : null})
          ON CONFLICT (day) DO UPDATE SET question_ids = EXCLUDED.question_ids, campaign_id = EXCLUDED.campaign_id`;
  return { day, question_ids: ids };
}

// ── community goals ──
export async function listGoals(t: Tx) {
  return { goals: (await t`SELECT * FROM community_goals ORDER BY created_at DESC LIMIT 50`).map((g: any) => ({ ...g, forge_total: num(g.forge_total), per_user_cap: num(g.per_user_cap) })),
           metrics: COMMUNITY_METRICS };
}
export async function upsertGoal(t: Tx, b: any) {
  const id = slugId(b.id);
  const [existing] = await t`SELECT status FROM community_goals WHERE id = ${id}`;
  if (existing && existing.status !== "active") throw new GameError("Finished goals can't be edited", 409);
  if (b.status === "cancelled") {
    if (!existing) throw new GameError("Goal not found", 404);
    await t`UPDATE community_goals SET status = 'cancelled' WHERE id = ${id}`;
    return { id, status: "cancelled" };
  }
  const metric = String(b.metric || "");
  if (!COMMUNITY_METRICS[metric]) throw bad("metric: unknown");
  const starts_at = ts(b.starts_at, "starts_at"), ends_at = ts(b.ends_at, "ends_at");
  if (ends_at <= starts_at) throw bad("ends_at must be after starts_at");
  const forge_total = dec(b.forge_total, "forge_total", 0, 1_000_000);
  const pool_id = await poolMustExist(t, Number(forge_total) > 0 ? String(b.pool_id || "community") : (b.pool_id ? String(b.pool_id) : null));
  if (Number(forge_total) > 0) {
    const [p] = await t`SELECT budget - spent AS left FROM reward_pools WHERE id = ${pool_id}`;
    if (D(p.left).lt(forge_total)) throw bad(`forge_total is more than the pool has left (${num(p.left)})`);
  }
  const row = { id, title: text(b.title, "title", 3, 80), descr: text(b.descr ?? b.desc, "descr", 3, 240), metric,
                target: int(b.target, "target", 1, 1_000_000_000), starts_at, ends_at, pool_id, forge_total,
                per_user_cap: dec(b.per_user_cap, "per_user_cap", 0, 1_000_000), coins: int(b.coins ?? 0, "coins", 0, 5000),
                xp: int(b.xp ?? 0, "xp", 0, 2000), min_contribution: int(b.min_contribution ?? 1, "min_contribution", 1, 100000),
                daily_cap: int(b.daily_cap ?? 50, "daily_cap", 1, 10000), campaign_id: b.campaign_id ? String(b.campaign_id) : null };
  await t`INSERT INTO community_goals ${t(row)} ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, descr = EXCLUDED.descr, metric = EXCLUDED.metric,
            target = EXCLUDED.target, starts_at = EXCLUDED.starts_at, ends_at = EXCLUDED.ends_at, pool_id = EXCLUDED.pool_id,
            forge_total = EXCLUDED.forge_total, per_user_cap = EXCLUDED.per_user_cap, coins = EXCLUDED.coins, xp = EXCLUDED.xp,
            min_contribution = EXCLUDED.min_contribution, daily_cap = EXCLUDED.daily_cap, campaign_id = EXCLUDED.campaign_id`;
  return row;
}

// ── pools ──
export async function pools(t: Tx) { await ensurePools(t); return { pools: await listPools(t), kinds: POOL_KINDS }; }
export async function upsertPool(t: Tx, b: any) {
  const id = slugId(b.id);
  const kind = String(b.kind || "");
  if (!POOL_KINDS.includes(kind)) throw bad("kind: unknown");
  const budget = dec(b.budget, "budget", 0, 100_000_000);
  const [p] = await t`SELECT spent FROM reward_pools WHERE id = ${id}`;
  if (p && D(budget).lt(p.spent)) throw bad(`budget can't go below what's already been paid (${num(p.spent)})`);
  const row = { id, name: text(b.name, "name", 3, 80), kind, budget, per_user_cap: dec(b.per_user_cap, "per_user_cap", 0, 100_000_000),
                active: bool(b.active), campaign_id: b.campaign_id ? String(b.campaign_id) : null };
  await t`INSERT INTO reward_pools ${t(row)} ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, kind = EXCLUDED.kind, budget = EXCLUDED.budget,
            per_user_cap = EXCLUDED.per_user_cap, active = EXCLUDED.active, campaign_id = EXCLUDED.campaign_id`;
  return row;
}
export async function flagUser(t: Tx, uid: string, flag: string | null) {
  const r = await t`UPDATE users SET risk_flag = ${flag} WHERE user_id = ${uid} RETURNING user_id`;
  if (!r.length) throw new GameError("User not found", 404);
  return { user_id: uid, risk_flag: flag };
}

export async function searchUsers(t: Tx, q: string) {
  q = q.trim().slice(0, 64);
  const like = "%" + q.toLowerCase().replace(/[%_]/g, "") + "%";
  const rows = /^-?\d{1,20}$/.test(q)
    ? await t`SELECT user_id::text, username, wallet_address, level, coins, balance, risk_flag, acq_source, created_at FROM users WHERE user_id = ${q}`
    : await t`SELECT user_id::text, username, wallet_address, level, coins, balance, risk_flag, acq_source, created_at FROM users
              WHERE LOWER(username) LIKE ${like} OR wallet_address LIKE ${like} OR UPPER(referral_code) = ${q.toUpperCase()} ORDER BY created_at DESC LIMIT 50`;
  return rows.map((r: any) => ({ ...r, coins: num(r.coins), balance: num(r.balance) }));
}

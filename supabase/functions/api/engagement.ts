// Daily Arcade: daily trivia, personal goals, community goals, and the combined Daily Arcade view.
// Questions, correct answers, timing, scoring and every reward are decided here on the server.
import { config } from "./config.ts";
import { D, GameError, num, type Tx } from "./db.ts";
import { addXp, creditCoins, markActive, weekStart } from "./economy.ts";
import { BANK, TRIVIA_CATEGORIES } from "./trivia-bank.ts";
import { ensurePools, payFromPool } from "./pools.ts";
import { facts, progress } from "./progress.ts";
import { activeTier, tierRank } from "./payments.ts";

export const TRIVIA = {
  questions: 5,
  difficulty_plan: [1, 1, 2, 2, 3],
  time_limit: 20,            // seconds per question shown to the player
  grace: 3,                  // network allowance on top of the limit
  coins_per_correct: 20, perfect_bonus_coins: 100,
  xp_participation: 10, xp_per_correct: 10,
  weekly_prizes: [5, 3, 2],  // test $FORGE for the weekly championship top 3, paid from the "trivia" pool
  weekly_min_players: 5,
};

const today = async (t: Tx): Promise<string> => (await t`SELECT CURRENT_DATE::text AS d`)[0].d;
const addDays = (day: string, n: number) => new Date(Date.parse(day + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const secondsUntil = (day: string) => Math.max(0, Math.floor((Date.parse(day + "T00:00:00Z") - Date.now()) / 1000));

// ── trivia ───────────────────────────────────────────────────────────────
async function ensureBank(t: Tx) {
  const [r] = await t`SELECT COUNT(*)::int AS n FROM trivia_questions WHERE active`;
  if (r.n >= TRIVIA.questions) return;
  const rows = BANK.map(([category, difficulty, question, choices]) => ({ category, difficulty, question, choices, answer: 0 }));
  await t`INSERT INTO trivia_questions (category, difficulty, question, choices, answer)
          SELECT category, difficulty, question, choices, answer
          FROM jsonb_to_recordset(${t.json(rows as any)}) AS x(category TEXT, difficulty SMALLINT, question TEXT, choices JSONB, answer SMALLINT)
          ON CONFLICT (question) DO NOTHING`;
}

/** Today's five questions: the same for every player, chosen once (or scheduled by an admin). */
export async function questionSet(t: Tx, day: string): Promise<number[]> {
  const [have] = await t`SELECT question_ids FROM trivia_days WHERE day = ${day}`;
  if (have) return have.question_ids;
  await t`SELECT pg_advisory_xact_lock(hashtext(${"trivia_day:" + day}))`;
  const [again] = await t`SELECT question_ids FROM trivia_days WHERE day = ${day}`;
  if (again) return again.question_ids;
  await ensureBank(t);
  const ids: number[] = [], cats: string[] = [];
  for (const diff of TRIVIA.difficulty_plan) {
    let [q] = await t`SELECT id, category FROM trivia_questions WHERE active AND difficulty = ${diff} AND NOT (id = ANY(${ids}::int[]))
                      ORDER BY (category = ANY(${cats}::text[])), last_used NULLS FIRST, random() LIMIT 1`;
    if (!q) [q] = await t`SELECT id, category FROM trivia_questions WHERE active AND NOT (id = ANY(${ids}::int[]))
                          ORDER BY (category = ANY(${cats}::text[])), last_used NULLS FIRST, random() LIMIT 1`;
    if (!q) break;
    ids.push(q.id); cats.push(q.category);
  }
  if (ids.length < TRIVIA.questions) throw new GameError("Trivia isn't available today", 503);
  await t`INSERT INTO trivia_days (day, question_ids) VALUES (${day}, ${ids}) ON CONFLICT (day) DO NOTHING`;
  await t`UPDATE trivia_questions SET last_used = ${day} WHERE id = ANY(${ids}::int[])`;
  return ids;
}

/** Per-player shuffled choice order, so "the answer is B" can't be shared. Deterministic: same player, same order. */
async function permutation(uid: string, day: string, qid: number): Promise<number[]> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(config.DAILY_SECRET || "zyforix"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`trivia:${uid}:${day}:${qid}`)));
  const p = [0, 1, 2, 3];
  for (let i = 3; i > 0; i--) { const j = h[i] % (i + 1); [p[i], p[j]] = [p[j], p[i]]; }
  return p;      // p[shown position] = original choice index
}

async function triviaLeaderboards(t: Tx, day: string, uid: string | null) {
  const week = weekStart(day);
  const tierSql = t`(SELECT m.tier FROM memberships m WHERE m.user_id = a.user_id AND m.period_end > NOW() AND m.status <> 'refunded' ORDER BY (m.tier = 'vip') DESC LIMIT 1)`;
  const daily = await t`SELECT a.user_id, u.username, u.avatar, u.staff, ${tierSql} AS tier, a.score, a.correct FROM trivia_attempts a JOIN users u USING (user_id)
                        WHERE a.day = ${day} AND a.finished_at IS NOT NULL AND u.risk_flag IS NULL
                        ORDER BY a.score DESC, a.finished_at LIMIT 10`;
  const weekly = await t`SELECT a.user_id, u.username, u.avatar, u.staff, ${tierSql} AS tier, SUM(a.score)::int AS score, COUNT(*)::int AS days FROM trivia_attempts a JOIN users u USING (user_id)
                         WHERE a.day >= ${week} AND a.day <= ${day} AND a.finished_at IS NOT NULL AND u.risk_flag IS NULL
                         GROUP BY a.user_id, u.username, u.avatar, u.staff ORDER BY score DESC, MIN(a.finished_at) LIMIT 10`;
  const strip = (r: any) => ({ username: r.username, avatar: r.avatar, tier: r.tier || null, staff: r.staff || null, score: r.score, correct: r.correct, days: r.days, me: uid !== null && String(r.user_id) === uid });
  return { daily: daily.map(strip), weekly: weekly.map(strip), week, prizes: TRIVIA.weekly_prizes, min_players: TRIVIA.weekly_min_players };
}

async function triviaStreak(t: Tx, uid: string, day: string) {
  const days = new Set((await t`SELECT day::text AS d FROM trivia_attempts WHERE user_id = ${uid} AND finished_at IS NOT NULL AND day > ${day}::date - 400`).map((r: any) => r.d));
  let d = days.has(day) ? day : addDays(day, -1), n = 0;
  while (days.has(d)) { n++; d = addDays(d, -1); }
  return n;
}

export async function triviaState(t: Tx, uid: string | null) {
  const day = await today(t);
  const ids = await questionSet(t, day);
  const qs = await t`SELECT id, category, difficulty FROM trivia_questions WHERE id = ANY(${ids}::int[])`;
  const meta = ids.map((id) => qs.find((q: any) => q.id === id)).map((q: any) => ({ category: q?.category, difficulty: q?.difficulty }));
  let attempt: any = null, streak = 0;
  if (uid) {
    const [a] = await t`SELECT idx, correct, score, best_streak, answers, coins, xp, finished_at FROM trivia_attempts WHERE user_id = ${uid} AND day = ${day}`;
    if (a) attempt = { answered: a.answers.length, correct: a.correct, score: a.score, best_streak: a.best_streak, finished: !!a.finished_at,
                       rewards: a.finished_at ? { coins: num(a.coins), xp: a.xp } : null };
    streak = await triviaStreak(t, uid, day);
  }
  return { day, questions: TRIVIA.questions, time_limit: TRIVIA.time_limit, sets: meta, categories: TRIVIA_CATEGORIES,
           attempt, streak, resets_in: secondsUntil(addDays(day, 1)),
           rewards: { coins_per_correct: TRIVIA.coins_per_correct, perfect_bonus: TRIVIA.perfect_bonus_coins, xp_per_correct: TRIVIA.xp_per_correct },
           leaderboard: await triviaLeaderboards(t, day, uid) };
}

async function finishTrivia(t: Tx, uid: string, day: string, a: any) {
  const coins = TRIVIA.coins_per_correct * a.correct + (a.correct === TRIVIA.questions ? TRIVIA.perfect_bonus_coins : 0);
  const xp = TRIVIA.xp_participation + TRIVIA.xp_per_correct * a.correct;
  const done = await t`UPDATE trivia_attempts SET finished_at = NOW(), served_at = NULL, coins = ${coins}, xp = ${xp}
                       WHERE user_id = ${uid} AND day = ${day} AND finished_at IS NULL RETURNING user_id`;
  if (!done.length) return null;
  if (coins > 0) await creditCoins(t, uid, D(coins), `trivia:${day}`, false);
  await addXp(t, uid, xp);
  await markActive(t, uid);
  return { coins, xp };
}

/** Serves the current question (starting the timer once). A question left too long counts as a miss. */
export async function triviaNext(t: Tx, uid: string) {
  const day = await today(t);
  const ids = await questionSet(t, day);
  await t`INSERT INTO trivia_attempts (user_id, day) VALUES (${uid}, ${day}) ON CONFLICT DO NOTHING`;
  for (let guard = 0; guard < TRIVIA.questions + 1; guard++) {
    const [a] = await t`SELECT *, EXTRACT(EPOCH FROM (NOW() - served_at))::float AS elapsed FROM trivia_attempts
                        WHERE user_id = ${uid} AND day = ${day} FOR UPDATE`;
    if (a.finished_at) throw new GameError("You've finished today's trivia. New questions at 00:00 UTC.", 409);
    if (a.idx >= ids.length) { await finishTrivia(t, uid, day, a); throw new GameError("You've finished today's trivia.", 409); }
    if (a.served_at && a.elapsed > TRIVIA.time_limit + TRIVIA.grace) {
      // timed out: record a miss and move on
      const [n] = await t`UPDATE trivia_attempts SET answers = array_append(answers, -1::smallint), idx = idx + 1, streak = 0, served_at = NULL
                          WHERE user_id = ${uid} AND day = ${day} RETURNING *`;
      if (n.idx >= ids.length) {
        const rewards = await finishTrivia(t, uid, day, n);
        return { done: true, timed_out: true, score: n.score, correct: n.correct, rewards };
      }
      continue;
    }
    let elapsed = a.elapsed || 0;
    if (!a.served_at) { await t`UPDATE trivia_attempts SET served_at = NOW() WHERE user_id = ${uid} AND day = ${day}`; elapsed = 0; }
    const qid = ids[a.idx];
    const [q] = await t`SELECT id, category, difficulty, question, choices FROM trivia_questions WHERE id = ${qid}`;
    const perm = await permutation(uid, day, qid);
    return { done: false, idx: a.idx, of: ids.length, category: q.category, difficulty: q.difficulty, question: q.question,
             choices: perm.map((i) => q.choices[i]), time_limit: TRIVIA.time_limit,
             remaining: Math.max(0, Math.round((TRIVIA.time_limit - elapsed) * 10) / 10), score: a.score, streak: a.streak };
  }
  throw new GameError("Trivia is busy, try again", 409);
}

export async function triviaAnswer(t: Tx, uid: string, idx: number, choice: number) {
  const day = await today(t);
  const ids = await questionSet(t, day);
  const [a] = await t`SELECT *, EXTRACT(EPOCH FROM (NOW() - served_at))::float AS elapsed FROM trivia_attempts
                      WHERE user_id = ${uid} AND day = ${day} FOR UPDATE`;
  if (!a) throw new GameError("Start today's trivia first", 409);
  if (a.finished_at) throw new GameError("You've finished today's trivia", 409);
  if (!Number.isInteger(idx) || idx !== a.idx) throw new GameError("That question was already answered", 409);
  if (!a.served_at) throw new GameError("Open the question first", 409);
  const qid = ids[a.idx];
  const [q] = await t`SELECT difficulty, answer FROM trivia_questions WHERE id = ${qid}`;
  const perm = await permutation(uid, day, qid);
  const timedOut = a.elapsed > TRIVIA.time_limit + TRIVIA.grace;
  const original = Number.isInteger(choice) && choice >= 0 && choice <= 3 ? perm[choice] : -1;
  const correct = !timedOut && original === q.answer;
  const left = Math.max(0, TRIVIA.time_limit - a.elapsed);
  const points = correct ? 100 * q.difficulty + Math.floor((50 * left) / TRIVIA.time_limit) + 20 * a.streak : 0;
  const streak = correct ? a.streak + 1 : 0;
  const [n] = await t`UPDATE trivia_attempts SET answers = array_append(answers, ${timedOut ? -1 : original}::smallint), idx = idx + 1,
                        correct = correct + ${correct ? 1 : 0}, score = score + ${points}, streak = ${streak},
                        best_streak = GREATEST(best_streak, ${streak}), served_at = NULL
                      WHERE user_id = ${uid} AND day = ${day} RETURNING *`;
  const done = n.idx >= ids.length;
  const rewards = done ? await finishTrivia(t, uid, day, n) : null;
  return { correct, timed_out: timedOut, correct_choice: perm.indexOf(q.answer), points, score: n.score, streak, correct_total: n.correct,
           done, rewards };
}

/** Weekly trivia championship: top 3 of each finished week get test $FORGE from the trivia pool (once). */
export async function closeTriviaWeeks(t: Tx) {
  await ensurePools(t);
  const current = weekStart(await today(t));
  const weeks = await t`SELECT DISTINCT date_trunc('week', day)::date::text AS w FROM trivia_attempts
                        WHERE day < ${current} AND finished_at IS NOT NULL
                          AND date_trunc('week', day)::date NOT IN (SELECT week FROM trivia_weekly_paid) ORDER BY 1 LIMIT 8`;
  const out: any[] = [];
  for (const { w } of weeks) {
    const ranked = await t`SELECT a.user_id, SUM(a.score)::int AS score FROM trivia_attempts a JOIN users u USING (user_id)
                           WHERE a.day >= ${w} AND a.day < ${w}::date + 7 AND a.finished_at IS NOT NULL AND u.risk_flag IS NULL
                           GROUP BY a.user_id ORDER BY score DESC, MIN(a.finished_at) LIMIT ${TRIVIA.weekly_prizes.length}`;
    const [{ n }] = await t`SELECT COUNT(DISTINCT user_id)::int AS n FROM trivia_attempts WHERE day >= ${w} AND day < ${w}::date + 7 AND finished_at IS NOT NULL`;
    const pay = n >= TRIVIA.weekly_min_players;
    if (!ranked.length) { out.push({ week: w, players: n, paid: 0 }); continue; }
    let paid = 0;
    for (let i = 0; i < ranked.length; i++) {
      const r = ranked[i];
      const ins = await t`INSERT INTO trivia_weekly_paid (week, user_id, rank, score) VALUES (${w}, ${r.user_id}, ${i + 1}, ${r.score})
                          ON CONFLICT DO NOTHING RETURNING user_id`;
      if (!ins.length || !pay) continue;
      const amt = await payFromPool(t, "trivia", String(r.user_id), TRIVIA.weekly_prizes[i], `trivia_week:${w}`);
      if (amt.gt(0)) { await t`UPDATE trivia_weekly_paid SET amount = ${amt.toString()} WHERE week = ${w} AND user_id = ${r.user_id}`; paid++; }
    }
    out.push({ week: w, players: n, paid });
  }
  return out;
}

// ── personal goals ───────────────────────────────────────────────────────
export const GOAL_TEMPLATES: Record<string, { label: string; metric: string; min: number; max: number; beat?: string }> = {
  plays: { label: "Play {n} games this week", metric: "plays_week", min: 5, max: 200 },
  daily_days: { label: "Finish the daily challenge on {n} days", metric: "daily_days_week", min: 1, max: 7 },
  trivia_days: { label: "Finish trivia on {n} days", metric: "trivia_days_week", min: 1, max: 7 },
  pbs: { label: "Set {n} personal bests", metric: "pb_week", min: 1, max: 20 },
  snake_score: { label: "Score {n}+ in a verified Snake run", metric: "best_snake", min: 50, max: 100000, beat: "best_snake" },
  tetris_score: { label: "Score {n}+ in a verified Tetris run", metric: "best_tetris", min: 100, max: 1000000, beat: "best_tetris" },
  shooter_score: { label: "Score {n}+ in a verified Shooter run", metric: "best_shooter", min: 100, max: 1000000, beat: "best_shooter" },
};
const GOAL_XP = 40, GOAL_SLOTS = 3, GOAL_SLOTS_MEMBER = 5;
const goalSlots = async (t: Tx, uid: string) => (tierRank((await activeTier(t, uid)).tier) >= 1 ? GOAL_SLOTS_MEMBER : GOAL_SLOTS);

async function goalsView(t: Tx, uid: string, f: Record<string, number>, week: string) {
  const rows = await t`SELECT * FROM personal_goals WHERE user_id = ${uid} AND week = ${week} ORDER BY id`;
  const items = [];
  for (const g of rows) {
    const tpl = GOAL_TEMPLATES[g.template];
    if (!tpl) continue;
    const value = f[tpl.metric] || 0;
    let completed = !!g.completed_at, justDone = false;
    if (!completed && value >= g.target) {
      const upd = await t`UPDATE personal_goals SET completed_at = NOW(), xp = ${GOAL_XP} WHERE id = ${g.id} AND completed_at IS NULL RETURNING id`;
      if (upd.length) { await addXp(t, uid, GOAL_XP); completed = justDone = true; }
    }
    items.push({ id: Number(g.id), template: g.template, title: tpl.label.replace("{n}", Number(g.target).toLocaleString("en-US")), target: g.target,
                 progress: Math.min(g.target, value), completed, just_completed: justDone, xp: GOAL_XP });
  }
  const slots = await goalSlots(t, uid);
  return { items, slots, slots_left: Math.max(0, slots - rows.length), xp_each: GOAL_XP,
           templates: Object.entries(GOAL_TEMPLATES).map(([id, v]) => ({ id, label: v.label, min: v.beat ? Math.max(v.min, (f[v.beat] || 0) + 1) : v.min, max: v.max })) };
}

export async function setGoal(t: Tx, uid: string, template: string, target: number) {
  const tpl = GOAL_TEMPLATES[template];
  if (!tpl) throw new GameError("Unknown goal");
  target = Math.trunc(Number(target));
  const { f, week } = await facts(t, uid);
  const min = tpl.beat ? Math.max(tpl.min, (f[tpl.beat] || 0) + 1) : tpl.min;
  if (!(target >= min && target <= tpl.max)) throw new GameError(`Pick a target between ${min.toLocaleString("en-US")} and ${tpl.max.toLocaleString("en-US")}`, 422);
  const [{ n }] = await t`SELECT COUNT(*)::int AS n FROM personal_goals WHERE user_id = ${uid} AND week = ${week}`;
  const slots = await goalSlots(t, uid);
  if (n >= slots) throw new GameError(`You can set ${slots} goals a week${slots === GOAL_SLOTS ? " (5 with Arcade Plus)" : ""}`, 409);
  const ins = await t`INSERT INTO personal_goals (user_id, template, target, week) VALUES (${uid}, ${template}, ${target}, ${week})
                      ON CONFLICT DO NOTHING RETURNING id`;
  if (!ins.length) throw new GameError("You already have that goal this week", 409);
  return goalsView(t, uid, f, week);
}

export async function removeGoal(t: Tx, uid: string, id: number) {
  const del = await t`DELETE FROM personal_goals WHERE id = ${id} AND user_id = ${uid} AND completed_at IS NULL RETURNING id`;
  if (!del.length) throw new GameError("Goal not found or already completed", 404);
  const { f, week } = await facts(t, uid);
  return goalsView(t, uid, f, week);
}

// ── community goals ──────────────────────────────────────────────────────
export const COMMUNITY_METRICS: Record<string, string> = {
  games_played: "Games played", trivia_answers: "Trivia questions answered", personal_bests: "Personal bests set", qualified_players: "New players who stuck around",
};

export async function ensureCommunity(t: Tx) {
  await ensurePools(t);
  const [r] = await t`SELECT EXISTS (SELECT 1 FROM community_goals) AS e`;
  if (r.e) return;
  await t`INSERT INTO community_goals (id, title, descr, metric, target, starts_at, ends_at, pool_id, forge_total, per_user_cap, coins, xp, min_contribution, daily_cap)
          VALUES ('s2-kickoff', 'Season 2 kick-off', 'Play 2,000 games together before the end of January.', 'games_played', 2000,
                  NOW(), '2027-01-31T23:59:59Z', 'community', 100, 5, 300, 100, 10, 40) ON CONFLICT DO NOTHING`;
}

/** Per-player contributions in the goal window. Daily caps stop a single account (or bot) carrying the total. */
async function contributions(t: Tx, g: any) {
  const s = g.starts_at, e = new Date(Math.min(new Date(g.ends_at).getTime(), Date.now() + 1000)), cap = g.daily_cap;
  if (g.metric === "games_played") {
    return await t`WITH p AS (SELECT user_id, played_at::date AS d FROM game_stats WHERE played_at >= ${s} AND played_at < ${e}
                              UNION ALL SELECT user_id, finished_at::date FROM runs WHERE status = 'verified' AND finished_at >= ${s} AND finished_at < ${e}),
                        c AS (SELECT user_id, d, LEAST(COUNT(*), ${cap}) AS n FROM p GROUP BY user_id, d)
                   SELECT c.user_id, SUM(c.n)::int AS contribution, COUNT(*)::int AS days FROM c JOIN users u USING (user_id)
                   WHERE u.risk_flag IS NULL GROUP BY c.user_id`;
  }
  if (g.metric === "trivia_answers") {
    return await t`SELECT a.user_id, SUM(LEAST(cardinality(a.answers), ${cap}))::int AS contribution, COUNT(*)::int AS days
                   FROM trivia_attempts a JOIN users u USING (user_id)
                   WHERE a.started_at >= ${s} AND a.started_at < ${e} AND u.risk_flag IS NULL GROUP BY a.user_id`;
  }
  if (g.metric === "personal_bests") {
    return await t`WITH pb AS (SELECT r.user_id, r.day FROM runs r WHERE r.status = 'verified' AND r.finished_at >= ${s} AND r.finished_at < ${e} AND r.score > 0
                                 AND r.score > COALESCE((SELECT MAX(p.score) FROM runs p WHERE p.user_id = r.user_id AND p.game = r.game
                                                         AND p.status = 'verified' AND p.finished_at < r.finished_at), 0)),
                        c AS (SELECT user_id, day, LEAST(COUNT(*), ${cap}) AS n FROM pb GROUP BY user_id, day)
                   SELECT c.user_id, SUM(c.n)::int AS contribution, COUNT(*)::int AS days FROM c JOIN users u USING (user_id)
                   WHERE u.risk_flag IS NULL GROUP BY c.user_id`;
  }
  if (g.metric === "qualified_players") {
    // a new account counts once it has played on 2+ days and at least 5 games
    return await t`SELECT u.user_id, 1 AS contribution, (SELECT COUNT(*) FROM user_activity a WHERE a.user_id = u.user_id)::int AS days
                   FROM users u WHERE u.created_at >= ${s} AND u.created_at < ${e} AND u.risk_flag IS NULL
                     AND (SELECT COUNT(*) FROM user_activity a WHERE a.user_id = u.user_id) >= 2
                     AND ((SELECT COUNT(*) FROM game_stats gs WHERE gs.user_id = u.user_id) + (SELECT COUNT(*) FROM runs r WHERE r.user_id = u.user_id AND r.status = 'verified')) >= 5`;
  }
  return [];
}

function goalView(g: any, rows: any[], uid: string | null) {
  const progress = rows.reduce((a, r) => a + r.contribution, 0);
  const mine = uid ? rows.find((r) => String(r.user_id) === uid) : null;
  return { id: g.id, title: g.title, desc: g.descr, metric: g.metric, metric_label: COMMUNITY_METRICS[g.metric] || g.metric,
           target: Number(g.target), progress, pct: Math.min(100, Math.round((progress * 1000) / Number(g.target)) / 10),
           participants: rows.length, starts_at: g.starts_at, ends_at: g.ends_at,
           ends_in: Math.max(0, Math.floor((new Date(g.ends_at).getTime() - Date.now()) / 1000)), status: g.status,
           reward: { pool_forge: num(g.forge_total), per_user_cap: num(g.per_user_cap), coins: g.coins, xp: g.xp, min_contribution: g.min_contribution },
           my_contribution: mine ? mine.contribution : 0, sponsored: !!g.campaign_id, result: g.result };
}

export async function communityView(t: Tx, uid: string | null) {
  await ensureCommunity(t);
  const goals = await t`SELECT * FROM community_goals WHERE status <> 'cancelled' AND (status = 'active' OR ends_at > NOW() - INTERVAL '14 days')
                        AND starts_at <= NOW() ORDER BY (status = 'active') DESC, ends_at LIMIT 6`;
  const out = [];
  for (const g of goals) out.push(goalView(g, await contributions(t, g), uid));
  return out;
}

/** Ends goals whose window has closed and pays eligible contributors once (idempotent per goal and player). */
export async function closeCommunityGoals(t: Tx) {
  await ensurePools(t);
  const due = await t`SELECT * FROM community_goals WHERE status = 'active' AND ends_at < NOW() ORDER BY ends_at LIMIT 5 FOR UPDATE SKIP LOCKED`;
  const out: any[] = [];
  for (const g of due) {
    const rows = await contributions(t, g);
    const progress = rows.reduce((a: number, r: any) => a + r.contribution, 0);
    const succeeded = progress >= Number(g.target);
    const longGoal = new Date(g.ends_at).getTime() - new Date(g.starts_at).getTime() > 2 * 86400000;
    const minAge = new Date(new Date(g.ends_at).getTime() - 3 * 86400000);
    const ages = new Map((await t`SELECT user_id, created_at FROM users WHERE user_id = ANY(${rows.map((r: any) => r.user_id)}::bigint[])`)
      .map((u: any) => [String(u.user_id), u.created_at]));
    const eligible = rows.filter((r: any) => r.contribution >= g.min_contribution && (!longGoal || r.days >= 2)
      && ages.get(String(r.user_id)) && new Date(ages.get(String(r.user_id))) <= minAge);
    const total = eligible.reduce((a: number, r: any) => a + r.contribution, 0);
    let forgePaid = D(0), paidPlayers = 0;
    if (succeeded) {
      for (const r of eligible) {
        const uid = String(r.user_id);
        const ins = await t`INSERT INTO community_rewards (goal_id, user_id, contribution, coins, xp) VALUES (${g.id}, ${uid}, ${r.contribution}, ${g.coins}, ${g.xp})
                            ON CONFLICT DO NOTHING RETURNING user_id`;
        if (!ins.length) continue;
        paidPlayers++;
        if (g.coins > 0) await creditCoins(t, uid, D(g.coins), `community:${g.id}`, false);
        if (g.xp > 0) await addXp(t, uid, g.xp);
        if (D(g.forge_total).gt(0) && total > 0) {
          let share = D(g.forge_total).mul(r.contribution).div(total);
          if (D(g.per_user_cap).gt(0)) share = Decimal_min(share, D(g.per_user_cap));
          const amt = await payFromPool(t, g.pool_id, uid, share, `goal:${g.id}`);
          if (amt.gt(0)) { forgePaid = forgePaid.plus(amt); await t`UPDATE community_rewards SET forge = ${amt.toString()} WHERE goal_id = ${g.id} AND user_id = ${uid}`; }
        }
      }
    }
    const result = { progress, participants: rows.length, eligible: eligible.length, rewarded: paidPlayers, forge_paid: forgePaid.toNumber() };
    await t`UPDATE community_goals SET status = ${succeeded ? "succeeded" : "failed"}, result = ${t.json(result)} WHERE id = ${g.id}`;
    out.push({ id: g.id, status: succeeded ? "succeeded" : "failed", ...result });
  }
  return out;
}
const Decimal_min = (a: any, b: any) => (a.lt(b) ? a : b);

// ── the Daily Arcade view ────────────────────────────────────────────────
export async function dailyArcade(t: Tx, uid: string | null) {
  const day = await today(t);
  const trivia = await triviaState(t, uid);
  const community = await communityView(t, uid);
  if (!uid) return { day, signed_in: false, resets_in: secondsUntil(addDays(day, 1)), trivia, community };
  const prog = await progress(t, uid);
  const { f, week } = await facts(t, uid);
  const goals = await goalsView(t, uid, f, week);
  const [earned] = await t`SELECT COALESCE(SUM(delta) FILTER (WHERE currency = 'coins' AND delta > 0), 0) AS coins,
                                  COALESCE(SUM(delta) FILTER (WHERE currency = 'forge' AND delta > 0), 0) AS forge
                           FROM ledger WHERE user_id = ${uid} AND created_at >= ${day}::date`;
  const runs = await t`SELECT game, COUNT(*)::int AS tries, MAX(score)::int AS best FROM runs
                       WHERE user_id = ${uid} AND day = ${day} AND mode = 'daily' AND status = 'verified' GROUP BY game`;
  const all = [...prog.missions.daily, ...prog.missions.weekly];
  return {
    day, signed_in: true, resets_in: prog.missions.daily_resets_in, weekly_resets_in: prog.missions.weekly_resets_in,
    trivia, community, quests: prog.missions, personal_goals: goals,
    challenge: { attempts: config.DAILY_ATTEMPTS, games: Object.fromEntries(runs.map((r: any) => [r.game, { tries: r.tries, best: r.best }])) },
    rewards_today: { coins: num(earned.coins), forge: num(earned.forge), quests_claimed: all.filter((m: any) => m.claimed).length,
                     quests_ready: all.filter((m: any) => m.done && !m.claimed).length, quests_total: all.length },
    streak: prog.streak, profile: prog.profile, unlocked_now: prog.unlocked_now,
  };
}

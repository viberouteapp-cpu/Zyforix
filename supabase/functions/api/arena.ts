// Arena: server-verified competitive play (port of the tested Python arena.py).
import "./zy-engines.js";
import { config } from "./config.ts";
import { D, Decimal, GameError, num, type Tx } from "./db.ts";
import { addXp, credit, creditCoins, debitCoins, grantCappedCoins, markActive, referralForgeCut, TIER_NAMES, weekStart } from "./economy.ts";

// deno-lint-ignore no-explicit-any
const Z = (globalThis as any).ZyEngines;

export const GAMES: Record<string, { tick_ms: number; max_ticks: number; par: number; coin_rate: Decimal; coin_cap: Decimal }> = {
  snake: { tick_ms: 50, max_ticks: 6000, par: 600, coin_rate: D(1), coin_cap: D(800) },
  tetris: { tick_ms: 50, max_ticks: 24000, par: 3000, coin_rate: D("0.2"), coin_cap: D(800) },
  shooter: { tick_ms: 20, max_ticks: 30000, par: 1500, coin_rate: D("0.4"), coin_cap: D(800) },
};
const MODES = new Set(["daily", "duel", "practice"]);
export const DAILY_PRIZES = [10, 6, 4, 3, 2, 1, 1, 1, 1, 1];
export const LEAGUE_PRIZES: Record<number, number[]> = { 0: [3, 2, 1], 1: [6, 4, 2], 2: [12, 8, 4], 3: [25, 15, 8], 4: [50, 30, 15] };
const GROUP_SIZE = 30, PROMOTE = 5, DEMOTE = 5;
const DUEL_COINS = { win: 200, lose: 50, tie: 100 };
// Coins wagers on duels: 0 (no wager) or STAKE_MIN..STAKE_MAX, matched by the friend who accepts; winner takes the pot.
export const STAKE_MIN = 50, STAKE_MAX = 5000;
// Quick match: base duel Coins (win/lose/tie) count for this many random matches a day; stakes are always paid
// (they only move Coins between the two players, so they can't be farmed).
export const QUICKMATCH_DAILY_REWARDS = 10, QUICKMATCH_HOURS = 24, QUICKMATCH_MAX_WAITING = 3;
function checkStake(stakeIn: unknown) {
  const stake = Number(stakeIn ?? 0);
  if (!Number.isInteger(stake) || (stake !== 0 && (stake < STAKE_MIN || stake > STAKE_MAX)))
    throw new GameError(`Wagers are ${STAKE_MIN.toLocaleString("en-US")}–${STAKE_MAX.toLocaleString("en-US")} Coins (or none)`, 422);
  return stake;
}

const today = () => new Date().toISOString().slice(0, 10);
const addDays = (day: string, n: number) => new Date(Date.parse(day + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const randU32 = () => crypto.getRandomValues(new Uint32Array(1))[0];
const token = (n: number) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n)))).replace(/\+/g, "x").replace(/\//g, "y").replace(/=+$/, "");

// ── seeds & verification ────────────────────────────────────────────
export async function dailySeed(day: string, game: string): Promise<number> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(config.DAILY_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${day}:${game}`)));
  return ((mac[0] << 24) | (mac[1] << 16) | (mac[2] << 8) | mac[3]) >>> 0;
}

export function replay(game: string, seed: number, inputs: unknown, opts?: unknown) {
  return Z.replay(game, Number(seed) >>> 0, inputs, opts) as { score: number; ticks: number; over: boolean } | null;
}

const dayStr = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d ?? "")).slice(0, 10);
/** The rules a run is played and replayed under: its own day, or for a duel the day the duel was created,
 *  so both players always meet the same rules (ZyEngines.rulesFor). */
async function ruleDay(t: Tx, day: unknown, duelId?: string | null): Promise<string> {
  if (duelId) {
    const [d] = await t`SELECT created_at FROM duels WHERE id = ${duelId}`;
    if (d) return dayStr(d.created_at);
  }
  return dayStr(day);
}
export const engineOpts = (game: string, day: string) => Z.rulesFor(game, day) ?? null;

// ── runs ─────────────────────────────────────────────────────────────
export async function startRun(t: Tx, uid: string, game: string, mode: string, duelId?: string | null, acceptStake = false) {
  if (!GAMES[game]) throw new GameError("Unknown Arena game");
  if (!MODES.has(mode)) throw new GameError("Unknown mode");
  const day = today();
  let seed: number, attemptsLeft: number | null = null;
  if (mode === "daily") {
    const [r] = await t`SELECT COUNT(*)::int AS n FROM runs WHERE user_id = ${uid} AND day = ${day} AND game = ${game} AND mode = 'daily'`;
    if (r.n >= config.DAILY_ATTEMPTS) {
      throw new GameError(`You've used all ${config.DAILY_ATTEMPTS} attempts for today's ${game[0].toUpperCase() + game.slice(1)} challenge. ` +
        "New level at 00:00 UTC — practice mode is unlimited.", 429);
    }
    seed = await dailySeed(day, game);
    attemptsLeft = config.DAILY_ATTEMPTS - r.n - 1;
  } else if (mode === "duel") {
    seed = await joinDuel(t, uid, duelId ?? null, game, acceptStake);
  } else {
    const [r] = await t`SELECT COUNT(*)::int AS n FROM runs WHERE user_id = ${uid} AND day = ${day} AND mode = 'practice'`;
    if (r.n >= 200) throw new GameError("Practice limit reached for today", 429);
    seed = randU32();
  }
  const runId = token(12);
  await t`INSERT INTO runs (id, user_id, game, mode, seed, day, duel_id) VALUES (${runId}, ${uid}, ${game}, ${mode}, ${seed}, ${day}, ${duelId ?? null})`;
  await markActive(t, uid);
  const g = GAMES[game];
  return { run_id: runId, game, mode, seed, tick_ms: g.tick_ms, max_ticks: g.max_ticks, attempts_left: attemptsLeft, duel_id: duelId ?? null,
           engine_opts: engineOpts(game, await ruleDay(t, day, duelId)) };
}

function inputsOk(inputs: unknown): boolean {
  try { return JSON.stringify(inputs).length < 200_000; } catch { return false; }
}

// ── fair-play review ────────────────────────────────────────────────
// Replay proves the inputs produce the score; it can't prove a person found them. These checks flag runs for a
// human to look at. A flagged run still counts on the board, but its prizes wait for review.
// Kept deliberately conservative: real touch input is noisy (Tetris auto-repeat alternates every 2 ticks, finger
// steering in Shooter flips direction almost every tick), so only discrete moves a person makes are rate-checked.
const MAX_MOVES_PER_SEC: Record<string, number> = { snake: 6, tetris: 8 };
export function anomalies(game: string, score: number, ticks: number, inputs: unknown): string[] {
  const g = GAMES[game], flags: string[] = [];
  const rle = Array.isArray(inputs) ? inputs as [number, number][] : [];
  const secs = (ticks * g.tick_ms) / 1000;
  if (MAX_MOVES_PER_SEC[game] && secs >= 20) {
    // Snake: every non-zero entry is one swipe/turn. Tetris: count rotate and hard-drop presses only (not held moves).
    const moves = game === "snake" ? rle.filter((p) => p[0] !== 0).length
                                   : rle.filter((p) => (p[0] & (Z.IN.ROTATE | Z.IN.DROP)) !== 0).length;
    if (moves / secs > MAX_MOVES_PER_SEC[game]) flags.push("move_rate");
  }
  if (score >= g.par * 3) flags.push("exceptional_score");
  return flags;
}

/** Why a prize for this player should wait for review, or null to pay now. */
async function holdWhy(t: Tx, uid: string, amount: Decimal, runIds: string[] = []): Promise<string | null> {
  const [u] = await t`SELECT risk_flag FROM users WHERE user_id = ${uid}`;
  if (u?.risk_flag) return `account flagged: ${u.risk_flag}`;
  if (runIds.length) {
    const flagged = await t`SELECT id, flags FROM runs WHERE id = ANY(${runIds}) AND review = 'pending'`;
    if (flagged.length) return `run under review (${flagged.flatMap((r: any) => r.flags).join(", ")})`;
  }
  if (amount.gte(config.PRIZE_HOLD_AT)) return `large prize (≥ ${config.PRIZE_HOLD_AT})`;
  return null;
}
async function payOrHold(t: Tx, uid: string, amount: Decimal, reason: string, runIds: string[] = []): Promise<"paid" | "held"> {
  const why = await holdWhy(t, uid, amount, runIds);
  if (why) {
    await t`INSERT INTO prize_holds (user_id, run_id, amount, reason, why) VALUES (${uid}, ${runIds[0] ?? null}, ${amount.toString()}, ${reason}, ${why})
            ON CONFLICT (reason) DO NOTHING`;
    return "held";
  }
  await credit(t, uid, amount, reason);
  await referralForgeCut(t, uid, amount);
  return "paid";
}

export async function reviewQueue(t: Tx) {
  const runs = await t`SELECT r.id, r.day, r.game, r.mode, r.score, r.ticks, r.flags, u.username, r.user_id::text AS user_id,
                              (r.finished_at - r.started_at)::text AS duration
                       FROM runs r JOIN users u USING (user_id) WHERE r.review = 'pending' ORDER BY r.finished_at DESC LIMIT 100`;
  const holds = await t`SELECT h.id, h.user_id::text AS user_id, u.username, h.amount, h.reason, h.why, h.run_id, h.created_at
                        FROM prize_holds h JOIN users u USING (user_id) WHERE h.status = 'held' ORDER BY h.created_at LIMIT 100`;
  return { runs, holds: holds.map((h: any) => ({ ...h, amount: num(h.amount) })), hold_at: config.PRIZE_HOLD_AT.toNumber() };
}
export async function clearRun(t: Tx, runId: string) {
  const [r] = await t`UPDATE runs SET review = 'cleared' WHERE id = ${runId} AND review = 'pending' RETURNING id`;
  if (!r) throw new GameError("No pending review for that run", 404);
  return { ok: true, run: runId };
}
export async function decideHold(t: Tx, id: number, action: string, actor: string) {
  if (action !== "pay" && action !== "forfeit") throw new GameError("action must be pay or forfeit");
  const [h] = await t`SELECT * FROM prize_holds WHERE id = ${id} FOR UPDATE`;
  if (!h || h.status !== "held") throw new GameError("Hold not found or already decided", 404);
  if (action === "pay") {
    if (h.run_id) {
      const [r] = await t`SELECT review FROM runs WHERE id = ${h.run_id}`;
      if (r?.review === "pending") throw new GameError("Clear or reject the run first");
      if (r?.review === "rejected") throw new GameError("The run was rejected; forfeit this prize");
    }
    const uid = String(h.user_id), amount = D(h.amount);
    await credit(t, uid, amount, h.reason);
    await referralForgeCut(t, uid, amount);
  }
  await t`UPDATE prize_holds SET status = ${action === "pay" ? "paid" : "forfeited"}, decided_by = ${actor}, decided_at = NOW() WHERE id = ${id}`;
  return { ok: true, id, status: action === "pay" ? "paid" : "forfeited" };
}

export async function finishRun(txf: <T>(fn: (t: Tx) => Promise<T>) => Promise<T>, uid: string, runId: string, inputs: unknown, claimed: number) {
  const run = await txf(async (t) => (await t`SELECT *, EXTRACT(EPOCH FROM (NOW() - started_at)) * 1000 AS elapsed_ms FROM runs
                                              WHERE id = ${runId} AND user_id = ${uid}`)[0]);
  if (!run) throw new GameError("Run not found", 404);
  if (run.status !== "started") throw new GameError("This run was already submitted", 409);
  const g = GAMES[run.game];
  let result: ReturnType<typeof replay> = null, reason: string | null = null;
  const opts = engineOpts(run.game, await txf((t) => ruleDay(t, run.day, run.duel_id)));
  try { result = replay(run.game, Number(run.seed), inputs, opts ?? undefined); } catch { result = null; }
  const elapsed = Number(run.elapsed_ms);
  if (!result) reason = "unreadable_inputs";
  else if (Math.trunc(Number(claimed)) !== result.score) reason = "score_mismatch";
  else if (elapsed < result.ticks * g.tick_ms * 0.8 - 3000) reason = "too_fast";
  else if (elapsed > g.max_ticks * g.tick_ms * 1.5 + 15 * 60 * 1000) reason = "expired";

  return txf(async (t) => {
    const [cur] = await t`SELECT status FROM runs WHERE id = ${runId} FOR UPDATE`;
    if (cur.status !== "started") throw new GameError("This run was already submitted", 409);
    if (reason) {
      await t`UPDATE runs SET status = 'rejected', reason = ${reason}, inputs = ${inputsOk(inputs) ? t.json(inputs as any) : null}, finished_at = NOW(),
              score = ${result?.score ?? null}, ticks = ${result?.ticks ?? null} WHERE id = ${runId}`;
      console.warn(`run ${runId} rejected: ${reason} (claimed ${claimed}, replay ${JSON.stringify(result)})`);
      return { status: "rejected", reason, message: "This run couldn't be verified, so it doesn't count. If you think it's a mistake, contact support." };
    }
    const { score, ticks } = result!;
    const out: any = { status: "verified", score, game: run.game, mode: run.mode };
    const flags = run.mode === "practice" ? [] : anomalies(run.game, score, ticks, inputs);
    if (run.mode !== "practice" && score > 0) {
      // The same input sequence from another player on the same seed means a shared, pre-planned solution.
      const dup = await t`SELECT 1 FROM runs WHERE day = ${run.day} AND game = ${run.game} AND user_id <> ${uid} AND status = 'verified'
                          AND md5(inputs::text) = md5(${t.json(inputs as any)}::jsonb::text) LIMIT 1`;
      if (dup.length) flags.push("duplicate_inputs");
    }
    let coins = Decimal.min(g.coin_cap, D(score).mul(g.coin_rate).toDecimalPlaces(0));
    if (run.mode === "practice") [coins] = await grantCappedCoins(t, uid, coins, `arena_practice:${run.game}`);
    else if (run.mode === "daily") await creditCoins(t, uid, coins, `arena_daily:${run.game}`);
    else coins = D(0);
    const [level, xp] = await addXp(t, uid, 10 + Math.min(90, Math.floor(score * 100 / g.par)));
    await t`UPDATE runs SET status = 'verified', score = ${score}, ticks = ${ticks}, inputs = ${t.json(inputs as any)},
            coins = ${coins.toString()}, finished_at = NOW(), flags = ${flags}, review = ${flags.length ? "pending" : null} WHERE id = ${runId}`;
    if (flags.length) console.warn(`run ${runId} flagged for review: ${flags.join(", ")}`);
    Object.assign(out, { coins: num(coins), level, xp });
    if (run.mode === "daily") {
      out.daily = await recordDaily(t, uid, run, score);
      out.league = await addLeaguePoints(t, uid, run.day, run.game, score);
    } else if (run.mode === "duel") {
      out.duel = await recordDuel(t, uid, run.duel_id, score);
    }
    const [u] = await t`SELECT coins, balance FROM users WHERE user_id = ${uid}`;
    out.total_coins = num(u.coins);
    out.balance = num(u.balance);
    return out;
  });
}

// ── daily challenge ─────────────────────────────────────────────────
async function recordDaily(t: Tx, uid: string, run: any, score: number) {
  const upd = await t`INSERT INTO daily_best (day, game, user_id, score, run_id) VALUES (${run.day}, ${run.game}, ${uid}, ${score}, ${run.id})
                      ON CONFLICT (day, game, user_id) DO UPDATE SET score = EXCLUDED.score, run_id = EXCLUDED.run_id, at = NOW()
                      WHERE daily_best.score < EXCLUDED.score RETURNING score`;
  return { new_best: upd.length > 0, ...(await myDaily(t, uid, run.day, run.game)) };
}

async function myDaily(t: Tx, uid: string, day: string, game: string) {
  const [me] = await t`SELECT score, at FROM daily_best WHERE day = ${day} AND game = ${game} AND user_id = ${uid}`;
  const [p] = await t`SELECT COUNT(*)::int AS n FROM daily_best WHERE day = ${day} AND game = ${game}`;
  if (!me) return { best: null, rank: null, players: p.n };
  const [a] = await t`SELECT COUNT(*)::int AS n FROM daily_best WHERE day = ${day} AND game = ${game}
                      AND (score > ${me.score} OR (score = ${me.score} AND at < ${me.at}))`;
  return { best: me.score, rank: a.n + 1, players: p.n };
}

export async function dailyView(t: Tx, uid: string | null) {
  const day = today();
  const endsIn = Math.floor((Date.parse(addDays(day, 1) + "T00:00:00Z") - Date.now()) / 1000);
  const games: any = {};
  for (const game of Object.keys(GAMES)) {
    const top = await t`SELECT d.user_id, u.username, u.avatar, u.level, u.staff, d.score, d.run_id,
                          (SELECT m.tier FROM memberships m WHERE m.user_id = d.user_id AND m.period_end > NOW() AND m.status <> 'refunded'
                           ORDER BY (m.tier = 'vip') DESC LIMIT 1) AS tier FROM daily_best d JOIN users u USING (user_id)
                        WHERE d.day = ${day} AND d.game = ${game} ORDER BY d.score DESC, d.at LIMIT 10`;
    const entry: any = { top: top.map((r: any) => ({ username: r.username, avatar: r.avatar, level: r.level, tier: r.tier || null, staff: r.staff || null, score: r.score, run_id: r.run_id, me: String(r.user_id) === uid })) };
    if (uid) {
      const [r] = await t`SELECT COUNT(*)::int AS n FROM runs WHERE user_id = ${uid} AND day = ${day} AND game = ${game} AND mode = 'daily'`;
      entry.attempts_left = Math.max(0, config.DAILY_ATTEMPTS - r.n);
      Object.assign(entry, await myDaily(t, uid, day, game));
    } else {
      const [p] = await t`SELECT COUNT(*)::int AS n FROM daily_best WHERE day = ${day} AND game = ${game}`;
      entry.players = p.n;
    }
    games[game] = entry;
  }
  return { day, ends_in: endsIn, attempts: config.DAILY_ATTEMPTS, prizes: DAILY_PRIZES.map((p) => config.DAILY_PRIZE_SCALE.mul(p).toNumber()),
           min_players: config.MIN_DAILY_PLAYERS, games };
}

export async function payDailyPrizes(t: Tx): Promise<number> {
  let paid = 0;
  const pending = await t`SELECT DISTINCT day, game FROM daily_best WHERE day < CURRENT_DATE
                          AND (day, game) NOT IN (SELECT day, game FROM daily_paid) ORDER BY day`;
  for (const dg of pending) {
    const ins = await t`INSERT INTO daily_paid (day, game) VALUES (${dg.day}, ${dg.game}) ON CONFLICT DO NOTHING RETURNING day`;
    if (!ins.length) continue;
    const [p] = await t`SELECT COUNT(*)::int AS n FROM daily_best WHERE day = ${dg.day} AND game = ${dg.game}`;
    if (p.n < config.MIN_DAILY_PLAYERS) continue;
    const winners = await t`SELECT user_id, run_id FROM daily_best WHERE day = ${dg.day} AND game = ${dg.game} AND score > 0
                            ORDER BY score DESC, at LIMIT 10`;
    for (let i = 0; i < winners.length; i++) {
      const amount = config.DAILY_PRIZE_SCALE.mul(DAILY_PRIZES[i]);
      const w = String(winners[i].user_id);
      await payOrHold(t, w, amount, `daily_prize:${dg.day}:${dg.game}:${i + 1}`, winners[i].run_id ? [String(winners[i].run_id)] : []);
      paid++;
    }
  }
  return paid;
}

// ── leagues ──────────────────────────────────────────────────────────
async function ensureMember(t: Tx, uid: string, week: string) {
  const [m] = await t`SELECT * FROM league_members WHERE week_start = ${week} AND user_id = ${uid}`;
  if (m) return m;
  const [u] = await t`SELECT league_tier FROM users WHERE user_id = ${uid}`;
  const tier = u.league_tier;
  await t`SELECT pg_advisory_xact_lock(hashtext(${`league:${week}:${tier}`}))`;
  let [g] = await t`SELECT g.id FROM league_groups g WHERE g.week_start = ${week} AND g.tier = ${tier}
                    AND (SELECT COUNT(*) FROM league_members m WHERE m.group_id = g.id) < ${GROUP_SIZE} ORDER BY g.id LIMIT 1`;
  if (!g) [g] = await t`INSERT INTO league_groups (week_start, tier) VALUES (${week}, ${tier}) RETURNING id`;
  await t`INSERT INTO league_members (week_start, user_id, group_id, tier) VALUES (${week}, ${uid}, ${g.id}, ${tier}) ON CONFLICT DO NOTHING`;
  return (await t`SELECT * FROM league_members WHERE week_start = ${week} AND user_id = ${uid}`)[0];
}

const points = (game: string, score: number) => Math.min(1000, Math.floor(score * 1000 / GAMES[game].par));

async function addLeaguePoints(t: Tx, uid: string, day: string, game: string, score: number) {
  const week = weekStart(day);
  await ensureMember(t, uid, week);
  const pts = points(game, score);
  const [old] = await t`SELECT points FROM league_day_points WHERE user_id = ${uid} AND day = ${day} AND game = ${game} FOR UPDATE`;
  const delta = pts - (old ? old.points : 0);
  if (delta > 0) {
    await t`INSERT INTO league_day_points (user_id, day, game, points) VALUES (${uid}, ${day}, ${game}, ${pts})
            ON CONFLICT (user_id, day, game) DO UPDATE SET points = EXCLUDED.points`;
    await t`UPDATE league_members SET points = points + ${delta} WHERE week_start = ${week} AND user_id = ${uid}`;
  }
  const [m] = await t`SELECT points, tier FROM league_members WHERE week_start = ${week} AND user_id = ${uid}`;
  return { gained: Math.max(0, delta), points: m.points, tier: TIER_NAMES[m.tier] };
}

/** Public weekly league overview: the top of each tier this week (names, avatars and points only). */
export async function leagueTop(t: Tx) {
  const week = weekStart();
  const endsIn = Math.floor((Date.parse(addDays(week, 7) + "T00:00:00Z") - Date.now()) / 1000);
  const rows = await t`SELECT m.tier, m.points, u.username, u.avatar, u.level FROM league_members m JOIN users u USING (user_id)
                       WHERE m.week_start = ${week} AND m.points > 0 AND u.risk_flag IS NULL
                       ORDER BY m.tier DESC, m.points DESC, m.joined_at`;
  const [cnt] = await t`SELECT COUNT(*)::int AS n FROM league_members WHERE week_start = ${week}`;
  const tiers = TIER_NAMES.map((name, tier) => ({ tier, name, prizes: LEAGUE_PRIZES[tier],
    top: rows.filter((r: any) => r.tier === tier).slice(0, 5).map((r: any) => ({ username: r.username, avatar: r.avatar, level: r.level, points: r.points })) })).reverse();
  return { week_start: week, ends_in: endsIn, players: cnt.n, pool_cap: config.WEEKLY_FORGE_POOL.toNumber(), tiers };
}

export async function leagueView(t: Tx, uid: string) {
  const week = weekStart();
  const endsIn = Math.floor((Date.parse(addDays(week, 7) + "T00:00:00Z") - Date.now()) / 1000);
  const [u] = await t`SELECT league_tier FROM users WHERE user_id = ${uid}`;
  const tier = u.league_tier;
  const base = { week_start: week, ends_in: endsIn, tier, tier_name: TIER_NAMES[tier], tiers: TIER_NAMES, prizes: LEAGUE_PRIZES[tier],
                 promote: tier < 4 ? PROMOTE : 0, demote: tier > 0 ? DEMOTE : 0, pool_cap: config.WEEKLY_FORGE_POOL.toNumber() };
  const [m] = await t`SELECT group_id FROM league_members WHERE week_start = ${week} AND user_id = ${uid}`;
  if (!m) return { ...base, joined: false, standings: [] };
  const rows = await t`SELECT m.user_id, u.username, m.points FROM league_members m JOIN users u USING (user_id)
                       WHERE m.group_id = ${m.group_id} ORDER BY m.points DESC, m.joined_at`;
  return { ...base, joined: true, group_size: rows.length,
           standings: rows.map((r: any, i: number) => ({ rank: i + 1, username: r.username, points: r.points, me: String(r.user_id) === uid })) };
}

export async function closeLeagueWeeks(t: Tx) {
  const weeks = await t`SELECT DISTINCT week_start FROM league_groups WHERE week_start < ${weekStart()}
                        AND week_start NOT IN (SELECT week_start FROM league_paid) ORDER BY week_start`;
  const summary: Record<string, any> = {};
  for (const { week_start: wk } of weeks) {
    await t`SELECT pg_advisory_xact_lock(hashtext(${`close:${wk}`}))`;
    if ((await t`SELECT 1 FROM league_paid WHERE week_start = ${wk}`).length) continue;
    const groups = await t`SELECT id, tier FROM league_groups WHERE week_start = ${wk}`;
    const plan: [string, Decimal, number, number, number][] = [];
    let total = D(0);
    for (const g of groups) {
      const members = await t`SELECT user_id, points FROM league_members WHERE group_id = ${g.id} ORDER BY points DESC, joined_at`;
      members.forEach((m: any, rank: number) => {
        const prize = rank < 3 && m.points > 0 ? D(LEAGUE_PRIZES[g.tier][rank]) : D(0);
        total = total.plus(prize);
        let move = 0;
        if (g.tier < 4 && rank < PROMOTE && m.points > 0) move = 1;
        else if (g.tier > 0 && members.length >= 10 && rank >= members.length - DEMOTE) move = -1;
        plan.push([String(m.user_id), prize, move, g.tier, rank + 1]);
      });
    }
    const scale = total.gt(0) ? Decimal.min(1, config.WEEKLY_FORGE_POOL.div(total)) : D(1);
    for (const [uid, prize, move, tier, rank] of plan) {
      if (prize.gt(0)) {
        const amount = prize.mul(scale).toDecimalPlaces(6, Decimal.ROUND_HALF_EVEN);
        const pending = await t`SELECT id FROM runs WHERE user_id = ${uid} AND review = 'pending' AND day >= ${wk} AND day < ${addDays(wk, 7)}`;
        await payOrHold(t, uid, amount, `league_prize:${wk}:${TIER_NAMES[tier]}:${rank}`, pending.map((r: any) => String(r.id)));
      }
      if (move) await t`UPDATE users SET league_tier = GREATEST(0, LEAST(4, league_tier + ${move})) WHERE user_id = ${uid}`;
    }
    await t`INSERT INTO league_paid (week_start, scale) VALUES (${wk}, ${scale.toString()})`;
    summary[wk] = { players: plan.length, forge: total.mul(scale).toNumber(), scale: scale.toNumber() };
  }
  return summary;
}

// ── duels ────────────────────────────────────────────────────────────
export async function createDuel(t: Tx, uid: string, game: string, message?: string | null, stakeIn: unknown = 0) {
  if (!GAMES[game]) throw new GameError("Unknown Arena game");
  const stake = checkStake(stakeIn);
  const [r] = await t`SELECT COUNT(*)::int AS n FROM duels WHERE creator_id = ${uid} AND status = 'open'`;
  if (r.n >= 20) throw new GameError("You have 20 open duels — wait for some to finish", 429);
  const id = token(6);
  const msg = typeof message === "string" ? message.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 80) || null : null;
  await t`INSERT INTO duels (id, game, seed, creator_id, expires_at, message, stake) VALUES (${id}, ${game}, ${randU32()}, ${uid}, NOW() + INTERVAL '48 hours', ${msg}, ${stake})`;
  if (stake > 0) await debitCoins(t, uid, stake, `duel_stake:${id}`);   // locked until the duel ends
  return duelView(t, id, uid);
}

/** Quick match: join the oldest waiting random duel for this game and stake whose creator has already played
 *  (and isn't someone this player was matched with in the last day), or open a new one and wait. The player then
 *  plays it like any duel; an unmatched one refunds its stake when it expires. */
export async function quickMatch(t: Tx, uid: string, game: string, stakeIn: unknown) {
  if (!GAMES[game]) throw new GameError("Unknown Arena game");
  const stake = checkStake(stakeIn);
  const [d] = await t`SELECT d.id FROM duels d
    WHERE d.kind = 'random' AND d.game = ${game} AND d.stake = ${stake} AND d.status = 'open' AND d.opponent_id IS NULL
      AND d.creator_id <> ${uid} AND d.creator_score IS NOT NULL AND d.expires_at > NOW()
      AND NOT EXISTS (SELECT 1 FROM duels p WHERE p.kind = 'random' AND p.created_at > NOW() - INTERVAL '24 hours'
                      AND ((p.creator_id = d.creator_id AND p.opponent_id = ${uid}) OR (p.creator_id = ${uid} AND p.opponent_id = d.creator_id)))
    ORDER BY d.created_at LIMIT 1 FOR UPDATE SKIP LOCKED`;
  if (d) {
    if (stake > 0) await debitCoins(t, uid, stake, `duel_stake:${d.id}`);
    await t`UPDATE duels SET opponent_id = ${uid} WHERE id = ${d.id}`;
    return { matched: true, duel: await duelView(t, d.id, uid) };
  }
  const [w] = await t`SELECT COUNT(*)::int AS n FROM duels WHERE kind = 'random' AND creator_id = ${uid} AND status = 'open' AND opponent_id IS NULL`;
  if (w.n >= QUICKMATCH_MAX_WAITING) throw new GameError(`You already have ${QUICKMATCH_MAX_WAITING} quick matches waiting for an opponent`, 429);
  const id = token(6);
  await t`INSERT INTO duels (id, game, seed, creator_id, expires_at, stake, kind)
          VALUES (${id}, ${game}, ${randU32()}, ${uid}, NOW() + make_interval(hours => ${QUICKMATCH_HOURS}), ${stake}, 'random')`;
  if (stake > 0) await debitCoins(t, uid, stake, `duel_stake:${id}`);
  return { matched: false, duel: await duelView(t, id, uid) };
}

async function joinDuel(t: Tx, uid: string, duelId: string | null, game: string, acceptStake = false): Promise<number> {
  if (!duelId) throw new GameError("Missing duel");
  const [d] = await t`SELECT *, expires_at < NOW() AS expired FROM duels WHERE id = ${duelId} FOR UPDATE`;
  if (!d) throw new GameError("Duel not found", 404);
  if (d.game !== game) throw new GameError("Wrong game for this duel");
  if (d.status !== "open" || d.expired) throw new GameError("This duel is over", 410);
  if (uid !== String(d.creator_id)) {
    if (d.opponent_id === null) {
      if (d.stake > 0) {
        if (!acceptStake) throw new GameError(`This challenge has ${Number(d.stake).toLocaleString("en-US")} Coins on it — match the stake to play`, 402);
        await debitCoins(t, uid, d.stake, `duel_stake:${duelId}`);
      }
      await t`UPDATE duels SET opponent_id = ${uid} WHERE id = ${duelId}`;
    }
    else if (String(d.opponent_id) !== uid) throw new GameError("Someone already took this duel — challenge them back!", 409);
  }
  if ((await t`SELECT 1 FROM runs WHERE duel_id = ${duelId} AND user_id = ${uid}`).length) throw new GameError("You already played this duel — one attempt each", 409);
  return Number(d.seed);
}

async function recordDuel(t: Tx, uid: string, duelId: string, score: number) {
  let [d] = await t`SELECT * FROM duels WHERE id = ${duelId} FOR UPDATE`;
  const col = uid === String(d.creator_id) ? "creator_score" : "opponent_score";
  [d] = await t`UPDATE duels SET ${t(col)} = ${score} WHERE id = ${duelId} RETURNING *`;
  if (d.creator_score !== null && d.opponent_score !== null && d.status === "open") {
    const c = d.creator_score, o = d.opponent_score;
    const winner = c > o ? String(d.creator_id) : o > c ? String(d.opponent_id) : null;
    await t`UPDATE duels SET status = 'done', winner_id = ${winner} WHERE id = ${duelId}`;
    for (const p of [String(d.creator_id), String(d.opponent_id)]) {
      const reward = winner === null ? DUEL_COINS.tie : p === winner ? DUEL_COINS.win : DUEL_COINS.lose;
      if (d.kind === "random") {
        const [n] = await t`SELECT COUNT(*)::int AS n FROM duels WHERE kind = 'random' AND status = 'done' AND id <> ${duelId}
                             AND (creator_id = ${p} OR opponent_id = ${p}) AND created_at >= date_trunc('day', NOW())`;
        if (n.n >= QUICKMATCH_DAILY_REWARDS) continue;
      }
      await creditCoins(t, p, reward, `duel:${duelId}`);
    }
    if (d.stake > 0 && !d.stake_settled) {
      if (winner) await creditCoins(t, winner, d.stake * 2, `duel_pot:${duelId}`, false);       // no VIP bonus on a pot
      else for (const p of [String(d.creator_id), String(d.opponent_id)]) await creditCoins(t, p, d.stake, `duel_refund:${duelId}`, false);
      await t`UPDATE duels SET stake_settled = TRUE WHERE id = ${duelId}`;
    }
  }
  return duelView(t, duelId, uid);
}

/** Settle the stake of a duel whose 48 hours ran out before both players finished. Whoever finished a run wins the
 *  pot from a player who accepted but never finished; nobody accepted, or nobody finished: stakes go back. */
export async function settleExpiredDuel(t: Tx, duelId: string) {
  const [d] = await t`SELECT * FROM duels WHERE id = ${duelId} AND status = 'open' AND expires_at < NOW() FOR UPDATE`;
  if (!d) return;
  if (d.stake > 0 && !d.stake_settled) {
    const c = String(d.creator_id), o = d.opponent_id === null ? null : String(d.opponent_id);
    const cs = d.creator_score !== null, os = d.opponent_score !== null;
    if (o === null) await creditCoins(t, c, d.stake, `duel_refund:${duelId}`, false);
    else if (cs && !os) await creditCoins(t, c, d.stake * 2, `duel_pot:${duelId}`, false);
    else if (os && !cs) await creditCoins(t, o, d.stake * 2, `duel_pot:${duelId}`, false);
    else for (const p of [c, o]) await creditCoins(t, p, d.stake, `duel_refund:${duelId}`, false);
  }
  await t`UPDATE duels SET status = 'expired', stake_settled = TRUE WHERE id = ${duelId}`;
}
export async function settleExpiredDuels(t: Tx) {
  const rows = await t`SELECT id FROM duels WHERE status = 'open' AND expires_at < NOW() LIMIT 500`;
  for (const r of rows) await settleExpiredDuel(t, r.id);
  return rows.length;
}

export async function duelView(t: Tx, duelId: string, uid: string | null) {
  await settleExpiredDuel(t, duelId);
  const [d] = await t`SELECT d.*, c.username AS creator_name, o.username AS opponent_name, c.avatar AS creator_avatar, o.avatar AS opponent_avatar,
                             (SELECT COUNT(*)::int FROM share_events e WHERE e.kind = 'duel_view' AND e.ref = d.id) AS views, d.expires_at < NOW() AS expired
                      FROM duels d JOIN users c ON c.user_id = d.creator_id LEFT JOIN users o ON o.user_id = d.opponent_id WHERE d.id = ${duelId}`;
  if (!d) throw new GameError("Duel not found", 404);
  const done = d.status === "done";
  const creator = String(d.creator_id), opponent = d.opponent_id === null ? null : String(d.opponent_id);
  const you = uid && uid === creator ? "creator" : uid && uid === opponent ? "opponent" : null;
  const show = (score: number | null, mine: boolean) => (done || mine ? score : score === null ? null : "played");
  const winner = d.winner_id === null ? null : String(d.winner_id);
  return {
    id: d.id, game: d.game, status: d.status === "open" && d.expired ? "expired" : d.status,
    creator: d.creator_name, opponent: d.opponent_name, creator_avatar: d.creator_avatar || "ship", opponent_avatar: d.opponent_avatar || null,
    message: d.message || null, kind: d.kind || "friend", stake: Number(d.stake || 0), pot: Number(d.stake || 0) * (d.opponent_id === null ? 1 : 2),
    views: you === "creator" ? d.views : undefined, you,
    creator_score: show(d.creator_score, you === "creator"), opponent_score: show(d.opponent_score, you === "opponent"),
    winner: winner ? (winner === creator ? d.creator_name : d.opponent_name) : null,
    you_won: done ? (you !== null && winner === uid) : null,
    expires_at: new Date(d.expires_at).toISOString(),
    link_web: `${config.WEBAPP_URL}/?duel=${d.id}`,
    link_telegram: config.BOT_USERNAME ? `https://t.me/${config.BOT_USERNAME}?start=duel_${d.id}` : null,
  };
}

export async function myDuels(t: Tx, uid: string) {
  const rows = await t`SELECT id FROM duels WHERE creator_id = ${uid} OR opponent_id = ${uid} ORDER BY created_at DESC LIMIT 20`;
  const out = [];
  for (const r of rows) out.push(await duelView(t, r.id, uid));
  return out;
}

export async function getReplay(t: Tx, runId: string) {
  const [r] = await t`SELECT r.id, r.game, r.seed, r.inputs, r.score, r.day, r.mode, r.duel_id, u.username FROM runs r JOIN users u USING (user_id)
                      WHERE r.id = ${runId} AND r.status = 'verified' AND r.mode IN ('daily','duel')`;
  if (!r) throw new GameError("Replay not found", 404);
  return { ...r, seed: Number(r.seed), engine_opts: engineOpts(r.game, await ruleDay(t, r.day, r.duel_id)) };
}

export async function rejectRun(t: Tx, runId: string, why: string) {
  const [run] = await t`UPDATE runs SET status = 'rejected', reason = ${("admin:" + why).slice(0, 200)}, review = 'rejected'
                        WHERE id = ${runId} AND status = 'verified' RETURNING *`;
  if (!run) throw new GameError("Verified run not found", 404);
  await t`UPDATE prize_holds SET status = 'forfeited', decided_by = 'run rejected', decided_at = NOW() WHERE run_id = ${runId} AND status = 'held'`;
  if (run.mode === "daily") {
    const uid = String(run.user_id);
    await t`DELETE FROM daily_best WHERE day = ${run.day} AND game = ${run.game} AND user_id = ${uid}`;
    const [nxt] = await t`SELECT id, score FROM runs WHERE user_id = ${uid} AND day = ${run.day} AND game = ${run.game}
                          AND mode = 'daily' AND status = 'verified' ORDER BY score DESC, finished_at LIMIT 1`;
    if (nxt) await t`INSERT INTO daily_best (day, game, user_id, score, run_id) VALUES (${run.day}, ${run.game}, ${uid}, ${nxt.score}, ${nxt.id})`;
    const newPts = nxt ? points(run.game, nxt.score) : 0;
    const [old] = await t`SELECT points FROM league_day_points WHERE user_id = ${uid} AND day = ${run.day} AND game = ${run.game}`;
    if (old) {
      await t`UPDATE league_day_points SET points = ${newPts} WHERE user_id = ${uid} AND day = ${run.day} AND game = ${run.game}`;
      await t`UPDATE league_members SET points = points - ${old.points - newPts} WHERE week_start = ${weekStart(run.day)} AND user_id = ${uid}`;
    }
  }
  return { ok: true, run: runId };
}

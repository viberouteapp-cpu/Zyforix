// Player progression: missions, achievements, streaks, profile cosmetics.
// Everything is derived on the server from recorded play (verified Arena runs, duels, leagues,
// activity days and arcade score submissions). Rewards are XP and Coins only, never $FORGE,
// and every grant is idempotent through a primary key (mission_claims / user_achievements).
import { D, GameError, num, type Tx } from "./db.ts";
import { addXp, creditCoins, TIER_NAMES, weekStart } from "./economy.ts";

const PUZZLES = ["minesweeper", "memory", "scramble", "numguess", "mathblitz", "simon"];

type Facts = Record<string, number>;

export const MISSIONS = {
  daily: [
    { id: "d_variety", title: "Arcade tour", desc: "Play 3 different games", goal: 3, key: "games_today", coins: 150, xp: 30 },
    { id: "d_challenge", title: "Daily challenger", desc: "Finish today's Arena challenge in any game", goal: 1, key: "daily_runs_today", coins: 150, xp: 40 },
    { id: "d_best", title: "Beat yourself", desc: "Set a new personal best in an Arena game", goal: 1, key: "pb_today", coins: 200, xp: 40 },
    { id: "d_puzzle", title: "Brain warm-up", desc: "Finish a puzzle or brain game", goal: 1, key: "puzzles_today", coins: 100, xp: 20 },
  ],
  weekly: [
    { id: "w_regular", title: "Arena regular", desc: "Play the daily challenge on 5 different days", goal: 5, key: "daily_days_week", coins: 800, xp: 150 },
    { id: "w_duel", title: "Duelist", desc: "Win a duel", goal: 1, key: "duel_wins_week", coins: 400, xp: 80 },
    { id: "w_grinder", title: "Marathon", desc: "Play 20 games", goal: 20, key: "plays_week", coins: 600, xp: 100 },
    { id: "w_points", title: "League contender", desc: "Earn 1,500 league points", goal: 1500, key: "league_points", coins: 600, xp: 120 },
  ],
} as const;

// coins > 0 only where the fact comes from verified server data (runs, duels, leagues, activity).
export const ACHIEVEMENTS = [
  { id: "first_game", title: "First Game", desc: "Play your first game", icon: "star", key: "plays_total", goal: 1, coins: 0, xp: 20 },
  { id: "explorer", title: "Arcade Explorer", desc: "Play 8 different games", icon: "gem", key: "distinct_games", goal: 8, coins: 0, xp: 80 },
  { id: "snake_master", title: "Snake Master", desc: "Score 600+ in a verified Snake run", icon: "apple", key: "best_snake", goal: 600, coins: 400, xp: 100 },
  { id: "tetris_architect", title: "Block Architect", desc: "Score 3,000+ in a verified Tetris run", icon: "coin", key: "best_tetris", goal: 3000, coins: 400, xp: 100 },
  { id: "shooter_ace", title: "Starfighter Ace", desc: "Score 1,500+ in a verified Shooter run", icon: "ship", key: "best_shooter", goal: 1500, coins: 400, xp: 100 },
  { id: "puzzle_champ", title: "Puzzle Champion", desc: "Clear 5 Minesweeper boards", icon: "bolt", key: "mines_cleared", goal: 5, coins: 0, xp: 60 },
  { id: "reflexes", title: "Perfect Reaction", desc: "React in under 200 ms", icon: "bolt", key: "reaction_sub200", goal: 1, coins: 0, xp: 60 },
  { id: "daily_challenger", title: "Daily Challenger", desc: "Play the daily challenge on 7 different days", icon: "star", key: "daily_days", goal: 7, coins: 500, xp: 120 },
  { id: "top_ten", title: "Podium Hunter", desc: "Finish a day in the top 10", icon: "coin", key: "top10_finishes", goal: 1, coins: 500, xp: 150 },
  { id: "league_climber", title: "League Climber", desc: "Get promoted out of Bronze", icon: "gem", key: "league_tier", goal: 1, coins: 500, xp: 150 },
  { id: "diamond", title: "Diamond Hands", desc: "Reach the Diamond league", icon: "gem", key: "league_tier", goal: 4, coins: 2000, xp: 500 },
  { id: "duel_victor", title: "Duel Victor", desc: "Win a duel", icon: "ship", key: "duel_wins", goal: 1, coins: 200, xp: 60 },
  { id: "duel_legend", title: "Duel Legend", desc: "Win 10 duels", icon: "ship", key: "duel_wins", goal: 10, coins: 1000, xp: 250 },
  { id: "consistency", title: "Consistency Champion", desc: "Reach a 7-day streak", icon: "star", key: "best_streak", goal: 7, coins: 500, xp: 150 },
];

export const AVATARS = ["ship", "squid", "crab", "saucer", "tank", "star", "gem", "coin", "apple", "rock"];

function addDays(day: string, n: number) { return new Date(Date.parse(day + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10); }

/** Streak with forgiveness: one missed day is bridged per 7 days of streak (min 1), so a single gap doesn't reset you. */
export function computeStreak(days: string[], today: string) {
  const set = new Set(days);
  let d = set.has(today) ? today : addDays(today, -1);
  if (!set.has(d)) return { current: 0, bridged: 0, alive: false };
  let streak = 0, bridged = 0;
  for (let guard = 0; guard < 400; guard++) {
    if (set.has(d)) { streak++; d = addDays(d, -1); continue; }
    const older = addDays(d, -1);
    if (set.has(older) && bridged < 1 + Math.floor(streak / 7)) { bridged++; d = older; continue; }
    break;
  }
  return { current: streak, bridged, alive: true, played_today: set.has(today) };
}

async function facts(t: Tx, uid: string): Promise<{ f: Facts; streak: ReturnType<typeof computeStreak>; today: string; week: string }> {
  const [{ today }] = await t`SELECT CURRENT_DATE::text AS today`;
  const week = weekStart(today);
  const [r] = await t`
    WITH plays AS (
      SELECT game, played_at::date AS day FROM game_stats WHERE user_id = ${uid}
      UNION ALL SELECT game, day FROM runs WHERE user_id = ${uid} AND status = 'verified'
    )
    SELECT
      (SELECT COUNT(*) FROM plays)::int AS plays_total,
      (SELECT COUNT(DISTINCT game) FROM plays)::int AS distinct_games,
      (SELECT COUNT(DISTINCT game) FROM plays WHERE day = ${today})::int AS games_today,
      (SELECT COUNT(*) FROM plays WHERE day >= ${week})::int AS plays_week,
      (SELECT COUNT(*) FROM runs WHERE user_id = ${uid} AND mode = 'daily' AND status = 'verified' AND day = ${today})::int AS daily_runs_today,
      (SELECT COUNT(DISTINCT day) FROM runs WHERE user_id = ${uid} AND mode = 'daily' AND status = 'verified')::int AS daily_days,
      (SELECT COUNT(DISTINCT day) FROM runs WHERE user_id = ${uid} AND mode = 'daily' AND status = 'verified' AND day >= ${week})::int AS daily_days_week,
      (SELECT COUNT(*) FROM game_stats WHERE user_id = ${uid} AND played_at >= ${today}::date AND game = ANY(${PUZZLES}))::int AS puzzles_today,
      (SELECT COALESCE(MAX(score), 0) FROM runs WHERE user_id = ${uid} AND status = 'verified' AND game = 'snake')::int AS best_snake,
      (SELECT COALESCE(MAX(score), 0) FROM runs WHERE user_id = ${uid} AND status = 'verified' AND game = 'tetris')::int AS best_tetris,
      (SELECT COALESCE(MAX(score), 0) FROM runs WHERE user_id = ${uid} AND status = 'verified' AND game = 'shooter')::int AS best_shooter,
      (SELECT CASE WHEN EXISTS (
          SELECT 1 FROM runs r WHERE r.user_id = ${uid} AND r.status = 'verified' AND r.day = ${today} AND r.score > 0 AND r.score >
            COALESCE((SELECT MAX(score) FROM runs p WHERE p.user_id = r.user_id AND p.game = r.game AND p.status = 'verified' AND p.day < ${today}), 0)
        ) THEN 1 ELSE 0 END) AS pb_today,
      (SELECT COUNT(*) FROM game_stats WHERE user_id = ${uid} AND game = 'minesweeper')::int AS mines_cleared,
      (SELECT COUNT(*) FROM game_stats WHERE user_id = ${uid} AND game = 'reaction' AND score BETWEEN 80 AND 199)::int AS reaction_sub200,
      (SELECT COUNT(*) FROM duels WHERE winner_id = ${uid})::int AS duel_wins,
      (SELECT COUNT(*) FROM duels WHERE winner_id = ${uid} AND created_at >= ${week}::date)::int AS duel_wins_week,
      (SELECT COALESCE(MAX(points), 0) FROM league_members WHERE user_id = ${uid} AND week_start = ${week})::int AS league_points,
      (SELECT COUNT(*) FROM (
          SELECT user_id, RANK() OVER (PARTITION BY day, game ORDER BY score DESC, at) AS rk, COUNT(*) OVER (PARTITION BY day, game) AS n
          FROM daily_best WHERE day < ${today}) x WHERE x.user_id = ${uid} AND x.rk <= 10 AND x.n >= 3)::int AS top10_finishes,
      u.league_tier::int AS league_tier, u.best_streak::int AS best_streak
    FROM users u WHERE u.user_id = ${uid}`;
  if (!r) throw new GameError("User not found", 404);
  const days = (await t`SELECT day::text AS d FROM user_activity WHERE user_id = ${uid} AND day > ${today}::date - 400 ORDER BY day DESC`).map((x: any) => x.d);
  const streak = computeStreak(days, today);
  if (streak.current > r.best_streak) {
    await t`UPDATE users SET best_streak = ${streak.current} WHERE user_id = ${uid} AND best_streak < ${streak.current}`;
    r.best_streak = streak.current;
  }
  const f: Facts = {};
  for (const [k, v] of Object.entries(r)) f[k] = Number(v) || 0;
  return { f, streak, today, week };
}

async function grant(t: Tx, uid: string, coins: number, xp: number, reason: string) {
  if (coins > 0) await creditCoins(t, uid, D(coins), reason, false);
  if (xp > 0) await addXp(t, uid, xp);
}

export async function progress(t: Tx, uid: string) {
  await t`SELECT pg_advisory_xact_lock(hashtext(${"progress:" + uid}))`;
  const { f, streak, today, week } = await facts(t, uid);
  // unlock achievements (idempotent) and pay their reward once
  const have = new Set((await t`SELECT ach_id FROM user_achievements WHERE user_id = ${uid}`).map((x: any) => x.ach_id));
  const unlockedNow: string[] = [];
  for (const a of ACHIEVEMENTS) {
    if (!have.has(a.id) && (f[a.key] || 0) >= a.goal) {
      const ins = await t`INSERT INTO user_achievements (user_id, ach_id) VALUES (${uid}, ${a.id}) ON CONFLICT DO NOTHING RETURNING ach_id`;
      if (ins.length) { await grant(t, uid, a.coins, a.xp, `achievement:${a.id}`); unlockedNow.push(a.id); have.add(a.id); }
    }
  }
  const unlockedAt = new Map((await t`SELECT ach_id, unlocked_at FROM user_achievements WHERE user_id = ${uid}`).map((x: any) => [x.ach_id, x.unlocked_at]));
  const claims = new Set((await t`SELECT mission_id || '|' || period AS k FROM mission_claims WHERE user_id = ${uid} AND (period = ${today} OR period = ${"W:" + week})`).map((x: any) => x.k));
  const mission = (m: any, period: string) => ({ id: m.id, title: m.title, desc: m.desc, goal: m.goal, progress: Math.min(m.goal, f[m.key] || 0),
    done: (f[m.key] || 0) >= m.goal, claimed: claims.has(m.id + "|" + period), coins: m.coins, xp: m.xp });
  const [u] = await t`SELECT username, level, xp, coins, balance, league_tier, avatar, title, best_streak FROM users WHERE user_id = ${uid}`;
  const recent = await t`SELECT game, mode, score, day::text AS day FROM runs WHERE user_id = ${uid} AND status = 'verified' ORDER BY finished_at DESC NULLS LAST LIMIT 8`;
  const nextReset = Math.floor((Date.parse(addDays(today, 1) + "T00:00:00Z") - Date.now()) / 1000);
  return {
    profile: { username: u.username, level: u.level, xp: u.xp, xp_next: u.level * 100, coins: num(u.coins), forge: num(u.balance),
               league_tier: u.league_tier, league_name: TIER_NAMES[u.league_tier], avatar: u.avatar, title: u.title, avatars: AVATARS },
    stats: { plays: f.plays_total, distinct_games: f.distinct_games, best: { snake: f.best_snake, tetris: f.best_tetris, shooter: f.best_shooter },
             duel_wins: f.duel_wins, daily_days: f.daily_days, top10: f.top10_finishes },
    streak: { current: streak.current, best: Math.max(f.best_streak, streak.current), played_today: !!streak.played_today, bridged: streak.bridged },
    missions: { daily: MISSIONS.daily.map((m) => mission(m, today)), weekly: MISSIONS.weekly.map((m) => mission(m, "W:" + week)),
                daily_resets_in: nextReset, weekly_resets_in: Math.floor((Date.parse(addDays(week, 7) + "T00:00:00Z") - Date.now()) / 1000) },
    achievements: ACHIEVEMENTS.map((a) => ({ id: a.id, title: a.title, desc: a.desc, icon: a.icon, goal: a.goal, progress: Math.min(a.goal, f[a.key] || 0),
      unlocked: have.has(a.id), unlocked_at: unlockedAt.get(a.id) || null, coins: a.coins, xp: a.xp })),
    unlocked_now: unlockedNow,
    recent,
  };
}

export async function claimMission(t: Tx, uid: string, id: string) {
  await t`SELECT pg_advisory_xact_lock(hashtext(${"progress:" + uid}))`;
  const daily = MISSIONS.daily.find((m) => m.id === id), weekly = MISSIONS.weekly.find((m) => m.id === id);
  const m: any = daily || weekly;
  if (!m) throw new GameError("Unknown mission", 404);
  const { f, today, week } = await facts(t, uid);
  if ((f[m.key] || 0) < m.goal) throw new GameError("Mission not complete yet", 409);
  const period = daily ? today : "W:" + week;
  const ins = await t`INSERT INTO mission_claims (user_id, mission_id, period, coins, xp) VALUES (${uid}, ${id}, ${period}, ${m.coins}, ${m.xp})
                      ON CONFLICT DO NOTHING RETURNING mission_id`;
  if (!ins.length) throw new GameError("Already claimed", 409);
  await grant(t, uid, m.coins, m.xp, `mission:${id}:${period}`);
  const [u] = await t`SELECT coins, level, xp FROM users WHERE user_id = ${uid}`;
  return { ok: true, coins: num(u.coins), level: u.level, xp: u.xp, reward: { coins: m.coins, xp: m.xp } };
}

export async function updateProfile(t: Tx, uid: string, avatar?: unknown, title?: unknown) {
  if (avatar !== undefined) {
    if (typeof avatar !== "string" || !AVATARS.includes(avatar)) throw new GameError("Unknown avatar");
    await t`UPDATE users SET avatar = ${avatar} WHERE user_id = ${uid}`;
  }
  if (title !== undefined) {
    if (title === null || title === "") await t`UPDATE users SET title = NULL WHERE user_id = ${uid}`;
    else {
      const a = ACHIEVEMENTS.find((x) => x.title === title);
      if (!a) throw new GameError("Unknown title");
      const own = await t`SELECT 1 FROM user_achievements WHERE user_id = ${uid} AND ach_id = ${a.id}`;
      if (!own.length) throw new GameError("Unlock that achievement first", 403);
      await t`UPDATE users SET title = ${a.title} WHERE user_id = ${uid}`;
    }
  }
  const [u] = await t`SELECT avatar, title FROM users WHERE user_id = ${uid}`;
  return u;
}

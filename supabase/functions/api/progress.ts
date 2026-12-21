// Player progression: missions, achievements, streaks, profile cosmetics.
// Everything is derived on the server from recorded play (verified Arena runs, duels, leagues,
// activity days and arcade score submissions). Rewards are XP and Coins only, never $FORGE,
// and every grant is idempotent through a primary key (mission_claims / user_achievements).
import { D, GameError, num, type Tx } from "./db.ts";
import { addXp, creditCoins, grantItem, SKINS, TIER_NAMES, weekStart } from "./economy.ts";
import { payFromPool } from "./pools.ts";
import { activeTier, tierRank } from "./payments.ts";

const PUZZLES = ["minesweeper", "memory", "scramble", "numguess", "mathblitz", "simon"];

type Facts = Record<string, number>;

// Default quests, inserted into the `quests` table the first time it is empty. Admins edit them from then on.
// Ids d_variety etc. are the original mission ids, so earlier claims keep counting.
export const DEFAULT_QUESTS = [
  { id: "d_variety", period: "daily", title: "Arcade tour", descr: "Play 3 different games", metric: "games_today", goal: 3, coins: 150, xp: 30, sort: 10 },
  { id: "d_trivia", period: "daily", title: "Quiz time", descr: "Finish today's trivia", metric: "trivia_done_today", goal: 1, coins: 100, xp: 30, sort: 20 },
  { id: "d_challenge", period: "daily", title: "Daily challenger", descr: "Finish today's Arena challenge in any game", metric: "daily_runs_today", goal: 1, coins: 150, xp: 40, sort: 30 },
  { id: "d_best", period: "daily", title: "Beat yourself", descr: "Set a new personal best in an Arena game", metric: "pb_today", goal: 1, coins: 200, xp: 40, sort: 40 },
  { id: "d_puzzle", period: "daily", title: "Brain warm-up", descr: "Finish a puzzle or brain game", metric: "puzzles_today", goal: 1, coins: 100, xp: 20, sort: 50 },
  { id: "d_session", period: "daily", title: "Proper session", descr: "Play 5 games today", metric: "plays_today", goal: 5, coins: 120, xp: 25, sort: 60 },
  { id: "w_grinder", period: "weekly", title: "Marathon", descr: "Play 25 games", metric: "plays_week", goal: 25, coins: 600, xp: 100, sort: 10 },
  { id: "w_regular", period: "weekly", title: "Arena regular", descr: "Finish the daily challenge on 5 different days", metric: "daily_days_week", goal: 5, coins: 800, xp: 150, sort: 20 },
  { id: "w_pbs", period: "weekly", title: "Personal best streak", descr: "Set 3 personal bests in Arena games", metric: "pb_week", goal: 3, coins: 600, xp: 120, sort: 30 },
  { id: "w_trivia", period: "weekly", title: "Quiz regular", descr: "Finish trivia on 5 different days", metric: "trivia_days_week", goal: 5, coins: 500, xp: 120, sort: 40 },
  { id: "w_social", period: "weekly", title: "Social player", descr: "Complete 5 duels or friend challenges", metric: "duels_done_week", goal: 5, coins: 500, xp: 100, sort: 50 },
  { id: "w_duel", period: "weekly", title: "Duelist", descr: "Win a duel", metric: "duel_wins_week", goal: 1, coins: 400, xp: 80, sort: 60 },
  { id: "w_points", period: "weekly", title: "League contender", descr: "Earn 1,500 league points", metric: "league_points", goal: 1500, coins: 600, xp: 120, sort: 70 },
] as const;

/** Metrics a quest may track. Each is computed on the server by facts() below. */
export const QUEST_METRICS: Record<string, { period: "daily" | "weekly"; label: string }> = {
  games_today: { period: "daily", label: "Different games played today" },
  plays_today: { period: "daily", label: "Games played today" },
  daily_runs_today: { period: "daily", label: "Verified daily Arena runs today" },
  pb_today: { period: "daily", label: "Personal best set today (0/1)" },
  puzzles_today: { period: "daily", label: "Puzzle/brain games finished today" },
  trivia_done_today: { period: "daily", label: "Trivia finished today (0/1)" },
  trivia_correct_today: { period: "daily", label: "Trivia answers correct today" },
  plays_week: { period: "weekly", label: "Games played this week" },
  daily_days_week: { period: "weekly", label: "Days with a verified daily Arena run this week" },
  pb_week: { period: "weekly", label: "Personal bests this week" },
  trivia_days_week: { period: "weekly", label: "Days trivia was finished this week" },
  duels_done_week: { period: "weekly", label: "Duels/friend challenges completed this week" },
  duel_wins_week: { period: "weekly", label: "Duels won this week" },
  league_points: { period: "weekly", label: "League points this week" },
};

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
  { id: "trivia_perfect", title: "Perfect Quiz", desc: "Get all 5 trivia questions right in one day", icon: "star", key: "trivia_perfect_total", goal: 1, coins: 200, xp: 80 },
  { id: "trivia_genius", title: "Trivia Genius", desc: "Answer 100 trivia questions correctly", icon: "gem", key: "trivia_correct_total", goal: 100, coins: 800, xp: 250 },
  { id: "quest_hunter", title: "Quest Hunter", desc: "Claim 25 quests", icon: "coin", key: "quests_claimed_total", goal: 25, coins: 300, xp: 120 },
  { id: "challenge_accepted", title: "Challenge Accepted", desc: "Finish a duel a friend sent you", icon: "ship", key: "duels_accepted", goal: 1, coins: 100, xp: 50 },
  { id: "social_champion", title: "Social Champion", desc: "Complete 10 duels or friend challenges", icon: "trophy", key: "duels_done_total", goal: 10, coins: 600, xp: 200 },
  { id: "referral_pioneer", title: "Referral Pioneer", desc: "3 friends you invited became active players", icon: "user", key: "qualified_referrals", goal: 3, coins: 0, xp: 150 },
  { id: "community_builder", title: "Community Builder", desc: "25 friends you invited became active players", icon: "user", key: "qualified_referrals", goal: 25, coins: 0, xp: 500 },
  { id: "community_legend", title: "Community Legend", desc: "Help complete a community goal", icon: "gem", key: "community_goals_done", goal: 1, coins: 300, xp: 150 },
];

export const AVATARS = ["ship", "squid", "crab", "saucer", "tank", "star", "gem", "coin", "apple", "rock"];
export const PREMIUM_AVATARS: Record<string, string> = { heart: "plus", bolt: "plus", pick: "plus", trophy: "vip", mine: "vip", die: "vip" };
export const THEMES: Record<string, string> = { sunset: "vip" };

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

export async function facts(t: Tx, uid: string): Promise<{ f: Facts; streak: ReturnType<typeof computeStreak>; today: string; week: string }> {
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
      (SELECT COUNT(*) FROM plays WHERE day = ${today})::int AS plays_today,
      (SELECT COUNT(*) FROM trivia_attempts WHERE user_id = ${uid} AND day = ${today} AND finished_at IS NOT NULL)::int AS trivia_done_today,
      (SELECT COALESCE(MAX(correct), 0) FROM trivia_attempts WHERE user_id = ${uid} AND day = ${today})::int AS trivia_correct_today,
      (SELECT COUNT(*) FROM trivia_attempts WHERE user_id = ${uid} AND day >= ${week} AND finished_at IS NOT NULL)::int AS trivia_days_week,
      (SELECT COALESCE(SUM(correct), 0) FROM trivia_attempts WHERE user_id = ${uid})::int AS trivia_correct_total,
      (SELECT COUNT(*) FROM trivia_attempts WHERE user_id = ${uid} AND correct = 5)::int AS trivia_perfect_total,
      (SELECT COUNT(*) FROM runs r WHERE r.user_id = ${uid} AND r.status = 'verified' AND r.day >= ${week} AND r.score > 0 AND r.score >
          COALESCE((SELECT MAX(p.score) FROM runs p WHERE p.user_id = r.user_id AND p.game = r.game AND p.status = 'verified' AND p.finished_at < r.finished_at), 0))::int AS pb_week,
      (SELECT COUNT(*) FROM duels WHERE status = 'done' AND (creator_id = ${uid} OR opponent_id = ${uid}) AND created_at >= ${week}::date)::int AS duels_done_week,
      (SELECT COUNT(*) FROM mission_claims WHERE user_id = ${uid})::int AS quests_claimed_total,
      (SELECT COUNT(*) FROM community_rewards WHERE user_id = ${uid})::int AS community_goals_done,
      (SELECT COUNT(*) FROM referrals WHERE referrer_id = ${uid} AND status = 'qualified')::int AS qualified_referrals,
      (SELECT COUNT(*) FROM duels WHERE status = 'done' AND (creator_id = ${uid} OR opponent_id = ${uid}))::int AS duels_done_total,
      (SELECT COUNT(*) FROM duels WHERE status = 'done' AND opponent_id = ${uid})::int AS duels_accepted,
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

export async function ensureQuests(t: Tx) {
  const [r] = await t`SELECT EXISTS (SELECT 1 FROM quests) AS e`;
  if (r.e) return;
  for (const q of DEFAULT_QUESTS) {
    await t`INSERT INTO quests (id, period, title, descr, metric, goal, coins, xp, sort)
            VALUES (${q.id}, ${q.period}, ${q.title}, ${q.descr}, ${q.metric}, ${q.goal}, ${q.coins}, ${q.xp}, ${q.sort}) ON CONFLICT DO NOTHING`;
  }
}

export async function activeQuests(t: Tx, today: string) {
  await ensureQuests(t);
  return await t`SELECT * FROM quests WHERE active AND (starts_on IS NULL OR starts_on <= ${today}) AND (ends_on IS NULL OR ends_on >= ${today})
                 ORDER BY period, sort, id`;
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
  const quests = await activeQuests(t, today);
  const mission = (m: any, period: string) => ({ id: m.id, metric: m.metric, title: m.title, desc: m.descr, goal: m.goal, progress: Math.min(m.goal, f[m.metric] || 0),
    done: (f[m.metric] || 0) >= m.goal, claimed: claims.has(m.id + "|" + period), coins: m.coins, xp: m.xp, forge: num(m.forge),
    cosmetic: m.cosmetic || null, sponsored: !!m.campaign_id });
  const [u] = await t`SELECT username, level, xp, coins, balance, league_tier, avatar, title, theme, best_streak FROM users WHERE user_id = ${uid}`;
  const member = await activeTier(t, uid), rank = tierRank(member.tier);
  const recent = await t`SELECT game, mode, score, day::text AS day FROM runs WHERE user_id = ${uid} AND status = 'verified' ORDER BY finished_at DESC NULLS LAST LIMIT 8`;
  const nextReset = Math.floor((Date.parse(addDays(today, 1) + "T00:00:00Z") - Date.now()) / 1000);
  return {
    profile: { username: u.username, level: u.level, xp: u.xp, xp_next: u.level * 100, coins: num(u.coins), forge: num(u.balance),
               league_tier: u.league_tier, league_name: TIER_NAMES[u.league_tier], avatar: u.avatar, title: u.title, theme: u.theme,
               membership: member, avatars: AVATARS,
               premium_avatars: Object.entries(PREMIUM_AVATARS).map(([id, tier]) => ({ id, tier, unlocked: rank >= tierRank(tier) })),
               themes: Object.entries(THEMES).map(([id, tier]) => ({ id, tier, unlocked: rank >= tierRank(tier) })) },
    stats: { plays: f.plays_total, distinct_games: f.distinct_games, best: { snake: f.best_snake, tetris: f.best_tetris, shooter: f.best_shooter },
             duel_wins: f.duel_wins, daily_days: f.daily_days, top10: f.top10_finishes },
    streak: { current: streak.current, best: Math.max(f.best_streak, streak.current), played_today: !!streak.played_today, bridged: streak.bridged },
    missions: { daily: quests.filter((q: any) => q.period === "daily").map((m: any) => mission(m, today)),
                weekly: quests.filter((q: any) => q.period === "weekly").map((m: any) => mission(m, "W:" + week)),
                daily_resets_in: nextReset, weekly_resets_in: Math.floor((Date.parse(addDays(week, 7) + "T00:00:00Z") - Date.now()) / 1000) },
    achievements: ACHIEVEMENTS.map((a) => ({ id: a.id, title: a.title, desc: a.desc, icon: a.icon, goal: a.goal, progress: Math.min(a.goal, f[a.key] || 0),
      unlocked: have.has(a.id), unlocked_at: unlockedAt.get(a.id) || null, coins: a.coins, xp: a.xp })),
    unlocked_now: unlockedNow,
    recent,
  };
}

export async function claimMission(t: Tx, uid: string, id: string) {
  await t`SELECT pg_advisory_xact_lock(hashtext(${"progress:" + uid}))`;
  const { f, today, week } = await facts(t, uid);
  const m: any = (await activeQuests(t, today)).find((q: any) => q.id === id);
  if (!m) throw new GameError("Unknown quest", 404);
  if ((f[m.metric] || 0) < m.goal) throw new GameError("Quest not complete yet", 409);
  const period = m.period === "daily" ? today : "W:" + week;
  const ins = await t`INSERT INTO mission_claims (user_id, mission_id, period, coins, xp) VALUES (${uid}, ${id}, ${period}, ${m.coins}, ${m.xp})
                      ON CONFLICT DO NOTHING RETURNING mission_id`;
  if (!ins.length) throw new GameError("Already claimed", 409);
  await grant(t, uid, m.coins, m.xp, `mission:${id}:${period}`);
  let cosmetic: string | null = null;
  if (m.cosmetic && SKINS[m.cosmetic]) { await grantItem(t, uid, m.cosmetic, `quest:${id}`); cosmetic = m.cosmetic; }
  if (m.badge && ACHIEVEMENTS.some((a) => a.id === m.badge)) await t`INSERT INTO user_achievements (user_id, ach_id) VALUES (${uid}, ${m.badge}) ON CONFLICT DO NOTHING`;
  let forge = D(0);
  if (D(m.forge).gt(0)) {
    forge = await payFromPool(t, m.pool_id || "quest", uid, m.forge, `quest:${id}:${period}`);
    if (forge.gt(0)) await t`UPDATE mission_claims SET forge = ${forge.toString()} WHERE user_id = ${uid} AND mission_id = ${id} AND period = ${period}`;
  }
  const [u] = await t`SELECT coins, level, xp, balance FROM users WHERE user_id = ${uid}`;
  return { ok: true, coins: num(u.coins), level: u.level, xp: u.xp, balance: num(u.balance),
           reward: { coins: m.coins, xp: m.xp, forge: forge.toNumber(), cosmetic } };
}

export async function updateProfile(t: Tx, uid: string, avatar?: unknown, title?: unknown, theme?: unknown) {
  const rank = tierRank((await activeTier(t, uid)).tier);
  if (theme !== undefined) {
    if (theme === null || theme === "") await t`UPDATE users SET theme = NULL WHERE user_id = ${uid}`;
    else {
      if (typeof theme !== "string" || !THEMES[theme]) throw new GameError("Unknown theme");
      if (rank < tierRank(THEMES[theme])) throw new GameError("That theme is part of VIP", 403);
      await t`UPDATE users SET theme = ${theme} WHERE user_id = ${uid}`;
    }
  }
  if (avatar !== undefined) {
    if (typeof avatar !== "string" || !(AVATARS.includes(avatar) || PREMIUM_AVATARS[avatar])) throw new GameError("Unknown avatar");
    if (PREMIUM_AVATARS[avatar] && rank < tierRank(PREMIUM_AVATARS[avatar])) throw new GameError(`That avatar is part of ${PREMIUM_AVATARS[avatar] === "vip" ? "VIP" : "Arcade Plus"}`, 403);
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
  const [u] = await t`SELECT avatar, title, theme FROM users WHERE user_id = ${uid}`;
  return u;
}

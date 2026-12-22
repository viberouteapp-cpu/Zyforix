// Server-authoritative economy (port of the tested Python backend).
//   Coins  — soft currency: arcade, shop, upgrades, weapons, skins. Never withdrawable.
//   $FORGE — users.balance: only from capped Arena prizes, Stripe bundles, referral cuts.
import { config } from "./config.ts";
import { D, Decimal, GameError, iso, num, q18, q4, type Tx } from "./db.ts";
import { CUT_CAPS, screenReferral } from "./social.ts";
import { activeTier, tierRank } from "./payments.ts";

export const UPGRADE_COSTS: Record<string, number[]> = {
  pickaxe: [100, 250, 500, 1000, 2000], drill: [200, 450, 900, 1800, 4000], laser: [500, 1100, 2200, 4400, 10000],
};
export const SHOP_ITEMS: Record<string, number> = {
  autominer: 100, autominer8: 700, autominer24: 1800, shield: 500, energy: 200, xpboost: 600, multiplier: 1200, mystery: 300, extralife: 250,
  timewarp: 200, earnpass: 6000, snakeslow: 1200, paddleboost: 1600, padwide: 1400, mempeek: 3000,
  mathhint: 2000, simonslow: 1600, loadeddice: 2400,
};
const STACK_LIMITS: Record<string, number> = { snakeslow: 5, paddleboost: 3, padwide: 4 };
const CONSUMABLES = new Set(["extralife", "timewarp", "snakeslow", "paddleboost", "padwide", "mempeek", "mathhint",
  "simonslow", "loadeddice", "shield"]);
// Auto-miner: hours of server-side mining per shop item. Pays Coins only (never $FORGE, never XP) and respects the
// daily Coin cap; anything over the cap waits and can be collected the next UTC day.
export const AUTOMINER_HOURS: Record<string, number> = { autominer: 1, autominer8: 8, autominer24: 24 };
export const AUTOMINER_BASE_PER_HOUR = 324;   // Coins per hour before pickaxe / drill / laser and referral boosts
const AUTOMINER_MAX_QUEUE_H = 48;
const ITEM_GRANTS: Record<string, number> = { shield: 1, extralife: 3, timewarp: 10, snakeslow: 1,
  paddleboost: 1, padwide: 1, mempeek: 10, mathhint: 20, simonslow: 15, loadeddice: 20 };
export const WEAPON_COSTS: Record<number, number> = { 1: 3000, 2: 6000, 3: 12000, 4: 25000 };
export const WEAPON_NAMES: Record<number, string> = { 0: "Single", 1: "Double", 2: "Spread", 3: "Laser", 4: "Plasma" };
const AIRDROP_COSTS: Record<string, number> = { spin: 100, wave: 0, champion: 0, tester: 0 };

export const SKINS: Record<string, { game: string; name: string; coins?: number; stars?: number; pass?: boolean; tier?: string }> = {
  snake_classic: { game: "snake", name: "Classic", coins: 0 },
  snake_neon: { game: "snake", name: "Neon Viper", coins: 3000 },
  snake_gold: { game: "snake", name: "Golden Python", stars: 50 },
  snake_pixel: { game: "snake", name: "Pixel Prism", pass: true },
  ship_classic: { game: "shooter", name: "Classic", coins: 0 },
  ship_crimson: { game: "shooter", name: "Crimson Hawk", coins: 3000 },
  ship_stealth: { game: "shooter", name: "Stealth Wing", stars: 50 },
  ship_aurora: { game: "shooter", name: "Aurora", pass: true },
  tetris_classic: { game: "tetris", name: "Classic", coins: 0 },
  tetris_pastel: { game: "tetris", name: "Pastel", coins: 3000 },
  tetris_retro: { game: "tetris", name: "Handheld Green", stars: 50 },
  tetris_galaxy: { game: "tetris", name: "Galaxy", pass: true },
  // membership collections (cosmetic only)
  snake_plasma: { game: "snake", name: "Plasma Trail", tier: "plus" },
  ship_nova: { game: "shooter", name: "Nova", tier: "plus" },
  tetris_neon: { game: "tetris", name: "Neon Grid", tier: "plus" },
  snake_royal: { game: "snake", name: "Royal Serpent", tier: "vip" },
  ship_phoenix: { game: "shooter", name: "Phoenix", tier: "vip" },
  tetris_sunset: { game: "tetris", name: "Synthwave Sunset", tier: "vip" },
};

export const GAMES = new Set(["shooter", "snake", "tetris", "pong", "breakout", "minesweeper", "memory", "reaction",
  "scramble", "dice", "numguess", "simon", "mathblitz", "mining"]);

const COIN_RATE = D(10000);
const EARN_SOURCES: Record<string, Decimal> = {
  mine_tap: D("0.0007"), autominer: D("0.0002"), memory_pair: D("0.0015"), simon_round: D("0.005"),
};
const DEFAULT_GAME_CAP = D("0.25");
const MAX_COUNT: Record<string, number> = { mine_tap: 150, autominer: 120 };
export const DAILY_COIN_CAP = D(20000);
const MINUTE_COIN_CAP = D(5000);
const PASS_COIN_BONUS = D("1.25");
export const TIER_NAMES = ["Bronze", "Silver", "Gold", "Platinum", "Diamond"];

export const slug = (s: string, d = "game") => ((s || "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32)) || d;

// ── identity ─────────────────────────────────────────────────────────
export async function webUserId(address: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(address.toLowerCase().trim())));
  const hexs = [...h].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 15);
  return "-" + BigInt("0x" + hexs).toString();
}

export async function ensureUser(t: Tx, uid: string, username?: string | null) {
  const [row] = await t`SELECT * FROM users WHERE user_id = ${uid}`;
  if (row) {
    if (username && row.username !== username && !uid.startsWith("-")) await t`UPDATE users SET username = ${username} WHERE user_id = ${uid}`;
    return row;
  }
  const code = `${uid.startsWith("-") ? "WEB" : "FORGE"}-${[...crypto.getRandomValues(new Uint8Array(3))].map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
  const name = (username || `Player_${uid.replace("-", "").slice(-4)}`).slice(0, 32);
  await t`INSERT INTO users (user_id, username, referral_code) VALUES (${uid}, ${name}, ${code}) ON CONFLICT (user_id) DO NOTHING`;
  await t`INSERT INTO user_shop (user_id) VALUES (${uid}) ON CONFLICT DO NOTHING`;
  await t`INSERT INTO user_upgrades (user_id) VALUES (${uid}) ON CONFLICT DO NOTHING`;
  const [created] = await t`SELECT * FROM users WHERE user_id = ${uid}`;
  return created;
}

export async function userForWallet(t: Tx, address: string): Promise<string> {
  const [row] = await t`SELECT user_id FROM users WHERE wallet_address = ${address} ORDER BY user_id DESC LIMIT 1`;
  if (row) return String(row.user_id);
  const uid = await webUserId(address);
  await ensureUser(t, uid, `0x…${address.slice(-4)}`);
  await t`UPDATE users SET wallet_address = ${address} WHERE user_id = ${uid}`;
  return uid;
}

export async function linkWallet(t: Tx, uid: string, address: string) {
  const holders = await t`SELECT user_id, balance, total_mined, coins FROM users WHERE wallet_address = ${address} FOR UPDATE`;
  for (const h of holders) {
    const hid = String(h.user_id);
    if (hid === uid) continue;
    if (!hid.startsWith("-")) throw new GameError("This wallet is already linked to another Telegram account", 409);
    await t`UPDATE users SET balance = 0, total_mined = 0, coins = 0, wallet_address = NULL WHERE user_id = ${hid}`;
    if (D(h.balance).gt(0)) {
      await t`INSERT INTO ledger (user_id, delta, reason) VALUES (${hid}, ${D(h.balance).neg().toString()}, ${"merged_into:" + uid})`;
      await credit(t, uid, h.balance, `merged_from:${hid}`, false);
    }
    if (D(h.coins).gt(0)) await creditCoins(t, uid, h.coins, `merged_from:${hid}`, false);
    await t`UPDATE users SET total_mined = total_mined + ${h.total_mined} WHERE user_id = ${uid}`;
  }
  await t`UPDATE users SET wallet_address = ${address} WHERE user_id = ${uid}`;
}

export async function markActive(t: Tx, uid: string) {
  await t`INSERT INTO user_activity (user_id, day) VALUES (${uid}, CURRENT_DATE) ON CONFLICT DO NOTHING`;
}

// ── ledger ───────────────────────────────────────────────────────────
export async function credit(t: Tx, uid: string, amount: Decimal.Value, reason: string, mined = true): Promise<string> {
  const a = q18(amount);
  if (a.lte(0)) return (await t`SELECT balance FROM users WHERE user_id = ${uid}`)[0].balance;
  const [row] = await t`UPDATE users SET balance = balance + ${a.toString()}, total_mined = total_mined + ${mined ? a.toString() : "0"}
                        WHERE user_id = ${uid} RETURNING balance`;
  if (!row) throw new GameError("User not found", 404);
  await t`INSERT INTO ledger (user_id, delta, reason, currency) VALUES (${uid}, ${a.toString()}, ${reason}, 'forge')`;
  return row.balance;
}

export async function debit(t: Tx, uid: string, amount: Decimal.Value, reason: string): Promise<string> {
  const a = q18(amount);
  if (a.lte(0)) throw new GameError("Invalid amount");
  const [row] = await t`UPDATE users SET balance = balance - ${a.toString()} WHERE user_id = ${uid} AND balance >= ${a.toString()} RETURNING balance`;
  if (!row) throw new GameError(`Insufficient $FORGE (need ${a.toString()})`, 402);
  await t`INSERT INTO ledger (user_id, delta, reason, currency) VALUES (${uid}, ${a.neg().toString()}, ${reason}, 'forge')`;
  return row.balance;
}

export async function passActive(t: Tx, uid: string): Promise<boolean> {
  const [r] = await t`SELECT (pass_until IS NOT NULL AND pass_until > (NOW() AT TIME ZONE 'utc')) AS on FROM users WHERE user_id = ${uid}`;
  return !!r?.on;
}

export async function creditCoins(t: Tx, uid: string, amount: Decimal.Value, reason: string, boost = true): Promise<string> {
  let a = q4(amount);
  if (boost && a.gt(0) && await passActive(t, uid)) a = q4(a.mul(PASS_COIN_BONUS));
  if (a.lte(0)) return (await t`SELECT coins FROM users WHERE user_id = ${uid}`)[0].coins;
  const [row] = await t`UPDATE users SET coins = coins + ${a.toString()} WHERE user_id = ${uid} RETURNING coins`;
  if (!row) throw new GameError("User not found", 404);
  await t`INSERT INTO ledger (user_id, delta, reason, currency) VALUES (${uid}, ${a.toString()}, ${reason}, 'coins')`;
  return row.coins;
}

export async function debitCoins(t: Tx, uid: string, amount: Decimal.Value, reason: string): Promise<string> {
  const a = q4(amount);
  if (a.lte(0)) return (await t`SELECT coins FROM users WHERE user_id = ${uid}`)[0].coins;
  const [row] = await t`UPDATE users SET coins = coins - ${a.toString()} WHERE user_id = ${uid} AND coins >= ${a.toString()} RETURNING coins`;
  if (!row) throw new GameError(`Not enough Coins (need ${a.toNumber().toLocaleString("en-US")})`, 402);
  await t`INSERT INTO ledger (user_id, delta, reason, currency) VALUES (${uid}, ${a.neg().toString()}, ${reason}, 'coins')`;
  return row.coins;
}

export async function addXp(t: Tx, uid: string, xp: number): Promise<[number, number]> {
  xp = Math.max(0, Math.min(Math.trunc(xp) || 0, 5000));
  const [r] = await t`SELECT xp, level FROM users WHERE user_id = ${uid} FOR UPDATE`;
  let nx = r.xp + xp, level = r.level;
  while (nx >= level * 100) { nx -= level * 100; level++; }
  await t`UPDATE users SET xp = ${nx}, level = ${level} WHERE user_id = ${uid}`;
  return [level, nx];
}

// ── Arcade earnings (Coins, capped per event / minute / day) ─────────
export async function coinRoomToday(t: Tx, uid: string): Promise<[Decimal, Decimal]> {
  const [r] = await t`INSERT INTO earn_daily (user_id, day, earned, coins) VALUES (${uid}, CURRENT_DATE, 0, 0)
                      ON CONFLICT (user_id, day) DO UPDATE SET coins = earn_daily.coins RETURNING coins`;
  const today = D(r.coins);
  return [today, Decimal.max(0, DAILY_COIN_CAP.minus(today))];
}

export async function grantCappedCoins(t: Tx, uid: string, coins: Decimal, reason: string, minuteCap = true): Promise<[Decimal, boolean]> {
  const [, room] = await coinRoomToday(t, uid);
  const [m] = await t`SELECT minute_start, minute_coins, (minute_start IS NULL OR NOW() - minute_start >= INTERVAL '60 seconds') AS fresh
                      FROM earn_daily WHERE user_id = ${uid} AND day = CURRENT_DATE FOR UPDATE`;
  const used = m.fresh ? D(0) : D(m.minute_coins);
  // The per-minute cap guards client-reported play; server-computed payouts (the auto-miner) skip it.
  const grant = q4(Decimal.max(0, Decimal.min(coins, room, minuteCap ? MINUTE_COIN_CAP.minus(used) : coins)));
  if (m.fresh) await t`UPDATE earn_daily SET minute_start = NOW(), minute_coins = ${grant.toString()} WHERE user_id = ${uid} AND day = CURRENT_DATE`;
  else await t`UPDATE earn_daily SET minute_coins = minute_coins + ${grant.toString()} WHERE user_id = ${uid} AND day = CURRENT_DATE`;
  if (grant.gt(0)) {
    await t`UPDATE earn_daily SET coins = coins + ${grant.toString()} WHERE user_id = ${uid} AND day = CURRENT_DATE`;
    await creditCoins(t, uid, grant, reason);
    await referralCoinCut(t, uid, grant);
  }
  return [grant, grant.lt(q4(coins))];
}

export async function earnBatch(t: Tx, uid: string, items: any[]) {
  let total = D(0), xpTotal = 0;
  for (const it of (items || []).slice(0, 50)) {
    const source = slug(String(it.source ?? ""));
    const count = Math.max(1, Math.min(Math.trunc(Number(it.count) || 1), MAX_COUNT[source] ?? 5));
    let amount: Decimal;
    try { amount = Decimal.max(0, D(String(it.amount ?? 0))); } catch { continue; }
    total = total.plus(Decimal.min(amount, (EARN_SOURCES[source] ?? DEFAULT_GAME_CAP).mul(count)));
    xpTotal += Math.max(0, Math.min(Math.trunc(Number(it.xp) || 0), 100 * count));
  }
  const [grant, capped] = await grantCappedCoins(t, uid, q4(total.mul(COIN_RATE)), "arcade");
  const [level, xp] = await addXp(t, uid, xpTotal);
  await markActive(t, uid);
  const [u] = await t`SELECT coins, balance FROM users WHERE user_id = ${uid}`;
  const [today] = await coinRoomToday(t, uid);
  return { credited: num(grant), capped, coins: num(u.coins), balance: num(u.balance), level, xp,
           coins_today: num(today), coin_cap: num(DAILY_COIN_CAP) };
}

async function qualifiedReferrer(t: Tx, uid: string): Promise<any | null> {
  const [r] = await t`SELECT r.referrer_id, r.coins_earned, r.reward_earned FROM referrals r
                      WHERE r.referred_id = ${uid} AND r.status = 'qualified' FOR UPDATE`;
  return r || null;
}

/** One level only, and only once the referred player has qualified; capped per referred player. */
async function referralCoinCut(t: Tx, uid: string, amount: Decimal) {
  const r = await qualifiedReferrer(t, uid);
  if (!r) return;
  const cut = q4(Decimal.min(amount.mul(config.REFERRAL_PERCENT), D(CUT_CAPS.coins_per_referral).minus(r.coins_earned)));
  if (cut.gt(0)) {
    await creditCoins(t, String(r.referrer_id), cut, `referral:${uid}`, false);
    await t`UPDATE referrals SET coins_earned = coins_earned + ${cut.toString()} WHERE referred_id = ${uid}`;
  }
}

export async function referralForgeCut(t: Tx, uid: string, amount: Decimal) {
  const r = await qualifiedReferrer(t, uid);
  if (!r) return;
  const cut = q18(Decimal.min(amount.mul(config.REFERRAL_PERCENT), D(CUT_CAPS.forge_per_referral).minus(r.reward_earned || 0)));
  if (cut.gt(0)) {
    await credit(t, String(r.referrer_id), cut, `referral_prize:${uid}`);
    await t`UPDATE referrals SET reward_earned = reward_earned + ${cut.toString()} WHERE referred_id = ${uid}`;
  }
}

/** Mining boost: +1% per qualified referral, up to +50%. */
export async function referralBoost(t: Tx, uid: string): Promise<[number, Decimal]> {
  const [r] = await t`SELECT COUNT(*)::int AS n FROM referrals WHERE referrer_id = ${uid} AND status = 'qualified'`;
  return [r.n, D(1).plus(Decimal.min(D(r.n).mul("0.01"), "0.5"))];
}

export async function miningMultiplier(t: Tx, uid: string): Promise<Decimal> {
  const [u] = await t`SELECT pickaxe, drill, laser FROM user_upgrades WHERE user_id = ${uid}`;
  const p = u ?? { pickaxe: 0, drill: 0, laser: 0 };
  const mult = Decimal.min(5, D(1).plus(D(p.pickaxe).mul("0.4")).plus(D(p.drill).mul("0.6")).plus(p.laser));
  return mult.mul((await referralBoost(t, uid))[1]);
}

export async function mineTap(t: Tx, uid: string) {
  const [u] = await t`SELECT session_active, LEAST(100, energy + GREATEST(0, EXTRACT(EPOCH FROM ((NOW() AT TIME ZONE 'utc') - last_energy_update))) * 0.1) AS energy
                      FROM users WHERE user_id = ${uid} FOR UPDATE`;
  if (!u.session_active) throw new GameError("Start a mining session first: /mine");
  if (Number(u.energy) < 1) throw new GameError("⚡ Out of energy! Wait for regen or buy a refill in /shop");
  await t`UPDATE users SET energy = ${Number(u.energy) - 1}, last_energy_update = (NOW() AT TIME ZONE 'utc') WHERE user_id = ${uid}`;
  let reward = D("0.00003").mul(await miningMultiplier(t, uid));
  const [s] = await t`SELECT multiplier_actions_left FROM user_shop WHERE user_id = ${uid}`;
  if (s && s.multiplier_actions_left > 0) {
    reward = reward.mul("1.5");
    await t`UPDATE user_shop SET multiplier_actions_left = multiplier_actions_left - 1 WHERE user_id = ${uid}`;
  }
  return earnBatch(t, uid, [{ source: "mine_tap", amount: reward.toString(), xp: 5 }]);
}

// ── spending ─────────────────────────────────────────────────────────
export async function buyUpgrade(t: Tx, uid: string, kind: string) {
  if (!UPGRADE_COSTS[kind]) throw new GameError("Unknown upgrade");
  const [r] = await t`SELECT ${t(kind)} AS lvl FROM user_upgrades WHERE user_id = ${uid} FOR UPDATE`;
  if (r.lvl >= 5) throw new GameError("Max level");
  const cost = UPGRADE_COSTS[kind][r.lvl];
  const coins = await debitCoins(t, uid, cost, `upgrade:${kind}`);
  await t`UPDATE user_upgrades SET ${t(kind)} = ${t(kind)} + 1 WHERE user_id = ${uid}`;
  return { coins: num(coins), level: r.lvl + 1, cost };
}

export async function buyItem(t: Tx, uid: string, item: string) {
  if (!(item in SHOP_ITEMS)) throw new GameError("Unknown item");
  const [shop] = await t`SELECT * FROM user_shop WHERE user_id = ${uid} FOR UPDATE`;
  if (item in STACK_LIMITS && shop[item] >= STACK_LIMITS[item]) throw new GameError("Already at max level");
  const cost = SHOP_ITEMS[item];
  if (item in AUTOMINER_HOURS) {
    const [q] = await t`SELECT GREATEST(0, EXTRACT(EPOCH FROM (autominer_until - NOW())))::float AS left FROM user_shop WHERE user_id = ${uid}`;
    if ((Number(q?.left) || 0) / 3600 + AUTOMINER_HOURS[item] > AUTOMINER_MAX_QUEUE_H)
      throw new GameError(`You can queue up to ${AUTOMINER_MAX_QUEUE_H} hours of auto-mining`, 409);
  }
  await debitCoins(t, uid, cost, `shop:${item}`);
  const out: any = { item, cost };
  if (item === "energy") await t`UPDATE users SET energy = 100, last_energy_update = (NOW() AT TIME ZONE 'utc') WHERE user_id = ${uid}`;
  else if (item === "xpboost") await t`UPDATE user_shop SET xp_boost_until = (NOW() AT TIME ZONE 'utc') + INTERVAL '30 minutes' WHERE user_id = ${uid}`;
  else if (item === "multiplier") await t`UPDATE user_shop SET multiplier_actions_left = multiplier_actions_left + 50 WHERE user_id = ${uid}`;
  else if (item === "earnpass") await t`UPDATE user_shop SET earn_pass_until = (NOW() AT TIME ZONE 'utc') + INTERVAL '1 hour' WHERE user_id = ${uid}`;
  else if (item === "mystery") Object.assign(out, await mystery(t, uid));
  else if (item in AUTOMINER_HOURS) out.autominer = await extendAutominer(t, uid, AUTOMINER_HOURS[item]);
  else await t`UPDATE user_shop SET ${t(item)} = ${t(item)} + ${ITEM_GRANTS[item]} WHERE user_id = ${uid}`;
  out.coins = num((await t`SELECT coins FROM users WHERE user_id = ${uid}`)[0].coins);
  return out;
}

// ── auto-miner ───────────────────────────────────────────────────────
async function autominerRow(t: Tx, uid: string, lock = false) {
  const [r] = lock
    ? await t`SELECT autominer_from, autominer_until, NOW() AS now FROM user_shop WHERE user_id = ${uid} FOR UPDATE`
    : await t`SELECT autominer_from, autominer_until, NOW() AS now FROM user_shop WHERE user_id = ${uid}`;
  return r;
}

/** What the auto-miner has mined and not yet paid out, at the player's current mining speed. */
async function autominerPending(t: Tx, uid: string, r: any) {
  const perHour = D(AUTOMINER_BASE_PER_HOUR).mul(await miningMultiplier(t, uid));
  if (!r?.autominer_until || !r.autominer_from) return { perHour, secs: 0, coins: D(0) };
  const end = Math.min(+new Date(r.now), +new Date(r.autominer_until));
  const secs = Math.max(0, (end - +new Date(r.autominer_from)) / 1000);
  return { perHour, secs, coins: q4(perHour.mul(secs).div(3600)) };
}

export async function autominerStatus(t: Tx, uid: string) {
  const r = await autominerRow(t, uid);
  const p = await autominerPending(t, uid, r);
  const active = !!r?.autominer_until && +new Date(r.autominer_until) > +new Date(r.now);
  return { active, until: r?.autominer_until ? new Date(r.autominer_until).toISOString() : null,
           pending: num(p.coins), per_hour: num(q4(p.perHour)), max_queue_hours: AUTOMINER_MAX_QUEUE_H };
}

/** Pays out what the auto-miner has mined. Over the daily cap, the rest stays pending for the next UTC day. */
export async function collectAutominer(t: Tx, uid: string) {
  const r = await autominerRow(t, uid, true);
  const p = await autominerPending(t, uid, r);
  let credited = D(0), capped = false;
  if (p.coins.gt(0)) {
    [credited, capped] = await grantCappedCoins(t, uid, p.coins, "autominer", false);
    const paidSecs = credited.gte(p.coins) ? p.secs : p.secs * credited.div(p.coins).toNumber();
    await t`UPDATE user_shop SET autominer_from = autominer_from + make_interval(secs => ${paidSecs}) WHERE user_id = ${uid}`;
    await markActive(t, uid);
  }
  const [u] = await t`SELECT coins FROM users WHERE user_id = ${uid}`;
  return { credited: num(credited), capped, coins: num(u.coins), autominer: await autominerStatus(t, uid) };
}

async function extendAutominer(t: Tx, uid: string, hours: number) {
  await collectAutominer(t, uid);   // settle anything mined so far at the old speed
  await t`UPDATE user_shop SET
            autominer_from = CASE WHEN autominer_until IS NULL OR autominer_until <= NOW() THEN NOW() ELSE autominer_from END,
            autominer_until = GREATEST(COALESCE(autominer_until, NOW()), NOW()) + make_interval(hours => ${hours})
          WHERE user_id = ${uid}`;
  return autominerStatus(t, uid);
}

/** Mystery Box contents and odds. Published in the shop; tools/../test_integrity checks the page matches this table. */
export const MYSTERY_ODDS: { p: number; prize: "coins" | "shield" | "energy"; coins?: number; message: string }[] = [
  { p: 0.04, prize: "coins", coins: 1500, message: "🎰 JACKPOT!" },
  { p: 0.10, prize: "coins", coins: 700, message: "💰 Big Win!" },
  { p: 0.24, prize: "coins", coins: 300, message: "✨ Nice Roll!" },
  { p: 0.27, prize: "shield", message: "🛡️ Free Shield!" },
  { p: 0.35, prize: "energy", message: "⚡ Energy Refill!" },
];
async function mystery(t: Tx, uid: string) {
  let roll = Math.random(), pick = MYSTERY_ODDS[MYSTERY_ODDS.length - 1];
  for (const o of MYSTERY_ODDS) { if (roll < o.p) { pick = o; break; } roll -= o.p; }
  if (pick.prize === "shield") {
    await t`UPDATE user_shop SET shield = shield + 1 WHERE user_id = ${uid}`;
    return { prize: "shield", message: pick.message, reward: 0 };
  }
  if (pick.prize === "energy") {
    await t`UPDATE users SET energy = 100 WHERE user_id = ${uid}`;
    return { prize: "energy", message: pick.message, reward: 0 };
  }
  await creditCoins(t, uid, pick.coins!, "mystery", false);
  return { prize: "coins", message: pick.message, reward: pick.coins };
}

export async function useItem(t: Tx, uid: string, item: string): Promise<number> {
  if (!CONSUMABLES.has(item)) throw new GameError("Not a consumable");
  const [r] = await t`UPDATE user_shop SET ${t(item)} = GREATEST(${t(item)} - 1, 0) WHERE user_id = ${uid} RETURNING ${t(item)} AS left`;
  return r.left;
}

export async function unlockWeapon(t: Tx, uid: string, idx: number) {
  if (!(idx in WEAPON_COSTS)) throw new GameError("Invalid weapon");
  const [r] = await t`SELECT weapons_owned FROM users WHERE user_id = ${uid} FOR UPDATE`;
  const mask = r.weapons_owned || 1;
  if ((mask >> idx) & 1) throw new GameError("Weapon already unlocked");
  const coins = await debitCoins(t, uid, WEAPON_COSTS[idx], `weapon:${idx}`);
  await t`UPDATE users SET weapons_owned = weapons_owned | ${1 << idx} WHERE user_id = ${uid}`;
  return { coins: num(coins), weapon: WEAPON_NAMES[idx] };
}

// ── cosmetics ────────────────────────────────────────────────────────
export async function ownedSkins(t: Tx, uid: string): Promise<Set<string>> {
  const rows = await t`SELECT sku FROM user_items WHERE user_id = ${uid}`;
  const owned = new Set<string>(rows.map((r: any) => r.sku));
  for (const [k, v] of Object.entries(SKINS)) if (v.coins === 0) owned.add(k);
  if (await passActive(t, uid)) for (const [k, v] of Object.entries(SKINS)) if (v.pass) owned.add(k);
  const rank = tierRank((await activeTier(t, uid)).tier);
  for (const [k, v] of Object.entries(SKINS)) if (v.tier && rank >= tierRank(v.tier)) owned.add(k);
  return owned;
}

export async function grantItem(t: Tx, uid: string, sku: string, source: string) {
  await t`INSERT INTO user_items (user_id, sku, source) VALUES (${uid}, ${sku}, ${source}) ON CONFLICT DO NOTHING`;
}

export async function buySkin(t: Tx, uid: string, sku: string) {
  const s = SKINS[sku];
  if (!s || !s.coins) throw new GameError("This skin isn't sold for Coins");
  if ((await ownedSkins(t, uid)).has(sku)) throw new GameError("You already own this skin");
  await debitCoins(t, uid, s.coins, `skin:${sku}`);
  await grantItem(t, uid, sku, "coins");
  return equipSkin(t, uid, sku);
}

export async function equipSkin(t: Tx, uid: string, sku: string) {
  const s = SKINS[sku];
  if (!s) throw new GameError("Unknown skin");
  if (!(await ownedSkins(t, uid)).has(sku)) throw new GameError("You don't own this skin", 403);
  const [r] = await t`UPDATE users SET equipped = COALESCE(equipped, '{}'::jsonb) || jsonb_build_object(${s.game}::text, ${sku}::text)
                      WHERE user_id = ${uid} RETURNING equipped`;
  return { equipped: r.equipped };
}

// ── daily bonus / airdrops ───────────────────────────────────────────
export async function dailyBonus(t: Tx, uid: string) {
  const [u] = await t`SELECT streak, EXTRACT(EPOCH FROM ((NOW() AT TIME ZONE 'utc') - last_claim))::float AS since
                      FROM users WHERE user_id = ${uid} FOR UPDATE`;
  const since = u.since === null ? null : Number(u.since);
  if (since !== null && since < 86400) throw new GameError(`Already claimed. Next in ${Math.floor((86400 - since) / 3600)}h`, 429);
  const streak = since !== null && since < 172800 ? (u.streak || 0) + 1 : 1;
  const reward = [30, 60, 90, 150, 240, 390, 500][Math.min(streak, 7) - 1];
  await creditCoins(t, uid, reward, "daily");
  await t`UPDATE users SET last_claim = (NOW() AT TIME ZONE 'utc'), streak = ${streak} WHERE user_id = ${uid}`;
  await markActive(t, uid);
  return { reward, streak, currency: "coins" };
}

export async function airdrop(t: Tx, uid: string, kind: string) {
  if (!(kind in AIRDROP_COSTS)) throw new GameError("Unknown airdrop");
  const [row] = await t`SELECT EXTRACT(EPOCH FROM ((NOW() AT TIME ZONE 'utc') - last_claim))::float AS since
                        FROM airdrop_cooldowns WHERE user_id = ${uid} AND airdrop_type = ${kind} FOR UPDATE`;
  if (row && kind === "tester") throw new GameError("Tester badge already claimed", 429);
  if (row && Number(row.since) < 86400) throw new GameError("Already claimed today", 429);
  if (AIRDROP_COSTS[kind] > 0) await debitCoins(t, uid, AIRDROP_COSTS[kind], `airdrop_cost:${kind}`);
  let reward = 0, message = "";
  if (kind === "spin") { const r = Math.random(); reward = r < 0.04 ? 300 : r < 0.18 ? 150 : r < 0.6 ? 60 : 20; message = "🎰 Spin"; }
  else if (kind === "wave") { reward = 20; message = "🌊 Wave"; }
  else if (kind === "tester") { reward = 50; message = "🧪 Tester Badge"; }
  else message = "🏆 Champion drops are now the weekly Arena leagues — play today's challenge!";
  const [b] = await t`SELECT (airdrop_boost_until IS NOT NULL AND airdrop_boost_until > (NOW() AT TIME ZONE 'utc')) AS on
                      FROM user_shop WHERE user_id = ${uid}`;
  if (reward > 0 && b?.on) reward *= 3;
  if (reward > 0) await creditCoins(t, uid, reward, `airdrop:${kind}`, false);
  await t`INSERT INTO airdrop_cooldowns (user_id, airdrop_type, last_claim) VALUES (${uid}, ${kind}, (NOW() AT TIME ZONE 'utc'))
          ON CONFLICT (user_id, airdrop_type) DO UPDATE SET last_claim = EXCLUDED.last_claim`;
  return { reward, message, currency: "coins" };
}

// ── arcade scores (bragging only) ────────────────────────────────────
export function weekStart(day?: string): string {
  const d = day ? new Date(day + "T00:00:00Z") : new Date();
  const ws = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7)));
  return ws.toISOString().slice(0, 10);
}

export async function submitScore(t: Tx, uid: string, game: string, score: number) {
  game = slug(game);
  if (!GAMES.has(game)) throw new GameError("Unknown game");
  score = Math.trunc(Number(score));
  if (!(score > 0 && score <= 10_000_000)) throw new GameError("Invalid score");
  const [r] = await t`INSERT INTO game_weekly (user_id, game, week_start, high_score) VALUES (${uid}, ${game}, ${weekStart()}, ${score})
                      ON CONFLICT (user_id, game, week_start) DO UPDATE SET high_score = GREATEST(game_weekly.high_score, EXCLUDED.high_score)
                      RETURNING high_score`;
  await t`INSERT INTO game_stats (user_id, game, score, earned) VALUES (${uid}, ${game}, ${score}, 0)`;
  return { new_best: r.high_score === score, best: r.high_score };
}

/** Public all-time boards: test $FORGE won (default) or level/XP. Flagged accounts are left out. */
export async function leaderboard(t: Tx, by = "forge") {
  const rows = by === "level"
    ? await t`SELECT user_id, username, avatar, total_mined, level, xp, league_tier, streak, staff FROM users WHERE risk_flag IS NULL
              ORDER BY level DESC, xp DESC, user_id LIMIT 25`
    : await t`SELECT user_id, username, avatar, total_mined, level, xp, league_tier, streak, staff FROM users WHERE risk_flag IS NULL AND total_mined > 0
              ORDER BY total_mined DESC, level DESC LIMIT 25`;
  return rows.map((r: any) => ({ ...r, user_id: String(r.user_id), total_mined: num(r.total_mined), league_name: TIER_NAMES[r.league_tier] }));
}

export async function gameLeaderboard(t: Tx, game: string) {
  const rows = await t`SELECT u.user_id, u.username, u.staff, w.high_score AS score FROM game_weekly w JOIN users u ON u.user_id = w.user_id
                       WHERE w.game = ${slug(game)} AND w.week_start = ${weekStart()} ORDER BY w.high_score DESC LIMIT 10`;
  return rows.map((r: any) => ({ ...r, user_id: String(r.user_id) }));
}

export async function myGameScore(t: Tx, uid: string, game: string): Promise<number> {
  const [r] = await t`SELECT high_score FROM game_weekly WHERE user_id = ${uid} AND game = ${slug(game)} AND week_start = ${weekStart()}`;
  return r ? r.high_score : 0;
}

// ── referrals ────────────────────────────────────────────────────────
export async function applyReferral(t: Tx, uid: string, code: string, source?: unknown, campaign?: unknown) {
  code = (code || "").trim().toUpperCase();
  const [me] = await t`SELECT referred_by, created_at < (NOW() AT TIME ZONE 'utc') - INTERVAL '7 days' AS old FROM users WHERE user_id = ${uid} FOR UPDATE`;
  if (me.referred_by) return { ok: true, msg: "Already referred" };
  if (me.old) throw new GameError("Referral codes can only be used in your first 7 days");
  const [ref] = await t`SELECT user_id, referred_by FROM users WHERE UPPER(referral_code) = ${code}`;
  if (!ref) throw new GameError("Invalid referral code", 404);
  if (String(ref.user_id) === uid || String(ref.referred_by) === uid) throw new GameError("You can't use that code");
  await t`UPDATE users SET referred_by = ${ref.user_id} WHERE user_id = ${uid}`;
  await t`INSERT INTO referrals (referrer_id, referred_id) VALUES (${ref.user_id}, ${uid}) ON CONFLICT DO NOTHING`;
  const flags = await screenReferral(t, String(ref.user_id), uid, source, campaign);
  return { ok: true, referrer_id: String(ref.user_id), status: flags.length ? "under_review" : "pending" };
}

// ── views ────────────────────────────────────────────────────────────
export async function fullState(t: Tx, uid: string) {
  const [r] = await t`SELECT u.*, s.autominer, s.shield, s.extralife, s.timewarp, s.snakeslow, s.paddleboost, s.padwide,
                             s.mempeek, s.mathhint, s.simonslow, s.loadeddice, s.multiplier_actions_left, s.xp_boost_until,
                             s.earn_pass_until, s.airdrop_boost_until, ug.pickaxe, ug.drill, ug.laser
                      FROM users u LEFT JOIN user_shop s ON s.user_id = u.user_id LEFT JOIN user_upgrades ug ON ug.user_id = u.user_id
                      WHERE u.user_id = ${uid}`;
  if (!r) throw new GameError("User not found", 404);
  const [refCount, refBoost] = await referralBoost(t, uid);
  const [today] = await coinRoomToday(t, uid);
  const cds = await t`SELECT airdrop_type, last_claim FROM airdrop_cooldowns WHERE user_id = ${uid}`;
  const mask = r.weapons_owned || 1;
  const shop: any = {};
  for (const k of ["autominer", "shield", "extralife", "timewarp", "snakeslow", "paddleboost", "padwide", "mempeek", "mathhint", "simonslow", "loadeddice"]) shop[k] = r[k] || 0;
  return {
    user_id: uid, username: r.username, wallet_address: r.wallet_address,
    balance: num(r.balance), coins: num(r.coins), total_mined: num(r.total_mined),
    xp: r.xp, level: r.level, energy: r.energy, streak: r.streak,
    referral_code: r.referral_code, referral_count: refCount, referral_boost: num(refBoost),
    weapons_owned: [0, 1, 2, 3, 4].map((i) => (mask >> i) & 1),
    upgrades: { pickaxe: r.pickaxe || 0, drill: r.drill || 0, laser: r.laser || 0 },
    shop: { ...shop, multiplier_actions_left: r.multiplier_actions_left || 0, xp_boost_until: utcIso(r.xp_boost_until),
            earn_pass_until: utcIso(r.earn_pass_until), airdrop_boost_until: utcIso(r.airdrop_boost_until) },
    airdrops: Object.fromEntries(cds.map((c: any) => [c.airdrop_type, utcIso(c.last_claim)])),
    coins_today: num(today), coin_cap: num(DAILY_COIN_CAP),
    league_tier: r.league_tier, league_name: TIER_NAMES[r.league_tier],
    pass_until: utcIso(r.pass_until), skins_owned: [...(await ownedSkins(t, uid))].sort(), equipped: r.equipped || {},
    avatar: r.avatar || 'ship', title: r.title || null, theme: r.theme || null,
    membership: await activeTier(t, uid), staff: r.staff || null, autominer: await autominerStatus(t, uid),
  };
}

/** Columns of type TIMESTAMP (no tz) hold UTC wall-clock times. */
export function utcIso(d: Date | null | undefined): string | null {
  if (!d) return null;
  // postgres.js parses TIMESTAMP as local time; the runtime runs in UTC on Supabase, so this is a no-op there.
  const x = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return iso(x);
}

export async function publicStats(t: Tx) {
  const [u] = await t`SELECT COUNT(*)::int AS n FROM users`;
  const [w] = await t`SELECT COALESCE(SUM(amount),0) AS w FROM claims WHERE status = 'paid'`;
  const [p] = await t`SELECT COALESCE(SUM(delta),0) AS p FROM ledger WHERE currency = 'forge' AND delta > 0
                      AND (reason LIKE 'daily_prize:%' OR reason LIKE 'league_prize:%' OR reason LIKE 'pool:%')`;
  const [runs] = await t`SELECT COUNT(*)::int AS r FROM runs WHERE status = 'verified'`;
  const [act] = await t`SELECT COUNT(DISTINCT user_id)::int AS n FROM user_activity WHERE day > CURRENT_DATE - 7`;
  const [tq] = await t`SELECT COUNT(*)::int AS n FROM trivia_attempts WHERE finished_at IS NOT NULL`;
  return { totalPlayers: u.n, activePlayers7d: act.n, totalForgeEarned: num(p.p), totalForgeWithdrawn: num(w.w), verifiedRuns: runs.r,
           triviaRounds: tq.n, gameModes: 14 };
}

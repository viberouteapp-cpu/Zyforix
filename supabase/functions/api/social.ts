// Referrals 2.0, share/click tracking and acquisition attribution.
//   • One level only. A referral counts once the new player has genuinely played (see QUALIFY), and
//     anything suspicious (same network as the referrer, a burst of sign-ups) is held for review.
//   • Milestone rewards are Coins, badges and cosmetics; test $FORGE only from the budgeted "referral" pool.
//   • Sharing a link or getting clicks never pays anything by itself.
import { config } from "./config.ts";
import { D, GameError, num, type Tx } from "./db.ts";
import { creditCoins, grantItem, SKINS } from "./economy.ts";
import { payFromPool } from "./pools.ts";

export const QUALIFY = { min_age_hours: 48, min_days: 3, min_plays: 10, verified_activity: true };
export const MILESTONES = [
  { at: 1, coins: 250 },
  { at: 3, coins: 600, badge: "referral_pioneer" },
  { at: 5, coins: 1000, cosmetic: "ship_crimson" },
  { at: 10, coins: 2000, forge: 5 },
  { at: 25, coins: 4000, badge: "community_builder" },
];
export const CUT_CAPS = { coins_per_referral: 2000, forge_per_referral: 5 };
const CHANNELS = new Set(["whatsapp", "telegram", "x", "copy", "native", "direct", "facebook", "email", "qr", "other"]);
const clean = (v: unknown, max = 40) => (typeof v === "string" ? v.toLowerCase().replace(/[^a-z0-9_.-]/g, "").slice(0, max) || null : null);

async function hmacHex(msg: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(config.SESSION_SECRET || "zyforix"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)))].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}
/** Keyed hash of the caller's network address. Raw addresses are never stored. */
export const ipHash = (ip: string) => (ip && ip !== "?" ? hmacHex("ip:" + ip) : Promise.resolve(null));
const visitorHash = (ip: string, ua: string) => hmacHex(`v:${ip}:${ua}:${new Date().toISOString().slice(0, 10)}`);

/** Called on every sign-in: remember the hashed network (for duplicate checks) and first-touch attribution. */
export async function noteLogin(t: Tx, uid: string, ip: string, attribution: any) {
  const h = await ipHash(ip);
  const source = clean(attribution?.source), campaign = clean(attribution?.campaign, 60);
  await t`UPDATE users SET last_ip_hash = COALESCE(${h}, last_ip_hash), signup_ip_hash = COALESCE(signup_ip_hash, ${h}),
            acq_source = COALESCE(acq_source, ${source}), acq_campaign = COALESCE(acq_campaign, ${campaign}) WHERE user_id = ${uid}`;
}

export async function recordClick(t: Tx, code: string, ip: string, ua: string, channel: unknown, campaign: unknown) {
  code = String(code || "").trim().toUpperCase().slice(0, 40);
  const [ref] = await t`SELECT user_id FROM users WHERE UPPER(referral_code) = ${code}`;
  if (!ref) return { ok: false };
  const ch = clean(channel);
  await t`INSERT INTO share_events (kind, ref, channel, campaign, visitor) VALUES ('ref_click', ${code}, ${ch && CHANNELS.has(ch) ? ch : "direct"},
            ${clean(campaign, 60)}, ${await visitorHash(ip, ua)}) ON CONFLICT DO NOTHING`;
  return { ok: true };
}

export async function recordShare(t: Tx, uid: string | null, what: unknown, ref: unknown, channel: unknown) {
  const kind = clean(what, 20), ch = clean(channel);
  if (!kind || !["duel", "referral", "score", "trivia", "goal"].includes(kind)) throw new GameError("Unknown share", 422);
  await t`INSERT INTO share_events (kind, ref, user_id, channel) VALUES ('share', ${kind + ":" + String(ref ?? "").slice(0, 40)}, ${uid},
            ${ch && CHANNELS.has(ch) ? ch : "other"})`;
  return { ok: true };
}

export async function recordDuelView(t: Tx, duelId: string, uid: string | null, ip: string, ua: string) {
  await t`INSERT INTO share_events (kind, ref, user_id, visitor) VALUES ('duel_view', ${duelId}, ${uid}, ${await visitorHash(ip, ua)}) ON CONFLICT DO NOTHING`;
}

/** Fraud checks when a referral is first applied. Flags hold the referral for review; nothing is auto-paid. */
export async function screenReferral(t: Tx, referrerId: string, referredId: string, source: unknown, campaign: unknown) {
  const flags: string[] = [];
  const [a] = await t`SELECT wallet_address, signup_ip_hash, last_ip_hash FROM users WHERE user_id = ${referrerId}`;
  const [b] = await t`SELECT wallet_address, signup_ip_hash, last_ip_hash FROM users WHERE user_id = ${referredId}`;
  if (a && b) {
    const aIps = [a.signup_ip_hash, a.last_ip_hash].filter(Boolean), bIps = [b.signup_ip_hash, b.last_ip_hash].filter(Boolean);
    if (bIps.some((x: string) => aIps.includes(x))) flags.push("same_network");
    if (a.wallet_address && a.wallet_address === b.wallet_address) flags.push("same_wallet");
  }
  const [{ n }] = await t`SELECT COUNT(*)::int AS n FROM referrals WHERE referrer_id = ${referrerId} AND created_at > NOW() - INTERVAL '1 hour'`;
  if (n > 10) flags.push("burst");
  await t`UPDATE referrals SET source = ${clean(source) || "direct"}, campaign = ${clean(campaign, 60)}, fraud_flags = ${flags},
            status = ${flags.length ? "held" : "pending"} WHERE referred_id = ${referredId}`;
  return flags;
}

async function referredProgress(t: Tx, ids: string[]) {
  if (!ids.length) return new Map();
  const rows = await t`
    SELECT u.user_id, u.created_at, u.risk_flag,
      (SELECT COUNT(*) FROM user_activity a WHERE a.user_id = u.user_id)::int AS days,
      ((SELECT COUNT(*) FROM game_stats g WHERE g.user_id = u.user_id) + (SELECT COUNT(*) FROM runs r WHERE r.user_id = u.user_id AND r.status = 'verified'))::int AS plays,
      ((SELECT COUNT(*) FROM runs r WHERE r.user_id = u.user_id AND r.status = 'verified')
        + (SELECT COUNT(*) FROM trivia_attempts ta WHERE ta.user_id = u.user_id AND ta.finished_at IS NOT NULL))::int AS verified,
      EXTRACT(EPOCH FROM (NOW() - u.created_at)) / 3600 AS age_h
    FROM users u WHERE u.user_id = ANY(${ids}::bigint[])`;
  return new Map(rows.map((r: any) => [String(r.user_id), r]));
}
const meets = (p: any) => p && !p.risk_flag && Number(p.age_h) >= QUALIFY.min_age_hours && p.days >= QUALIFY.min_days && p.plays >= QUALIFY.min_plays && p.verified > 0;

async function payMilestones(t: Tx, referrer: string) {
  const [{ q }] = await t`SELECT COUNT(*)::int AS q FROM referrals WHERE referrer_id = ${referrer} AND status = 'qualified'`;
  const paid: number[] = [];
  for (const m of MILESTONES) {
    if (q < m.at) break;
    const ins = await t`INSERT INTO referral_milestones_paid (user_id, milestone, coins) VALUES (${referrer}, ${m.at}, ${m.coins}) ON CONFLICT DO NOTHING RETURNING milestone`;
    if (!ins.length) continue;
    await creditCoins(t, referrer, D(m.coins), `ref_milestone:${m.at}`, false);
    if ((m as any).badge) await t`INSERT INTO user_achievements (user_id, ach_id) VALUES (${referrer}, ${(m as any).badge}) ON CONFLICT DO NOTHING`;
    if ((m as any).cosmetic && SKINS[(m as any).cosmetic]) await grantItem(t, referrer, (m as any).cosmetic, `ref_milestone:${m.at}`);
    if ((m as any).forge) {
      const amt = await payFromPool(t, "referral", referrer, (m as any).forge, `ref_milestone:${m.at}`);
      if (amt.gt(0)) await t`UPDATE referral_milestones_paid SET forge = ${amt.toString()} WHERE user_id = ${referrer} AND milestone = ${m.at}`;
    }
    paid.push(m.at);
  }
  return paid;
}

/** Job: qualify pending referrals whose new player has really played, then pay any milestones reached. */
export async function qualifyReferrals(t: Tx) {
  const pending = await t`SELECT referrer_id, referred_id FROM referrals WHERE status = 'pending' ORDER BY created_at LIMIT 500`;
  const prog = await referredProgress(t, pending.map((r: any) => String(r.referred_id)));
  const touched = new Set<string>();
  let qualified = 0;
  for (const r of pending) {
    if (!meets(prog.get(String(r.referred_id)))) continue;
    const upd = await t`UPDATE referrals SET status = 'qualified', qualified_at = NOW() WHERE referred_id = ${r.referred_id} AND status = 'pending' RETURNING referrer_id`;
    if (upd.length) { qualified++; touched.add(String(r.referrer_id)); }
  }
  const milestones: Record<string, number[]> = {};
  for (const ref of touched) { const p = await payMilestones(t, ref); if (p.length) milestones[ref] = p; }
  return { checked: pending.length, qualified, milestones };
}

export async function reviewReferral(t: Tx, referredId: string, decision: string, admin: string) {
  if (!["approve", "reject"].includes(decision)) throw new GameError("decision: approve or reject", 422);
  const upd = await t`UPDATE referrals SET status = ${decision === "approve" ? "pending" : "rejected"}, reviewed_by = ${admin.slice(0, 60)}
                      WHERE referred_id = ${referredId} AND status = 'held' RETURNING referrer_id`;
  if (!upd.length) throw new GameError("No held referral for that player", 404);
  return { referred_id: referredId, status: decision === "approve" ? "pending (will qualify once they've played)" : "rejected" };
}

const mask = (name: string | null) => { const s = String(name || "Player"); return s.length <= 3 ? s[0] + "**" : s.slice(0, 2) + "•••" + s.slice(-2); };

export async function referralDashboard(t: Tx, uid: string) {
  const [u] = await t`SELECT referral_code FROM users WHERE user_id = ${uid}`;
  if (!u) throw new GameError("User not found", 404);
  const code = u.referral_code;
  const [{ clicks }] = await t`SELECT COUNT(*)::int AS clicks FROM share_events WHERE kind = 'ref_click' AND ref = ${String(code).toUpperCase()}`;
  const byChannel = await t`SELECT channel, COUNT(*)::int AS n FROM share_events WHERE kind = 'ref_click' AND ref = ${String(code).toUpperCase()} GROUP BY 1 ORDER BY 2 DESC`;
  const refs = await t`SELECT r.referred_id, r.status, r.created_at, r.qualified_at, r.fraud_flags, r.source, u.username,
                              EXISTS (SELECT 1 FROM user_activity a WHERE a.user_id = r.referred_id AND a.day > CURRENT_DATE - 7) AS active
                       FROM referrals r JOIN users u ON u.user_id = r.referred_id WHERE r.referrer_id = ${uid} ORDER BY r.created_at DESC LIMIT 100`;
  const prog = await referredProgress(t, refs.filter((r: any) => r.status === "pending").map((r: any) => String(r.referred_id)));
  const count = (s: string) => refs.filter((r: any) => r.status === s).length;
  const [earned] = await t`SELECT COALESCE(SUM(delta) FILTER (WHERE currency = 'coins'), 0) AS coins, COALESCE(SUM(delta) FILTER (WHERE currency = 'forge'), 0) AS forge
                           FROM ledger WHERE user_id = ${uid} AND delta > 0
                             AND (reason LIKE 'referral:%' OR reason LIKE 'referral_prize:%' OR reason LIKE 'ref_milestone:%' OR reason LIKE 'pool:referral:%')`;
  const paid = new Set((await t`SELECT milestone FROM referral_milestones_paid WHERE user_id = ${uid}`).map((r: any) => r.milestone));
  const qualified = count("qualified");
  return {
    code, link_web: `${config.WEBAPP_URL}/?ref=${encodeURIComponent(code)}`,
    link_telegram: config.BOT_USERNAME ? `https://t.me/${config.BOT_USERNAME}?start=${encodeURIComponent(code)}` : null,
    stats: { clicks, registrations: refs.length, qualified, pending: count("pending"), held: count("held"), rejected: count("rejected"),
             active: refs.filter((r: any) => r.active).length, rewards_coins: num(earned.coins), rewards_forge: num(earned.forge) },
    clicks_by_channel: byChannel,
    milestones: MILESTONES.map((m: any) => ({ at: m.at, coins: m.coins, badge: m.badge || null, cosmetic: m.cosmetic || null, forge: m.forge || 0,
                                             reached: qualified >= m.at, paid: paid.has(m.at) })),
    referred: refs.map((r: any) => {
      const p = prog.get(String(r.referred_id));
      return { name: mask(r.username), joined: r.created_at, status: r.status, qualified_at: r.qualified_at, active: r.active,
               checklist: p ? { days: Math.min(p.days, QUALIFY.min_days), plays: Math.min(p.plays, QUALIFY.min_plays), verified: p.verified > 0,
                                hours: Math.min(Math.floor(Number(p.age_h)), QUALIFY.min_age_hours) } : null,
               under_review: r.status === "held" };
    }),
    rules: { ...QUALIFY, ...CUT_CAPS, one_level: true },
  };
}

export async function referralCampaignStats(t: Tx) {
  const clicks = await t`SELECT COALESCE(campaign, '(none)') AS campaign, channel, COUNT(*)::int AS clicks FROM share_events
                         WHERE kind = 'ref_click' AND created_at > NOW() - INTERVAL '90 days' GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 100`;
  const regs = await t`SELECT COALESCE(campaign, '(none)') AS campaign, COALESCE(source, 'direct') AS source, COUNT(*)::int AS registrations,
                              COUNT(*) FILTER (WHERE status = 'qualified')::int AS qualified, COUNT(*) FILTER (WHERE status = 'held')::int AS held,
                              COUNT(*) FILTER (WHERE status = 'rejected')::int AS rejected
                       FROM referrals WHERE created_at > NOW() - INTERVAL '90 days' GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 100`;
  const held = await t`SELECT r.referred_id::text, r.referrer_id::text, r.fraud_flags, r.created_at, a.username AS referrer, b.username AS referred
                       FROM referrals r JOIN users a ON a.user_id = r.referrer_id JOIN users b ON b.user_id = r.referred_id
                       WHERE r.status = 'held' ORDER BY r.created_at DESC LIMIT 100`;
  const shares = await t`SELECT split_part(ref, ':', 1) AS what, channel, COUNT(*)::int AS n FROM share_events
                         WHERE kind = 'share' AND created_at > NOW() - INTERVAL '30 days' GROUP BY 1, 2 ORDER BY 3 DESC`;
  return { clicks, registrations: regs, held_for_review: held, shares };
}

// Budgeted testnet $FORGE reward pools. Every pooled payout is capped by the pool's remaining budget
// and its per-user cap, recorded once per (pool, user, reason), and refused for risk-flagged accounts.
import { D, Decimal, q18, type Tx } from "./db.ts";
import { credit } from "./economy.ts";
import { sponsorPoolOpen } from "./campaigns.ts";

export const DEFAULT_POOLS = [
  { id: "trivia", name: "Weekly trivia championship", kind: "trivia", budget: "100", per_user_cap: "0" },
  { id: "quest", name: "Quest rewards", kind: "quest", budget: "0", per_user_cap: "0" },
  { id: "community", name: "Community goals", kind: "community", budget: "300", per_user_cap: "0" },
  { id: "referral", name: "Referral milestones", kind: "referral", budget: "100", per_user_cap: "0" },
];
export const POOL_KINDS = ["trivia", "quest", "community", "sponsor", "referral"];

export async function ensurePools(t: Tx) {
  for (const p of DEFAULT_POOLS) {
    await t`INSERT INTO reward_pools (id, name, kind, budget, per_user_cap) VALUES (${p.id}, ${p.name}, ${p.kind}, ${p.budget}, ${p.per_user_cap})
            ON CONFLICT (id) DO NOTHING`;
  }
}

/** Pays up to `amount` test $FORGE from a pool. Returns what was actually paid (0 when the pool is empty,
 *  inactive, the user is flagged, the user hit the cap, or this reason was already paid). */
export async function payFromPool(t: Tx, poolId: string | null | undefined, uid: string, amount: Decimal.Value, reason: string): Promise<Decimal> {
  const want = q18(amount);
  if (!poolId || want.lte(0)) return D(0);
  const [p] = await t`SELECT * FROM reward_pools WHERE id = ${poolId} FOR UPDATE`;
  if (!p || !p.active) return D(0);
  if (p.kind === "sponsor" && !(await sponsorPoolOpen(t, p.campaign_id))) return D(0);   // unapproved sponsor prizes are never paid
  const [u] = await t`SELECT risk_flag FROM users WHERE user_id = ${uid}`;
  if (!u || u.risk_flag) return D(0);
  let amt = Decimal.min(want, D(p.budget).minus(p.spent));
  if (D(p.per_user_cap).gt(0)) {
    const [s] = await t`SELECT COALESCE(SUM(amount), 0) AS s FROM pool_payouts WHERE pool_id = ${poolId} AND user_id = ${uid}`;
    amt = Decimal.min(amt, D(p.per_user_cap).minus(s.s));
  }
  amt = q18(Decimal.max(0, amt));
  if (amt.lte(0)) return D(0);
  const ins = await t`INSERT INTO pool_payouts (pool_id, user_id, amount, reason) VALUES (${poolId}, ${uid}, ${amt.toString()}, ${reason})
                      ON CONFLICT DO NOTHING RETURNING id`;
  if (!ins.length) return D(0);
  await t`UPDATE reward_pools SET spent = spent + ${amt.toString()} WHERE id = ${poolId}`;
  await credit(t, uid, amt, `pool:${poolId}:${reason}`);
  return amt;
}

export async function listPools(t: Tx) {
  return (await t`SELECT * FROM reward_pools ORDER BY kind, id`).map((p: any) => ({ ...p, budget: Number(p.budget), spent: Number(p.spent),
    per_user_cap: Number(p.per_user_cap), remaining: Number(D(p.budget).minus(p.spent)) }));
}

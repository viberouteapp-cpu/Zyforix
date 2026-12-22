// Treasury: revenue (gross, fees, refunds, net) from recorded purchases plus manually recorded income,
// and allocations/expenses that need approval by someone other than their creator (two approvers when large or on-chain).
// Nothing here moves money: it is the accounting record and approval trail. On-chain moves are executed through a multisig
// and their Safe transaction link / hash is recorded here.
import { GameError, type Tx } from "./db.ts";

export const TWO_APPROVER_CENTS = 100_000;     // $1,000 and above (or any on-chain move) needs two approvers
const INCOME_SOURCES = ["sponsorship", "advertising", "b2b", "developer", "other"];

async function categories(t: Tx) {
  const defaults = [["operating", "Operating reserve", 30], ["marketing", "Marketing & user acquisition", 20], ["liquidity", "Liquidity reserve", 10],
                    ["product", "Product development", 20], ["rewards", "Player reward funding", 10], ["tax", "Tax & compliance reserve", 10]];
  for (const [id, name, pct] of defaults) await t`INSERT INTO treasury_categories (id, name, target_pct) VALUES (${id}, ${name}, ${pct}) ON CONFLICT DO NOTHING`;
  return (await t`SELECT * FROM treasury_categories ORDER BY id`).map((c: any) => ({ ...c, target_pct: Number(c.target_pct) }));
}

const monthOk = (m: unknown) => typeof m === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);

export async function summary(t: Tx, months = 12) {
  const cats = await categories(t);
  const revenue = await t`
    SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month,
      CASE WHEN provider = 'stars' THEN 'telegram_stars' WHEN kind IN ('subscription', 'renewal') THEN 'memberships' ELSE 'digital_items' END AS source,
      SUM(usd_cents)::bigint AS gross, SUM(fee_cents)::bigint AS fees, SUM(refunded_cents)::bigint AS refunds, COUNT(*)::int AS n,
      BOOL_OR(fee_estimated) AS fees_estimated
    FROM purchases WHERE NOT test_mode AND created_at > date_trunc('month', NOW()) - make_interval(months => ${months}) GROUP BY 1, 2 ORDER BY 1, 2`;
  const income = await t`SELECT to_char(date_trunc('month', occurred_on), 'YYYY-MM') AS month, source, SUM(amount_cents)::bigint AS gross, COUNT(*)::int AS n
                         FROM treasury_entries WHERE kind = 'income' AND status = 'approved' AND occurred_on > (date_trunc('month', NOW()) - make_interval(months => ${months}))::date
                         GROUP BY 1, 2 ORDER BY 1, 2`;
  const byCat = await t`SELECT category, kind, SUM(amount_cents)::bigint AS cents FROM treasury_entries WHERE kind IN ('allocation', 'expense') AND status = 'approved'
                        GROUP BY 1, 2`;
  const byCampaign = await t`SELECT campaign_id, SUM(amount_cents)::bigint AS cents FROM treasury_entries WHERE kind = 'income' AND status = 'approved' AND campaign_id IS NOT NULL GROUP BY 1`;
  const pending = (await t`SELECT * FROM treasury_entries WHERE status = 'pending' ORDER BY created_at`).map((e: any) => ({ ...e, id: Number(e.id), amount_cents: Number(e.amount_cents) }));
  const months_: Record<string, any> = {};
  for (const r of revenue) {
    const m = (months_[r.month] ||= { month: r.month, gross: 0, fees: 0, refunds: 0, net: 0, by_source: {} as Record<string, number> });
    m.gross += Number(r.gross); m.fees += Number(r.fees); m.refunds += Number(r.refunds); m.by_source[r.source] = (m.by_source[r.source] || 0) + Number(r.gross);
  }
  for (const r of income) {
    const m = (months_[r.month] ||= { month: r.month, gross: 0, fees: 0, refunds: 0, net: 0, by_source: {} as Record<string, number> });
    m.gross += Number(r.gross); m.by_source[r.source] = (m.by_source[r.source] || 0) + Number(r.gross);
  }
  const monthly = Object.values(months_).sort((a: any, b: any) => a.month.localeCompare(b.month)).map((m: any) => ({ ...m, net: m.gross - m.fees - m.refunds }));
  const totals = monthly.reduce((a: any, m: any) => ({ gross: a.gross + m.gross, fees: a.fees + m.fees, refunds: a.refunds + m.refunds, net: a.net + m.net }),
                                { gross: 0, fees: 0, refunds: 0, net: 0 });
  const bySource: Record<string, number> = {};
  for (const m of monthly) for (const [k, v] of Object.entries(m.by_source)) bySource[k] = (bySource[k] || 0) + (v as number);
  const allocated = (id: string, kind: string) => Number(byCat.find((r: any) => r.category === id && r.kind === kind)?.cents || 0);
  return {
    currency: "usd_cents", totals, by_source: bySource, monthly,
    by_campaign: byCampaign.map((r: any) => ({ campaign_id: r.campaign_id, cents: Number(r.cents) })),
    categories: cats.map((c: any) => ({ ...c, target_cents: Math.round(totals.net * c.target_pct / 100), allocated_cents: allocated(c.id, "allocation"),
                                        spent_cents: allocated(c.id, "expense"), balance_cents: allocated(c.id, "allocation") - allocated(c.id, "expense") })),
    unallocated_cents: totals.net - cats.reduce((s: number, c: any) => s + allocated(c.id, "allocation"), 0),
    pending, two_approver_threshold_cents: TWO_APPROVER_CENTS,
    notes: ["Stars revenue is converted at Telegram's developer payout estimate.", "Stripe fees are exact when Stripe reports them, otherwise estimated at 2.9% + 30¢.",
            "Commercial revenue is never sent to a liquidity pool automatically; every liquidity move is recorded here and executed through the multisig."],
  };
}

export async function createEntry(t: Tx, b: any, actor: string) {
  const kind = String(b.kind || "");
  if (!["income", "allocation", "expense"].includes(kind)) throw new GameError("kind: income, allocation or expense", 422);
  const cents = Math.round(Number(b.amount_usd) * 100);
  if (!(cents > 0 && cents < 1e12)) throw new GameError("amount_usd must be positive", 422);
  const memo = typeof b.memo === "string" ? b.memo.trim().slice(0, 500) : "";
  if (memo.length < 3) throw new GameError("memo: say what this is for", 422);
  let source: string | null = null, category: string | null = null;
  if (kind === "income") { source = String(b.source || ""); if (!INCOME_SOURCES.includes(source)) throw new GameError("source: " + INCOME_SOURCES.join(", "), 422); }
  else {
    category = String(b.category || "");
    if (!(await categories(t)).some((c: any) => c.id === category)) throw new GameError("category: unknown", 422);
  }
  const onchain = b.onchain === true;
  if (onchain && !(typeof b.safe_tx_url === "string" && /^https:\/\/\S+$/.test(b.safe_tx_url))) throw new GameError("On-chain moves need the multisig (Safe) transaction link", 422);
  if (category === "liquidity" && kind === "allocation" && !onchain) throw new GameError("Liquidity deployments must be recorded as on-chain multisig moves", 422);
  const occurred = b.occurred_on && /^\d{4}-\d{2}-\d{2}$/.test(String(b.occurred_on)) ? String(b.occurred_on) : null;
  const required = onchain || cents >= TWO_APPROVER_CENTS ? 2 : 1;
  const [r] = await t`INSERT INTO treasury_entries (kind, source, category, amount_cents, memo, campaign_id, onchain, safe_tx_url, tx_hash, required_approvals, created_by, occurred_on)
                      VALUES (${kind}, ${source}, ${category}, ${cents}, ${memo}, ${b.campaign_id ? String(b.campaign_id).slice(0, 40) : null}, ${onchain},
                              ${onchain ? b.safe_tx_url : null}, ${typeof b.tx_hash === "string" && /^0x[0-9a-fA-F]{64}$/.test(b.tx_hash) ? b.tx_hash : null},
                              ${required}, ${actor}, ${occurred ?? new Date().toISOString().slice(0, 10)}) RETURNING id`;
  return { id: Number(r.id), status: "pending", required_approvals: required };
}

export async function decide(t: Tx, id: number, decision: string, actor: string) {
  const [e] = await t`SELECT * FROM treasury_entries WHERE id = ${id} FOR UPDATE`;
  if (!e) throw new GameError("Entry not found", 404);
  if (e.status !== "pending") throw new GameError("Already decided", 409);
  if (e.created_by === actor) throw new GameError("Someone other than the creator must approve this", 403);
  if (e.approvals.includes(actor)) throw new GameError("You've already approved this", 409);
  if (decision === "reject") { await t`UPDATE treasury_entries SET status = 'rejected', decided_at = NOW() WHERE id = ${id}`; return { id, status: "rejected" }; }
  if (decision !== "approve") throw new GameError("decision: approve or reject", 422);
  const approvals = [...e.approvals, actor];
  const done = approvals.length >= e.required_approvals;
  await t`UPDATE treasury_entries SET approvals = ${approvals}, status = ${done ? "approved" : "pending"}, decided_at = ${done ? new Date() : null} WHERE id = ${id}`;
  return { id, status: done ? "approved" : "pending", approvals: approvals.length, required: e.required_approvals };
}

export async function monthlyReport(t: Tx, month: unknown) {
  if (!monthOk(month)) throw new GameError("month: YYYY-MM", 422);
  const start = `${month}-01`;
  const purchases = await t`SELECT provider, kind, sku, COUNT(*)::int AS n, SUM(usd_cents)::bigint AS gross, SUM(fee_cents)::bigint AS fees, SUM(refunded_cents)::bigint AS refunds
                            FROM purchases WHERE NOT test_mode AND created_at >= ${start}::date AND created_at < ${start}::date + INTERVAL '1 month' GROUP BY 1, 2, 3 ORDER BY gross DESC`;
  const entries = await t`SELECT id, kind, source, category, amount_cents, memo, status, onchain, safe_tx_url, tx_hash, created_by, approvals, occurred_on::text
                          FROM treasury_entries WHERE occurred_on >= ${start}::date AND occurred_on < (${start}::date + INTERVAL '1 month')::date ORDER BY occurred_on, id`;
  const g = purchases.reduce((a: any, p: any) => ({ gross: a.gross + Number(p.gross), fees: a.fees + Number(p.fees), refunds: a.refunds + Number(p.refunds) }), { gross: 0, fees: 0, refunds: 0 });
  const other = entries.filter((e: any) => e.kind === "income" && e.status === "approved").reduce((s: number, e: any) => s + Number(e.amount_cents), 0);
  const lines = [["type", "source/category", "detail", "count", "gross_usd", "fees_usd", "refunds_usd", "status", "approvals"].join(",")];
  for (const p of purchases) lines.push(["sale", p.provider, `${p.kind}:${p.sku}`, p.n, Number(p.gross) / 100, Number(p.fees) / 100, Number(p.refunds) / 100, "paid", ""].join(","));
  for (const e of entries) lines.push([e.kind, e.source || e.category, JSON.stringify(e.memo), 1, Number(e.amount_cents) / 100, 0, 0, e.status, e.approvals.length].join(","));
  return { month, sales: { ...g, net: g.gross - g.fees - g.refunds }, other_income: other, total_net: g.gross - g.fees - g.refunds + other,
           purchases: purchases.map((p: any) => ({ ...p, gross: Number(p.gross), fees: Number(p.fees), refunds: Number(p.refunds) })),
           entries: entries.map((e: any) => ({ ...e, id: Number(e.id), amount_cents: Number(e.amount_cents) })), csv: lines.join("\n") };
}

export async function setTargets(t: Tx, b: any) {
  const cats = await categories(t);
  const targets = b.targets || {};
  let sum = 0;
  for (const c of cats) { const v = c.id in targets ? Number(targets[c.id]) : c.target_pct; if (!(v >= 0 && v <= 100)) throw new GameError(`${c.id}: 0–100`, 422); sum += v; }
  if (Math.abs(sum - 100) > 0.01) throw new GameError(`Targets must add up to 100% (now ${sum}%)`, 422);
  for (const c of cats) if (c.id in targets) await t`UPDATE treasury_categories SET target_pct = ${Number(targets[c.id])} WHERE id = ${c.id}`;
  return categories(t);
}

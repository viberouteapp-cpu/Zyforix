// Early Player Rewards Migration: eligibility ledger, snapshots, Merkle allocations and appeals.
//   • Eligibility is built from each player's recorded reward history (the ledger), never from wallet balances,
//     so transferred, purchased or manually adjusted test tokens are not treated as earned rewards.
//   • No ratio is hard-coded. Final allocations, the Merkle root and claims stay off until legal, supply and
//     security approvals and a public announcement are recorded.
import { encodeAbiParameters, keccak256, concat, getAddress } from "npm:viem@2";
import { D, Decimal, GameError, num, q18, type Tx } from "./db.ts";

export const CATEGORIES: Record<string, { label: string; eligible: boolean; why: string }> = {
  arena_daily: { label: "Daily Arena prizes", eligible: true, why: "Earned by verified Arena play" },
  arena_league: { label: "Weekly league prizes", eligible: true, why: "Earned by verified Arena play" },
  trivia: { label: "Trivia championship", eligible: true, why: "Earned by server-graded trivia" },
  community: { label: "Community goals", eligible: true, why: "Earned by contributing to a community goal" },
  quest: { label: "Quest rewards", eligible: true, why: "Earned by completing server-validated quests" },
  referral: { label: "Referral rewards", eligible: false, why: "Referral rewards are listed separately and not included unless the published rules say so" },
  promotional: { label: "Promotional / sponsored", eligible: false, why: "Promotional distributions are excluded" },
  purchased: { label: "Purchased test $FORGE", eligible: false, why: "Test tokens bought in earlier bundles are excluded" },
  manual: { label: "Manual adjustments", eligible: false, why: "Manually adjusted balances are excluded" },
  other: { label: "Other", eligible: false, why: "Unclassified entries need manual review" },
};

function classify(reason: string, poolKinds: Map<string, string>): string | null {
  if (reason.startsWith("daily_prize:")) return "arena_daily";
  if (reason.startsWith("league_prize:")) return "arena_league";
  if (reason.startsWith("referral_prize:")) return "referral";
  if (reason.startsWith("stripe:")) return "purchased";
  if (reason.startsWith("withdraw_refund:") || reason.startsWith("merged_from:")) return null;      // reversals / transfers, not earnings
  if (reason.startsWith("admin") || reason.startsWith("manual")) return "manual";
  if (reason.startsWith("pool:")) {
    const kind = poolKinds.get(reason.split(":")[1]);
    return kind === "trivia" ? "trivia" : kind === "community" ? "community" : kind === "quest" ? "quest" : kind === "referral" ? "referral" : "promotional";
  }
  return "other";
}

type Breakdown = Record<string, string>;
/** Per-player earned history up to the cutoff, by category. Merged web accounts pass their history to the account they merged into. */
async function histories(t: Tx, cutoff: Date, only?: string) {
  const poolKinds = new Map((await t`SELECT id, kind FROM reward_pools`).map((p: any) => [p.id, p.kind]));
  const rows = only
    ? await t`SELECT user_id::text AS uid, reason, delta FROM ledger WHERE currency = 'forge' AND created_at <= ${cutoff} AND (delta > 0 OR reason LIKE 'merged_into:%')
              AND (user_id = ${only} OR user_id IN (SELECT user_id FROM ledger WHERE reason = ${"merged_into:" + only}))`
    : await t`SELECT user_id::text AS uid, reason, delta FROM ledger WHERE currency = 'forge' AND created_at <= ${cutoff} AND (delta > 0 OR reason LIKE 'merged_into:%')`;
  const by = new Map<string, Record<string, Decimal>>();
  const merges: [string, string][] = [];
  for (const r of rows) {
    if (r.reason.startsWith("merged_into:")) { merges.push([r.uid, r.reason.slice(12)]); continue; }
    const cat = classify(r.reason, poolKinds);
    if (!cat) continue;
    const m = by.get(r.uid) || {};
    m[cat] = (m[cat] || D(0)).plus(r.delta);
    by.set(r.uid, m);
  }
  for (const [src, dst] of merges) {
    const s = by.get(src); if (!s) continue;
    const d = by.get(dst) || {};
    for (const [k, v] of Object.entries(s)) d[k] = (d[k] || D(0)).plus(v);
    by.set(dst, d); by.delete(src);
  }
  return by;
}

async function fraudFlags(t: Tx, uids: string[]) {
  if (!uids.length) return new Map<string, string[]>();
  const rows = await t`
    SELECT u.user_id::text AS uid, u.wallet_address, u.risk_flag,
      (SELECT COUNT(*) FROM runs r WHERE r.user_id = u.user_id AND r.status = 'rejected')::int AS rejected_runs,
      (SELECT COUNT(*) FROM referrals f WHERE f.referrer_id = u.user_id AND f.status IN ('held', 'rejected'))::int AS bad_refs,
      (SELECT COUNT(*) FROM users o WHERE o.user_id <> u.user_id AND u.signup_ip_hash IS NOT NULL AND o.signup_ip_hash = u.signup_ip_hash
                                       AND EXISTS (SELECT 1 FROM ledger l WHERE l.user_id = o.user_id AND l.currency = 'forge' AND l.delta > 0))::int AS shared_net
    FROM users u WHERE u.user_id = ANY(${uids}::bigint[])`;
  const out = new Map<string, string[]>();
  for (const r of rows) {
    const f: string[] = [];
    if (!r.wallet_address) f.push("no_verified_wallet");
    if (r.risk_flag) f.push("flagged:" + r.risk_flag);
    if (r.rejected_runs >= 3) f.push(`rejected_runs:${r.rejected_runs}`);
    if (r.bad_refs > 0) f.push(`referrals_held_or_rejected:${r.bad_refs}`);
    if (r.shared_net > 0) f.push(`shares_network_with:${r.shared_net}`);
    out.set(r.uid, f);
  }
  return out;
}

const split = (b: Record<string, Decimal>) => {
  let eligible = D(0), excluded = D(0);
  const breakdown: Record<string, { amount: number; eligible: boolean }> = {};
  for (const [k, v] of Object.entries(b)) {
    const ok = CATEGORIES[k]?.eligible ?? false;
    breakdown[k] = { amount: v.toNumber(), eligible: ok };
    ok ? (eligible = eligible.plus(v)) : (excluded = excluded.plus(v));
  }
  return { breakdown, eligible: q18(eligible), excluded: q18(excluded) };
};

export async function config(t: Tx) {
  await t`INSERT INTO migration_config (id) VALUES (1) ON CONFLICT DO NOTHING`;
  return (await t`SELECT * FROM migration_config WHERE id = 1`)[0];
}
const ratioOf = (c: any): { num: number; den: number } | null => (c.ratio_num && c.ratio_den ? { num: Number(c.ratio_num), den: Number(c.ratio_den) } : null);

/** Public programme status (for the Early Player Programme page). */
export async function publicStatus(t: Tx) {
  const c = await config(t);
  const [snap] = await t`SELECT id, cutoff_at, created_at, totals FROM migration_snapshots WHERE final ORDER BY id DESC LIMIT 1`;
  return { status: c.status, approved: ["approved", "snapshot", "claims_open", "closed"].includes(c.status),
           ratio: ratioOf(c), proposed_ratios: ["1:1", "10:1", "100:1", "1,000:1"], preferred: "1:1 (subject to supply modelling, legal approval and the mainnet allocation)",
           cutoff_at: c.cutoff_at, announcement_url: c.announcement_url, mainnet_cap: num(c.mainnet_cap), per_wallet_cap: num(c.per_wallet_cap),
           categories: CATEGORIES, approvals: { legal: c.legal_ok, supply: c.supply_ok, security: c.security_ok },
           snapshot: snap ? { id: Number(snap.id), cutoff_at: snap.cutoff_at, players: snap.totals?.players ?? null } : null,
           claims_open: c.status === "claims_open" };
}

/** A player's own eligibility, live until a snapshot exists. */
export async function myEligibility(t: Tx, uid: string) {
  const c = await config(t);
  const cutoff = c.cutoff_at && new Date(c.cutoff_at) < new Date() ? new Date(c.cutoff_at) : new Date();
  const h = (await histories(t, cutoff, uid)).get(uid) || {};
  const s = split(h);
  const flags = (await fraudFlags(t, [uid])).get(uid) || [];
  const [snap] = await t`SELECT s.id, s.final, a.eligible_amount, a.review_status, a.review_note, a.mainnet_amount, a.wallet_address
                         FROM migration_snapshots s JOIN migration_allocations a ON a.snapshot_id = s.id AND a.user_id = ${uid}
                         ORDER BY s.final DESC, s.id DESC LIMIT 1`;
  const appeals = await t`SELECT id, message, status, response, created_at, resolved_at FROM migration_appeals WHERE user_id = ${uid} ORDER BY id DESC LIMIT 5`;
  const ratio = ratioOf(c);
  return { programme: c.status, ratio, cutoff_at: c.cutoff_at, as_of: cutoff.toISOString(),
           eligible: s.eligible.toNumber(), excluded: s.excluded.toNumber(), breakdown: s.breakdown,
           estimated_mainnet: ratio ? s.eligible.mul(ratio.num).div(ratio.den).toNumber() : null,
           needs_review: flags.filter((f) => f !== "no_verified_wallet"), wallet_needed: flags.includes("no_verified_wallet"),
           snapshot: snap ? { id: Number(snap.id), final: snap.final, eligible: num(snap.eligible_amount), status: snap.review_status,
                              note: snap.review_note, mainnet_amount: num(snap.mainnet_amount), wallet: snap.wallet_address } : null,
           appeals, disclaimer: "This is a proposed programme, not a guaranteed entitlement. Test $FORGE has no monetary value." };
}

export async function appeal(t: Tx, uid: string, message: unknown) {
  if (typeof message !== "string" || message.trim().length < 10 || message.length > 2000) throw new GameError("Please explain in 10–2,000 characters", 422);
  const [snap] = await t`SELECT id FROM migration_snapshots ORDER BY id DESC LIMIT 1`;
  const ins = await t`INSERT INTO migration_appeals (user_id, snapshot_id, message) VALUES (${uid}, ${snap?.id ?? null}, ${message.trim()})
                      ON CONFLICT DO NOTHING RETURNING id`;
  if (!ins.length) throw new GameError("You already have an open appeal — we'll reply to that one first", 409);
  return { id: Number(ins[0].id), status: "open" };
}

// ── admin ──
const CONFIG_FIELDS = ["ratio_num", "ratio_den", "cutoff_at", "announcement_url", "mainnet_cap", "per_wallet_cap", "claim_contract", "claim_chain_id"];
export async function updateConfig(t: Tx, b: any, actor: string) {
  const c = await config(t);
  if (["claims_open", "closed"].includes(c.status) && CONFIG_FIELDS.some((f) => f in b)) throw new GameError("Programme terms are locked once claims open", 409);
  const set: Record<string, unknown> = {};
  for (const f of ["ratio_num", "ratio_den", "mainnet_cap", "per_wallet_cap"]) {
    if (f in b) { if (b[f] === null) set[f] = null; else { const n = Number(b[f]); if (!(n > 0)) throw new GameError(`${f} must be positive`, 422); set[f] = String(n); } }
  }
  if ("cutoff_at" in b) { const d = b.cutoff_at === null ? null : new Date(String(b.cutoff_at)); if (d && isNaN(+d)) throw new GameError("cutoff_at: date", 422); set.cutoff_at = d; }
  if ("announcement_url" in b) { const u = b.announcement_url; if (u !== null && !/^https:\/\/\S{4,300}$/.test(String(u))) throw new GameError("announcement_url: https link", 422); set.announcement_url = u; }
  if ("claim_contract" in b) { const a = b.claim_contract; if (a !== null && !/^0x[0-9a-fA-F]{40}$/.test(String(a))) throw new GameError("claim_contract: address", 422); set.claim_contract = a && getAddress(a); }
  if ("claim_chain_id" in b) set.claim_chain_id = b.claim_chain_id === null ? null : Math.trunc(Number(b.claim_chain_id)) || null;
  const approvals = { ...(c.approvals || {}) };
  for (const k of ["legal_ok", "supply_ok", "security_ok"]) {
    if (k in b) {
      set[k] = b[k] === true;
      approvals[k] = { by: actor, at: new Date().toISOString(), value: b[k] === true, note: typeof b[k + "_note"] === "string" ? b[k + "_note"].slice(0, 500) : null };
    }
  }
  if (Object.keys(set).length) {
    await t`UPDATE migration_config SET ${t(set as any)}, approvals = ${t.json(approvals)}, updated_at = NOW() WHERE id = 1`;
  }
  if (b.status) await setStatus(t, String(b.status));
  return config(t);
}

async function setStatus(t: Tx, status: string) {
  const c = await config(t);
  const need = (ok: boolean, msg: string) => { if (!ok) throw new GameError(msg, 409); };
  if (status === "approved") {
    need(c.legal_ok && c.supply_ok && c.security_ok, "Legal, supply and security approvals must all be recorded first");
    need(!!(c.ratio_num && c.ratio_den && c.cutoff_at && c.announcement_url && c.mainnet_cap), "Set the ratio, cutoff, mainnet allocation and public announcement link first");
  } else if (status === "claims_open") {
    need(c.status === "snapshot" || c.status === "paused", "Create a final snapshot first");
    need(!!(c.claim_contract && c.claim_chain_id), "Set the reviewed claim contract and chain first");
    const [s] = await t`SELECT merkle_root FROM migration_snapshots WHERE final ORDER BY id DESC LIMIT 1`;
    need(!!s?.merkle_root, "No final Merkle root yet");
  } else if (status === "snapshot") {
    need(c.status === "paused", "Snapshots are created with the snapshot action");
  } else if (!["paused", "closed", "proposed"].includes(status)) throw new GameError("Unknown status", 422);
  if (status === "proposed") need(["approved", "paused"].includes(c.status) || c.status === "proposed", "Can't go back to proposed after a snapshot");
  await t`UPDATE migration_config SET status = ${status}, updated_at = NOW() WHERE id = 1`;
}

// Merkle tree compatible with OpenZeppelin MerkleProof (sorted pairs) and StandardMerkleTree leaves.
const leafOf = (index: number, account: string, amountWei: bigint) =>
  keccak256(concat([keccak256(encodeAbiParameters([{ type: "uint256" }, { type: "address" }, { type: "uint256" }], [BigInt(index), getAddress(account), amountWei]))]));
const hashPair = (a: `0x${string}`, b: `0x${string}`) => keccak256(concat(a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a]));
export function merkle(leaves: `0x${string}`[]) {
  if (!leaves.length) return { root: null as string | null, proofs: [] as string[][] };
  const layers: `0x${string}`[][] = [leaves];
  while (layers[layers.length - 1].length > 1) {
    const prev = layers[layers.length - 1], next: `0x${string}`[] = [];
    for (let i = 0; i < prev.length; i += 2) next.push(i + 1 < prev.length ? hashPair(prev[i], prev[i + 1]) : prev[i]);
    layers.push(next);
  }
  const proofs = leaves.map((_, idx) => {
    const p: string[] = []; let i = idx;
    for (let l = 0; l < layers.length - 1; l++) { const sib = i ^ 1; if (sib < layers[l].length) p.push(layers[l][sib]); i = Math.floor(i / 2); }
    return p;
  });
  return { root: layers[layers.length - 1][0] as string, proofs };
}

/** Builds a snapshot. Draft snapshots model eligibility at any time; a final snapshot needs the approved terms and produces the Merkle root. */
export async function createSnapshot(t: Tx, actor: string, final: boolean) {
  const c = await config(t);
  if (["claims_open", "closed"].includes(c.status)) throw new GameError("Snapshots are locked once claims open", 409);
  if (final && !["approved", "snapshot"].includes(c.status)) throw new GameError("A final snapshot needs an approved programme", 409);
  const cutoff = c.cutoff_at ? new Date(c.cutoff_at) : new Date();
  if (final && cutoff > new Date()) throw new GameError("The published cutoff hasn't passed yet", 409);
  const ratio = final ? ratioOf(c) : ratioOf(c) || { num: 1, den: 1 };
  const hist = await histories(t, cutoff);
  const uids = [...hist.keys()];
  const flags = await fraudFlags(t, uids);
  const wallets = new Map((uids.length ? await t`SELECT user_id::text AS uid, wallet_address FROM users WHERE user_id = ANY(${uids}::bigint[])` : [])
    .map((r: any) => [r.uid, r.wallet_address]));
  // carry earlier review decisions forward
  const prev = new Map((await t`SELECT DISTINCT ON (user_id) user_id::text AS uid, review_status, review_note, reviewed_by FROM migration_allocations
                                ORDER BY user_id, snapshot_id DESC`).map((r: any) => [r.uid, r]));
  const [snap] = await t`INSERT INTO migration_snapshots (cutoff_at, ratio_num, ratio_den, created_by, final)
                         VALUES (${cutoff}, ${ratio ? String(ratio.num) : null}, ${ratio ? String(ratio.den) : null}, ${actor}, ${final}) RETURNING id`;
  const rows: any[] = [];
  let totalElig = D(0), totalExcl = D(0), totalMain = D(0);
  const perCat: Record<string, number> = {};
  for (const uid of uids) {
    const s = split(hist.get(uid)!);
    if (s.eligible.lte(0) && s.excluded.lte(0)) continue;
    const f = flags.get(uid) || [];
    const p = prev.get(uid);
    let status = f.length ? "review" : "ok";
    if (p && ["approved", "rejected"].includes(p.review_status)) status = p.review_status;
    let main = ratio && ["ok", "approved"].includes(status) ? s.eligible.mul(ratio.num).div(ratio.den) : D(0);
    if (c.per_wallet_cap && main.gt(c.per_wallet_cap)) main = D(c.per_wallet_cap);
    rows.push({ uid, s, f, status, note: p?.review_note || null, by: p?.reviewed_by || null, main, wallet: wallets.get(uid) || null });
    totalElig = totalElig.plus(s.eligible); totalExcl = totalExcl.plus(s.excluded); totalMain = totalMain.plus(main);
    for (const [k, v] of Object.entries(s.breakdown)) perCat[k] = (perCat[k] || 0) + v.amount;
  }
  // stay inside the programme's mainnet allocation: scale everyone down pro-rata if needed
  let scale = D(1);
  if (c.mainnet_cap && totalMain.gt(c.mainnet_cap)) { scale = D(c.mainnet_cap).div(totalMain); totalMain = D(c.mainnet_cap); }
  const leaves: { uid: string; idx: number; leaf: `0x${string}` }[] = [];
  for (const r of rows) {
    r.main = q18(r.main.mul(scale));
    if (final && r.wallet && r.main.gt(0)) {
      const idx = leaves.length;
      leaves.push({ uid: r.uid, idx, leaf: leafOf(idx, r.wallet, BigInt(r.main.mul(D(10).pow(18)).toFixed(0))) });
      r.idx = idx;
    }
  }
  const tree = final ? merkle(leaves.map((l) => l.leaf)) : { root: null, proofs: [] };
  for (const r of rows) {
    await t`INSERT INTO migration_allocations (snapshot_id, user_id, wallet_address, breakdown, eligible_amount, excluded_amount, fraud, review_status,
                                               review_note, reviewed_by, mainnet_amount, leaf_index, proof)
            VALUES (${snap.id}, ${r.uid}, ${r.wallet}, ${t.json(r.s.breakdown)}, ${r.s.eligible.toString()}, ${r.s.excluded.toString()}, ${t.json(r.f)},
                    ${r.status}, ${r.note}, ${r.by}, ${ratio ? r.main.toString() : null}, ${r.idx ?? null},
                    ${r.idx !== undefined ? t.json(tree.proofs[r.idx]) : null})`;
  }
  const totals = { players: rows.length, eligible: totalElig.toNumber(), excluded: totalExcl.toNumber(), mainnet: totalMain.toNumber(),
                   scaled: scale.lt(1) ? scale.toNumber() : null, in_review: rows.filter((r) => r.status === "review").length,
                   leaves: leaves.length, by_category: perCat };
  await t`UPDATE migration_snapshots SET totals = ${t.json(totals)}, merkle_root = ${tree.root} WHERE id = ${snap.id}`;
  if (final) await t`UPDATE migration_config SET status = 'snapshot', updated_at = NOW() WHERE id = 1`;
  return { id: Number(snap.id), final, merkle_root: tree.root, totals };
}

/** Supply modelling: what each candidate ratio would need from the mainnet allocation today. */
export async function simulate(t: Tx) {
  const c = await config(t);
  const hist = await histories(t, c.cutoff_at ? new Date(c.cutoff_at) : new Date());
  let elig = D(0), players = 0;
  for (const b of hist.values()) { const s = split(b); if (s.eligible.gt(0)) { elig = elig.plus(s.eligible); players++; } }
  return { eligible_test_forge: elig.toNumber(), players, mainnet_cap: num(c.mainnet_cap),
           ratios: [[1, 1], [1, 10], [1, 100], [1, 1000]].map(([n, d]) => ({ label: `${d === 1 ? 1 : d.toLocaleString()}:1`, mainnet_needed: elig.mul(n).div(d).toNumber(),
             fits_cap: c.mainnet_cap ? elig.mul(n).div(d).lte(c.mainnet_cap) : null })) };
}

export async function allocations(t: Tx, snapshotId: number, status?: string) {
  const rows = status
    ? await t`SELECT a.*, u.username FROM migration_allocations a JOIN users u USING (user_id) WHERE snapshot_id = ${snapshotId} AND review_status = ${status} ORDER BY eligible_amount DESC LIMIT 500`
    : await t`SELECT a.*, u.username FROM migration_allocations a JOIN users u USING (user_id) WHERE snapshot_id = ${snapshotId} ORDER BY eligible_amount DESC LIMIT 500`;
  return rows.map((r: any) => ({ ...r, user_id: String(r.user_id), snapshot_id: Number(r.snapshot_id), eligible_amount: num(r.eligible_amount),
                                 excluded_amount: num(r.excluded_amount), mainnet_amount: num(r.mainnet_amount) }));
}

export async function review(t: Tx, snapshotId: number, uid: string, decision: string, note: unknown, actor: string) {
  if (!["approved", "rejected"].includes(decision)) throw new GameError("decision: approved or rejected", 422);
  if ((await config(t)).status === "claims_open") throw new GameError("Claims are open; reviews are locked", 409);
  const upd = await t`UPDATE migration_allocations SET review_status = ${decision}, review_note = ${typeof note === "string" ? note.slice(0, 500) : null},
                        reviewed_by = ${actor} WHERE snapshot_id = ${snapshotId} AND user_id = ${uid} RETURNING user_id`;
  if (!upd.length) throw new GameError("Allocation not found", 404);
  return { snapshot_id: snapshotId, user_id: uid, review_status: decision };
}

export async function resolveAppeal(t: Tx, id: number, decision: string, response: unknown, actor: string) {
  if (!["accepted", "rejected"].includes(decision)) throw new GameError("decision: accepted or rejected", 422);
  if (typeof response !== "string" || response.trim().length < 3) throw new GameError("Write a response for the player", 422);
  const upd = await t`UPDATE migration_appeals SET status = ${decision}, response = ${response.slice(0, 2000)}, resolved_by = ${actor}, resolved_at = NOW()
                      WHERE id = ${id} AND status = 'open' RETURNING user_id`;
  if (!upd.length) throw new GameError("No open appeal with that id", 404);
  return { id, status: decision };
}

export async function overview(t: Tx) {
  const c = await config(t);
  const snaps = (await t`SELECT id, cutoff_at, final, merkle_root, totals, created_by, created_at FROM migration_snapshots ORDER BY id DESC LIMIT 20`)
    .map((s: any) => ({ ...s, id: Number(s.id) }));
  const appeals = (await t`SELECT a.*, u.username FROM migration_appeals a JOIN users u USING (user_id) WHERE a.status = 'open' ORDER BY a.id LIMIT 100`)
    .map((a: any) => ({ ...a, id: Number(a.id), user_id: String(a.user_id) }));
  return { config: { ...c, ratio_num: num(c.ratio_num), ratio_den: num(c.ratio_den), mainnet_cap: num(c.mainnet_cap), per_wallet_cap: num(c.per_wallet_cap) },
           categories: CATEGORIES, snapshots: snaps, open_appeals: appeals, simulation: await simulate(t) };
}

/** Claim proof for a player — only when claims are open. The client never computes its own allocation. */
export async function proof(t: Tx, uid: string) {
  const c = await config(t);
  if (c.status !== "claims_open") throw new GameError("Claims aren't open", 409);
  const [a] = await t`SELECT a.* FROM migration_allocations a JOIN migration_snapshots s ON s.id = a.snapshot_id
                      WHERE s.final AND a.user_id = ${uid} ORDER BY s.id DESC LIMIT 1`;
  const [s] = await t`SELECT id, merkle_root FROM migration_snapshots WHERE final ORDER BY id DESC LIMIT 1`;
  if (!a || a.snapshot_id !== s.id || a.leaf_index === null) throw new GameError("No claimable allocation for this account", 404);
  return { index: a.leaf_index, account: a.wallet_address, amount_wei: D(a.mainnet_amount).mul(D(10).pow(18)).toFixed(0),
           proof: a.proof, merkle_root: s.merkle_root, contract: c.claim_contract, chain_id: c.claim_chain_id };
}

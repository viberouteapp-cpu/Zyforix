// Withdrawals: debit $FORGE → EIP-712 voucher → player claims from ForgeRewards v2.
import { privateKeyToAccount } from "npm:viem@2/accounts";
import { encodeFunctionData, getAddress } from "npm:viem@2";
import { claimsEnabled, config } from "./config.ts";
import { D, GameError, num, q18, type Tx } from "./db.ts";
import { credit, debit } from "./economy.ts";

const REFUND_GRACE_SECONDS = 600;
const TYPES = {
  Claim: [
    { name: "to", type: "address" }, { name: "amount", type: "uint256" },
    { name: "claimId", type: "uint256" }, { name: "deadline", type: "uint256" },
  ],
} as const;

export async function signClaim(to: string, amountWei: bigint, claimId: bigint, deadline: bigint): Promise<string> {
  const key = (config.SIGNING_PRIVATE_KEY.startsWith("0x") ? config.SIGNING_PRIVATE_KEY : "0x" + config.SIGNING_PRIVATE_KEY) as `0x${string}`;
  return privateKeyToAccount(key).signTypedData({
    domain: { name: "ForgeRewards", version: "2", chainId: config.CHAIN_ID, verifyingContract: getAddress(config.REWARDS_CONTRACT_ADDRESS) },
    types: TYPES, primaryType: "Claim",
    message: { to: getAddress(to), amount: amountWei, claimId, deadline },
  });
}

function payload(id: string, wallet: string, amount: string, amountWei: string, deadline: string, signature: string) {
  return { claim_id: Number(id), wallet: getAddress(wallet), amount: num(amount), amount_wei: String(amountWei),
           deadline: Number(deadline), signature, contract: getAddress(config.REWARDS_CONTRACT_ADDRESS), chain_id: config.CHAIN_ID };
}

export async function createWithdrawal(t: Tx, uid: string, amountIn: string | number) {
  if (!claimsEnabled()) throw new GameError("Withdrawals are paused while the new contract is being deployed", 503);
  const amount = q18(amountIn);
  if (amount.lt(config.MIN_WITHDRAW)) throw new GameError(`Minimum withdrawal is ${config.MIN_WITHDRAW} $FORGE`);
  const [u] = await t`SELECT wallet_address FROM users WHERE user_id = ${uid} FOR UPDATE`;
  if (!u?.wallet_address) throw new GameError("Connect and verify a wallet first", 409);
  const now = Math.floor(Date.now() / 1000);
  if ((await t`SELECT 1 FROM claims WHERE user_id = ${uid} AND status = 'pending' AND deadline > ${now}`).length) {
    throw new GameError("You already have a withdrawal waiting — finish or let it expire first", 409);
  }
  const [s] = await t`SELECT COALESCE(SUM(amount),0) AS s FROM claims WHERE user_id = ${uid} AND status <> 'refunded'
                      AND created_at > NOW() - INTERVAL '24 hours'`;
  if (D(s.s).plus(amount).gt(config.MAX_WITHDRAW_PER_DAY)) throw new GameError(`Daily withdrawal limit is ${config.MAX_WITHDRAW_PER_DAY} $FORGE`, 429);
  const amountWei = BigInt(amount.mul(D(10).pow(18)).toFixed(0));
  const deadline = now + config.CLAIM_TTL_SECONDS;
  const [c] = await t`INSERT INTO claims (user_id, wallet, amount, amount_wei, deadline, signature)
                      VALUES (${uid}, ${u.wallet_address}, ${amount.toString()}, ${amountWei.toString()}, ${deadline}, '') RETURNING id`;
  const id = String(c.id);
  await debit(t, uid, amount, `withdraw:${id}`);
  const signature = await signClaim(u.wallet_address, amountWei, BigInt(id), BigInt(deadline));
  await t`UPDATE claims SET signature = ${signature} WHERE id = ${id}`;
  return payload(id, u.wallet_address, amount.toString(), amountWei.toString(), String(deadline), signature);
}

export async function openVoucher(t: Tx, uid: string) {
  const [c] = await t`SELECT * FROM claims WHERE user_id = ${uid} AND status = 'pending' AND deadline > ${Math.floor(Date.now() / 1000)}
                      ORDER BY id DESC LIMIT 1`;
  return c ? payload(String(c.id), c.wallet, c.amount, c.amount_wei, String(c.deadline), c.signature) : null;
}

export async function markSubmitted(t: Tx, uid: string, claimId: number, txHash: string) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) throw new GameError("Bad transaction hash");
  const r = await t`UPDATE claims SET status = 'submitted', tx_hash = ${txHash}, updated_at = NOW()
                    WHERE id = ${claimId} AND user_id = ${uid} AND status IN ('pending','submitted') RETURNING id`;
  if (!r.length) throw new GameError("Withdrawal not found", 404);
}

export async function history(t: Tx, uid: string) {
  const rows = await t`SELECT id, amount, status, tx_hash, created_at FROM claims WHERE user_id = ${uid} ORDER BY id DESC LIMIT 20`;
  return rows.map((r: any) => ({ ...r, id: Number(r.id), amount: num(r.amount) }));
}

const CLAIMED_ABI = [{ type: "function", name: "claimed", stateMutability: "view", inputs: [{ name: "", type: "uint256" }], outputs: [{ type: "bool" }] }] as const;

export async function isClaimedOnchain(claimId: string): Promise<boolean> {
  const data = encodeFunctionData({ abi: CLAIMED_ABI, functionName: "claimed", args: [BigInt(claimId)] });
  const r = await fetch(config.RPC_URL, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: config.REWARDS_CONTRACT_ADDRESS, data }, "latest"] }),
  });
  if (!r.ok) throw new Error(`RPC HTTP ${r.status}`);
  const body = await r.json();
  if (body.error) throw new Error(JSON.stringify(body.error));
  return BigInt(body.result) === 1n;
}

/** Mark paid vouchers; refund expired unused ones. Never refunds when the RPC can't answer. */
export async function reconcile(txf: <T>(fn: (t: Tx) => Promise<T>) => Promise<T>) {
  if (!claimsEnabled()) return { paid: 0, refunded: 0 };
  const open = await txf((t) => t`SELECT id, deadline FROM claims WHERE status IN ('pending','submitted') ORDER BY id LIMIT 200`);
  let paid = 0, refunded = 0;
  for (const c of open) {
    let claimed: boolean;
    try { claimed = await isClaimedOnchain(String(c.id)); }
    catch (e) { console.warn(`reconcile: RPC failed for claim ${c.id}: ${e}`); return { paid, refunded, error: String(e) }; }
    await txf(async (t) => {
      const [row] = await t`SELECT * FROM claims WHERE id = ${c.id} FOR UPDATE`;
      if (!["pending", "submitted"].includes(row.status)) return;
      if (claimed) {
        await t`UPDATE claims SET status = 'paid', updated_at = NOW() WHERE id = ${row.id}`;
        await t`INSERT INTO reward_claims (user_id, amount, tx_hash) VALUES (${row.user_id}, ${row.amount}, ${row.tx_hash})`;
        paid++;
      } else if (Date.now() / 1000 > Number(row.deadline) + REFUND_GRACE_SECONDS) {
        await t`UPDATE claims SET status = 'refunded', updated_at = NOW() WHERE id = ${row.id}`;
        await credit(t, String(row.user_id), row.amount, `withdraw_refund:${row.id}`, false);
        refunded++;
      }
    });
  }
  return { paid, refunded };
}

"""Withdrawals: debit off-chain balance → sign EIP-712 voucher → player claims on-chain.

Lifecycle of a row in `claims`:
  pending    voucher issued, balance already debited
  submitted  player sent the tx (we store the hash)
  paid       contract reports claimed(id) == true
  refunded   deadline passed and contract reports not claimed → balance returned
"""
from __future__ import annotations

import logging
import time

import httpx
from eth_account import Account
from eth_account.messages import encode_typed_data
from eth_utils import keccak, to_checksum_address

from . import config
from .economy import GameError, credit, debit, q

log = logging.getLogger("zyforix.claims")

CLAIM_TYPES = {
    "EIP712Domain": [
        {"name": "name", "type": "string"},
        {"name": "version", "type": "string"},
        {"name": "chainId", "type": "uint256"},
        {"name": "verifyingContract", "type": "address"},
    ],
    "Claim": [
        {"name": "to", "type": "address"},
        {"name": "amount", "type": "uint256"},
        {"name": "claimId", "type": "uint256"},
        {"name": "deadline", "type": "uint256"},
    ],
}
REFUND_GRACE_SECONDS = 600   # wait a little past the deadline before refunding


def sign_claim(to: str, amount_wei: int, claim_id: int, deadline: int,
               *, private_key: str | None = None, contract: str | None = None,
               chain_id: int | None = None) -> str:
    msg = {
        "types": CLAIM_TYPES,
        "primaryType": "Claim",
        "domain": {
            "name": "ForgeRewards", "version": "2",
            "chainId": chain_id or config.CHAIN_ID,
            "verifyingContract": to_checksum_address(contract or config.REWARDS_CONTRACT_ADDRESS),
        },
        "message": {"to": to_checksum_address(to), "amount": amount_wei, "claimId": claim_id, "deadline": deadline},
    }
    signed = Account.sign_message(encode_typed_data(full_message=msg),
                                  private_key=private_key or config.SIGNING_PRIVATE_KEY)
    return "0x" + signed.signature.hex().removeprefix("0x")


def create_withdrawal(cur, user_id: int, amount) -> dict:
    if not config.claims_enabled():
        raise GameError("Withdrawals are paused while the new contract is being deployed", 503)
    amount = q(amount)
    if amount < config.MIN_WITHDRAW:
        raise GameError(f"Minimum withdrawal is {config.MIN_WITHDRAW} $FORGE")
    cur.execute("SELECT wallet_address FROM users WHERE user_id = %s FOR UPDATE", (user_id,))
    wallet = (cur.fetchone() or {}).get("wallet_address")
    if not wallet:
        raise GameError("Connect and verify a wallet first", 409)
    cur.execute("SELECT 1 FROM claims WHERE user_id = %s AND status = 'pending' AND deadline > %s",
                (user_id, int(time.time())))
    if cur.fetchone():
        raise GameError("You already have a withdrawal waiting — finish or let it expire first", 409)
    cur.execute(
        """SELECT COALESCE(SUM(amount),0) AS s FROM claims
           WHERE user_id = %s AND status <> 'refunded' AND created_at > NOW() - INTERVAL '24 hours'""",
        (user_id,),
    )
    if cur.fetchone()["s"] + amount > config.MAX_WITHDRAW_PER_DAY:
        raise GameError(f"Daily withdrawal limit is {config.MAX_WITHDRAW_PER_DAY} $FORGE", 429)

    amount_wei = int(amount * (10 ** 18))
    deadline = int(time.time()) + config.CLAIM_TTL_SECONDS
    cur.execute(
        """INSERT INTO claims (user_id, wallet, amount, amount_wei, deadline, signature)
           VALUES (%s, %s, %s, %s, %s, '') RETURNING id""",
        (user_id, wallet, amount, amount_wei, deadline),
    )
    claim_id = cur.fetchone()["id"]
    debit(cur, user_id, amount, f"withdraw:{claim_id}")   # raises → whole transaction rolls back
    signature = sign_claim(wallet, amount_wei, claim_id, deadline)
    cur.execute("UPDATE claims SET signature = %s WHERE id = %s", (signature, claim_id))
    return voucher_payload(claim_id, wallet, amount, amount_wei, deadline, signature)


def voucher_payload(claim_id, wallet, amount, amount_wei, deadline, signature) -> dict:
    return {
        "claim_id": int(claim_id), "wallet": to_checksum_address(wallet), "amount": amount,
        "amount_wei": str(int(amount_wei)), "deadline": int(deadline), "signature": signature,
        "contract": to_checksum_address(config.REWARDS_CONTRACT_ADDRESS), "chain_id": config.CHAIN_ID,
    }


def open_voucher(cur, user_id: int) -> dict | None:
    """The unexpired pending voucher, so a player who closed the tab can resume."""
    cur.execute(
        """SELECT * FROM claims WHERE user_id = %s AND status = 'pending' AND deadline > %s
           ORDER BY id DESC LIMIT 1""",
        (user_id, int(time.time())),
    )
    c = cur.fetchone()
    return voucher_payload(c["id"], c["wallet"], c["amount"], c["amount_wei"], c["deadline"], c["signature"]) if c else None


def mark_submitted(cur, user_id: int, claim_id: int, tx_hash: str) -> None:
    if not (tx_hash.startswith("0x") and len(tx_hash) == 66):
        raise GameError("Bad transaction hash")
    cur.execute(
        """UPDATE claims SET status = 'submitted', tx_hash = %s, updated_at = NOW()
           WHERE id = %s AND user_id = %s AND status IN ('pending','submitted') RETURNING id""",
        (tx_hash, claim_id, user_id),
    )
    if not cur.fetchone():
        raise GameError("Withdrawal not found", 404)


def history(cur, user_id: int) -> list[dict]:
    cur.execute("""SELECT id, amount, status, tx_hash, created_at FROM claims
                   WHERE user_id = %s ORDER BY id DESC LIMIT 20""", (user_id,))
    return cur.fetchall()


# ── on-chain reconciliation ─────────────────────────────────────────
_CLAIMED_SELECTOR = keccak(text="claimed(uint256)")[:4].hex()


def is_claimed_onchain(claim_id: int, rpc_url: str | None = None, contract: str | None = None) -> bool:
    data = "0x" + _CLAIMED_SELECTOR + format(claim_id, "064x")
    r = httpx.post(rpc_url or config.RPC_URL, timeout=15, json={
        "jsonrpc": "2.0", "id": 1, "method": "eth_call",
        "params": [{"to": contract or config.REWARDS_CONTRACT_ADDRESS, "data": data}, "latest"],
    })
    r.raise_for_status()
    body = r.json()
    if "error" in body:
        raise RuntimeError(body["error"])
    return int(body["result"], 16) == 1


def reconcile(tx_factory, checker=is_claimed_onchain) -> dict:
    """Mark paid vouchers and refund expired unused ones. Safe to run repeatedly."""
    if not config.claims_enabled():
        return {"paid": 0, "refunded": 0}
    now = int(time.time())
    with tx_factory() as cur:
        cur.execute("SELECT id, deadline FROM claims WHERE status IN ('pending','submitted') ORDER BY id LIMIT 200")
        open_claims = cur.fetchall()
    paid = refunded = 0
    for c in open_claims:
        try:
            claimed = checker(c["id"])
        except Exception as e:  # noqa: BLE001  RPC down → try next run, never refund blindly
            log.warning("reconcile: RPC failed for claim %s: %s", c["id"], e)
            return {"paid": paid, "refunded": refunded, "error": str(e)}
        with tx_factory() as cur:
            cur.execute("SELECT * FROM claims WHERE id = %s FOR UPDATE", (c["id"],))
            row = cur.fetchone()
            if row["status"] not in ("pending", "submitted"):
                continue
            if claimed:
                cur.execute("UPDATE claims SET status = 'paid', updated_at = NOW() WHERE id = %s", (row["id"],))
                cur.execute("INSERT INTO reward_claims (user_id, amount, tx_hash) VALUES (%s, %s, %s)",
                            (row["user_id"], row["amount"], row["tx_hash"]))
                paid += 1
            elif now > row["deadline"] + REFUND_GRACE_SECONDS:
                cur.execute("UPDATE claims SET status = 'refunded', updated_at = NOW() WHERE id = %s", (row["id"],))
                credit(cur, row["user_id"], row["amount"], f"withdraw_refund:{row['id']}", mined=False)
                refunded += 1
    return {"paid": paid, "refunded": refunded}

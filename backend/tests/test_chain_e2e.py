"""End-to-end against a real chain. Skipped unless E2E_RPC_URL is set.

    cd contracts && npx hardhat node &
    SIGNER_ADDRESS=0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A npx hardhat run scripts/deploy.js --network localhost
    E2E_RPC_URL=http://127.0.0.1:8545 E2E_CONTRACT=<ForgeRewards> E2E_TOKEN=<ForgeToken> pytest tests/test_chain_e2e.py
"""
import os
from decimal import Decimal

import httpx
import pytest
from eth_account import Account
from eth_utils import keccak, to_checksum_address

from app import claims, config, db
from test_api import H, give, wallet_login

RPC = os.environ.get("E2E_RPC_URL")
pytestmark = pytest.mark.skipif(not RPC, reason="set E2E_RPC_URL to run against a chain")


def rpc(method, params):
    r = httpx.post(RPC, json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).json()
    assert "error" not in r, r
    return r["result"]


def send(acct, to, data, value=0):
    tx = {"to": to_checksum_address(to), "data": data, "value": value, "gas": 300_000,
          "maxFeePerGas": 30 * 10**9, "maxPriorityFeePerGas": 10**9, "type": 2,
          "nonce": int(rpc("eth_getTransactionCount", [acct.address, "pending"]), 16),
          "chainId": int(rpc("eth_chainId", []), 16)}
    raw = acct.sign_transaction(tx).raw_transaction.hex()
    h = rpc("eth_sendRawTransaction", ["0x" + raw.removeprefix("0x")])
    receipt = rpc("eth_getTransactionReceipt", [h])
    return h, receipt


def enc_claim(amount_wei, claim_id, deadline, sig):
    sel = keccak(text="claim(uint256,uint256,uint256,bytes)")[:4].hex()
    sigb = bytes.fromhex(sig[2:])
    head = "".join(format(x, "064x") for x in (amount_wei, claim_id, deadline, 128))
    tail = format(len(sigb), "064x") + sigb.hex().ljust(((len(sigb) + 31) // 32) * 64, "0")
    return "0x" + sel + head + tail


def token_balance(token, who):
    data = "0x" + keccak(text="balanceOf(address)")[:4].hex() + who.lower()[2:].rjust(64, "0")
    return int(rpc("eth_call", [{"to": token, "data": data}, "latest"]), 16)


def test_backend_voucher_is_paid_by_real_contract(client, monkeypatch):
    contract, token = os.environ["E2E_CONTRACT"], os.environ["E2E_TOKEN"]
    monkeypatch.setattr(config, "REWARDS_CONTRACT_ADDRESS", contract)
    monkeypatch.setattr(config, "CHAIN_ID", int(rpc("eth_chainId", []), 16))
    monkeypatch.setattr(config, "RPC_URL", RPC)

    player = Account.create()
    funder = Account.from_key("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80")  # hardhat #0
    send(funder, player.address, "0x", value=10**18)  # gas money

    tok = wallet_login(client, player).json()["token"]
    uid = client.get("/api/me", headers=H(tok)).json()["user_id"]
    give(uid, "7")
    v = client.post("/api/withdraw", headers=H(tok), json={"amount": "2.5"}).json()

    h, receipt = send(player, contract, enc_claim(int(v["amount_wei"]), v["claim_id"], v["deadline"], v["signature"]))
    assert receipt["status"] == "0x1"
    assert token_balance(token, player.address) == 25 * 10**17

    # replaying the voucher reverts
    with pytest.raises(AssertionError, match="0x646cf558"):  # AlreadyClaimed() selector
        send(player, contract, enc_claim(int(v["amount_wei"]), v["claim_id"], v["deadline"], v["signature"]))

    client.post("/api/withdraw/submitted", headers=H(tok), json={"claim_id": v["claim_id"], "tx_hash": h})
    assert claims.is_claimed_onchain(v["claim_id"]) is True
    assert claims.reconcile(db.tx)["paid"] == 1
    assert Decimal(str(client.get("/api/me", headers=H(tok)).json()["balance"])) == Decimal("4.5")

#!/usr/bin/env python3
"""Withdrawal flow against a simulated MetaMask that refuses the first claim with 4100 ("account and/or method has not
been authorized"), as MetaMask does when a site isn't allowed to use Polygon Amoy. The site must ask for permission,
switch network and retry once. The API is mocked; ethers 5.7.2 is served from npm (cdnjs isn't reachable here).

    python3 -m http.server 8080 &   (npm i ethers@5.7.2 in /tmp/ethers5)
    python3 tools/withdraw_check.py
"""
import json, re, sys
from playwright.sync_api import sync_playwright

SITE, API = "http://127.0.0.1:8080", "http://127.0.0.1:8000"
ETHERS = "/tmp/ethers5/node_modules/ethers/dist/ethers.umd.min.js"
ADDR = "0x9f43736ac124b30c017d89e5c10a361f7f398733"
VOUCHER = {"amount": 0.2, "amount_wei": "200000000000000000", "claim_id": "1797780676999", "deadline": 4102444800,
           "signature": "0x" + "11" * 65, "contract": "0x6c2a3239e60cDdcBe58a8e0cE96757F4666D8D11"}
STATE = {"user_id": "1", "balance": "0.8", "coins": "8425", "coins_today": 0, "coin_cap": 20000, "xp": 56, "level": 6,
         "wallet_address": ADDR, "league_tier": 0, "league_name": "Bronze", "shop": {}, "upgrades": {}, "weapons_owned": [1]}
fails = []


def check(cond, msg):
    print(("  ok   " if cond else "  FAIL ") + msg)
    if not cond: fails.append(msg)


PROVIDER = """
window.__calls = []; window.__sends = 0; window.__toasts = [];
document.addEventListener('DOMContentLoaded', () => new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => n.textContent && window.__toasts.push(n.textContent))))
  .observe(document.getElementById('toast-container') || document.body, { childList: true, subtree: true }));
const TX = '0x' + 'ab'.repeat(32);
window.ethereum = { isMetaMask: true, on(){}, removeListener(){},
  async request({ method, params }) {
    window.__calls.push(method);
    switch (method) {
      case 'eth_accounts': case 'eth_requestAccounts': return ['ADDR'];
      case 'eth_chainId': return '0x13882';
      case 'net_version': return '80002';
      case 'wallet_switchEthereumChain': return null;
      case 'wallet_requestPermissions': return [{ parentCapability: 'eth_accounts' }];
      case 'eth_blockNumber': return '0x10';
      case 'eth_getBlockByNumber': return { number: '0x10', hash: '0x' + '01'.repeat(32), parentHash: '0x' + '00'.repeat(32), timestamp: '0x1',
        gasLimit: '0x1c9c380', gasUsed: '0x0', baseFeePerGas: '0x3b9aca00', miner: '0x' + '00'.repeat(20), extraData: '0x', transactions: [], difficulty: '0x0', nonce: '0x0000000000000000' };
      case 'eth_estimateGas': return '0x30000';
      case 'eth_sendTransaction':
        window.__sends++;
        if (window.__sends === 1) { const e = new Error('The requested account and/or method has not been authorized by the user.'); e.code = 4100; throw e; }
        return TX;
      case 'eth_getTransactionByHash': return { hash: TX, from: 'ADDR', to: params ? null : null, nonce: '0x1', gas: '0x30000', value: '0x0', input: '0x',
        blockHash: '0x' + '02'.repeat(32), blockNumber: '0x11', transactionIndex: '0x0', chainId: '0x13882', type: '0x2',
        maxFeePerGas: '0x1', maxPriorityFeePerGas: '0x1', r: '0x1', s: '0x1', v: '0x0' };
      case 'eth_getTransactionReceipt': return { transactionHash: TX, blockHash: '0x' + '02'.repeat(32), blockNumber: '0x11', status: '0x1',
        transactionIndex: '0x0', from: 'ADDR', to: null, cumulativeGasUsed: '0x1', gasUsed: '0x1', logs: [], logsBloom: '0x' + '00'.repeat(256), contractAddress: null, type: '0x2', effectiveGasPrice: '0x1' };
      default: return null;
    }
  } };
""".replace("ADDR", ADDR)


def run(b, refuse_twice=False):
    ctx = b.new_context(viewport={"width": 1280, "height": 900})
    prov = PROVIDER if not refuse_twice else PROVIDER.replace("window.__sends === 1", "window.__sends <= 2")
    ctx.add_init_script(f"localStorage.setItem('zyforix_api','{API}'); localStorage.setItem('zyforix_session', JSON.stringify({{token:'t', address:'{ADDR}'}}));" + prov)
    pg = ctx.new_page(); errs = []; posted = []
    pg.on("pageerror", lambda e: errs.append(str(e)) if "net.js" in (getattr(e, "stack", "") or "") else None)
    pg.route(re.compile(r"fonts\.(googleapis|gstatic)|telegram\.org"), lambda r: r.abort())
    pg.route(re.compile(r"cdnjs\.cloudflare\.com/.*ethers"), lambda r: r.fulfill(path=ETHERS, content_type="application/javascript"))

    def api(route):
        u, m = route.request.url, route.request.method
        body = {}
        if "/api/config" in u: body = {"withdrawals_enabled": True, "min_withdraw": 0.01, "max_withdraw_per_day": 100}
        elif "/api/me" in u: body = STATE
        elif "/api/withdraw/submitted" in u: posted.append(json.loads(route.request.post_data or "{}")); body = {"ok": True}
        elif "/api/withdraw" in u: body = {"open": VOUCHER, "history": []}
        route.fulfill(status=200, content_type="application/json", body=json.dumps(body))
    pg.route(re.compile(r"127\.0\.0\.1:8000/"), api)
    pg.goto(f"{SITE}/?tab=wallet"); pg.wait_for_timeout(2500)
    pg.evaluate("Net.withdraw(0.2)"); pg.wait_for_timeout(4000)
    toasts = " | ".join(pg.evaluate("window.__toasts.filter(t => t.length < 400)"))
    calls = pg.evaluate("window.__calls")
    ctx.close()
    return calls, posted, toasts, errs


with sync_playwright() as p:
    b = p.chromium.launch()
    calls, posted, toasts, errs = run(b)
    check(calls.count("eth_sendTransaction") == 2, f"claim retried once after 4100 ({calls.count('eth_sendTransaction')} sends)")
    check("wallet_requestPermissions" in calls, "asked the wallet to re-grant account permission")
    i = calls.index("wallet_requestPermissions") if "wallet_requestPermissions" in calls else -1
    check(i >= 0 and "wallet_switchEthereumChain" in calls[i:], "re-requested Polygon Amoy after the permission prompt")
    first_send = calls.index("eth_sendTransaction")
    check("wallet_switchEthereumChain" in calls[:first_send], "asked for Amoy before the first claim, even though eth_chainId said Amoy")
    check(posted and posted[0].get("tx_hash", "").startswith("0xab"), "transaction hash reported to the server")
    check(not errs, f"no page errors {errs[:1]}")

    calls, posted, toasts, errs = run(b, refuse_twice=True)
    check(calls.count("eth_sendTransaction") == 2 and not posted, "refused twice: stops after one retry, nothing reported")
    check("allowed this site to use that account on Polygon Amoy" in toasts, "refused twice: explains what to change in the wallet")
    b.close()

print("\nALL PASSED" if not fails else f"\n{len(fails)} FAILED")
sys.exit(1 if fails else 0)

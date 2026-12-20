"""Browser end-to-end test of the real site against a local backend + Hardhat chain.

Needs: hardhat node on :8545 with contracts deployed (contracts/scripts/deploy.js),
the API on :8000 (`PORT=8000 deno run -A supabase/functions/api/index.ts` with CHAIN_ID=31337, ENV=development),
static site on :8080 (python -m http.server 8080 from the repo root), and
ethers 5.7.2 UMD at ETHERS_UMD (npm pack ethers@5.7.2).

A mock wallet announces itself over EIP-6963, signs with Hardhat account #1 and
forwards everything else to the local chain.
"""
import json
import os
import sys
import urllib.request

from playwright.sync_api import sync_playwright

SITE = "http://127.0.0.1:8080/"
API = "http://127.0.0.1:8000"
RPC = "http://127.0.0.1:8545"
TOKEN = os.environ.get("E2E_TOKEN", "0x5FbDB2315678afecb367f032d93F642f64180aa3")
ETHERS_UMD = os.environ.get("ETHERS_UMD", "/tmp/ethers5/package/dist/ethers.umd.min.js")
KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"
ADDR = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"

MOCK_WALLET = """
(() => {
  const KEY = '%s', RPC = '%s';
  async function rpc(method, params) {
    const r = await fetch(RPC, {method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({jsonrpc:'2.0', id:1, method, params})});
    const j = await r.json();
    if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; e.data = j.error.data; throw e; }
    return j.result;
  }
  const wallet = () => new ethers.Wallet(KEY, new ethers.providers.JsonRpcProvider(RPC));
  window.__walletCalls = [];
  const provider = {
    async request({method, params = []}) {
      window.__walletCalls.push(method);
      switch (method) {
        case 'eth_requestAccounts': case 'eth_accounts': return [wallet().address];
        case 'eth_chainId': return '0x13882';
        case 'net_version': return '80002';
        case 'wallet_switchEthereumChain': case 'wallet_addEthereumChain': return null;
        case 'personal_sign': return wallet().signMessage(ethers.utils.arrayify(params[0]));
        case 'eth_sendTransaction': {
          const tx = params[0];
          window.__lastTx = tx;
          const sent = await wallet().sendTransaction({to: tx.to, data: tx.data, value: tx.value || 0});
          return sent.hash;
        }
        default: return rpc(method, params);
      }
    },
    on() {}, removeListener() {},
  };
  const info = {uuid: 'test-uuid', name: 'Test Wallet', rdns: 'test.wallet',
    icon: 'data:image/svg+xml,%%3Csvg xmlns=%%22http://www.w3.org/2000/svg%%22/%%3E'};
  const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', {detail: Object.freeze({info, provider})}));
  window.addEventListener('eip6963:requestProvider', announce);
  localStorage.setItem('zyforix_api', '%s');
})();
""" % (KEY, RPC, API)


def rpc(method, params):
    req = urllib.request.Request(RPC, data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
                                 headers={"content-type": "application/json"})
    return json.loads(urllib.request.urlopen(req).read())["result"]


def token_balance(who):
    data = "0x70a08231" + who.lower()[2:].rjust(64, "0")
    return int(rpc("eth_call", [{"to": TOKEN, "data": data}, "latest"]), 16)


DB = os.environ.get("E2E_DB", "postgresql://postgres@/zyforix_e2e?host=/tmp&port=5433")


def give_coins(wallet, amount):
    import psycopg
    with psycopg.connect(DB, autocommit=True) as c:
        c.execute("UPDATE users SET coins = coins + %s WHERE wallet_address = %s", (amount, wallet.lower()))


def give_balance(wallet, amount):
    import psycopg   # JS can't hold 18-digit web ids exactly, so look the user up by wallet
    with psycopg.connect(DB, autocommit=True) as c:
        c.execute("UPDATE users SET balance = balance + %s WHERE wallet_address = %s", (amount, wallet.lower()))


checks = []


def check(name, ok, detail=""):
    checks.append((name, bool(ok)))
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""), flush=True)


def reset_db():
    """Wipe player data so every run starts fresh (keeps the schema)."""
    import psycopg
    with psycopg.connect(DB, autocommit=True) as c:
        tables = [r[0] for r in c.execute(
            "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('schema_flags')")]
        c.execute("TRUNCATE " + ", ".join(tables) + " CASCADE")


def main():
    reset_db()
    start_tokens = token_balance(ADDR)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-proxy-server"])
        page = browser.new_page(viewport={"width": 1280, "height": 900})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: m.type == "error" and errors.append(m.text))

        def route(r):
            u = r.request.url
            if "ethers.umd.min.js" in u:
                return r.fulfill(path=ETHERS_UMD, content_type="application/javascript")
            if u.startswith(("http://127.0.0.1", "data:")):
                return r.continue_()
            return r.fulfill(status=200, body="", content_type="text/plain")   # CDNs/fonts/telegram offline
        page.route("**/*", route)
        page.add_init_script(MOCK_WALLET)
        page.goto(SITE)
        page.wait_for_function("typeof Net !== 'undefined' && Net.ready", timeout=15000)
        page.evaluate("Net.ready")
        page.wait_for_timeout(800)

        tiles = page.locator("#wallet-options .wallet-opt-name").all_inner_texts()
        check("wallet list shows EIP-6963 wallet + WalletConnect", "Test Wallet" in tiles and "WalletConnect" in tiles, tiles)
        check("Arena is the landing tab with 3 games", page.is_visible("#tab-arena") and
              page.locator("#arena-cards .arena-card").count() == 3)

        # guest can try a practice run locally
        page.locator("#arena-cards .arena-card", has_text="Snake").locator("button", has_text="Try it").click()
        page.wait_for_selector("#ao-result .res-sub", timeout=30000)
        check("guest practice plays and is not saved", "not saved" in page.inner_text("#ao-result"))
        page.click("#ao-result button:has-text('Close')")
        check("guest banner shown", "Guest mode" in page.inner_text("#account-banner"))

        # guest earns nothing
        page.evaluate("S.sessionActive=true; for(let i=0;i<5;i++) tapRock();")
        check("guest balance stays 0", page.evaluate("S.balance") == 0)

        # connect + sign in (as a user would: header button → wallet tab → tile)
        page.click("#connect-btn")
        page.locator("#wallet-options .wallet-opt", has_text="Test Wallet").click()
        page.wait_for_function("Net.token && Net.kind==='wallet' && S.walletAddress", timeout=15000)
        calls = page.evaluate("window.__walletCalls")
        check("signed in with personal_sign", "personal_sign" in calls, calls)
        check("connected view visible", page.is_visible("#wallet-connected-view"))
        check("banner shows league + Coins", "League" in page.inner_text("#account-banner"))


        # earning is batched to the server
        page.evaluate("S.energy=100; for(let i=0;i<20;i++) tapRock(); Net.flush()")
        page.wait_for_timeout(1500)
        me = json.loads(page.evaluate("(async()=>JSON.stringify(await api('/api/me')))()"))
        check("arcade taps credited as Coins on server", float(me["coins"]) > 0 and float(me["balance"]) == 0, me["coins"])

        # session survives reload
        page.reload()
        page.wait_for_function("typeof Net !== 'undefined' && Net.ready")
        page.evaluate("Net.ready")
        page.wait_for_function("Net.token && S.walletAddress", timeout=10000)
        page.wait_for_function("!!Net.provider", timeout=5000)
        check("session + wallet restored after reload", True)

        # ── Arena: verified daily runs played in the real UI ──
        page.evaluate("switchToArena()")
        page.wait_for_timeout(800)
        page.locator("#arena-cards .arena-card", has_text="Snake").locator("button", has_text="Play today").click()
        page.wait_for_selector("#ao-result .res-score, #ao-result .res-bad", timeout=40000)   # no input → hits the wall
        res = page.inner_text("#ao-result")
        check("daily Snake run verified by server", "verified" in res and "rank #1" in res, res.replace("\n", " ")[:120])
        page.click("#ao-result button:has-text('Close')")

        page.locator("#arena-cards .arena-card", has_text="Tetris").locator("button", has_text="Play today").click()
        page.wait_for_timeout(2200)                        # countdown
        for _ in range(60):                                # spam hard drops until it tops out
            if page.is_visible("#ao-result"):
                break
            page.keyboard.press("ArrowLeft" if _ % 3 == 0 else "ArrowRight" if _ % 3 == 1 else "Space")
            page.wait_for_timeout(120)
        page.wait_for_selector("#ao-result .res-score, #ao-result .res-bad", timeout=60000)
        res = page.inner_text("#ao-result")
        check("daily Tetris run with real key input verified", "verified" in res, res.replace("\n", " ")[:120])
        page.click("#ao-result button:has-text('Close')")
        page.wait_for_timeout(1000)
        board = page.inner_text("#arena-board")
        check("leaderboard shows my verified score", "watch" in board)

        # watch my own replay
        page.click("#arena-board .watch")
        page.wait_for_function("document.getElementById('ao-banner').textContent === 'REPLAY END'", timeout=40000)
        check("replay plays to the end", True)
        page.click(".ao-x")

        # duel: create, play, then it waits for the opponent
        page.locator("#arena-cards .arena-card", has_text="Snake").locator("button", has_text="Duel").click()
        page.wait_for_selector("#ao-result .res-score, #ao-result .res-bad", timeout=40000)
        check("duel run verified and waiting for opponent", "waiting for opponent" in page.inner_text("#ao-result"))
        page.click("#ao-result button:has-text('Close')")
        page.wait_for_timeout(1000)
        check("duel listed", "Their turn" in page.inner_text("#arena-duels"))
        check("league joined", "pts" in page.inner_text("#arena-league"))

        # skins with Coins
        give_coins(ADDR, 3000)
        page.evaluate("Net.refresh()")
        page.wait_for_timeout(800)
        page.locator("#arena-skins .skin", has_text="Neon Viper").locator("button").click()
        page.wait_for_function("S.equipped && S.equipped.snake === 'snake_neon'", timeout=8000)
        check("bought and equipped a Coin skin", True)

        # arcade shop uses Coins at server prices
        give_coins(ADDR, 1000)
        page.evaluate("Net.refresh()")
        page.wait_for_timeout(700)
        before = page.evaluate("S.coins")
        page.evaluate("shopBuy('shield')")
        page.wait_for_function("S.shop.shield >= 1", timeout=8000)
        after = page.evaluate("S.coins")
        check("shop purchase charged 500 Coins by server", abs((before - after) - 500) < 1e-6, f"{before}->{after}")
        give_balance(ADDR, 10)
        page.evaluate("Net.refresh()")
        page.wait_for_timeout(700)

        # withdraw on-chain
        page.evaluate("switchToWalletTab()")
        page.fill("#withdraw-amount", "2")
        page.click("#withdraw-btn")
        page.wait_for_function("document.querySelector('#withdraw-last-tx a')", timeout=30000)
        got = token_balance(ADDR) - start_tokens
        check("2 FORGE arrived on-chain", got == 2 * 10**18, got)
        tx = page.evaluate("window.__lastTx")
        check("claim tx carries Polygon-safe priority fee", int(tx.get("maxPriorityFeePerGas", "0x0"), 16) >= 30 * 10**9, tx.get("maxPriorityFeePerGas"))
        page.wait_for_timeout(800)
        hist = page.inner_text("#claim-history")
        check("withdrawal listed in history", "-2.0000" in hist, hist[:80])
        page.screenshot(path="/tmp/e2e_wallet.png", full_page=False)

        # WalletConnect bundle loads on demand and exposes the provider
        page.evaluate("loadWalletConnect()")
        page.wait_for_function("window.ZyforixWC && typeof ZyforixWC.EthereumProvider.init === 'function'", timeout=20000)
        check("WalletConnect bundle loads", True)

        # XSS: hostile username is escaped in leaderboard
        import psycopg
        with psycopg.connect(DB, autocommit=True) as c:
            c.execute("UPDATE users SET username = %s, total_mined = 999 WHERE wallet_address = %s", ('<img src=x onerror="window.__xss=1">', ADDR.lower()))
        page.evaluate("buildLeaderboard()")
        page.wait_for_timeout(1000)
        check("leaderboard escapes names", page.evaluate("!window.__xss") and "<img" in page.inner_text("#lb-body"))

        real_errors = [e for e in errors if "Failed to load resource" not in e and "net::ERR" not in e]
        check("no page errors", not real_errors, real_errors[:3])
        browser.close()
    failed = [n for n, ok in checks if not ok]
    print(f"\n{len(checks) - len(failed)}/{len(checks)} checks passed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Wallet connect on phones and in Telegram: which options show, where their links go, late wallet injection,
and that links inside the Telegram Mini App go through Telegram.WebApp.openLink.

    python3 -m http.server 8080 &   +  local API on :8000
    python3 tools/wallet_check.py
"""
import re, sys
from urllib.parse import unquote
from playwright.sync_api import sync_playwright

SITE, API = "http://127.0.0.1:8080", "http://127.0.0.1:8000"
ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36"
IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"
fails = []


def check(cond, msg):
    print(("  ok   " if cond else "  FAIL ") + msg)
    if not cond: fails.append(msg)


def page(b, ua, init="", w=390):
    ctx = b.new_context(user_agent=ua, viewport={"width": w, "height": 844}, is_mobile=True, has_touch=True)
    ctx.add_init_script(f"try {{ localStorage.setItem('zyforix_api','{API}'); }} catch (e) {{}}" + init)
    pg = ctx.new_page()
    pg.route(re.compile(r"fonts\.(googleapis|gstatic)|telegram\.org/js|cdnjs"), lambda r: r.abort())
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    return pg, errs


def tiles(pg):
    return pg.eval_on_selector_all("#wallet-options .wallet-opt", "els => els.map(e => e.querySelector('.wallet-opt-name').textContent)")


with sync_playwright() as p:
    b = p.chromium.launch()

    # 1. Phone browser with no wallet: offer WalletConnect + open-in-wallet-app links that keep the query string.
    for name, ua in [("Android Chrome", ANDROID), ("iPhone Safari", IPHONE)]:
        pg, errs = page(b, ua)
        pg.goto(f"{SITE}/?ref=ABC123&tab=wallet"); pg.wait_for_timeout(2600)
        t = tiles(pg)
        check(t[:4] == ["WalletConnect", "MetaMask app", "Trust Wallet app", "Coinbase Wallet app"], f"{name}: options {t}")
        hrefs = []
        pg.evaluate("window.__go = []")
        for label in ["MetaMask app", "Trust Wallet app", "Coinbase Wallet app"]:
            pg.route(re.compile(r"metamask\.app\.link|trustwallet\.com|go\.cb-w\.com"), lambda r: (hrefs.append(r.request.url), r.abort()))
            pg.locator(".wallet-opt", has_text=label).click(); pg.wait_for_timeout(400)
            pg.goto(f"{SITE}/?ref=ABC123&tab=wallet"); pg.wait_for_timeout(2300)
        check(len(hrefs) == 3, f"{name}: three wallet links followed")
        check(hrefs and hrefs[0].startswith("https://metamask.app.link/dapp/127.0.0.1:8080/?ref=ABC123"), f"{name}: MetaMask link keeps ?ref ({hrefs[:1]})")
        check(any("trustwallet" in h and "ref%3DABC123" in h for h in hrefs), f"{name}: Trust link keeps ?ref")
        check(any("cb-w.com" in h and "ref%3DABC123" in h for h in hrefs), f"{name}: Coinbase link keeps ?ref")
        check(not errs, f"{name}: no page errors {errs[:1]}")
        pg.context.close()

    # 2. Inside a wallet's own browser the provider shows up late (MetaMask mobile) -> detected and offered first.
    late = """setTimeout(() => { window.ethereum = { isMetaMask: true, request: async () => [], on(){} };
              window.dispatchEvent(new Event('ethereum#initialized')); }, 1200);"""
    pg, errs = page(b, ANDROID, late)
    pg.goto(f"{SITE}/?tab=wallet"); pg.wait_for_timeout(2800)
    t = tiles(pg)
    check(t and t[0] == "MetaMask" and "MetaMask app" not in t, f"MetaMask in-app browser: late injection detected {t}")
    check(not errs, f"in-app: no page errors {errs[:1]}")
    pg.context.close()

    # 3. Telegram Mini App: WalletConnect first, wallet-app links and window.open go through openLink.
    tg = """window.__links = [];
      window.Telegram = { WebApp: { initData: 'query_id=x&user=%7B%22id%22%3A1%7D&hash=bad', initDataUnsafe: {},
        ready(){}, expand(){}, openLink(u){ window.__links.push(u); }, openTelegramLink(u){ window.__links.push('tg:' + u); },
        onEvent(){}, offEvent(){}, setHeaderColor(){}, setBackgroundColor(){}, themeParams: {}, colorScheme: 'dark',
        BackButton: { show(){}, hide(){}, onClick(){}, offClick(){} }, MainButton: { show(){}, hide(){}, setText(){}, onClick(){}, offClick(){} },
        HapticFeedback: { impactOccurred(){}, notificationOccurred(){}, selectionChanged(){} }, platform: 'ios', version: '8.0' } };"""
    pg, errs = page(b, IPHONE, tg)
    pg.goto(f"{SITE}/?tab=wallet"); pg.wait_for_timeout(2600)
    t = tiles(pg)
    check(t and t[0] == "WalletConnect" and "Telegram" not in t, f"Telegram: WalletConnect first, no 'play in Telegram' tile {t}")
    badge = pg.locator(".wallet-opt", has_text="WalletConnect").locator(".wallet-opt-badge").inner_text()
    check(badge == "BEST HERE", "Telegram: WalletConnect marked BEST HERE")
    check(pg.locator("#telegram-warning").is_visible(), "Telegram: explains extension wallets can't run here")
    pg.locator(".wallet-opt", has_text="MetaMask app").click(); pg.wait_for_timeout(300)
    pg.evaluate("window.open('https://metamask.app.link/wc?uri=x', '_blank')")
    links = pg.evaluate("window.__links")
    check(any(l.startswith("https://metamask.app.link/dapp/") for l in links), f"Telegram: wallet tile uses openLink {links[:1]}")
    check("https://metamask.app.link/wc?uri=x" in links, "Telegram: window.open (WalletConnect list) routed via openLink")
    check(pg.url.startswith(SITE), "Telegram: page did not navigate away")
    check(not errs, f"Telegram: no page errors {errs[:1]}")
    pg.context.close()

    # 4. Desktop without extension: install link, no phone deep links.
    pg, errs = page(b, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", w=1280)
    pg.goto(f"{SITE}/?tab=wallet"); pg.wait_for_timeout(2600)
    t = tiles(pg)
    check(t == ["WalletConnect", "MetaMask", "Telegram"], f"desktop without wallet: {t}")
    pg.context.close()

    # 5. Network config: the Amoy network we add to wallets uses the reliable RPC first.
    src = open("js/net.js").read()
    check("rpcUrls: ['https://polygon-amoy-bor-rpc.publicnode.com'" in src, "Amoy RPC: publicnode first")
    b.close()

print("\nALL PASSED" if not fails else f"\n{len(fails)} FAILED")
sys.exit(1 if fails else 0)

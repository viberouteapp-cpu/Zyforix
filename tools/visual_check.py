"""Launch every game at several screen sizes, play it briefly, and check for errors,
horizontal overflow and blank canvases. Saves screenshots to /tmp/zy-shots.

Needs the same local setup as e2e_browser.py (API :8000, site :8080)."""
import json
import os
import sys
import urllib.request

from eth_account import Account
from eth_account.messages import encode_defunct
from playwright.sync_api import sync_playwright

SITE, API = "http://127.0.0.1:8080/", "http://127.0.0.1:8000"
ETHERS_UMD = os.environ.get("ETHERS_UMD", "/tmp/ethers5/package/dist/ethers.umd.min.js")
OUT = "/tmp/zy-shots"; os.makedirs(OUT, exist_ok=True)
GAMES = ["arena", "mining", "shooter", "snake", "tetris", "pong", "breakout", "minesweeper", "memory", "reaction", "scramble", "dice", "numguess", "simon", "mathblitz"]
SIZES = [(320, 640), (360, 740), (390, 844), (768, 1024), (1280, 800), (1920, 1080)]
fails = []


def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""))
    if not ok:
        fails.append(name)


def login():
    acct = Account.create()
    msg = json.load(urllib.request.urlopen(f"{API}/api/auth/nonce?address={acct.address}"))["message"]
    sig = acct.sign_message(encode_defunct(text=msg)).signature.hex()
    req = urllib.request.Request(f"{API}/api/auth/wallet", data=json.dumps({"address": acct.address, "signature": "0x" + sig.removeprefix("0x")}).encode(),
                                 headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req))["token"], acct.address


def canvas_has_pixels(page, sel):
    return page.evaluate("""(sel) => { const c = document.querySelector(sel); if (!c || !c.width) return false;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let lit = 0;
      for (let i = 0; i < d.length; i += 64) if (d[i] + d[i+1] + d[i+2] > 60) lit++; return lit > 20; }""", sel)


with sync_playwright() as p:
    b = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
    token, addr = login()
    for w, h in SIZES:
        ctx = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=2 if w < 800 else 1, has_touch=w < 800, is_mobile=w < 800)
        ctx.route("https://cdnjs.cloudflare.com/**ethers**", lambda r: r.fulfill(path=ETHERS_UMD, content_type="application/javascript"))
        ctx.route("https://fonts.googleapis.com/**", lambda r: r.fulfill(body="", content_type="text/css"))
        ctx.route("https://telegram.org/**", lambda r: r.fulfill(body="", content_type="application/javascript"))
        ctx.add_init_script(f"localStorage.setItem('zyforix_api','{API}');localStorage.setItem('zy_muted','1');"
                            + (f"localStorage.setItem('zyforix_session',JSON.stringify({{token:'{token}',address:'{addr}'}}));" if w in (390, 1280) else ""))
        page = ctx.new_page()
        errs = []
        page.on("pageerror", lambda e: errs.append(str(e)))
        page.on("console", lambda m: errs.append(m.text) if m.type == "error" and "favicon" not in m.text and "ERR_" not in m.text else None)
        page.goto(SITE, wait_until="networkidle")
        page.wait_for_timeout(1200)
        tag = f"{w}x{h}"
        page.screenshot(path=f"{OUT}/{tag}-hero.png")
        ov = page.evaluate("document.documentElement.scrollWidth - innerWidth")
        check(f"{tag} no horizontal overflow on load", ov <= 1, ov)
        check(f"{tag} hero animates", canvas_has_pixels(page, "#hero-canvas"))
        check(f"{tag} game icons painted", page.evaluate("[...document.querySelectorAll('canvas.gc-icon')].every(c=>{const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;return d.some((v,i)=>i%4===3&&v>0)})"))
        if w < 820:
            check(f"{tag} bottom nav visible", page.locator(".bottom-nav").is_visible())
        page.locator("#games").screenshot(path=f"{OUT}/{tag}-games.png")
        for g in GAMES:
            page.evaluate(f"openGame('{g}')")
            page.wait_for_timeout(250)
            starters = {"shooter": "startShooter()", "snake": "startSnake()", "tetris": "startTetris()", "pong": "startPong()", "breakout": "startBreakout()",
                        "minesweeper": "initMinesweeper()", "memory": "initMemory()", "reaction": "startReaction()", "scramble": "loadScramble()",
                        "numguess": "resetGuess()", "simon": "startSimon()", "mathblitz": "startMathBlitz()", "mining": "toggleSession()"}
            if g in starters:
                page.evaluate(starters[g])
            page.wait_for_timeout(500)
            # a little real input for each game
            if g == "shooter":
                page.keyboard.down("ArrowLeft"); page.keyboard.down(" "); page.wait_for_timeout(700); page.keyboard.up("ArrowLeft"); page.keyboard.up(" ")
            elif g == "snake":
                page.keyboard.press("ArrowDown"); page.wait_for_timeout(500)
            elif g == "tetris":
                page.keyboard.press("ArrowUp"); page.keyboard.press("ArrowLeft"); page.keyboard.press("c"); page.keyboard.press("ArrowDown"); page.wait_for_timeout(400)
            elif g == "mining":
                for _ in range(6): page.locator("#mine-rock").click(); page.wait_for_timeout(60)
            elif g == "minesweeper":
                page.locator("#ms-board .ms-cell").nth(20).click(); page.wait_for_timeout(300)
            elif g == "memory":
                page.locator("#mem-board .mem-card").nth(0).click(); page.locator("#mem-board .mem-card").nth(1).click(); page.wait_for_timeout(500)
            elif g == "scramble":
                page.locator("#sc-word .sc-tile").first.click()
            elif g == "dice":
                page.get_by_role("button", name="📈 Higher (>7)").click(); page.wait_for_timeout(800)
            elif g == "numguess":
                page.fill("#ng-input", "50"); page.keyboard.press("Enter"); page.wait_for_timeout(300)
            elif g == "mathblitz":
                page.locator("#mb-options button").first.click(); page.wait_for_timeout(300)
            panel = page.locator(f"#tab-{g}")
            canvases = {"shooter": "#shooter-canvas", "snake": "#snake-canvas", "tetris": "#tetris-canvas", "pong": "#pong-canvas", "breakout": "#breakout-canvas", "mining": "#mine-canvas"}
            if g in canvases:
                check(f"{tag} {g} renders", canvas_has_pixels(page, canvases[g]))
                box = page.locator(canvases[g]).bounding_box()
                check(f"{tag} {g} canvas fits the screen", box and box["x"] >= -1 and box["x"] + box["width"] <= w + 1, box)
            ov = page.evaluate("document.documentElement.scrollWidth - innerWidth")
            check(f"{tag} {g} no horizontal overflow", ov <= 1, ov)
            panel.screenshot(path=f"{OUT}/{tag}-{g}.png")
        page.evaluate("switchTab('arena', document.querySelector('.tab-btn'))")
        # profile drawer (guest at some sizes, signed in at others)
        page.evaluate("Progress.open()"); page.wait_for_timeout(1500)
        check(f"{tag} profile drawer opens", page.locator(".drawer.open").is_visible())
        page.screenshot(path=f"{OUT}/{tag}-profile.png")
        if page.locator(".pf-stats-btn").count():
            page.locator(".pf-stats-btn").click(); page.wait_for_timeout(1200)
            check(f"{tag} stats history renders", page.locator(".pf-stats-box .st-chart").count() == 1)
            page.locator(".drawer-panel").screenshot(path=f"{OUT}/{tag}-profile-stats.png")
        page.evaluate("Progress.close()")
        # Daily Arcade: opens, fits, and (when signed in) a full trivia round can be played through the UI
        page.evaluate("DailyArcade.open()"); page.wait_for_timeout(1500)
        check(f"{tag} daily arcade opens", page.locator(".da.open .da-trivia").first.is_visible())
        ov = page.evaluate("Math.max(document.querySelector('.da-body').scrollWidth - document.querySelector('.da-body').clientWidth, document.documentElement.scrollWidth - innerWidth)")
        check(f"{tag} daily arcade no overflow", ov <= 1, ov)
        page.screenshot(path=f"{OUT}/{tag}-daily.png", full_page=False)
        go = page.locator(".da-go")
        if go.count():
            go.first.click(); page.wait_for_timeout(800)
            page.screenshot(path=f"{OUT}/{tag}-trivia-q.png")
            for _ in range(5):
                page.locator(".dz-ch").first.wait_for(timeout=5000)
                page.locator(".dz-ch").first.click(); page.wait_for_timeout(2200)
            check(f"{tag} trivia results shown", page.locator(".dz-res").is_visible())
            page.screenshot(path=f"{OUT}/{tag}-trivia-done.png")
            page.locator(".dz-res .btn-primary").click(); page.wait_for_timeout(1200)
            check(f"{tag} trivia marked finished", "new questions in" in page.locator(".da .da-trivia").inner_text().lower())
            page.screenshot(path=f"{OUT}/{tag}-daily-after.png")
        page.evaluate("DailyArcade.close()")
        # referrals dashboard, challenge composer and share sheet with a generated card
        page.evaluate("openGame('referrals')"); page.wait_for_timeout(1500)
        check(f"{tag} referral dashboard renders", page.locator("#ref-dash").inner_text().strip() != "")
        ov = page.evaluate("document.documentElement.scrollWidth - innerWidth")
        check(f"{tag} referrals no overflow", ov <= 1, ov)
        page.locator("#tab-referrals").screenshot(path=f"{OUT}/{tag}-referrals.png")
        page.evaluate("openGame('premium')"); page.wait_for_timeout(1500)
        check(f"{tag} premium store renders", page.locator("#premium-store .pm-plan").count() == 3)
        ov = page.evaluate("document.documentElement.scrollWidth - innerWidth")
        check(f"{tag} premium no overflow", ov <= 1, ov)
        page.locator("#tab-premium").screenshot(path=f"{OUT}/{tag}-premium.png")
        page.evaluate("ShareKit.composer('tetris', () => {})"); page.wait_for_timeout(500)
        check(f"{tag} challenge composer opens", page.locator(".share-sheet .cc-games").is_visible())
        page.screenshot(path=f"{OUT}/{tag}-composer.png")
        page.evaluate("document.querySelectorAll('.share-sheet').forEach(e => e.remove())")
        page.evaluate("""ShareKit.sheet({what:'duel', ref:'abc', title:'Send your challenge', text:'Beat me', url:'https://zyforix.com/?duel=abc',
            cardOpts:{kind:'challenge', game:'snake', username:'ana', avatar:'crab', score:1234, opponent:'You?', opponentScore:null, sub:'bet you cannot'}})""")
        page.wait_for_timeout(2000)
        check(f"{tag} share card generated", page.evaluate("(() => { const i = document.querySelector('.ss-card img'); return !!i && i.naturalWidth === 1200; })()"))
        ov = page.evaluate("document.documentElement.scrollWidth - innerWidth")
        check(f"{tag} share sheet no overflow", ov <= 1, ov)
        page.screenshot(path=f"{OUT}/{tag}-share.png")
        page.evaluate("document.querySelectorAll('.share-sheet').forEach(e => e.remove())")
        check(f"{tag} no console/page errors", not errs, errs[:3])
        ctx.close()
    b.close()
print(f"\n{'ALL PASSED' if not fails else str(len(fails)) + ' FAILED'}")
sys.exit(1 if fails else 0)

#!/usr/bin/env python3
"""Check the supporting pages: they load against the API, render at phone and desktop widths with no horizontal
overflow or console errors, every internal link resolves, the mobile menu works and the leaderboard tabs fill in.

    python3 -m http.server 8080 &         # the site
    (local API on :8000)                   # see README
    python3 tools/pages_check.py           # screenshots in /tmp/zy-pages
"""
import pathlib, re, sys
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
SITE, API = "http://127.0.0.1:8080", "http://127.0.0.1:8000"
OUT = pathlib.Path("/tmp/zy-pages"); OUT.mkdir(exist_ok=True)
PAGES = ["leaderboard", "about", "tokenomics", "roadmap", "whitepaper", "terms", "about-swapplee", "early-players"]
fails = []


def check(cond, msg):
    print(("  ok   " if cond else "  FAIL ") + msg)
    if not cond: fails.append(msg)


def internal_links():
    files = {p.stem for p in ROOT.glob("*.html")}
    for name in PAGES:
        html = (ROOT / f"{name}.html").read_text()
        ids = set(re.findall(r'id="([^"]+)"', html))
        for href in re.findall(r'href="([^"]+)"', html):
            if href.startswith(("http", "mailto:", "${")): continue
            path, _, frag = href.partition("#")
            path = path.split("?")[0].strip("/")
            if path in ("", "index"): continue
            if path.startswith(("css/", "js/")) or "." in path:
                check((ROOT / path).exists(), f"{name}: asset {href} exists"); continue
            check(path in files, f"{name}: link {href} resolves")
            if frag and path == name: check(frag in ids, f"{name}: anchor #{frag} exists")
        for frag in re.findall(r'href="#([^"]+)"', html):
            check(frag in ids, f"{name}: anchor #{frag} exists")


with sync_playwright() as p:
    b = p.chromium.launch()
    internal_links()
    for w, h in [(360, 780), (390, 844), (1280, 900)]:
        ctx = b.new_context(viewport={"width": w, "height": h})
        ctx.add_init_script(f"localStorage.setItem('zyforix_api', '{API}')")
        for name in PAGES:
            pg = ctx.new_page(); errs = []
            pg.route(re.compile(r"fonts\.(googleapis|gstatic)\.com"), lambda r: r.abort())   # offline sandbox: no web fonts
            pg.on("console", lambda m: errs.append(m.text) if m.type == "error" and "fonts.g" not in (m.location or {}).get("url", "") and "ERR_FAILED" not in m.text else None)
            pg.on("pageerror", lambda e: errs.append(str(e)))
            pg.goto(f"{SITE}/{name}.html"); pg.wait_for_load_state("networkidle")
            pg.wait_for_timeout(700)
            sw = pg.evaluate("document.documentElement.scrollWidth")
            check(sw <= w, f"{name} @{w}: no horizontal overflow ({sw})")
            check(not [e for e in errs if "fonts.g" not in e], f"{name} @{w}: no console errors {errs[:2]}")
            check(pg.locator(".zp-top").count() == 1 and pg.locator(".zp-foot").count() == 1, f"{name} @{w}: shared nav and footer")
            stats = pg.locator("[data-stat]")
            if stats.count():
                check(all(stats.nth(i).inner_text() != "—" for i in range(stats.count())), f"{name} @{w}: live stats filled")
            if w < 1000 and name == "about":
                pg.click(".zp-menu"); check(pg.locator("#zp-links").is_visible(), f"{name} @{w}: mobile menu opens")
                pg.keyboard.press("Escape"); check(not pg.locator("#zp-links").is_visible(), f"{name} @{w}: Escape closes menu")
            if name == "leaderboard":
                check(pg.locator("#lb-daily .lb-row, #lb-daily .lb-empty").count() > 0, f"lb @{w}: today's board rendered")
                check("Resets in" in pg.inner_text("#lb-daily-timer"), f"lb @{w}: countdown running")
                pg.click('.lb-tab[data-tab="league"]'); pg.wait_for_timeout(600)
                check(pg.locator("#lb-league .lb-tier").count() == 5, f"lb @{w}: five league tiers")
                pg.click('.lb-tab[data-tab="trivia"]'); pg.wait_for_timeout(600)
                check(pg.locator("#lb-trivia .lb-row, #lb-trivia .lb-empty").count() > 0, f"lb @{w}: trivia board rendered")
                pg.click('.lb-tab[data-tab="all"]'); pg.wait_for_timeout(600)
                check(pg.locator("#lb-all .lb-row, #lb-all .lb-empty").count() > 0, f"lb @{w}: all-season board rendered")
                pg.click('#lb-all-view button[data-v="level"]'); pg.wait_for_timeout(600)
                check(pg.locator("#lb-all .lb-row").count() > 0, f"lb @{w}: level board has rows")
                pg.click('.lb-tab[data-tab="daily"]'); pg.wait_for_timeout(200)
            pg.screenshot(path=str(OUT / f"{name}-{w}.png"), full_page=(w == 390))
            pg.close()
        ctx.close()
    # One header everywhere: same links in the same place on the game page and every content page.
    ref = None
    for w in (1440, 1280):
        ctx = b.new_context(viewport={"width": w, "height": 700})
        for name in ["", "leaderboard.html", "about.html", "terms.html"]:
            pg = ctx.new_page(); pg.route(re.compile(r"fonts\.(googleapis|gstatic)|telegram\.org|cdnjs"), lambda r: r.abort())
            pg.goto(f"{SITE}/{name}"); pg.wait_for_timeout(800)
            links = pg.eval_on_selector_all("#zp-links a", "as => as.map(a => [a.textContent, a.getAttribute('href'), Math.round(a.getBoundingClientRect().left)])")
            brand = pg.eval_on_selector(".zp-brand", "e => Math.round(e.getBoundingClientRect().left)")
            if ref is None: ref = (links, brand)
            check([l[:2] for l in links] == [l[:2] for l in ref[0]] and [l[2] for l in links] == [l[2] for l in ref[0]] and brand == ref[1],
                  f"header @{w} /{name or 'index'}: same links and positions as the game page")
            check(pg.evaluate("document.documentElement.scrollWidth") <= w, f"header @{w} /{name or 'index'}: no overflow")
            pg.close()
        ref = None; ctx.close()

    # The API being down shows a retry, not a blank board.
    ctx = b.new_context(viewport={"width": 390, "height": 844})
    ctx.add_init_script("localStorage.setItem('zyforix_api', 'http://127.0.0.1:9')")
    pg = ctx.new_page(); pg.goto(f"{SITE}/leaderboard.html"); pg.wait_for_timeout(6500)
    check(pg.locator("#lb-daily button:has-text('Try again')").count() == 1, "lb: offline shows Try again")
    b.close()

print("\nALL PASSED" if not fails else f"\n{len(fails)} FAILED")
sys.exit(1 if fails else 0)

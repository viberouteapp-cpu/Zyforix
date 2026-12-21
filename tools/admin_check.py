"""Sign in to admin.html with a test owner wallet (injected provider) and open every tab at desktop and phone sizes.
Needs the local API on :8000 and the site on :8080 (see visual_check.py)."""
import os, sys
import psycopg
from eth_account import Account
from eth_account.messages import encode_defunct
from playwright.sync_api import sync_playwright

SITE, API = "http://127.0.0.1:8080/", "http://127.0.0.1:8000"
DB = os.environ.get("E2E_DB", "postgresql://postgres@127.0.0.1:5433/zyforix_e2e")
OUT = "/tmp/zy-shots"; os.makedirs(OUT, exist_ok=True)
acct = Account.create()
with psycopg.connect(DB, autocommit=True) as c:
    c.execute("INSERT INTO admin_roles (wallet_address, role, note) VALUES (%s, 'owner', 'admin_check') ON CONFLICT DO NOTHING", (acct.address.lower(),))
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else "")); ok or fails.append(name)

with sync_playwright() as p:
    b = p.chromium.launch()
    for w, h in [(1280, 800), (390, 844)]:
        ctx = b.new_context(viewport={"width": w, "height": h})
        ctx.route("https://fonts.googleapis.com/**", lambda r: r.fulfill(body="", content_type="text/css"))
        ctx.add_init_script(f"localStorage.setItem('zyforix_api','{API}');")
        page = ctx.new_page()
        page.expose_function("pySign", lambda msg: "0x" + acct.sign_message(encode_defunct(text=msg)).signature.hex().removeprefix("0x"))
        page.add_init_script(f"""window.ethereum = {{ request: async ({{method, params}}) => method === 'eth_requestAccounts' ? ['{acct.address}'] : method === 'personal_sign' ? await window.pySign(params[0]) : null }};""")
        errs = []
        page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto(SITE + "admin.html", wait_until="networkidle")
        page.click("#wallet-login"); page.wait_for_timeout(1500)
        check(f"{w} signed in as owner", "owner" in page.inner_text("#who"))
        tabs = page.eval_on_selector_all("#tabs button", "bs => bs.map(b => b.dataset.t)")
        check(f"{w} all tabs visible to owner", len(tabs) == 12 and "review" in tabs, tabs)
        for t in tabs:
            page.click(f"#tabs button[data-t={t}]"); page.wait_for_timeout(900)
            txt = page.inner_text("#main")
            check(f"{w} {t} loads", "Loading" not in txt and not txt.strip().startswith("forbidden") and "class=\"err\"" not in page.inner_html("#main")[:200], txt[:80])
            ov = page.evaluate("document.documentElement.scrollWidth - innerWidth")
            check(f"{w} {t} no page overflow", ov <= 1, ov)
            page.screenshot(path=f"{OUT}/admin-{w}-{t}.png", full_page=False)
        # a write is audited under the wallet
        page.click("#tabs button[data-t=goals]"); page.wait_for_timeout(800)
        page.fill("#fp input[name=id]", "test-pool"); page.fill("#fp input[name=name]", "Test pool"); page.fill("#fp input[name=budget]", "5")
        page.click("#fp button"); page.wait_for_timeout(1500)
        check(f"{w} pool saved", "test-pool" in page.inner_text("#main"))
        page.click("#tabs button[data-t=audit]"); page.wait_for_timeout(800)
        check(f"{w} write is in the audit log", acct.address.lower() in page.inner_text("#main"))
        # a held prize can be paid from the Arena review tab
        import psycopg, time
        tag = f"check:{w}:{time.time():.0f}"
        with psycopg.connect("postgresql://postgres@127.0.0.1:5433/zyforix_e2e", autocommit=True) as db:
            uid = db.execute("SELECT user_id FROM users ORDER BY user_id LIMIT 1").fetchone()[0]
            db.execute("INSERT INTO prize_holds (user_id, amount, reason, why) VALUES (%s, 1, %s, 'large prize (check)')", (uid, tag))
        page.click("#tabs button[data-t=review]"); page.wait_for_timeout(900)
        row = page.locator("tr", has_text=tag)
        check(f"{w} held prize listed", row.count() == 1)
        row.locator("button[data-act=pay]").click()
        page.wait_for_function(f"!document.querySelector('#main').innerText.includes('{tag}')", timeout=8000)
        with psycopg.connect("postgresql://postgres@127.0.0.1:5433/zyforix_e2e", autocommit=True) as db:
            st = db.execute("SELECT status, decided_by FROM prize_holds WHERE reason = %s", (tag,)).fetchone()
        check(f"{w} held prize paid and attributed", st[0] == "paid" and st[1] == acct.address.lower(), st)
        check(f"{w} no page errors", not errs, errs[:3])
        ctx.close()
    b.close()
print("\nALL PASSED" if not fails else f"\n{len(fails)} FAILED"); sys.exit(1 if fails else 0)

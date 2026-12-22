#!/usr/bin/env python3
"""Build the supporting pages from tools/pages/*.html with one shared head, nav and footer.

Each source file starts with a metadata comment:
    <!--meta {"title": "...", "description": "...", "nav": "leaderboard", "scripts": ["/js/leaderboard.js"]} -->
followed by the page's <main> content. Output goes to the repo root as <name>.html.

    python3 tools/build_pages.py          # build
    python3 tools/build_pages.py --check  # fail if any built page is out of date
"""
import html, json, pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "tools" / "pages"
SITE = "https://zyforix.com"
CONTACT = "zyforix@gmail.com"
BOT = "https://t.me/ZyforixGameBot"
CHANNEL = "https://t.me/Zyforixgame"
UPDATED = "21 December 2026"

NAV = [  # (key, label, href)
    ("arena", "Arena", "/?tab=arena"),
    ("daily", "Daily Arcade", "/?tab=daily"),
    ("leaderboard", "Leaderboard", "/leaderboard"),
    ("about", "How it works", "/about"),
    ("tokenomics", "$FORGE", "/tokenomics"),
    ("roadmap", "Roadmap", "/roadmap"),
    ("whitepaper", "Whitepaper", "/whitepaper"),
]

FOOT = [
    ("Play", [("Arcade (14 games)", "/"), ("Arena challenges", "/?tab=arena"), ("Daily Arcade &amp; trivia", "/?tab=daily"),
              ("Leaderboard", "/leaderboard"), ("Play in Telegram", BOT)]),
    ("Learn", [("How it works", "/about"), ("$FORGE &amp; Coins", "/tokenomics"), ("Roadmap", "/roadmap"), ("Whitepaper", "/whitepaper"),
               ("Early Player Programme", "/early-players")]),
    ("Company", [("About Swapplee", "/about-swapplee"), ("Terms of Service", "/terms"), ("Announcements channel", CHANNEL),
                 ("Contact us", f"mailto:{CONTACT}")]),
]


def head(meta, name):
    url = f"{SITE}/{name}"
    t, d = html.escape(meta["title"]), html.escape(meta["description"])
    extra = "".join(f'\n<script src="{s}" defer></script>' for s in meta.get("scripts", []))
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<title>{t}</title>
<meta name="description" content="{d}">
<link rel="canonical" href="{url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Zyforix">
<meta property="og:title" content="{t}">
<meta property="og:description" content="{d}">
<meta property="og:url" content="{url}">
<meta property="og:image" content="{SITE}/android-chrome-512x512.png">
<meta name="twitter:card" content="summary">
<meta name="theme-color" content="#06071a">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">
<link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Press+Start+2P&family=Inter:wght@400;600;700;800&family=JetBrains+Mono:wght@400;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/css/zyforix.css">
<link rel="stylesheet" href="/css/pages.css">
<script src="/js/config.js"></script>
<script src="/js/pages.js" defer></script>{extra}
</head>
"""


def bar_inner(active):
    """Logo + main links + phone menu button: identical on every page, including the game page."""
    cur = ' aria-current="page"'
    links = "".join(f'<a href="{h}"{cur if k == active else ""}>{l}</a>' for k, l, h in NAV)
    return (f'<a class="zp-brand" href="/" aria-label="Zyforix home"><img src="/android-chrome-192x192.png" alt="" width="34" height="34"><span>ZYFORIX</span></a>\n'
            f'    <div class="zp-links" id="zp-links" role="navigation" aria-label="Main">{links}</div>\n'
            f'    <button class="zp-menu" type="button" aria-expanded="false" aria-controls="zp-links" aria-label="Menu">☰<span> Menu</span></button>')


def nav(active):
    return f"""<body class="zp">
<a class="zp-skip" href="#main">Skip to content</a>
<header class="zp-top">
  <div class="zp-bar">
    {bar_inner(active)}
    <a class="zp-acct" id="zp-acct" href="/?tab=wallet" hidden></a>
    <a class="zp-play" href="/" aria-label="Play">▶<span> Play</span></a>
  </div>
</header>
"""


def footer_inner():
    cols = "".join(
        f'<div><h4>{h}</h4><ul>' + "".join(f'<li><a href="{u}">{l}</a></li>' for l, u in items) + "</ul></div>" for h, items in FOOT)
    return f"""<div class="zp-foot-in">
    <div>
      <a class="zp-brand" href="/"><img src="/android-chrome-192x192.png" alt="" width="34" height="34"><span>ZYFORIX</span></a>
      <p>A retro arcade with skill-based competitions, built by Swapplee Technologies Ltd.</p>
      <p>Zyforix runs on the Polygon Amoy testnet. Test $FORGE has no monetary value. Nothing on this site is financial advice.</p>
    </div>{cols}
  </div>
  <div class="zp-legal"><span>© 2026 Swapplee Technologies Ltd.</span><span>Contact: <a href="mailto:{CONTACT}">{CONTACT}</a></span></div>"""


def footer():
    return f"""<footer class="zp-foot">
  {footer_inner()}
</footer>
</body>
</html>
"""


def sync_index(check):
    """The game page keeps its own layout but takes the shared header links and footer from here."""
    p = ROOT / "index.html"
    text = p.read_text()
    out = text
    for tag, body in (("bar", "\n    " + bar_inner(None) + "\n    "), ("foot", "\n  " + footer_inner() + "\n  ")):
        a, b = f"<!--zp:{tag}-->", f"<!--/zp:{tag}-->"
        if a not in out or b not in out:
            sys.exit(f"index.html: missing {a} … {b} markers")
        i, j = out.index(a) + len(a), out.index(b)
        out = out[:i] + body + out[j:]
    if check:
        return [] if out == text else ["index.html"]
    p.write_text(out)
    print("synced index.html")
    return []


def build(check=False):
    stale = []
    for src in sorted(SRC.glob("*.html")):
        text = src.read_text()
        m = re.match(r"\s*<!--meta\s+(\{.*?\})\s*-->\s*", text, re.S)
        if not m:
            sys.exit(f"{src.name}: missing <!--meta {{...}} --> header")
        meta = json.loads(m.group(1))
        body = text[m.end():].replace("{{CONTACT}}", CONTACT).replace("{{BOT}}", BOT).replace("{{CHANNEL}}", CHANNEL).replace("{{UPDATED}}", UPDATED)
        name = src.stem
        out = head(meta, name) + nav(meta.get("nav", name)) + '<main id="main">\n' + body.strip() + "\n</main>\n" + footer()
        dest = ROOT / f"{name}.html"
        if check:
            if not dest.exists() or dest.read_text() != out:
                stale.append(dest.name)
        else:
            dest.write_text(out)
            print("built", dest.name)
    stale += sync_index(check)
    if check and stale:
        sys.exit("out of date: " + ", ".join(stale) + " (run python3 tools/build_pages.py)")


if __name__ == "__main__":
    build("--check" in sys.argv)

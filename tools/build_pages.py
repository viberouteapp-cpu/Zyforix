#!/usr/bin/env python3
"""Build the supporting pages from tools/pages/*.html with one shared head, nav and footer.

Each source file starts with a metadata comment:
    <!--meta {"title": "...", "description": "...", "nav": "leaderboard", "scripts": ["/js/leaderboard.js"]} -->
followed by the page's <main> content. Output goes to the repo root as <name>.html.

    python3 tools/build_pages.py          # build
    python3 tools/build_pages.py --check  # fail if any built page is out of date
"""
import hashlib, html, json, pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "tools" / "pages"
SITE = "https://zyforix.com"
CONTACT = "zyforixgame@gmail.com"
BOT = "https://t.me/ZyforixGameBot"
FACEBOOK = "https://www.facebook.com/profile.php?id=100088764282317"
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
    ("Play", [("Arcade (16 games)", "/"), ("Arena challenges", "/?tab=arena"), ("Daily Arcade &amp; trivia", "/?tab=daily"),
              ("Leaderboard", "/leaderboard"), ("Play in Telegram", BOT)]),
    ("Learn", [("How it works", "/about"), ("$FORGE &amp; Coins", "/tokenomics"), ("Roadmap", "/roadmap"), ("Whitepaper", "/whitepaper"),
               ("Early Player Programme", "/early-players")]),
    ("Company", [("About Swapplee", "/about-swapplee"), ("Terms of Service", "/terms"), ("Telegram channel", CHANNEL),
                 ("Facebook", FACEBOOK), ("Contact us", f"mailto:{CONTACT}")]),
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
<meta property="og:image" content="{SITE}/brand/og-image-v2.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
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
<script src="/js/pages.js" defer></script>
<script src="/js/season.js" defer></script>{extra}
</head>
"""


def bar_inner(active):
    """Logo + main links + phone menu button: identical on every page, including the game page."""
    cur = ' aria-current="page"'
    links = "".join(f'<a href="{h}"{cur if k == active else ""}>{l}</a>' for k, l, h in NAV)
    return (f'<a class="zp-brand" href="/" aria-label="Zyforix home"><img class="zp-mark" src="/brand/zyforix-mark.svg" alt="" width="32" height="32"><img class="zp-word" src="/brand/zyforix-wordmark.svg" alt="" width="128" height="20"></a>\n'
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
      <a class="zp-brand" href="/" aria-label="Zyforix home"><img class="zp-mark" src="/brand/zyforix-mark.svg" alt="" width="32" height="32"><img class="zp-word" src="/brand/zyforix-wordmark.svg" alt="" width="128" height="20"></a>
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


ASSET_REF = re.compile(r'((?:src|href)=")(/(?:js|css)/[A-Za-z0-9_./-]+\.(?:js|css))(?:\?v=[0-9a-f]+)?(")')


def asset_hash(path):
    return hashlib.sha256((ROOT / path.lstrip("/")).read_bytes()).hexdigest()[:10]


def version_refs(text):
    """Tag every local script and stylesheet with a hash of its contents, so a release can never be served stale
    from a browser, service-worker or Telegram cache: new contents means a new URL."""
    return ASSET_REF.sub(lambda m: f"{m.group(1)}{m.group(2)}?v={asset_hash(m.group(2))}{m.group(3)}", text)


def build_id(text):
    refs = sorted(set(m.group(2) for m in ASSET_REF.finditer(text)))
    return hashlib.sha256("".join(r + asset_hash(r) for r in refs).encode()).hexdigest()[:12]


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
    out = version_refs(out)
    bid = build_id(out)
    out = re.sub(r'<meta name="zy-build" content="[0-9a-f]*">', f'<meta name="zy-build" content="{bid}">', out)
    if f'<meta name="zy-build" content="{bid}">' not in out:
        sys.exit('index.html: add <meta name="zy-build" content=""> to <head>')
    ver = ROOT / "version.txt"
    if check:
        stale = [] if out == text else ["index.html"]
        return stale + ([] if ver.exists() and ver.read_text().strip() == bid else ["version.txt"])
    p.write_text(out)
    ver.write_text(bid + "\n")
    print("synced index.html, build", bid)
    return []


def sync_other(check, built):
    """Hand-written pages (the admin console) get versioned asset URLs too."""
    stale = []
    for p in sorted(ROOT.glob("*.html")):
        if p.name == "index.html" or p.stem in built:
            continue
        text = p.read_text(); out = version_refs(text)
        if check:
            stale += [] if out == text else [p.name]
        elif out != text:
            p.write_text(out); print("versioned", p.name)
    return stale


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
        out = version_refs(out)
        dest = ROOT / f"{name}.html"
        if check:
            if not dest.exists() or dest.read_text() != out:
                stale.append(dest.name)
        else:
            dest.write_text(out)
            print("built", dest.name)
    stale += sync_index(check)
    stale += sync_other(check, {src.stem for src in SRC.glob("*.html")})
    if check and stale:
        sys.exit("out of date: " + ", ".join(stale) + " (run python3 tools/build_pages.py)")


if __name__ == "__main__":
    build("--check" in sys.argv)

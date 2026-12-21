# Zyforix Arcade Upgrade: report

Released on 21 Dec 2026 to zyforix.com (Vercel production, commit `8f562d6`) and the Supabase Edge Function `api` (version 7).
This was an upgrade of the existing Season 2 platform, not a rebuild. The Arena verification, auth, ledger, contracts, Telegram bot and wallet flow all work as before.

## 1. What changed

**Design system** (`css/zyforix.css`)
- Uses `--z-*` tokens for colour, radius, shadow and spacing, with the old variables mapped onto them so older pages restyle too.
- Fonts are Press Start 2P (headings) and Inter (body). Buttons and cards share one style, and reduced motion is respected.

**Homepage** (`index.html`)
- New hero: "PLAY. COMPETE. LEVEL UP." with an animated pixel attract-mode canvas and live stats (players, verified runs, next level, test $FORGE won).
- New sections in order: featured games (14 cabinet cards), Arena (daily, leagues, duels), how it works, missions and achievements, Coins/XP/$FORGE, game area, Top Players, Telegram, FAQ, final call to action, roadmap.
- The JSON-LD block was moved out of a `<style>` tag, where it was invalid.

**FX engine** (`js/fx.js`, new, render-only)
- Sharp hiDPI canvases and pixel sprites.
- Pooled particles, floating text, screen shake and flash, starfield, vignette.
- Built-in sound effects with a mute toggle, plus haptics on Telegram and phones.
- The draw loop pauses when the tab is hidden.

**Mobile**
- Bottom navigation (Home, Games, Arena, Rewards, Profile) at 820 px and below.
- Safe-area insets and scroll padding so the nav never covers a button.
- Touch controls on every game.

**Telegram Mini App**
- Calls `ready` and `expand`, sets header and background colours, and turns off vertical swipes during play.
- The BackButton closes games and the profile drawer.
- Closing confirmation is on during runs, and the viewport-height variable is wired in.
- initData verification is unchanged and still happens on the server.

**PWA**
- New `sw.js` serves same-origin static files stale-while-revalidate and fetches pages network-first.
- It never touches the API, wallet or POST traffic.
- Includes an install prompt (shown after 25 s, can be dismissed for 7 days), an update toast, and a rewritten `site.webmanifest`.

**Progression** (server-side, `supabase/functions/api/progress.ts`)
- 4 daily and 4 weekly missions, plus 14 achievements.
- Streaks forgive one missed day per 7 days of streak.
- Profile has an avatar picker (pixel avatars) and selectable titles from earned achievements.
- Reward pop-ups for achievements and level-ups.
- Everything is worked out on the server from recorded play. Rewards are Coins and XP only, never $FORGE.

**Admin analytics**: `/api/admin/metrics` now also returns WAU, MAU, games played per day and game, missions claimed, and Coin inflow and outflow.

**Leaderboards** now show each player's pixel avatar.

## 2. Files

New:
- `css/zyforix.css`
- `js/fx.js`
- `js/app.js`
- `sw.js`
- `supabase/functions/api/progress.ts`
- `supabase/migrations/20261221000003_zyforix_progression.sql`
- `supabase/tests/test_progress.py`
- `tools/visual_check.py`
- `docs/ARCADE_UPGRADE.md`

Changed:
- `index.html`
- `js/game.js`
- `js/arena.js`
- `js/net.js`
- `site.webmanifest`
- `vercel.json`
- The other content pages: about, tokenomics, roadmap, whitepaper, leaderboard, terms, about-swapplee
- `supabase/functions/api/index.ts`, `economy.ts`, `arena.ts`, `admin.ts`
- `contracts/package*.json`, `tools/wallet-vendor/package*.json` (Dependabot)

Assets: no image files were added. All game art, icons and avatars are pixel sprites defined in code (`FX.define`), so they stay sharp at any size and cost no downloads.

## 3. Per-game upgrades

| Game | Upgrade |
|---|---|
| Arena Snake / Tetris / Shooter | New renderer driven by engine-state diffs (verification untouched). Snake has eyes and a tapered body. Tetris has a ghost piece, NEXT panel and line-clear words. Shooter has sprite enemies, explosions, combos and a wave banner. A short end-of-run animation plays. |
| Shooter (arcade) | Sprite ships and invaders, particle explosions, HUD, game-over panel |
| Snake (arcade) | Smooth separate draw loop. Food never spawns on the snake. Every 5th fruit is golden (+30). Death effects. |
| Tetris (arcade) | HOLD piece (C/Shift), wall-kick rotation, combos, ghost piece, side panel. Fixed the level formula (1 + lines/10). |
| Pong | hiDPI, drag/touch paddle, ball trails, hit effects, win panel |
| Breakout | Correct touch scaling. One brick per frame with side-aware bounce (fixes tunnelling). Power-ups (wide, life, slow), combos, cracked bricks. |
| Minesweeper | Real buttons, long-press or Flag mode to flag, staggered reveal, boom shake, confetti |
| Memory | 3D card flips, streak bonus effects |
| Reaction | Early/result/elite states, NEW BEST |
| Scramble | Letter tiles you tap to build the word, shuffle and reset |
| Dice | Crypto-random fair dice, visible odds, roll history, roll lock |
| Guess | Range bar and hot/cold hints |
| Simon Says | Real tones. Fixed an AudioContext leak (a new context was made on every note). |
| Math Blitz | Answers are buttons, streak effects |
| Mining | Animated mine scene with tool swings and ore veins. Prices fixed to Coins. |

## 4. Security

- Arena scores are still replayed on the server. The new graphics only read engine state and never feed back into it.
- Mission and achievement progress comes from server records. Claims are idempotent: a primary key on (user, mission, period) plus a per-user advisory lock.
- New tables have row-level security enabled, and the browser never reads them directly.
- Avatar and title updates are checked against server-side allow-lists. Titles must be earned.
- No secrets or keys are in the frontend. The service worker never caches API or wallet traffic.
- All new routes are rate-limited.

## 5. Database migration

`20261221000003_zyforix_progression.sql`, applied to project `mcvilsbpnwnqawslxtok`:
- Adds `users.avatar`, `users.title` and `users.best_streak`.
- New tables `user_achievements` and `mission_claims`, with indexes and RLS.

## 6. Tests (actual results)

| Suite | Result |
|---|---|
| API test suite (Python, against the TypeScript function), including 6 new progression tests | 41 passed |
| End-to-end browser tests (local Hardhat chain, API and site) | 25/25 passed |
| Visual check (`tools/visual_check.py`): all 15 tabs × 6 widths (320, 360, 390, 768, 1280, 1920), with input, console errors, overflow and canvas pixels checked | 196 checks, all passed |
| Contract tests after the dependency updates | 11 passing |
| `deno check` on the function | clean |
| Live checks on zyforix.com (phone size) | Stats, today's leaderboard and Top Players load from the live API. A Snake practice run played to game over. The service-worker update toast appeared after the redeploy. |
| Deployed function files vs repo | All 12 identical |

## 7. Dependabot (14 alerts)

All 14 alerts are in build tooling (the Hardhat toolchain and the wallet-bundle builder). None of these packages ship to the site.
- **Fixed with overrides:** lodash, tmp, cookie and serialize-javascript (contracts), and semver (wallet builder). The rebuilt wallet bundle is byte-identical, and the contract tests still pass.
- **Left open on purpose:**
  - minimatch and glob: patched only in new major versions that mocha and the coverage tool can't load, and only reachable with glob patterns we write ourselves.
  - elliptic: no fix has been released.
  - zod 3 inside Reown AppKit: patched only in zod 4, which AppKit doesn't support yet.

  Close them on GitHub as "risk tolerated / dev-only", or let them resolve when Hardhat and AppKit upgrade.

## 8. Outstanding issues

- **Arcade (non-Arena) scores are still reported by the browser.**
  - Arcade-based missions and achievements can be faked for small amounts: arcade achievements give XP only, and missions pay fixed Coins once per period.
  - $FORGE is unaffected; it only comes from verified Arena runs.
- **Stripe $FORGE bundles vs testnet labelling.** The site now says test $FORGE has no monetary value, as the brief asked, while Stripe still sells $FORGE bundles for USD. That is a business and legal decision to settle before promoting the bundles.
- Not built yet: real-time multiplayer, public player profiles and friends leaderboards, league history, and replay speed controls.
- **Still open on your side:**
  - Confirm a test withdrawal end to end.
  - Delete `contracts\.env` on your PC once the Deployer key is backed up.

## 9. Deployment instructions

1. **Database:** apply new files in `supabase/migrations/` in order. Use the Supabase SQL editor or `supabase db push`.
2. **API:** `supabase functions deploy api --project-ref mcvilsbpnwnqawslxtok --no-verify-jwt`. Secrets are unchanged.
3. **Site:** push to `main`. Vercel builds from the Git connection; it's a static site with no build step.
4. **Cache:** after changing any file in `sw.js`'s SHELL list, bump `VERSION` in `sw.js` so returning players get the update toast.
5. **Wallet bundle (only if dependencies change):** `cd tools/wallet-vendor && npm ci && npm run build`.

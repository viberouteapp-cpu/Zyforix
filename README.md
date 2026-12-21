# Zyforix

> A free retro arcade with skill-based competitions, on the Polygon Amoy **testnet**.
> Built by **Swapplee Technologies Ltd.**

🌐 [zyforix.com](https://zyforix.com) · ✈️ [@ZyforixGameBot](https://t.me/ZyforixGameBot) · 📢 [@Zyforixgame](https://t.me/Zyforixgame)

> **Testnet only.** Test $FORGE has no monetary value, isn't sold and isn't listed anywhere. A future conversion for
> early players is a [proposal](https://zyforix.com/early-players), not a promise. Nothing here is financial advice.

---

## What it is

Fourteen browser games, also playable as a Telegram Mini App. Everyday play earns **Coins** (an in-game currency
with no cash value). Placing in skill competitions wins a small, budgeted amount of **test $FORGE**, which players
can withdraw to their own wallet on Polygon Amoy.

- 🕹️ **Arcade** — Mining, Shooter, Snake, Tetris, Pong, Breakout, Minesweeper, Memory, Reaction, Word Scramble,
  Dice, Number Guess, Simon, Math Blitz. Pays Coins and XP (up to 20,000 Coins a day).
- 🏆 **Arena** — a daily challenge in Snake, Tetris and Shooter: same level for everyone, three attempts,
  server-verified scores, top 10 win test $FORGE. Weekly leagues (Bronze → Diamond) and friend duels.
- 🧠 **Daily Arcade** — five trivia questions a day, daily and weekly quests, personal goals, community goals.
- 📈 **Progress** — levels, streaks, achievements, titles, avatars, share cards, Referrals 2.0.
- ⭐ **Premium (optional)** — Arcade Plus and VIP memberships, Coin packs and skins. Cosmetic or convenience only.

## The economy in one table

| | Coins | Test $FORGE |
|---|---|---|
| Earned from | Play, quests, goals, trivia, achievements, referrals, Coin packs | Competition placings and capped reward pools only |
| Spent on | Shop items, boosts, weapons, skins (arcade games only) | Withdrawal to a wallet on Amoy |
| Withdrawable | No | Yes (min 0.01, max 100/day, 30-minute vouchers) |
| Can be bought | Yes (Coin packs) | **No.** No purchase includes $FORGE |

**Where test $FORGE comes from** (defaults; all configurable):
- Daily Arena: top 10 per game, `10,6,4,3,2,1,1,1,1,1 × DAILY_PRIZE_SCALE`, once `MIN_DAILY_PLAYERS` have played.
- Weekly leagues: top 3 per group, scaled so a week never exceeds `WEEKLY_FORGE_POOL`.
- Weekly trivia championship: 5 / 3 / 2 (min 5 players), from the trivia pool.
- Community goals, quests and referral milestones: only from pools with a fixed budget and per-player cap.
- A referral cut of prizes, only for **qualified** referrals and capped per referred player.

Flagged accounts get no pooled prizes. Prizes for flagged runs or accounts, and any single prize of `PRIZE_HOLD_AT`
or more, wait in the admin review queue. Nothing in the shop affects the Arena: Arena runs are replayed by the server
on its own engine. Mystery Box odds are published in the shop.

## How it works

| Layer | Technology |
|---|---|
| Website | Static HTML/CSS/JS on Vercel, installable PWA. Supporting pages built from `tools/pages/` |
| Telegram | @ZyforixGameBot webhook + Mini App, Telegram Stars payments |
| API | One Supabase Edge Function (Deno/TypeScript, Hono) in `supabase/functions/api`, split into ~20 modules |
| Database | Supabase Postgres, row-level security on every table, append-only ledger and audit log |
| Jobs | pg_cron every 2 minutes: claim reconciliation, daily prizes, leagues, trivia, community goals, referrals |
| Wallets | EIP-6963 discovery, WalletConnect v2 (incl. Telegram), deep links into MetaMask / Trust / Coinbase on phones |
| Contracts | Solidity 0.8.24 + OpenZeppelin 5: `ForgeToken`, `ForgeRewards` v2, `ForgeMigrationClaim` |
| Payments | Stripe (cards, subscriptions, webhooks) and Telegram Stars |

**Verified Arena.** Snake, Tetris and Shooter run on deterministic, integer-only, tick-based engines
(`js/engines/zy-engines.js`, the same file on the server). The browser sends inputs, not a score; the server replays
them with the day's secret seed and records the score it gets. Runs faster than real time are rejected.
Because everyone gets the same daily level, a bot could plan a run offline, so the server also flags runs for review:
identical inputs to another player's run, more turns or rotations per second than a person sustains, and scores far
above normal. Flagged runs still show on the board; their prizes wait for an admin.

**Claims.** A withdrawal debits the ledger and returns an EIP-712 voucher bound to the wallet, amount, a one-time
claim ID, a 30-minute deadline, the chain and the contract. `ForgeRewards` checks it, enforces a per-claim maximum and
a global daily cap, and can be paused. Expired vouchers are refunded automatically by the reconcile job.

**Admin console** (`/admin.html`). Admins sign in with a wallet signature and act within a role
(owner, admin, moderator, finance). Every write is in the audit log. Treasury entries of $1,000 or more and any
on-chain move need two approvers. `ADMIN_TOKEN` is a break-glass owner credential (header `X-Admin-Token`).

## Season history

**Season 1** had critical security holes: the API trusted whatever `user_id` it was sent, `/api/sign-claim` would sign
any amount and the client could send its own balance. Someone used this to mint about 10⁴⁰ $FORGE.
**Season 2** (December 2026) rebuilt the money path on a fresh database: verified Telegram and wallet logins,
server-owned balances, a new rewards contract and a new signing key. Season 1 data is kept in `season1_snapshot`.
Release notes: [`docs/SEASON2_PLUS.md`](docs/SEASON2_PLUS.md), [`docs/ARCADE_UPGRADE.md`](docs/ARCADE_UPGRADE.md).

## Contracts (Polygon Amoy, chain 80002)

| Contract | Address |
|---|---|
| $FORGE token (fixed 100M supply, no mint function) | `0x7D6dFe3C74279dc204051c0DE569581ff38471CD` |
| ForgeRewards v2 (prize vault and claims) | `0x6c2a3239e60cDdcBe58a8e0cE96757F4666D8D11` |

The 50 / 25 / 15 / 10 split (player rewards / liquidity / development / team) is a **planning proposal** for a future
mainnet token. No mainnet token, vesting contract or liquidity pool exists. None will be created before an independent
audit, multisig control and legal review. See the [roadmap](https://zyforix.com/roadmap).

## Tests

All of these run on every push and pull request (`.github/workflows/ci.yml`).

```bash
cd contracts && npx hardhat test                 # contract tests
pytest supabase/tests                            # API tests against a live local Edge Function
                                                 # (Deno + Postgres on 127.0.0.1:5433)
python3 tools/build_pages.py --check             # supporting pages are up to date
# Browser checks (need the site on :8080 and the API on :8000):
python3 tools/visual_check.py; python3 tools/pages_check.py; python3 tools/wallet_check.py; python3 tools/admin_check.py
```

## Deploying

### Contracts
```bash
cd contracts && npm install
cp .env.example .env    # DEPLOYER_PRIVATE_KEY, SIGNER_ADDRESS (a fresh backend key, never Season 1's)
npx hardhat test && npx hardhat run scripts/deploy.js --network amoy
bash ../tools/set-contract-address.sh 0xNEW_FORGEREWARDS_ADDRESS
```
Keep the deployer (owner) key separate from the signer key, and move ownership to a multisig before any mainnet use.

### API (Supabase)
1. Apply `supabase/migrations/*.sql` in order.
2. Deploy the `api` function with JWT verification **off** (it does its own auth). The deployed entrypoint is a
   one-line stub that imports `supabase/functions/api/index.ts` from this repo at a pinned commit.
3. Edge Function secrets:

   | Secret | Notes |
   |---|---|
   | `SESSION_SECRET`, `DAILY_SECRET`, `ADMIN_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` | long random strings |
   | `BOT_TOKEN` | Telegram bot token |
   | `SIGNING_PRIVATE_KEY`, `REWARDS_CONTRACT_ADDRESS`, `RPC_URL` | claims |
   | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | card payments (optional) |
   | `WEEKLY_FORGE_POOL`, `DAILY_PRIZE_SCALE`, `MIN_DAILY_PLAYERS`, `PRIZE_HOLD_AT` | prize tuning (optional) |

4. Job schedule: store `zyforix_api_url` and `zyforix_jobs_token` in Vault (see the migrations).
5. Telegram: `POST /api/admin/telegram/setup` with `X-Admin-Token`.
6. Stripe webhook: `https://<ref>.supabase.co/functions/v1/api/stripe-webhook` with `checkout.session.completed`,
   `customer.subscription.created|updated|deleted`, `invoice.paid`, `charge.refunded`.

### Website (Vercel)
- API address: `js/config.js`.
- Reown Cloud (WalletConnect) → *Allowed domains*: `zyforix.com`, `www.zyforix.com`.
- @BotFather → Mini App / menu button URL: `https://zyforix.com`.
- Supporting pages: edit `tools/pages/*.html`, then `python3 tools/build_pages.py`.
- WalletConnect bundle: `cd tools/wallet-vendor && npm i && npm run build`.

## Contact

📧 [zyforix@gmail.com](mailto:zyforix@gmail.com) · 🏢 Swapplee Technologies Ltd.

# Zyforix — Mine. Play Retro Games. Earn.

> Skill-based Play-to-Earn gaming on Polygon Amoy Testnet  
> Built by **Swapplee Technologies Ltd.**

🌐 **Live Site:** [www.zyforix.com](https://www.zyforix.com)  
✈️ **Telegram Bot:** [@ZyforixGameBot](https://t.me/ZyforixGameBot)  
📢 **Channel:** [@Zyforixgame](https://t.me/Zyforixgame)

---

## What is Zyforix?

Zyforix is a Web3 gaming platform where players earn real **$FORGE tokens** 
by playing 14 skill-based retro and brain games. Every reward is verifiable 
on-chain — no fake balances, no rugs.

---

## Features

- 🏆 **Arena** — daily same-level challenge, weekly leagues, 1v1 duels, server-verified scores and replays
- ⛏️ **Mining Simulator** — tap to mine Coins with upgradeable tools
- 🎮 **14 Game Modes** — Shooter, Snake, Tetris, Pong, Breakout, 
  Minesweeper, Memory, Reaction, Scramble, Dice, Guess, Simon Says, 
  Math Blitz, Number Guess
- 💸 **On-Chain Withdrawals** — EIP-712 vouchers claimed from the 
  ForgeRewards v2 smart contract
- 🛒 **In-Game Shop** — weapons, boosts, auto-miner, multipliers
- 🪂 **Airdrops** — Lucky Spin, Daily Wave, Champion Drop, Referrals
- ✈️ **Telegram Bot** — full game access inside Telegram
- 🔗 **WalletConnect + MetaMask** — connect any Web3 wallet

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | Static HTML/CSS/JS on Vercel (`index.html`, `js/net.js`, `js/game.js`) |
| Wallets | EIP-6963 wallet discovery + WalletConnect v2 (`js/vendor/walletconnect.js`), ethers v5 |
| Backend | Supabase Edge Function (TypeScript/Deno, `supabase/functions/api`) + Supabase Postgres |
| Bot | Telegram webhook handled by the same Edge Function |
| Contracts | Solidity 0.8.24 + OpenZeppelin 5 (`contracts/`) |
| Chain | Polygon Amoy testnet (chain ID 80002) |
| Hosting | Vercel (site), Supabase (API, bot, database, scheduled jobs) |

---

## How the game works (Arena update)

**Arena (competitive, verified).** Snake, Tetris and Shooter run on deterministic engines
(`js/engines/zy-engines.js`, copied to `supabase/functions/api/`): integer-only, seeded, tick-based. The browser records one input per tick.
The server replays the inputs with the *same file* (Deno is V8) and keeps only the score the replay produces.
It also rejects runs submitted faster than real time.
- **Daily challenge.** One secret-seeded level per game per day, the same for everyone. 3 attempts.
  The top 10 per game win $FORGE (`10,6,4,3,2,1,1,1,1,1 × DAILY_PRIZE_SCALE`) once at least `MIN_DAILY_PLAYERS` played.
- **Weekly leagues.** Bronze → Silver → Gold → Platinum → Diamond, in groups of 30.
  Points are your best daily score per game per day (up to 1,000 each). The top 5 move up and the bottom 5 move down.
  The top 3 of each group win $FORGE from a fixed table, scaled so a week never exceeds `WEEKLY_FORGE_POOL`.
- **Duels.** Share a link (`t.me/ZyforixGameBot?start=duel_…`). Same level, one attempt each. The winner gets Coins.
- **Replays.** Every daily and duel run can be watched (`▶ watch`). Admins can disqualify tool-assisted runs.

**Arcade (casual).** The 14 original games, mining, shop, weapons and airdrops now pay and cost **Coins**.
Coins can't be withdrawn. Arcade earnings are capped at 20,000 Coins a day.

**Money in:** Telegram Stars (Coin packs, Forge Pass, skins), as Telegram requires inside Mini Apps, plus Stripe bundles on the web.
Cosmetics never change gameplay.
**$FORGE out:** only the Arena prize pools, Stripe bundles, and a 5% referral cut of prizes. With default settings
the maximum is about 90 $FORGE a day from daily challenges, plus at most 2,000 a week from leagues, however many players join.

**Admin.** Set `ADMIN_TOKEN`, then call:
- `GET /api/admin/metrics` for DAU, D1/D7/D30 retention cohorts, runs, rejections, Stars revenue and $FORGE issued
- `GET /api/admin/top-runs` to list top runs for review
- `POST /api/admin/runs/<id>/reject` to disqualify a run.

Send the header `X-Admin-Token` with each call.

**Known limit.** Because the daily level is the same for everyone, a determined cheater could plan moves
offline with a bot and then play them in real time. Replays, the admin reject tool and small prizes are the defence. Watch the top runs.

---

## Season 2 overhaul (December 2026)

Season 1 had critical security holes: the API trusted whatever `user_id` it was sent, `/api/sign-claim`
would sign any amount, and the client could send its own balance. Someone used this to "earn"
about 10⁴⁰ $FORGE. Season 2 rebuilds the money path:

- **Real logins.** Telegram players are verified from the Mini App's signed `initData`. Web players
  sign a free message with their wallet. Every action needs a session token.
- **The server owns balances.** Prices, rewards, airdrops and mystery boxes are decided server-side.
  Game earnings are batched, capped per event, per minute and per day (`DAILY_EARN_CAP`), and logged in `ledger`.
- **ForgeRewards v2.** EIP-712 vouchers bind wallet, amount, a one-time claim ID, an expiry, the chain ID
  and the contract. Unused vouchers are refunded automatically. The contract also has a per-claim cap,
  a daily payout cap, pause, and signer rotation.
- **Wallets that work.** Browser wallets are found through EIP-6963, so MetaMask, Coinbase and Rabby can be
  installed together without conflicts. WalletConnect v2 is fixed and also works inside Telegram.
  Polygon's 25 gwei minimum tip is respected.
- **Reset.** Season 2 starts on a fresh Supabase database. Accounts, XP, levels and referrals
  were kept, and $FORGE bought through Stripe in Season 1 was given back. A full copy of Season 1 is in
  the `season1_snapshot` table.

---

## Deploying

### 1. Contract (once)
```bash
cd contracts && npm install
cp .env.example .env    # DEPLOYER_PRIVATE_KEY, and SIGNER_ADDRESS = address of a NEW backend key
npx hardhat test
npx hardhat run scripts/deploy.js --network amoy
bash ../tools/set-contract-address.sh 0xNEW_FORGEREWARDS_ADDRESS   # updates every page
```
Generate the backend signing key fresh, never reuse the Season 1 key, and keep the deployer (owner) key separate.

### 2. Backend (Supabase)
The whole backend is one Edge Function, `supabase/functions/api`, plus Postgres.
1. Create a Supabase project, then apply `supabase/migrations/*.sql` in order.
2. Deploy the `api` function with JWT verification **off** (it does its own auth, see `supabase/config.toml`).
3. Under **Edge Functions → Secrets**, set:

   | Secret | Notes |
   |---|---|
   | `SESSION_SECRET`, `DAILY_SECRET`, `ADMIN_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` | long random strings |
   | `BOT_TOKEN` | the Telegram bot token |
   | `SIGNING_PRIVATE_KEY` | the NEW backend signer key |
   | `REWARDS_CONTRACT_ADDRESS` | from step 1 |
   | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | optional |
   | `WEEKLY_FORGE_POOL`, `DAILY_PRIZE_SCALE`, `MIN_DAILY_PLAYERS` | optional tuning |

   `SUPABASE_DB_URL` and `SUPABASE_URL` are provided automatically.
4. Turn on the 2-minute job schedule by storing two Vault secrets (SQL editor):
   ```sql
   select vault.create_secret('https://<ref>.supabase.co/functions/v1', 'zyforix_api_url');
   select vault.create_secret('<your ADMIN_TOKEN>', 'zyforix_jobs_token');
   ```
5. Connect Telegram, which sets the webhook and registers the bot's command menu:
   `curl -X POST https://<ref>.supabase.co/functions/v1/api/admin/telegram/setup -H "X-Admin-Token: <ADMIN_TOKEN>"`
6. Stripe webhook URL (if used): `https://<ref>.supabase.co/functions/v1/api/stripe-webhook`.

### 3. Frontend (Vercel)
- Set the API address in `js/config.js` to `https://<ref>.supabase.co/functions/v1`.
- In **Reown Cloud** (cloud.reown.com), open project `48cab64c…` → *Allowed domains* and add
  `zyforix.com`, `www.zyforix.com` and `zyforix.vercel.app`.
- In **@BotFather**, set the Mini App / menu button URL to `https://zyforix.com`. Telegram Stars needs no payment provider.

### Tests
```bash
cd contracts && npx hardhat test          # 11 contract tests
pytest supabase/tests                     # 35 API tests against a live local Edge Function
                                          # (needs Deno + Postgres on 127.0.0.1:5433)
# Full stack (local chain + API + site in Chrome): tools/e2e_browser.py
```
To rebuild the WalletConnect bundle: `cd tools/wallet-vendor && npm i && npm run build`.

---

## Token — $FORGE

| Allocation | % |
|-----------|---|
| Play-to-Earn Rewards | 50% |
| Liquidity Pool | 25% |
| Development Fund | 15% |
| Team (2yr Vesting) | 10% |

**Total Supply:** 100,000,000 $FORGE  
**Network:** Polygon Amoy testnet. Test $FORGE has no monetary value; there is no confirmed mainnet date.

| Contract (Amoy) | Address |
|---|---|
| ForgeToken | `0x7D6dFe3C74279dc204051c0DE569581ff38471CD` |
| ForgeRewards v2 (50M FORGE pool) | `0x6c2a3239e60cDdcBe58a8e0cE96757F4666D8D11` |

---

## Roadmap

- ✅ **2026, Season 1** — 14 games, $FORGE token and rewards vault on Amoy, wallet sign-in, Telegram bot
- ✅ **Dec 2026, Season 2** — verified Arena, leagues, duels, Daily Arcade, community goals, Referrals 2.0, memberships
- 🔄 **Target Q1 2027** — more verified games, sponsored tournaments, guilds
- 📅 **Before any mainnet (no date)** — independent audit, multisig, legal review, final Early Player Programme terms

See [roadmap](https://zyforix.com/roadmap).

## Supporting pages

The leaderboard, how-it-works, $FORGE, roadmap, whitepaper, terms, studio and Early Player Programme pages are built from
`tools/pages/*.html` with one shared nav and footer. Edit the source there, then run `python3 tools/build_pages.py`
(`--check` fails if a built page is out of date).

---

## Contact

📧 [zyforix@gmail.com](mailto:zyforix@gmail.com)  
🏢 Swapplee Technologies Ltd.

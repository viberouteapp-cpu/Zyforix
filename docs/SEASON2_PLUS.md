# Season 2+ release: engagement, growth, monetisation and governance

Released 21 Dec 2026 in four phases, each tested and deployed on its own.

- **API:** Supabase Edge Function `api`, version 12. Since this release it is deployed as a one-line stub that imports the function from GitHub at a pinned commit (see Deployment).
- **Site:** Vercel production, from `main`.

## What shipped

| Module | What players / admins get | Where |
|---|---|---|
| 1 Daily Arcade | New **Daily** tab (bottom nav, profile, homepage section, Telegram bot button): reset countdown, streak, Coins earned today, quests ready to claim, trivia, today's Arena challenge, friends, quests (today / week / completed), personal goals, community goal, trivia leaderboard | `js/daily.js`, `engagement.ts` |
| Trivia | 5 questions a day, same for everyone, difficulty 1-1-2-2-3, 20 s each, graded on the server, choices shuffled per player (stops "it's B" sharing), one attempt a day, in-run streak bonus, daily leaderboard, weekly championship (top 3 win 5/3/2 test $FORGE from the budgeted trivia pool, min 5 players). 180-question starter bank across 9 categories; admins add, edit and schedule | `trivia-bank.ts`, `engagement.ts` |
| Quests | Quests live in the database and are admin-configurable: 14 metrics, Coins / XP / skin / badge rewards, optional test $FORGE from a pool. 6 daily + 7 weekly defaults | `progress.ts`, `admin-engage.ts` |
| 2 Progression | Personal weekly goals (3, or 5 for members). New achievements: Perfect Quiz, Trivia Genius, Quest Hunter, Community Legend, Challenge Accepted, Social Champion, Referral Pioneer, Community Builder | `engagement.ts`, `progress.ts` |
| 3 Social challenges | Challenge composer (game + message), same-level duel, generated 1200×630 share card (logo, game art, players, scores, link), share sheet (WhatsApp, Telegram, X, copy, native, save image), view counts, W/L/T record, win celebration. Shares and clicks pay nothing | `js/share.js`, `arena.ts`, `social.ts` |
| 4 Community goals | Shared targets (games, trivia answers, personal bests, new players who stick). Daily per-player caps, eligibility rules (min contribution, 2+ active days, account age), rewards from a budgeted pool split by contribution with a per-player cap | `engagement.ts` |
| 5 Referrals 2.0 | Dashboard: clicks, joined, active, played this week, rewards, milestones (1/3/5/10/25), masked friend list with a checklist. A referral counts after 3 days of play, 10 games, one verified trivia or Arena run and 48 h. One level only. Coin cut capped at 2,000 per friend, $FORGE cut at 5. Same-network, same-wallet and burst sign-ups are held for review | `social.ts` |
| 6 Migration | Eligibility from reward history by category, fraud checks, draft and final snapshots, Merkle root and proofs, reviews, appeals, ratio modelling, scale-down to the mainnet cap, pause. Stays inactive until legal, supply and security approvals, ratio, cutoff, allocation and announcement are recorded. Public **Early Player Programme** page. `ForgeMigrationClaim.sol` claim contract (not deployed) | `migration.ts`, `early-players.html`, `contracts/` |
| 7 Premium | Free / Arcade Plus / VIP, monthly or yearly by card (Stripe subscriptions), 30-day passes with Telegram Stars. $FORGE bundles replaced by Coin and skin packs. Signed, idempotent webhooks; purchase records; refunds remove what was bought; billing portal; cancel at period end. Perks are cosmetic or convenience only | `payments.ts`, `js/premium.js` |
| 8 Sponsored campaigns | Campaigns with branding, dates, budget, audience, rules, featured game. Sponsored quests, trivia days and goals link by `campaign_id`. Prizes only from the campaign's own sponsor pool, and only once `prizes_approved`. Impressions, reach, clicks, CTR, participants, completions, rewards in a sponsor report. "Sponsored by …" disclosure on every card | `campaigns.ts` |
| 9 Treasury | Gross, fees, refunds and net by month and source; recorded income (sponsorship, ads, B2B, developer); 6 categories with target %; maker-checker approvals (2 approvers at $1,000+ or for any on-chain move); liquidity moves must be multisig with a Safe link; monthly CSV | `treasury.ts` |
| 10 Admin console | `/admin.html`: wallet sign-in, roles owner / admin / moderator / finance, role re-checked on every request, all writes audited. Tabs: overview, quests & trivia, goals & pools, campaigns, players, referrals, purchases, treasury, migration, roles, audit | `admin.html`, `admin.ts`, `index.ts` |
| 11 Analytics | DAU / WAU / MAU, D1 / D7 / D30 retention, games per player, quest and trivia participation, referral funnel, shares by channel, revenue, ARPU / ARPPU, paying share, renewals, cost per new player, reward issuance, first-touch attribution (source + campaign) | `admin.ts`, `share.js` |
| 12 Trust | Terms section on purchases, subscriptions and refunds; FAQ and page wording that test $FORGE has no value and conversion is only proposed; raw IPs never stored (keyed hashes only) | `terms.html`, `index.html` |

## Tests (actual results)

| Suite | Result |
|---|---|
| API tests (`supabase/tests`), including 24 new tests for engagement, social, premium and governance | **67 passed** |
| Contract tests, including 3 new ForgeMigrationClaim tests | **14 passing** |
| Visual check at 320–1920 px (games, profile + stats, Daily Arcade with a full trivia round, referrals, store, challenge composer, share card) | **ALL PASSED** |
| Admin console check (sign-in, 11 tabs at desktop and phone, audited write) | **ALL PASSED** |
| Merkle proofs | Verified independently in Python against the root |

## Database migrations (all applied to the live project)

- `20261222000004_zyforix_engagement.sql`
- `20261222000005_zyforix_social.sql`
- `20261222000006_zyforix_premium.sql`
- `20261222000007_zyforix_governance.sql`

The governance migration makes the deployer wallet `0x9f43…8733` the first admin owner.

## Deployment

**API.** The Supabase MCP upload limit can't carry a function this size. `index.ts` is a one-line stub that imports `supabase/functions/api/index.ts` from GitHub at an exact commit SHA. That content is immutable, and Supabase bundles it at deploy time.
- To ship a change, push it, then redeploy the stub with the new SHA.
- Or run `supabase functions deploy api --no-verify-jwt` from a machine with the CLI, which uploads the folder directly.

**Site.** Push to `main` and deploy on Vercel. After changing cached JS/CSS, bump `VERSION` in `sw.js`.

## Default budgets (change in Admin → Goals & pools)

Pools hold test $FORGE:

| Pool | Budget |
|---|---|
| trivia | 100 |
| community | 300 |
| quest | 0 |
| referral | 0 |

The Season 2 kick-off community goal runs to 31 Jan 2027 with 100 from the community pool.

## Things that need you

1. **Fix the `RPC_URL` secret.** The live value has extra text after the URL. The server now reads just the first URL, but the secret should be exactly `https://polygon-amoy-bor-rpc.publicnode.com`.
2. **Card payments are off.** No `STRIPE_SECRET_KEY` is set, so the store shows "opening soon". Turn them on after Stripe approves the memberships and Coin/skin packs:
   1. Add `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`.
   2. Point a webhook at `/functions/v1/api/stripe-webhook` with these events: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid` and `charge.refunded`.
   3. Enable the billing portal.

   Telegram Stars work now.
3. **Migration programme.** Nothing activates until legal, supply and security approvals are recorded in Admin → Migration and the terms are announced. `ForgeMigrationClaim.sol` should be independently reviewed and owned by a multisig before deployment.
4. **Arcade (non-Arena) scores are still reported by the browser.** Arcade-based quests and community game counts are capped and pay Coins and XP only. All pooled $FORGE paths use server-graded trivia, verified Arena runs or admin-set pools.

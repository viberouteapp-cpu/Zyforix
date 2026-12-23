// Zyforix API — one Supabase Edge Function.
//   https://<project>.supabase.co/functions/v1/api/...   (the site sets API_URL to …/functions/v1)
import { Hono } from "npm:hono@4";
import { cors } from "npm:hono@4/cors";
import { claimsEnabled, config } from "./config.ts";
import { GameError, num, tx } from "./db.ts";
import * as auth from "./auth.ts";
import * as eco from "./economy.ts";
import * as arena from "./arena.ts";
import * as puzzles from "./puzzles.ts";
import * as matches from "./matches.ts";
import * as claims from "./claims.ts";
import * as pay from "./payments.ts";
import * as admin from "./admin.ts";
import { checkChannel, handleUpdate, postToChannel, setupWebhook } from "./bot.ts";
import * as prog from "./progress.ts";
import * as eng from "./engagement.ts";
import * as adm from "./admin-engage.ts";
import * as social from "./social.ts";
import * as camp from "./campaigns.ts";
import * as mig from "./migration.ts";
import * as treas from "./treasury.ts";

const app = new Hono<{ Variables: { auditMe: boolean; actor: string; role: string } }>();

app.use("*", cors({
  origin: (o) => (config.ALLOWED_ORIGINS.includes(o) || (config.ENV === "development" && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)) ? o : null),
  allowMethods: ["GET", "POST", "OPTIONS"],
  allowHeaders: ["Authorization", "Content-Type"],
}));

app.onError((e, c) => {
  if (e instanceof GameError) return c.json({ error: e.message }, e.status as any);
  if (e instanceof SyntaxError) return c.json({ error: "Invalid JSON" }, 400);
  console.error("unhandled", e);
  return c.json({ error: "Server error" }, 500);
});

const body = async (c: any) => { try { return await c.req.json(); } catch { throw new GameError("Invalid JSON", 400); } };
const user = (c: any) => auth.currentUser(c.req.header("authorization"));
const str = (v: unknown, max = 200) => { if (typeof v !== "string" || v.length > max) throw new GameError("Invalid request", 422); return v; };

/** Fixed-window rate limit shared across isolates. */
async function limit(key: string, max: number, perSec = 60) {
  const [r] = await tx((t) => t`
    INSERT INTO rate_limits (key, window_start, hits) VALUES (${key}, NOW(), 1)
    ON CONFLICT (key) DO UPDATE SET
      hits = CASE WHEN rate_limits.window_start < NOW() - make_interval(secs => ${perSec}) THEN 1 ELSE rate_limits.hits + 1 END,
      window_start = CASE WHEN rate_limits.window_start < NOW() - make_interval(secs => ${perSec}) THEN NOW() ELSE rate_limits.window_start END
    RETURNING hits`);
  if (r.hits > max) throw new GameError("Too many requests, slow down", 429);
}
const ip = (c: any) => (c.req.header("x-forwarded-for") || "").split(",")[0].trim() || "?";

// ── public ───────────────────────────────────────────────────────────
app.get("/health", (c) => c.json({ ok: true }));
app.get("/api/health", (c) => c.json({ ok: true }));

app.get("/api/config", (c) => c.json({
  chain_id: config.CHAIN_ID, rewards_contract: config.REWARDS_CONTRACT_ADDRESS || null,
  withdrawals_enabled: claimsEnabled(), payments_enabled: pay.paymentsEnabled(),
  min_withdraw: config.MIN_WITHDRAW.toNumber(), max_withdraw_per_day: config.MAX_WITHDRAW_PER_DAY.toNumber(),
  coin_cap: num(eco.DAILY_COIN_CAP), shop: eco.SHOP_ITEMS, upgrades: eco.UPGRADE_COSTS, weapons: eco.WEAPON_COSTS,
  skins: eco.SKINS, star_products: pay.STAR_PRODUCTS,
  arena: Object.fromEntries(Object.entries(arena.GAMES).map(([g, v]) => [g, { tick_ms: v.tick_ms, max_ticks: v.max_ticks }])),
  daily_attempts: config.DAILY_ATTEMPTS,
}));
app.get("/api/stats", async (c) => c.json(await tx(eco.publicStats)));
app.get("/api/leaderboard", async (c) => c.json(await tx((t) => eco.leaderboard(t, c.req.query("by") === "level" ? "level" : "forge"))));
app.get("/api/game-leaderboard", async (c) => c.json(await tx((t) => eco.gameLeaderboard(t, c.req.query("game") || ""))));

// ── auth ─────────────────────────────────────────────────────────────
app.post("/api/auth/telegram", async (c) => {
  await limit(`auth:${ip(c)}`, 30);
  const b = await body(c);
  const tgUser = await auth.verifyTelegramInitData(str(b.init_data, 4096));
  const uid = String(tgUser.id);
  const state = await tx(async (t) => {
    await eco.ensureUser(t, uid, tgUser.username || tgUser.first_name); await eco.markActive(t, uid);
    await social.noteLogin(t, uid, ip(c), { source: b.attribution?.source || "telegram", campaign: b.attribution?.campaign });
    return eco.fullState(t, uid);
  });
  return c.json({ token: await auth.makeToken(uid, "telegram"), state });
});

app.get("/api/auth/nonce", async (c) => {
  await limit(`nonce:${ip(c)}`, 30);
  return c.json({ message: await auth.issueNonce(c.req.query("address") || "", ["link", "admin"].includes(c.req.query("purpose") || "") ? c.req.query("purpose")! : "login") });
});

app.post("/api/auth/wallet", async (c) => {
  await limit(`auth:${ip(c)}`, 30);
  const b = await body(c);
  const address = await auth.verifyWalletSignature(str(b.address, 64), str(b.signature, 200));
  const { uid, state } = await tx(async (t) => {
    const uid = await eco.userForWallet(t, address);
    await eco.markActive(t, uid);
    await social.noteLogin(t, uid, ip(c), b.attribution);
    return { uid, state: await eco.fullState(t, uid) };
  });
  return c.json({ token: await auth.makeToken(uid, "wallet"), state });
});

app.post("/api/wallet/link", async (c) => {
  const u = await user(c);
  const b = await body(c);
  const address = await auth.verifyWalletSignature(str(b.address, 64), str(b.signature, 200));
  return c.json(await tx(async (t) => { await eco.linkWallet(t, u.user_id, address); return eco.fullState(t, u.user_id); }));
});

// ── player ───────────────────────────────────────────────────────────
app.get("/api/me", async (c) => { const u = await user(c); return c.json(await tx((t) => eco.fullState(t, u.user_id))); });

app.post("/api/earn", async (c) => {
  const u = await user(c);
  await limit(`earn:${u.user_id}`, 40);
  const b = await body(c);
  const items = Array.isArray(b.items) ? b.items.slice(0, 50) : [];
  for (const i of items) if (!(Number(i?.amount) >= 0 && Number(i?.amount) <= 1000)) throw new GameError("Invalid amount", 422);
  const mult = Math.max(0, Math.min(500, Math.trunc(Number(b.mult_used) || 0)));
  return c.json(await tx(async (t) => {
    if (mult) await t`UPDATE user_shop SET multiplier_actions_left = GREATEST(multiplier_actions_left - ${mult}, 0) WHERE user_id = ${u.user_id}`;
    return eco.earnBatch(t, u.user_id, items);
  }));
});

app.post("/api/score", async (c) => {
  const u = await user(c);
  await limit(`score:${u.user_id}`, 30);
  const b = await body(c);
  return c.json(await tx((t) => eco.submitScore(t, u.user_id, String(b.game ?? ""), Number(b.score))));
});
app.get("/api/score", async (c) => { const u = await user(c); return c.json({ score: await tx((t) => eco.myGameScore(t, u.user_id, c.req.query("game") || "")) }); });

app.post("/api/shop/buy", async (c) => {
  const u = await user(c); const b = await body(c);
  return c.json(await tx(async (t) => { const r = await eco.buyItem(t, u.user_id, String(b.item ?? "")); r.state = await eco.fullState(t, u.user_id); return r; }));
});
app.post("/api/autominer/collect", async (c) => {
  const u = await user(c);
  await limit(`autominer:${u.user_id}`, 30);
  return c.json(await tx((t) => eco.collectAutominer(t, u.user_id)));
});
app.post("/api/shop/use", async (c) => { const u = await user(c); const b = await body(c); return c.json({ left: await tx((t) => eco.useItem(t, u.user_id, String(b.item ?? ""))) }); });
app.post("/api/upgrade", async (c) => { const u = await user(c); const b = await body(c); return c.json(await tx((t) => eco.buyUpgrade(t, u.user_id, String(b.kind ?? "")))); });
app.post("/api/weapon", async (c) => { const u = await user(c); const b = await body(c); return c.json(await tx((t) => eco.unlockWeapon(t, u.user_id, Math.trunc(Number(b.idx))))); });
app.post("/api/daily", async (c) => { const u = await user(c); return c.json(await tx((t) => eco.dailyBonus(t, u.user_id))); });
app.post("/api/airdrop", async (c) => {
  const u = await user(c); const b = await body(c);
  return c.json(await tx(async (t) => {
    const r: any = await eco.airdrop(t, u.user_id, String(b.type ?? ""));
    r.coins = num((await t`SELECT coins FROM users WHERE user_id = ${u.user_id}`)[0].coins);
    return r;
  }));
});
app.post("/api/referral", async (c) => {
  const u = await user(c); await limit(`refapply:${u.user_id}`, 10); const b = await body(c);
  return c.json(await tx((t) => eco.applyReferral(t, u.user_id, str(b.code, 40), b.source, b.campaign)));
});
app.get("/api/referrals", async (c) => { const u = await user(c); await limit(`refdash:${u.user_id}`, 30); return c.json(await tx((t) => social.referralDashboard(t, u.user_id))); });
app.post("/api/ref/click", async (c) => {
  await limit(`refclick:${ip(c)}`, 30);
  const b = await body(c);
  return c.json(await tx((t) => social.recordClick(t, str(b.code, 40), ip(c), (c.req.header("user-agent") || "").slice(0, 200), b.channel, b.campaign)));
});
app.post("/api/share", async (c) => {
  const u = await auth.optionalUser(c.req.header("authorization"));
  await limit(`share:${u?.user_id ?? ip(c)}`, 30);
  const b = await body(c);
  return c.json(await tx((t) => social.recordShare(t, u?.user_id ?? null, b.what, b.ref, b.channel)));
});

// ── withdrawals ──────────────────────────────────────────────────────
app.post("/api/withdraw", async (c) => {
  const u = await user(c);
  await limit(`withdraw:${u.user_id}`, 5);
  const b = await body(c);
  const amt = Number(b.amount);
  if (!(amt > 0 && amt <= 1_000_000)) throw new GameError("Invalid amount", 422);
  return c.json(await tx((t) => claims.createWithdrawal(t, u.user_id, String(b.amount))));
});
app.get("/api/withdraw", async (c) => {
  const u = await user(c);
  return c.json(await tx(async (t) => ({ open: await claims.openVoucher(t, u.user_id), history: await claims.history(t, u.user_id) })));
});
app.post("/api/withdraw/submitted", async (c) => {
  const u = await user(c); const b = await body(c);
  await tx((t) => claims.markSubmitted(t, u.user_id, Math.trunc(Number(b.claim_id)), str(b.tx_hash, 80)));
  return c.json({ ok: true });
});

// ── payments ─────────────────────────────────────────────────────────
app.post("/api/checkout", async (c) => {
  const u = await user(c);
  await limit(`checkout:${u.user_id}`, 10);
  const b = await body(c);
  return c.json(await pay.createCheckout(u.user_id, String(b.item_key ?? "")));
});
app.get("/api/membership", async (c) => { const u = await user(c); return c.json(await tx((t) => pay.membershipView(t, u.user_id))); });
app.get("/api/store", async (c) => c.json({ tiers: pay.TIERS, free: pay.FREE_PERKS, items: pay.PREMIUM_ITEMS, web_payments: pay.paymentsEnabled(), paystack: pay.paystackCatalog(),
  star_products: pay.STAR_PRODUCTS }));
app.post("/api/membership/checkout", async (c) => {
  const u = await user(c); await limit(`checkout:${u.user_id}`, 10); const b = await body(c);
  return c.json(await tx((t) => pay.createSubscriptionCheckout(t, u.user_id, String(b.tier ?? ""), String(b.interval ?? "month"), b.confirm_change === true)));
});
app.post("/api/membership/portal", async (c) => { const u = await user(c); await limit(`checkout:${u.user_id}`, 10); return c.json(await tx((t) => pay.billingPortal(t, u.user_id))); });
app.post("/api/membership/cancel", async (c) => { const u = await user(c); await limit(`checkout:${u.user_id}`, 10); return c.json(await tx((t) => pay.cancelSubscription(t, u.user_id))); });
app.get("/api/stats/me", async (c) => {
  const u = await user(c); await limit(`stats:${u.user_id}`, 30);
  return c.json(await tx((t) => camp.playerStats(t, u.user_id, Number(c.req.query("days") || 7))));
});
app.get("/api/campaigns", async (c) => {
  const u = await auth.optionalUser(c.req.header("authorization"));
  return c.json(await tx((t) => camp.activeCampaigns(t, u?.user_id ?? null, c.req.query("platform") === "telegram" ? "telegram" : "web")));
});
app.post("/api/campaigns/:id/event", async (c) => {
  await limit(`cevent:${ip(c)}`, 60);
  const u = await auth.optionalUser(c.req.header("authorization")); const b = await body(c);
  return c.json(await tx((t) => camp.campaignEvent(t, c.req.param("id").slice(0, 40), String(b.kind || ""), u?.user_id ?? null, ip(c), (c.req.header("user-agent") || "").slice(0, 200))));
});
app.post("/api/paystack/checkout", async (c) => {
  const u = await user(c); await limit(`checkout:${u.user_id}`, 10); const b = await body(c);
  return c.json(await tx((t) => pay.paystackCheckout(t, u.user_id, String(b.sku ?? ""), String(b.email ?? "").trim())));
});
app.post("/api/paystack/verify", async (c) => {
  const u = await user(c); await limit(`checkout:${u.user_id}`, 20); const b = await body(c);
  return c.json(await tx((t) => pay.paystackVerify(t, u.user_id, String(b.reference ?? ""))));
});
app.post("/api/paystack-webhook", async (c) => {
  await pay.handlePaystackWebhook(await c.req.text(), c.req.header("paystack-signature") || "", c.req.header("x-paystack-signature") || "");
  return c.json({ received: true });
});
app.post("/api/stripe-webhook", async (c) => {
  await pay.handleStripeWebhook(await c.req.text(), c.req.header("stripe-signature") || "");
  return c.json({ received: true });
});

// ── Arena ────────────────────────────────────────────────────────────
app.post("/api/run/start", async (c) => {
  const u = await user(c);
  await limit(`run:${u.user_id}`, 30);
  const b = await body(c);
  return c.json(await tx((t) => arena.startRun(t, u.user_id, String(b.game ?? ""), String(b.mode ?? ""), b.duel_id ? str(b.duel_id, 20) : null, b.accept_stake === true)));
});
app.post("/api/run/finish", async (c) => {
  const u = await user(c);
  await limit(`finish:${u.user_id}`, 30);
  const b = await body(c);
  if (!Array.isArray(b.inputs) || b.inputs.length > 40000) throw new GameError("Invalid inputs", 422);
  return c.json(await arena.finishRun(tx, u.user_id, str(b.run_id, 40), b.inputs, Math.trunc(Number(b.score))));
});
app.get("/api/daily-challenge", async (c) => {
  const u = await auth.optionalUser(c.req.header("authorization"));
  return c.json(await tx((t) => arena.dailyView(t, u?.user_id ?? null)));
});
app.get("/api/league/top", async (c) => c.json(await tx(arena.leagueTop)));
app.get("/api/league", async (c) => { const u = await user(c); return c.json(await tx((t) => arena.leagueView(t, u.user_id))); });
app.post("/api/duel", async (c) => {
  const u = await user(c);
  await limit(`duel:${u.user_id}`, 10);
  const b = await body(c);
  return c.json(await tx((t) => arena.createDuel(t, u.user_id, String(b.game ?? ""), typeof b.message === "string" ? b.message.slice(0, 200) : null, b.stake ?? 0)));
});
app.post("/api/quickmatch", async (c) => {
  const u = await user(c);
  await limit(`quickmatch:${u.user_id}`, 20);
  const b = await body(c);
  return c.json(await tx((t) => arena.quickMatch(t, u.user_id, String(b.game ?? ""), b.stake ?? 0)));
});
app.get("/api/duels", async (c) => { const u = await user(c); return c.json(await tx((t) => arena.myDuels(t, u.user_id))); });
app.get("/api/duel/:id", async (c) => {
  const u = await auth.optionalUser(c.req.header("authorization"));
  const id = c.req.param("id").slice(0, 20);
  return c.json(await tx(async (t) => {
    const v = await arena.duelView(t, id, u?.user_id ?? null);
    if (v.you !== "creator") await social.recordDuelView(t, id, u?.user_id ?? null, ip(c), (c.req.header("user-agent") || "").slice(0, 200));
    return v;
  }));
});
app.get("/api/replay/:id", async (c) => c.json(await tx((t) => arena.getReplay(t, c.req.param("id").slice(0, 40)))));

// ── cosmetics & Stars ────────────────────────────────────────────────
app.post("/api/cosmetics/buy", async (c) => {
  const u = await user(c); const b = await body(c);
  return c.json(await tx(async (t) => { await eco.buySkin(t, u.user_id, str(b.sku, 40)); return eco.fullState(t, u.user_id); }));
});
app.post("/api/cosmetics/equip", async (c) => { const u = await user(c); const b = await body(c); return c.json(await tx((t) => eco.equipSkin(t, u.user_id, str(b.sku, 40)))); });
app.post("/api/stars/invoice", async (c) => {
  const u = await user(c);
  if (u.kind !== "telegram" || u.user_id.startsWith("-")) throw new GameError("Stars purchases are available inside Telegram", 400);
  if (!config.BOT_TOKEN) throw new GameError("Telegram bot not configured", 503);
  await limit(`stars:${u.user_id}`, 20);
  const b = await body(c);
  return c.json({ link: await pay.createStarInvoice(u.user_id, str(b.sku, 40)) });
});

// ── progression: missions, achievements, streaks, profile ───────────────
app.get("/api/progress", async (c) => { const u = await user(c); await limit(`prog:${u.user_id}`, 60); return c.json(await tx((t) => prog.progress(t, u.user_id))); });
app.post("/api/missions/claim", async (c) => {
  const u = await user(c); await limit(`claim:${u.user_id}`, 20);
  const b = await body(c);
  return c.json(await tx((t) => prog.claimMission(t, u.user_id, str(b.id, 40))));
});
app.post("/api/profile", async (c) => {
  const u = await user(c); await limit(`profile:${u.user_id}`, 20);
  const b = await body(c);
  return c.json(await tx((t) => prog.updateProfile(t, u.user_id, b.avatar, b.title, b.theme)));
});

// ── Daily Arcade: trivia, quests, personal goals, community goals ─────────
app.post("/api/match", async (c) => {
  const u = await user(c); await limit(`match:${u.user_id}`, 20);
  const b = await body(c);
  return c.json(await tx((t) => matches.createMatch(t, u.user_id, b)));
});
app.get("/api/matches", async (c) => { const u = await user(c); return c.json(await tx((t) => matches.myMatches(t, u.user_id))); });
app.get("/api/match/:id", async (c) => {
  const u = await auth.optionalUser(c.req.header("authorization"));
  return c.json(await tx((t) => matches.matchView(t, c.req.param("id").slice(0, 20), u?.user_id ?? null)));
});
app.post("/api/match/:id/join", async (c) => {
  const u = await user(c); await limit(`match:${u.user_id}`, 20); const b = await body(c);
  return c.json(await tx((t) => matches.joinMatch(t, u.user_id, c.req.param("id").slice(0, 20), b.accept_stake === true)));
});
app.post("/api/match/:id/move", async (c) => {
  const u = await user(c); await limit(`move:${u.user_id}`, 120); const b = await body(c);
  return c.json(await tx((t) => matches.moveMatch(t, u.user_id, c.req.param("id").slice(0, 20), b.move, b.ply)));
});
app.post("/api/match/:id/:action{resign|draw|decline|cancel}", async (c) => {
  const u = await user(c); await limit(`match:${u.user_id}`, 20);
  return c.json(await tx((t) => matches.actMatch(t, u.user_id, c.req.param("id").slice(0, 20), c.req.param("action"))));
});
app.get("/api/puzzles", async (c) => {
  const u = await auth.optionalUser(c.req.header("authorization"));
  return c.json(await tx((t) => puzzles.puzzlesView(t, u?.user_id ?? null)));
});
app.post("/api/puzzles/solve", async (c) => {
  const u = await user(c);
  await limit(`puzzle:${u.user_id}`, 20);
  const b = await body(c);
  return c.json(await tx((t) => puzzles.solvePuzzle(t, u.user_id, String(b.game ?? ""), b.moves)));
});
app.get("/api/daily-arcade", async (c) => {
  const u = await auth.optionalUser(c.req.header("authorization"));
  if (u) await limit(`arcade:${u.user_id}`, 60);
  return c.json(await tx((t) => eng.dailyArcade(t, u?.user_id ?? null)));
});
app.get("/api/trivia", async (c) => {
  const u = await auth.optionalUser(c.req.header("authorization"));
  return c.json(await tx((t) => eng.triviaState(t, u?.user_id ?? null)));
});
app.post("/api/trivia/next", async (c) => { const u = await user(c); await limit(`trivia:${u.user_id}`, 40); return c.json(await tx((t) => eng.triviaNext(t, u.user_id))); });
app.post("/api/trivia/answer", async (c) => {
  const u = await user(c); await limit(`trivia:${u.user_id}`, 40);
  const b = await body(c);
  return c.json(await tx((t) => eng.triviaAnswer(t, u.user_id, Math.trunc(Number(b.idx)), Math.trunc(Number(b.choice)))));
});
app.post("/api/quests/claim", async (c) => {
  const u = await user(c); await limit(`claim:${u.user_id}`, 20);
  const b = await body(c);
  return c.json(await tx((t) => prog.claimMission(t, u.user_id, str(b.id, 40))));
});
app.post("/api/goals", async (c) => {
  const u = await user(c); await limit(`goals:${u.user_id}`, 20);
  const b = await body(c);
  return c.json(await tx((t) => eng.setGoal(t, u.user_id, str(b.template, 40), Number(b.target))));
});
app.post("/api/goals/remove", async (c) => {
  const u = await user(c); await limit(`goals:${u.user_id}`, 20);
  const b = await body(c);
  return c.json(await tx((t) => eng.removeGoal(t, u.user_id, Math.trunc(Number(b.id)))));
});
app.get("/api/community", async (c) => {
  const u = await auth.optionalUser(c.req.header("authorization"));
  return c.json(await tx((t) => eng.communityView(t, u?.user_id ?? null)));
});

// ── Telegram webhook ─────────────────────────────────────────────────
app.post("/api/telegram/webhook", async (c) => {
  const secret = c.req.header("x-telegram-bot-api-secret-token") || "";
  if (!config.TELEGRAM_WEBHOOK_SECRET || !auth.safeEqual(secret, config.TELEGRAM_WEBHOOK_SECRET)) return c.json({ error: "forbidden" }, 403);
  try { await handleUpdate(await c.req.json()); } catch (e) { console.error("telegram update failed", e); }
  return c.json({ ok: true });   // always 200 so Telegram doesn't retry forever
});

// ── scheduled jobs (pg_cron → pg_net every 2 minutes) ───────────────
app.post("/api/jobs/run", async (c) => {
  const tok = c.req.header("x-jobs-token") || "";
  if (!config.JOBS_TOKEN || !auth.safeEqual(tok, config.JOBS_TOKEN)) return c.json({ error: "forbidden" }, 403);
  const b = await c.req.json().catch(() => ({}));
  const only: string[] | null = Array.isArray(b.only) ? b.only : null;
  const want = (k: string) => !only || only.includes(k);
  const out: Record<string, unknown> = {};
  if (want("reconcile")) out.reconcile = await claims.reconcile(tx);
  if (want("daily")) out.daily = await tx(arena.payDailyPrizes);
  if (want("league")) out.league = await tx(arena.closeLeagueWeeks);
  if (want("trivia")) out.trivia = await tx(eng.closeTriviaWeeks);
  if (want("community")) out.community = await tx(eng.closeCommunityGoals);
  if (want("referrals")) out.referrals = await tx(social.qualifyReferrals);
  if (want("housekeeping")) out.housekeeping = await tx(async (t) => {
    await arena.settleExpiredDuels(t);   // also returns or pays out wagers
    await matches.settleTimeouts(t);     // board matches: out of time loses, untaken challenges refund
    await t`DELETE FROM rate_limits WHERE window_start < NOW() - INTERVAL '1 hour'`;
    await t`DELETE FROM auth_nonces WHERE expires_at < NOW()`;
    return "ok";
  });
  return c.json(out);
});

// ── admin (role-based; every write is audited) ───────────────────────
async function requireAdmin(c: any, perm: string) {
  const tok = c.req.header("x-admin-token");
  let actor: string, role: string | null;
  if (tok) {
    if (!admin.isAdmin(tok)) throw new GameError("forbidden", 403);
    actor = "admin-token"; role = "owner";                       // break-glass credential
  } else {
    actor = await auth.adminWallet(c.req.header("authorization"));
    role = await tx((t) => admin.roleOf(t, actor));
    if (!role) throw new GameError("This wallet has no admin role", 403);
  }
  if (!admin.can(role, perm)) throw new GameError(`Your role (${role}) can't do that`, 403);
  c.set("actor", actor); c.set("role", role);
  if (c.req.method !== "GET") c.set("auditMe", true);
}
app.use("/api/admin/*", async (c, next) => {
  await next();
  if (c.get("auditMe") && c.res.status < 400) {
    let details: unknown = null;
    try { details = await c.req.json(); } catch { /* no body */ }
    await tx(async (t) => t`INSERT INTO admin_audit (actor, action, target, details, ip_hash) VALUES (${c.get("actor") || "admin-token"}, ${c.req.method + " " + c.req.path},
                                    ${c.req.param("id") || null}, ${details === null ? null : t.json(details as any)}, ${await social.ipHash(ip(c))})`).catch((e) => console.error("audit", e));
  }
});
const adminRoute = (method: "get" | "post", path: string, perm: string, fn: (c: any, b: any) => Promise<unknown>) =>
  app[method](path, async (c: any) => { await requireAdmin(c, perm); const b = method === "post" ? await body(c).catch(() => ({})) : {}; return c.json(await fn(c, b)); });
const uidParam = (c: any) => { const id = c.req.param("id"); if (!/^-?\d{1,20}$/.test(id)) throw new GameError("Invalid user", 422); return id; };
const plain = (fn: () => Promise<any>) => fn().catch((e: any) => { throw e instanceof GameError ? e : new GameError(e?.message || "Invalid request", 422); });

app.post("/api/admin/login", async (c) => {
  await limit(`adminlogin:${ip(c)}`, 10);
  const b = await body(c);
  const wallet = await auth.verifyWalletSignature(str(b.address, 64), str(b.signature, 200));
  const role = await tx((t) => admin.roleOf(t, wallet));
  if (!role) throw new GameError("This wallet has no admin role", 403);
  await tx((t) => t`INSERT INTO admin_audit (actor, action, ip_hash) VALUES (${wallet}, 'login', ${null})`);
  return c.json({ token: await auth.makeToken(wallet, "admin", 8 * 3600), wallet, role, perms: admin.permsOf(role) });
});
app.get("/api/admin/me", async (c) => { await requireAdmin(c, "view"); return c.json({ wallet: c.get("actor"), role: c.get("role"), perms: admin.permsOf(c.get("role")) }); });

adminRoute("get", "/api/admin/metrics", "view", () => tx(admin.metrics));
adminRoute("get", "/api/admin/growth", "view", () => tx(admin.growth));
adminRoute("get", "/api/admin/top-runs", "runs", () => tx(admin.topRuns));
adminRoute("get", "/api/admin/reviews", "runs", () => tx(arena.reviewQueue));
adminRoute("post", "/api/admin/runs/:id/clear", "runs", (c) => tx((t) => arena.clearRun(t, c.req.param("id"))));
adminRoute("post", "/api/admin/holds/:id/decide", "runs", (c, b) => tx((t) => arena.decideHold(t, Math.trunc(Number(c.req.param("id"))), str(b.action, 10), String(c.get("actor")))));
adminRoute("post", "/api/admin/runs/:id/reject", "runs", (c, b) => tx((t) => arena.rejectRun(t, c.req.param("id"), str(b.reason, 200))));
adminRoute("get", "/api/admin/quests", "view", () => tx(adm.listQuests));
adminRoute("post", "/api/admin/quests", "content", (_c, b) => tx((t) => adm.upsertQuest(t, b)));
adminRoute("get", "/api/admin/trivia", "view", (c) => tx((t) => adm.listTrivia(t, c.req.query("category") || undefined, Math.max(0, Math.trunc(Number(c.req.query("offset")) || 0)))));
adminRoute("post", "/api/admin/trivia", "content", (_c, b) => tx((t) => adm.upsertTrivia(t, b)));
adminRoute("post", "/api/admin/trivia/schedule", "content", (_c, b) => tx((t) => adm.scheduleTrivia(t, b)));
adminRoute("get", "/api/admin/goals", "view", () => tx(adm.listGoals));
adminRoute("post", "/api/admin/goals", "content", (_c, b) => tx((t) => adm.upsertGoal(t, b)));
adminRoute("get", "/api/admin/pools", "view", () => tx(adm.pools));
adminRoute("post", "/api/admin/pools", "content", (_c, b) => tx((t) => adm.upsertPool(t, b)));
adminRoute("get", "/api/admin/users", "users", (c) => tx((t) => adm.searchUsers(t, String(c.req.query("q") || ""))));
adminRoute("post", "/api/admin/users/:id/flag", "users", (c, b) => tx((t) => adm.flagUser(t, uidParam(c), b.flag ? str(b.flag, 120) : null)));
adminRoute("get", "/api/admin/referrals", "view", () => tx(social.referralCampaignStats));
adminRoute("post", "/api/admin/referrals/:id/review", "referrals", (c, b) => tx((t) => social.reviewReferral(t, uidParam(c), String(b.decision || ""), c.get("actor"))));
adminRoute("get", "/api/admin/campaigns", "view", () => tx(camp.listCampaigns));
adminRoute("post", "/api/admin/campaigns", "campaigns", (_c, b) => tx((t) => camp.upsertCampaign(t, b)));
adminRoute("get", "/api/admin/campaigns/:id/report", "reports", (c) => tx((t) => camp.campaignReport(t, c.req.param("id").slice(0, 40))));
adminRoute("get", "/api/admin/purchases", "purchases", () => tx((t) => pay.listPurchases(t)));
adminRoute("post", "/api/admin/purchases/:id/refund", "purchases", (c) => {
  const id = Math.trunc(Number(c.req.param("id"))); if (!(id > 0)) throw new GameError("Invalid purchase", 422);
  return tx((t) => pay.refundPurchase(t, id));
});
adminRoute("post", "/api/admin/memberships", "memberships", (_c, b) => {
  if (!/^-?\d{1,20}$/.test(String(b.user_id ?? ""))) throw new GameError("Invalid user", 422);
  return tx((t) => pay.grantMembership(t, String(b.user_id), String(b.tier ?? ""), Math.trunc(Number(b.days))));
});
adminRoute("get", "/api/admin/treasury", "treasury", (c) => tx((t) => treas.summary(t, Math.min(36, Math.max(1, Math.trunc(Number(c.req.query("months")) || 12))))));
adminRoute("post", "/api/admin/treasury/entries", "treasury", (c, b) => tx((t) => treas.createEntry(t, b, c.get("actor"))));
adminRoute("post", "/api/admin/treasury/entries/:id/decide", "treasury", (c, b) => tx((t) => treas.decide(t, Math.trunc(Number(c.req.param("id"))), String(b.decision || ""), c.get("actor"))));
adminRoute("post", "/api/admin/treasury/targets", "treasury", (_c, b) => tx((t) => treas.setTargets(t, b)));
adminRoute("get", "/api/admin/treasury/report", "treasury", (c) => tx((t) => treas.monthlyReport(t, c.req.query("month"))));
adminRoute("get", "/api/admin/migration", "migration.view", () => tx(mig.overview));
adminRoute("post", "/api/admin/migration/config", "migration", (c, b) => tx((t) => mig.updateConfig(t, b, c.get("actor"))));
adminRoute("post", "/api/admin/migration/snapshot", "migration", (c, b) => tx((t) => mig.createSnapshot(t, c.get("actor"), b.final === true)));
adminRoute("get", "/api/admin/migration/snapshots/:sid", "migration.view", (c) => tx((t) => mig.allocations(t, Math.trunc(Number(c.req.param("sid"))), c.req.query("status") || undefined)));
adminRoute("post", "/api/admin/migration/snapshots/:sid/review/:id", "migration", (c, b) =>
  tx((t) => mig.review(t, Math.trunc(Number(c.req.param("sid"))), uidParam(c), String(b.decision || ""), b.note, c.get("actor"))));
adminRoute("post", "/api/admin/migration/appeals/:id", "migration", (c, b) =>
  tx((t) => mig.resolveAppeal(t, Math.trunc(Number(c.req.param("id"))), String(b.decision || ""), b.response, c.get("actor"))));
adminRoute("get", "/api/admin/roles", "roles", () => tx(admin.listRoles));
adminRoute("post", "/api/admin/roles", "roles", (c, b) => plain(() => tx((t) => admin.setRole(t, b.wallet, b.role, b.note, c.get("actor")))));
adminRoute("get", "/api/admin/audit", "audit", () => tx((t) => t`SELECT id, actor, action, target, details, created_at FROM admin_audit ORDER BY id DESC LIMIT 200`));
adminRoute("post", "/api/admin/telegram/setup", "telegram", () => setupWebhook());
adminRoute("post", "/api/admin/telegram/channel/check", "telegram", (_c, b) => checkChannel(b));
adminRoute("post", "/api/admin/telegram/channel/post", "telegram", (_c, b) => postToChannel(b));

// ── migration programme (public + player) ────────────────────────────
app.get("/api/migration/status", async (c) => c.json(await tx(mig.publicStatus)));
app.get("/api/migration/me", async (c) => { const u = await user(c); await limit(`mig:${u.user_id}`, 30); return c.json(await tx((t) => mig.myEligibility(t, u.user_id))); });
app.post("/api/migration/appeal", async (c) => { const u = await user(c); await limit(`migap:${u.user_id}`, 5); const b = await body(c); return c.json(await tx((t) => mig.appeal(t, u.user_id, b.message))); });
app.get("/api/migration/proof", async (c) => { const u = await user(c); return c.json(await tx((t) => mig.proof(t, u.user_id))); });

// Supabase serves the function at /functions/v1/api/*; the request path inside starts with /api.
const port = Deno.env.get("PORT");
if (port) Deno.serve({ port: Number(port), hostname: "127.0.0.1" }, app.fetch);   // local runs / tests
else Deno.serve(app.fetch);                                                       // Supabase

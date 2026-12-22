// Premium memberships, Coin/cosmetic packs (Stripe on the web, Telegram Stars inside Telegram) and purchase records.
// Rules: no purchase grants $FORGE; nothing bought affects ranked Arena play; entitlements come only from
// signed Stripe webhooks, Telegram's successful_payment, or an audited admin action — never from a redirect.
import Stripe from "npm:stripe@17";
import { config } from "./config.ts";
import { D, GameError, num, tx, type Tx } from "./db.ts";
import { creditCoins, grantItem } from "./economy.ts";

// ── catalogue ─────────────────────────────────────────────────────────
export const TIERS: Record<string, { name: string; rank: number; usd: { month: number; year: number }; stars_30d: number; perks: string[] }> = {
  plus: { name: "Arcade Plus", rank: 1, usd: { month: 499, year: 4999 }, stars_30d: 250,
          perks: ["Arcade Plus skin collection (3 skins)", "90 days of personal stats", "3 extra avatars", "5 weekly goal slots instead of 3", "Plus badge on your profile"] },
  vip: { name: "VIP", rank: 2, usd: { month: 999, year: 9999 }, stars_30d: 500,
         perks: ["Everything in Arcade Plus", "VIP skin collection (3 more skins)", "VIP avatars and a gold profile frame", "Synthwave Sunset theme",
                 "All-time stats history", "VIP badge on leaderboards"] },
};
export const FREE_PERKS = ["All 14 games and the Arena", "Daily trivia, quests and goals", "Achievements and basic profile", "7 days of personal stats"];

export const PREMIUM_ITEMS: Record<string, { name: string; price_cents: number; coins?: number; skins?: string[]; description: string }> = {
  coins_10k: { name: "10,000 Coins", price_cents: 199, coins: 10000, description: "Coins for upgrades, power-ups and skins. Coins can't be withdrawn." },
  coins_35k: { name: "35,000 Coins", price_cents: 499, coins: 35000, description: "Best value Coin pack. Coins can't be withdrawn." },
  coins_100k: { name: "100,000 Coins", price_cents: 1199, coins: 100000, description: "Big Coin pack. Coins can't be withdrawn." },
  retro_collection: { name: "Retro Skin Collection", price_cents: 399, skins: ["snake_neon", "ship_crimson", "tetris_pastel"], description: "Neon Viper, Crimson Hawk and Pastel skins." },
};
// Checkout sessions opened before Season 2+ may still complete. They deliver Coins, never $FORGE.
const LEGACY_ITEMS: Record<string, number> = { starter: 10000, mega_miner: 40000, whale: 100000, topup_20: 4000, vip: 200000, airdrop_boost: 10000 };

export const STAR_PRODUCTS: Record<string, any> = {
  coins_5k: { title: "5,000 Coins", description: "Coins for the Forge Shop", stars: 50, coins: 5000 },
  coins_30k: { title: "30,000 Coins", description: "Best value Coin pack", stars: 250, coins: 30000 },
  forge_pass: { title: "Forge Pass · 30 days", description: "+25% Coins, 3 exclusive skins, pass badge", stars: 300, pass_days: 30 },
  plus_30: { title: "Arcade Plus · 30 days", description: "Plus skins, 90-day stats, extra avatars and goal slots", stars: TIERS.plus.stars_30d, tier: "plus", days: 30 },
  vip_30: { title: "VIP · 30 days", description: "Everything in Plus, VIP skins, gold frame, theme, all-time stats", stars: TIERS.vip.stars_30d, tier: "vip", days: 30 },
  "skin:snake_gold": { title: "Golden Python skin", description: "Snake cosmetic", stars: 50, skin: "snake_gold" },
  "skin:ship_stealth": { title: "Stealth Wing skin", description: "Shooter cosmetic", stars: 50, skin: "ship_stealth" },
  "skin:tetris_retro": { title: "Handheld Green skin", description: "Tetris cosmetic", stars: 50, skin: "tetris_retro" },
};
const STAR_USD_CENTS = 1.3;   // Telegram's developer payout rate, used to estimate Stars revenue in USD

export const paymentsEnabled = () => !!config.STRIPE_SECRET_KEY;
const stripe = () => {
  if (config.STRIPE_API_BASE && config.ENV === "development") {
    const u = new URL(config.STRIPE_API_BASE);
    return new Stripe(config.STRIPE_SECRET_KEY, { host: u.hostname, port: Number(u.port), protocol: u.protocol.replace(":", "") as "http" | "https", maxNetworkRetries: 0 });
  }
  return new Stripe(config.STRIPE_SECRET_KEY);
};

// ── entitlements ──────────────────────────────────────────────────────
export async function activeTier(t: Tx, uid: string): Promise<{ tier: string | null; until: string | null }> {
  const rows = await t`SELECT tier, MAX(period_end) AS until FROM memberships WHERE user_id = ${uid} AND status IN ('active', 'past_due', 'canceled')
                       AND period_end > NOW() GROUP BY tier`;
  let best: any = null;
  for (const r of rows) if (!best || TIERS[r.tier].rank > TIERS[best.tier].rank) best = r;
  return best ? { tier: best.tier, until: new Date(best.until).toISOString() } : { tier: null, until: null };
}
export const tierRank = (tier: string | null) => (tier ? TIERS[tier]?.rank || 0 : 0);

async function extendMembership(t: Tx, uid: string, tier: string, source: string, days: number, interval: string) {
  await t`INSERT INTO memberships (user_id, tier, source, status, period_end, billing_interval)
          VALUES (${uid}, ${tier}, ${source}, 'active', NOW() + make_interval(days => ${days}), ${interval})
          ON CONFLICT (user_id, tier, source) DO UPDATE SET status = 'active', billing_interval = EXCLUDED.billing_interval, updated_at = NOW(),
            period_end = GREATEST(memberships.period_end, NOW()) + make_interval(days => ${days})`;
}

export async function membershipView(t: Tx, uid: string) {
  const { tier, until } = await activeTier(t, uid);
  const subs = await t`SELECT tier, source, status, period_end, cancel_at_period_end, billing_interval FROM memberships WHERE user_id = ${uid} ORDER BY period_end DESC`;
  const purchases = await t`SELECT sku, kind, currency, amount_minor, status, created_at FROM purchases WHERE user_id = ${uid} ORDER BY created_at DESC LIMIT 20`;
  return { tier, until, tier_name: tier ? TIERS[tier].name : "Free", memberships: subs, purchases,
           catalog: { tiers: TIERS, free: FREE_PERKS, items: PREMIUM_ITEMS }, web_payments: paymentsEnabled() };
}

// ── Stripe checkout ───────────────────────────────────────────────────
export async function createCheckout(uid: string, itemKey: string) {
  if (!paymentsEnabled()) throw new GameError("Web payments aren't switched on yet", 503);
  const item = PREMIUM_ITEMS[itemKey];
  if (!item) throw new GameError("Unknown item");
  const s = await stripe().checkout.sessions.create({
    mode: "payment",
    line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: item.price_cents, product_data: { name: item.name, description: item.description } } }],
    success_url: `${config.WEBAPP_URL}/?purchase=success&item=${itemKey}`, cancel_url: `${config.WEBAPP_URL}/?purchase=cancelled`,
    client_reference_id: uid, metadata: { user_id: uid, item_key: itemKey },
  });
  return { checkout_url: s.url, session_id: s.id };
}

const liveKey = () => /^(sk|rk)_live_/.test(config.STRIPE_SECRET_KEY || "");

/** One Stripe product per tier (needed to change a subscription's price in place). Created once, then reused. */
async function tierProduct(t: Tx, tier: string): Promise<string> {
  const key = `${tier}:${liveKey() ? "live" : "test"}`;
  const [row] = await t`SELECT product_id FROM stripe_products WHERE key = ${key}`;
  if (row) return row.product_id;
  const prod = await stripe().products.create({ name: `Zyforix ${TIERS[tier].name}`, metadata: { zyforix_tier: tier } });
  await t`INSERT INTO stripe_products (key, product_id) VALUES (${key}, ${prod.id}) ON CONFLICT (key) DO NOTHING`;
  const [again] = await t`SELECT product_id FROM stripe_products WHERE key = ${key}`;
  return again.product_id;
}

/** The player's current card subscription, if any (one per player: plan changes update it in place). */
async function activeStripeSub(t: Tx, uid: string) {
  const [m] = await t`SELECT tier, billing_interval, stripe_subscription FROM memberships
                      WHERE user_id = ${uid} AND source = 'stripe' AND stripe_subscription IS NOT NULL
                        AND status IN ('active', 'past_due') AND period_end > NOW() AND cancel_at_period_end = FALSE
                      ORDER BY updated_at DESC LIMIT 1`;
  return m || null;
}

/** Switch an existing subscription to another tier or interval. Stripe charges or credits the difference now. */
async function changePlan(t: Tx, uid: string, cur: any, tier: string, interval: string) {
  const T = TIERS[tier];
  const sub: any = await stripe().subscriptions.retrieve(cur.stripe_subscription);
  const item = sub.items?.data?.[0];
  if (!item) throw new GameError("Couldn't read your subscription; use Manage billing", 409);
  const product = await tierProduct(t, tier);
  const meta = { user_id: uid, tier, interval };
  const upd: any = await stripe().subscriptions.update(cur.stripe_subscription, {
    items: [{ id: item.id, price_data: { currency: "usd", product, unit_amount: T.usd[interval as "month" | "year"], recurring: { interval: interval as "month" | "year" } } }],
    proration_behavior: "always_invoice", cancel_at_period_end: false, metadata: meta,
  });
  await moveSubscription(t, uid, cur.stripe_subscription, tier, interval, periodEnd(upd), upd.customer);
  return { changed: true, tier, interval };
}

/** One subscription id belongs to one membership row: when the tier changes, the old row ends and the new one takes it. */
async function moveSubscription(t: Tx, uid: string, subId: string, tier: string, interval: string, end: Date | null, customer: string | null) {
  await t`UPDATE memberships SET status = 'canceled', period_end = LEAST(period_end, NOW()), stripe_subscription = NULL, updated_at = NOW()
          WHERE stripe_subscription = ${subId} AND tier <> ${tier}`;
  await t`INSERT INTO memberships (user_id, tier, source, status, period_end, billing_interval, stripe_customer, stripe_subscription)
          VALUES (${uid}, ${tier}, 'stripe', 'active', ${end ?? new Date(Date.now() + 32 * 86400e3)}, ${interval}, ${customer}, ${subId})
          ON CONFLICT (user_id, tier, source) DO UPDATE SET status = 'active', period_end = EXCLUDED.period_end, billing_interval = EXCLUDED.billing_interval,
            stripe_subscription = EXCLUDED.stripe_subscription, stripe_customer = COALESCE(EXCLUDED.stripe_customer, memberships.stripe_customer),
            cancel_at_period_end = FALSE, updated_at = NOW()`;
}

export async function createSubscriptionCheckout(t: Tx, uid: string, tier: string, interval: string, confirmChange = false) {
  if (!paymentsEnabled()) throw new GameError("Web payments aren't switched on yet", 503);
  const T = TIERS[tier];
  if (!T || !["month", "year"].includes(interval)) throw new GameError("Unknown plan");
  // Already subscribed by card: never open a second subscription. Same plan -> nothing to do; other plan -> change it.
  const cur = await activeStripeSub(t, uid);
  if (cur) {
    if (cur.tier === tier && (cur.billing_interval || "month") === interval) throw new GameError(`You already have ${T.name} (${interval === "year" ? "yearly" : "monthly"})`, 409);
    if (!confirmChange) return { change_required: { from: { tier: cur.tier, name: TIERS[cur.tier]?.name, interval: cur.billing_interval || "month" }, to: { tier, name: T.name, interval } } };
    return changePlan(t, uid, cur, tier, interval);
  }
  const [cust] = await t`SELECT stripe_customer FROM memberships WHERE user_id = ${uid} AND stripe_customer IS NOT NULL LIMIT 1`;
  const meta = { user_id: uid, tier, interval };
  const s = await stripe().checkout.sessions.create({
    mode: "subscription",
    line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: T.usd[interval as "month" | "year"], recurring: { interval: interval as "month" | "year" },
                                              product_data: { name: `Zyforix ${T.name} (${interval === "year" ? "yearly" : "monthly"})` } } }],
    ...(cust ? { customer: cust.stripe_customer } : {}),
    subscription_data: { metadata: meta }, metadata: meta, client_reference_id: uid,
    success_url: `${config.WEBAPP_URL}/?purchase=success&plan=${tier}`, cancel_url: `${config.WEBAPP_URL}/?purchase=cancelled`,
  });
  return { checkout_url: s.url, session_id: s.id };
}

export async function billingPortal(t: Tx, uid: string) {
  if (!paymentsEnabled()) throw new GameError("Web payments aren't switched on yet", 503);
  const [m] = await t`SELECT stripe_customer FROM memberships WHERE user_id = ${uid} AND stripe_customer IS NOT NULL ORDER BY updated_at DESC LIMIT 1`;
  if (!m) throw new GameError("No card subscription on this account", 404);
  const p = await stripe().billingPortal.sessions.create({ customer: m.stripe_customer, return_url: `${config.WEBAPP_URL}/?tab=premium` });
  return { url: p.url };
}

export async function cancelSubscription(t: Tx, uid: string) {
  const [m] = await t`SELECT stripe_subscription FROM memberships WHERE user_id = ${uid} AND source = 'stripe' AND status = 'active' AND period_end > NOW()
                      ORDER BY period_end DESC LIMIT 1`;
  if (!m) throw new GameError("No active card subscription", 404);
  if (paymentsEnabled()) await stripe().subscriptions.update(m.stripe_subscription, { cancel_at_period_end: true });
  await t`UPDATE memberships SET cancel_at_period_end = TRUE, updated_at = NOW() WHERE stripe_subscription = ${m.stripe_subscription}`;
  return membershipView(t, uid);
}

// ── Stripe webhooks (signed, idempotent per event id) ─────────────────
async function feeFor(paymentIntent: string | null): Promise<[number, boolean] | null> {
  if (!paymentIntent || !paymentsEnabled()) return null;
  try {
    const pi: any = await stripe().paymentIntents.retrieve(paymentIntent, { expand: ["latest_charge.balance_transaction"] });
    const bt = pi?.latest_charge?.balance_transaction;
    return bt && typeof bt.fee === "number" ? [bt.fee, false] : null;
  } catch { return null; }
}
const estFee = (cents: number) => Math.round(cents * 0.029) + 30;

let _eventLive: boolean | null = null;   // livemode of the Stripe event being handled
async function recordPurchase(t: Tx, p: { provider: string; ref: string; uid: string | null; sku: string; kind: string; currency: string; amount: number;
                                          usd: number; pi?: string | null }) {
  const fee = p.provider === "stripe" ? (await feeFor(p.pi || null)) : null;
  // Test-mode card payments are recorded but never count as revenue.
  const test = p.provider === "stripe" && _eventLive === false;
  const ins = await t`INSERT INTO purchases (provider, provider_ref, user_id, sku, kind, currency, amount_minor, usd_cents, fee_cents, fee_estimated, payment_intent, test_mode)
                      VALUES (${p.provider}, ${p.ref}, ${p.uid}, ${p.sku}, ${p.kind}, ${p.currency}, ${p.amount}, ${p.usd},
                              ${fee ? fee[0] : p.provider === "stripe" ? estFee(p.usd) : 0}, ${!fee}, ${p.pi || null}, ${test})
                      ON CONFLICT (provider, provider_ref) DO NOTHING RETURNING id`;
  return ins.length > 0;
}

const periodEnd = (sub: any): Date | null => {
  const s = sub?.current_period_end ?? sub?.items?.data?.[0]?.current_period_end;
  return typeof s === "number" ? new Date(s * 1000) : null;
};

async function deliverItem(t: Tx, uid: string, key: string, ref: string) {
  const item = PREMIUM_ITEMS[key];
  if (item?.coins) await creditCoins(t, uid, D(item.coins), `stripe:${key}:${ref}`, false);
  for (const sku of item?.skins || []) await grantItem(t, uid, sku, `stripe:${ref}`);
  if (!item && LEGACY_ITEMS[key]) await creditCoins(t, uid, D(LEGACY_ITEMS[key]), `stripe_legacy:${key}:${ref}`, false);
}

export async function handleStripeWebhook(payload: string, sig: string) {
  if (!config.STRIPE_WEBHOOK_SECRET) throw new GameError("Webhook secret not configured", 503);
  let event: any;
  try {
    event = await Stripe.webhooks.constructEventAsync(payload, sig, config.STRIPE_WEBHOOK_SECRET, undefined, Stripe.createSubtleCryptoProvider());
  } catch {
    throw new GameError("Invalid signature");
  }
  const o = event.data?.object || {};
  _eventLive = typeof event.livemode === "boolean" ? event.livemode : null;
  await tx(async (t) => {
    if (!(await t`INSERT INTO stripe_events (id) VALUES (${event.id}) ON CONFLICT DO NOTHING RETURNING id`).length) return;
    const userOk = async (uid: string) => /^-?\d+$/.test(uid) && (await t`SELECT 1 FROM users WHERE user_id = ${uid}`).length > 0;

    if (event.type === "checkout.session.completed") {
      const meta = o.metadata || {}, uid = String(meta.user_id || "");
      if (!(await userOk(uid))) { console.error(`stripe: unknown user ${uid}`); return; }
      if (o.mode === "subscription") {
        const tier = String(meta.tier || ""), interval = String(meta.interval || "month");
        if (!TIERS[tier] || !["paid", "no_payment_required"].includes(o.payment_status)) return;
        // provisional period; customer.subscription.* events set the exact end date
        await t`INSERT INTO memberships (user_id, tier, source, status, period_end, billing_interval, stripe_customer, stripe_subscription)
                VALUES (${uid}, ${tier}, 'stripe', 'active', NOW() + ${interval === "year" ? "366 days" : "32 days"}::interval, ${interval}, ${o.customer || null}, ${o.subscription || null})
                ON CONFLICT (user_id, tier, source) DO UPDATE SET status = 'active', period_end = GREATEST(memberships.period_end, EXCLUDED.period_end),
                  billing_interval = EXCLUDED.billing_interval, stripe_customer = COALESCE(EXCLUDED.stripe_customer, memberships.stripe_customer),
                  stripe_subscription = COALESCE(EXCLUDED.stripe_subscription, memberships.stripe_subscription), cancel_at_period_end = FALSE, updated_at = NOW()`;
        return;
      }
      if (![undefined, null, "paid", "no_payment_required"].includes(o.payment_status)) return;
      const key = String(meta.item_key || "");
      if (!PREMIUM_ITEMS[key] && !LEGACY_ITEMS[key]) return;
      await deliverItem(t, uid, key, o.id);
      const cents = Number(o.amount_total ?? PREMIUM_ITEMS[key]?.price_cents ?? 0);
      await recordPurchase(t, { provider: "stripe", ref: o.id, uid, sku: key, kind: "one_time", currency: "usd", amount: cents, usd: cents, pi: o.payment_intent });
      return;
    }

    if (event.type.startsWith("customer.subscription.")) {
      const meta = o.metadata || {}, uid = String(meta.user_id || ""), tier = String(meta.tier || "");
      if (!TIERS[tier] || !(await userOk(uid))) return;
      const end = periodEnd(o), status = ["active", "trialing"].includes(o.status) ? "active" : o.status === "past_due" ? "past_due" : "canceled";
      const endAt = event.type === "customer.subscription.deleted" ? new Date() : end;
      // A plan change moves the subscription to another tier: end the old tier's row first (stripe_subscription is unique).
      await t`UPDATE memberships SET status = 'canceled', period_end = LEAST(period_end, NOW()), stripe_subscription = NULL, updated_at = NOW()
              WHERE stripe_subscription = ${o.id} AND tier <> ${tier}`;
      await t`INSERT INTO memberships (user_id, tier, source, status, period_end, billing_interval, stripe_customer, stripe_subscription, cancel_at_period_end)
              VALUES (${uid}, ${tier}, 'stripe', ${status}, ${endAt ?? new Date()}, ${String(meta.interval || "month")}, ${o.customer || null}, ${o.id}, ${!!o.cancel_at_period_end})
              ON CONFLICT (user_id, tier, source) DO UPDATE SET status = EXCLUDED.status, period_end = ${endAt ? t`EXCLUDED.period_end` : t`memberships.period_end`},
                cancel_at_period_end = EXCLUDED.cancel_at_period_end, stripe_subscription = EXCLUDED.stripe_subscription,
                stripe_customer = COALESCE(EXCLUDED.stripe_customer, memberships.stripe_customer), updated_at = NOW()`;
      return;
    }

    if (event.type === "invoice.paid") {
      const meta = o.subscription_details?.metadata || o.parent?.subscription_details?.metadata || o.lines?.data?.[0]?.metadata || {};
      const uid = String(meta.user_id || ""), tier = String(meta.tier || "");
      if (!TIERS[tier] || !(await userOk(uid)) || !(o.amount_paid > 0)) return;
      const end = o.lines?.data?.[0]?.period?.end;
      if (typeof end === "number") {
        await t`UPDATE memberships SET period_end = GREATEST(period_end, ${new Date(end * 1000)}), status = 'active', updated_at = NOW()
                WHERE user_id = ${uid} AND tier = ${tier} AND source = 'stripe'`;
      }
      await recordPurchase(t, { provider: "stripe", ref: o.id, uid, sku: `${tier}_${meta.interval || "month"}`,
                                kind: o.billing_reason === "subscription_cycle" ? "renewal" : "subscription", currency: "usd",
                                amount: o.amount_paid, usd: o.amount_paid, pi: o.payment_intent || null });
      return;
    }

    if (event.type === "charge.refunded") {
      const pi = o.payment_intent;
      if (!pi) return;
      const [p] = await t`SELECT * FROM purchases WHERE provider = 'stripe' AND payment_intent = ${pi} FOR UPDATE`;
      if (!p) return;
      const refunded = Number(o.amount_refunded || 0), full = refunded >= Number(p.usd_cents);
      await t`UPDATE purchases SET refunded_cents = ${refunded}, status = ${full ? "refunded" : "partially_refunded"} WHERE id = ${p.id}`;
      if (full && p.user_id) await revoke(t, String(p.user_id), p.sku, p.kind, String(p.provider_ref));
    }
  });
}

/** Take back what a fully refunded purchase granted (as far as possible). */
async function revoke(t: Tx, uid: string, sku: string, kind: string, ref: string, provider = "stripe") {
  if (provider === "stripe" && (kind === "subscription" || kind === "renewal")) {
    await t`UPDATE memberships SET status = 'refunded', period_end = LEAST(period_end, NOW()), updated_at = NOW() WHERE user_id = ${uid} AND source = 'stripe'`;
    return;
  }
  const item: any = PREMIUM_ITEMS[sku] || STAR_PRODUCTS[sku];
  const coins = item?.coins || LEGACY_ITEMS[sku] || 0;
  if (coins > 0) {
    const [r] = await t`UPDATE users SET coins = GREATEST(coins - ${coins}, 0) WHERE user_id = ${uid} RETURNING coins`;
    await t`INSERT INTO ledger (user_id, delta, reason, currency) VALUES (${uid}, ${-coins}, ${"refund:" + ref}, 'coins')`;
    void r;
  }
  for (const s of item?.skins || (item?.skin ? [item.skin] : [])) await t`DELETE FROM user_items WHERE user_id = ${uid} AND sku = ${s}`;
  if (item?.tier) await t`UPDATE memberships SET period_end = GREATEST(NOW() - INTERVAL '1 second', period_end - make_interval(days => ${item.days})), updated_at = NOW()
                          WHERE user_id = ${uid} AND tier = ${item.tier} AND source = 'stars'`;
  if (item?.pass_days) await t`UPDATE users SET pass_until = pass_until - make_interval(days => ${item.pass_days}) WHERE user_id = ${uid} AND pass_until IS NOT NULL`;
}

// ── Telegram Stars ────────────────────────────────────────────────────
export async function tg(method: string, body: Record<string, unknown>) {
  const r = await fetch(`${config.TELEGRAM_API}/bot${config.BOT_TOKEN}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`telegram ${method}: ${j.description || r.status}`);
  return j.result;
}

export async function createStarInvoice(uid: string, sku: string): Promise<string> {
  const p = STAR_PRODUCTS[sku];
  if (!p) throw new GameError("Unknown product");
  const nonce = [...crypto.getRandomValues(new Uint8Array(4))].map((x) => x.toString(16).padStart(2, "0")).join("");
  return await tg("createInvoiceLink", { title: p.title, description: p.description, payload: `${uid}|${sku}|${nonce}`,
                                         provider_token: "", currency: "XTR", prices: [{ label: p.title, amount: p.stars }] });
}

export function checkStarPayload(payload: string, fromUserId: string, total: number, currency: string): [string, string] {
  const parts = (payload || "").split("|");
  if (parts.length !== 3 || !/^\d+$/.test(parts[0])) throw new GameError("Bad payload");
  const [uid, sku] = parts;
  const p = STAR_PRODUCTS[sku];
  if (!p || uid !== String(fromUserId) || currency !== "XTR" || Number(total) !== p.stars) throw new GameError("Payment details don't match");
  return [uid, sku];
}

export async function deliverStarPurchase(t: Tx, uid: string, sku: string, chargeId: string, stars: number): Promise<boolean> {
  const ins = await t`INSERT INTO star_payments (charge_id, user_id, sku, stars) VALUES (${chargeId}, ${uid}, ${sku}, ${stars})
                      ON CONFLICT DO NOTHING RETURNING charge_id`;
  if (!ins.length) return false;
  const p = STAR_PRODUCTS[sku];
  if (p.coins) await creditCoins(t, uid, D(p.coins), `stars:${sku}:${chargeId}`, false);
  if (p.pass_days) {
    await t`UPDATE users SET pass_until = GREATEST(COALESCE(pass_until, NOW() AT TIME ZONE 'utc'), NOW() AT TIME ZONE 'utc')
            + make_interval(days => ${p.pass_days}) WHERE user_id = ${uid}`;
  }
  if (p.skin) await grantItem(t, uid, p.skin, `stars:${chargeId}`);
  if (p.tier) await extendMembership(t, uid, p.tier, "stars", p.days, "30d");
  await recordPurchase(t, { provider: "stars", ref: chargeId, uid, sku, kind: p.tier ? "subscription" : "one_time", currency: "xtr",
                            amount: stars, usd: Math.round(stars * STAR_USD_CENTS) });
  return true;
}

// ── admin: refunds and manual grants ──────────────────────────────────
export async function refundPurchase(t: Tx, id: number) {
  const [p] = await t`SELECT * FROM purchases WHERE id = ${id} FOR UPDATE`;
  if (!p) throw new GameError("Purchase not found", 404);
  if (p.status === "refunded") throw new GameError("Already refunded", 409);
  if (p.provider === "stars") {
    await tg("refundStarPayment", { user_id: Number(p.user_id), telegram_payment_charge_id: p.provider_ref });
    await t`UPDATE star_payments SET refunded = TRUE WHERE charge_id = ${p.provider_ref}`;
    await t`UPDATE purchases SET status = 'refunded', refunded_cents = usd_cents WHERE id = ${id}`;
    if (p.user_id) await revoke(t, String(p.user_id), p.sku, p.kind, String(p.provider_ref), "stars");
    return { id, status: "refunded" };
  }
  if (p.provider === "stripe") {
    if (!paymentsEnabled() || !p.payment_intent) throw new GameError("Refund this one from the Stripe dashboard", 409);
    await stripe().refunds.create({ payment_intent: p.payment_intent });
    return { id, status: "refund requested — the charge.refunded webhook completes it" };
  }
  throw new GameError("Manual purchases are refunded outside the app", 409);
}

export async function grantMembership(t: Tx, uid: string, tier: string, days: number) {
  if (!TIERS[tier]) throw new GameError("Unknown tier", 422);
  if (!(days >= 1 && days <= 366)) throw new GameError("days: 1–366", 422);
  if (!(await t`SELECT 1 FROM users WHERE user_id = ${uid}`).length) throw new GameError("User not found", 404);
  await extendMembership(t, uid, tier, "admin", days, `${days}d`);
  return activeTier(t, uid);
}

export async function listPurchases(t: Tx, limit = 100) {
  return (await t`SELECT p.*, u.username FROM purchases p LEFT JOIN users u ON u.user_id = p.user_id ORDER BY p.created_at DESC LIMIT ${limit}`)
    .map((p: any) => ({ ...p, id: Number(p.id), user_id: p.user_id ? String(p.user_id) : null, amount_minor: Number(p.amount_minor), usd_cents: Number(p.usd_cents),
                        fee_cents: Number(p.fee_cents), refunded_cents: Number(p.refunded_cents) }));
}
export { num };

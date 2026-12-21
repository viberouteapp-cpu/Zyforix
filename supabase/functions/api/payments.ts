// Stripe bundles (web) and Telegram Stars (inside Telegram).
import Stripe from "npm:stripe@17";
import { config } from "./config.ts";
import { D, GameError, tx, type Tx } from "./db.ts";
import { credit, creditCoins, grantItem } from "./economy.ts";

export const PREMIUM_ITEMS: Record<string, any> = {
  starter: { name: "Forge Starter Pack", price_cents: 499, forge: 50, autominer: 1, shields: 5, multiplier_actions: 0, description: "50 $FORGE + 3hr Auto-Miner + 5 Streak Shields" },
  mega_miner: { name: "Mega Miner Bundle", price_cents: 999, forge: 200, autominer: 1, shields: 0, multiplier_actions: 0, description: "200 $FORGE + 24hr Auto-Miner + 2x XP Boosts" },
  whale: { name: "Whale Pack", price_cents: 2999, forge: 500, autominer: 1, shields: 10, multiplier_actions: 150, description: "500 $FORGE + 7-day Auto-Miner + Whale Badge" },
  airdrop_boost: { name: "Airdrop Multiplier", price_cents: 799, forge: 0, autominer: 0, shields: 0, multiplier_actions: 0, description: "3x all airdrop rewards for 30 days" },
  topup_20: { name: "$FORGE Top-Up 20", price_cents: 199, forge: 20, autominer: 0, shields: 0, multiplier_actions: 0, description: "20 $FORGE direct balance top-up" },
  vip: { name: "VIP Season Pass", price_cents: 4999, forge: 1000, autominer: 1, shields: 20, multiplier_actions: 300, description: "1000 $FORGE + 30-day Auto-Miner + VIP perks" },
};

export const paymentsEnabled = () => !!config.STRIPE_SECRET_KEY;

export async function createCheckout(uid: string, itemKey: string) {
  if (!paymentsEnabled()) throw new GameError("Payments are not configured", 503);
  const item = PREMIUM_ITEMS[itemKey];
  if (!item) throw new GameError("Unknown item");
  const stripe = new Stripe(config.STRIPE_SECRET_KEY);
  const s = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: item.price_cents,
                   product_data: { name: item.name, description: item.description } } }],
    success_url: `${config.WEBAPP_URL}/?purchase=success&item=${itemKey}`,
    cancel_url: `${config.WEBAPP_URL}/?purchase=cancelled`,
    client_reference_id: uid, metadata: { user_id: uid, item_key: itemKey },
  });
  return { checkout_url: s.url, session_id: s.id };
}

export async function handleStripeWebhook(payload: string, sig: string) {
  if (!config.STRIPE_WEBHOOK_SECRET) throw new GameError("Webhook secret not configured", 503);
  let event: any;
  try {
    event = await Stripe.webhooks.constructEventAsync(payload, sig, config.STRIPE_WEBHOOK_SECRET, undefined, Stripe.createSubtleCryptoProvider());
  } catch {
    throw new GameError("Invalid signature");
  }
  if (event.type !== "checkout.session.completed") return;
  const session = event.data.object;
  if (![undefined, null, "paid", "no_payment_required"].includes(session.payment_status)) return;
  const meta = session.metadata || {};
  const item = PREMIUM_ITEMS[meta.item_key];
  const uid = String(meta.user_id || "");
  if (!item || !/^-?\d+$/.test(uid)) return;
  await tx(async (t) => {
    if (!(await t`INSERT INTO stripe_events (id) VALUES (${event.id}) ON CONFLICT DO NOTHING RETURNING id`).length) return;
    if (!(await t`SELECT 1 FROM users WHERE user_id = ${uid}`).length) { console.error(`stripe: unknown user ${uid}`); return; }
    if (item.forge > 0) await credit(t, uid, item.forge, `stripe:${meta.item_key}:${session.id}`, false);
    await t`UPDATE user_shop SET shield = shield + ${item.shields}, autominer = autominer + ${item.autominer},
            multiplier_actions_left = multiplier_actions_left + ${item.multiplier_actions} WHERE user_id = ${uid}`;
    if (meta.item_key === "airdrop_boost") {
      await t`UPDATE user_shop SET airdrop_boost_until = (NOW() AT TIME ZONE 'utc') + INTERVAL '30 days' WHERE user_id = ${uid}`;
    }
  });
}

// ── Telegram Stars: Coins, cosmetics and the Forge Pass — never $FORGE ──
export const STAR_PRODUCTS: Record<string, any> = {
  coins_5k: { title: "5,000 Coins", description: "Coins for the Forge Shop", stars: 50, coins: 5000 },
  coins_30k: { title: "30,000 Coins", description: "Best value Coin pack", stars: 250, coins: 30000 },
  forge_pass: { title: "Forge Pass · 30 days", description: "+25% Coins, 3 exclusive skins, pass badge", stars: 300, pass_days: 30 },
  "skin:snake_gold": { title: "Golden Python skin", description: "Snake cosmetic", stars: 50, skin: "snake_gold" },
  "skin:ship_stealth": { title: "Stealth Wing skin", description: "Shooter cosmetic", stars: 50, skin: "ship_stealth" },
  "skin:tetris_retro": { title: "Handheld Green skin", description: "Tetris cosmetic", stars: 50, skin: "tetris_retro" },
};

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
  return true;
}

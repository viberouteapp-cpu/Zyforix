// All runtime configuration, from Edge Function secrets (Supabase → Edge Functions → Secrets).
import { Decimal } from "npm:decimal.js@10";

const env = (k: string, d = "") => (Deno.env.get(k) ?? d).trim();
const dec = (k: string, d: string) => new Decimal(env(k, d));

export const config = {
  // Supabase injects SUPABASE_DB_URL into every Edge Function. DATABASE_URL overrides it (tests).
  DATABASE_URL: env("DATABASE_URL") || env("SUPABASE_DB_URL"),
  SESSION_SECRET: env("SESSION_SECRET"),
  SESSION_TTL_SECONDS: Number(env("SESSION_TTL_SECONDS", String(7 * 24 * 3600))),
  ENV: env("ENV", "production"),
  PUBLIC_URL: env("PUBLIC_URL") || (env("SUPABASE_URL") ? `${env("SUPABASE_URL")}/functions/v1/api` : ""),
  WEBAPP_URL: env("WEBAPP_URL", "https://zyforix.com"),
  ALLOWED_ORIGINS: env("ALLOWED_ORIGINS", "https://zyforix.com,https://www.zyforix.com,https://zyforix.vercel.app")
    .split(",").map((s) => s.trim()).filter(Boolean),

  BOT_TOKEN: env("BOT_TOKEN"),
  BOT_USERNAME: env("BOT_USERNAME", "ZyforixGameBot"),
  TELEGRAM_WEBHOOK_SECRET: env("TELEGRAM_WEBHOOK_SECRET"),
  TELEGRAM_INITDATA_MAX_AGE: Number(env("TELEGRAM_INITDATA_MAX_AGE", String(24 * 3600))),
  TELEGRAM_API: env("TELEGRAM_API", "https://api.telegram.org"),

  CHAIN_ID: Number(env("CHAIN_ID", "80002")),
  // first http(s) URL in the value, so stray text pasted alongside it doesn't break on-chain checks
  RPC_URL: (env("RPC_URL", "https://rpc-amoy.polygon.technology").match(/https?:\/\/[^\s,;"']+/) || ["https://rpc-amoy.polygon.technology"])[0],
  REWARDS_CONTRACT_ADDRESS: env("REWARDS_CONTRACT_ADDRESS"),
  SIGNING_PRIVATE_KEY: env("SIGNING_PRIVATE_KEY"),
  CLAIM_TTL_SECONDS: Number(env("CLAIM_TTL_SECONDS", "1800")),
  MIN_WITHDRAW: dec("MIN_WITHDRAW", "0.01"),
  MAX_WITHDRAW_PER_DAY: dec("MAX_WITHDRAW_PER_DAY", "100"),
  REFERRAL_PERCENT: dec("REFERRAL_PERCENT", "0.05"),

  DAILY_SECRET: env("DAILY_SECRET") || env("SESSION_SECRET"),
  DAILY_ATTEMPTS: Number(env("DAILY_ATTEMPTS", "3")),
  DAILY_PRIZE_SCALE: dec("DAILY_PRIZE_SCALE", "1"),
  // A single prize of this size or more (test $FORGE) waits for an admin before it is paid.
  PRIZE_HOLD_AT: dec("PRIZE_HOLD_AT", "25"),
  MIN_DAILY_PLAYERS: Number(env("MIN_DAILY_PLAYERS", "3")),
  WEEKLY_FORGE_POOL: dec("WEEKLY_FORGE_POOL", "2000"),
  ADMIN_TOKEN: env("ADMIN_TOKEN"),
  JOBS_TOKEN: env("JOBS_TOKEN") || env("ADMIN_TOKEN"),

  STRIPE_SECRET_KEY: env("STRIPE_SECRET_KEY"),
  // Paystack (Naira and other African currencies). The secret key enables it; the webhook signing secret (whsec_…)
  // verifies the newer Paystack-Signature header, otherwise the older X-Paystack-Signature (keyed with the secret key).
  PAYSTACK_SECRET_KEY: env("PAYSTACK_SECRET_KEY"),
  PAYSTACK_WEBHOOK_SECRET: env("PAYSTACK_WEBHOOK_SECRET"),
  PAYSTACK_CURRENCY: env("PAYSTACK_CURRENCY", "NGN"),
  PAYSTACK_PRICES: env("PAYSTACK_PRICES"),           // optional JSON {"coins_10k": 2800, ...} in whole currency units
  PAYSTACK_USD_RATE: env("PAYSTACK_USD_RATE", "1400"),  // currency units per US$1, for revenue reports only
  PAYSTACK_API: env("PAYSTACK_API", "https://api.paystack.co"),
  // Tests only: point the Stripe client at a local fake (ignored outside ENV=development).
  STRIPE_API_BASE: env("STRIPE_API_BASE"),
  STRIPE_WEBHOOK_SECRET: env("STRIPE_WEBHOOK_SECRET"),
};

export const claimsEnabled = () => !!(config.SIGNING_PRIVATE_KEY && config.REWARDS_CONTRACT_ADDRESS);

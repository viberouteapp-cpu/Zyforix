// Telegram bot (@ZyforixGameBot) as a webhook handler. Same economy as the web API.
import { config } from "./config.ts";
import { D, GameError, tx, type Tx } from "./db.ts";
import * as eco from "./economy.ts";
import { checkStarPayload, createStarInvoice, deliverStarPurchase, STAR_PRODUCTS, tg } from "./payments.ts";

type Btn = Record<string, unknown>;
const kb = (rows: Btn[][]) => ({ inline_keyboard: rows });
const cb = (text: string, data: string): Btn => ({ text, callback_data: data });
const app = (text: string, path = ""): Btn => ({ text, web_app: { url: `${config.WEBAPP_URL}/${path}` } });
const BACK = kb([[cb("« Main Menu", "menu")]]);
const f = (x: unknown, d = 4) => Number(x ?? 0).toFixed(d);
const int = (x: unknown) => Math.floor(Number(x ?? 0)).toLocaleString("en-US");

const MAIN = () => kb([
  [app("🏆 Arena: Today's Challenge", "?tab=arena")],
  [app("🧠 Daily Arcade: Trivia & Quests", "?tab=daily")],
  [cb("⛏️ Mine", "mine"), cb("💰 Balance", "balance")],
  [cb("🛒 Shop", "shop"), cb("🎮 Games", "games")],
  [cb("🎁 Daily", "daily"), cb("👥 Referral", "referral")],
  [cb("🏆 Leaderboard", "leaderboard"), cb("🪂 Airdrop", "airdrop")],
  [cb("🔫 Weapons", "weapons"), cb("💸 Withdraw", "withdraw")],
  [app("🌐 Open Web Game")],
]);
const GAMES_KB = () => kb([
  [cb("⚡ Tap Forge", "game_tap"), cb("🎲 Lucky Dice", "game_dice")],
  [cb("🔢 Number Hunt", "game_numguess"), cb("🔤 Scramble", "game_scramble")],
  [cb("⚡ Reaction", "game_reaction"), app("🌐 All 16 Games")],
  [cb("« Back", "menu")],
]);

type Ctx = { uid: string; name: string; chatId: number; msgId?: number; isCallback: boolean; args: string[] };

async function reply(c: Ctx, text: string, markup?: unknown) {
  if (c.isCallback && c.msgId) {
    try { await tg("editMessageText", { chat_id: c.chatId, message_id: c.msgId, text, parse_mode: "Markdown", reply_markup: markup }); return; }
    catch { /* e.g. "message is not modified" → send a new one */ }
  }
  await tg("sendMessage", { chat_id: c.chatId, text, parse_mode: "Markdown", reply_markup: markup });
}
const say = (c: Ctx, text: string, markup?: unknown) => tg("sendMessage", { chat_id: c.chatId, text, reply_markup: markup });

const state = (c: Ctx) => tx(async (t) => { await eco.ensureUser(t, c.uid, c.name); return eco.fullState(t, c.uid); });
const run = <T>(fn: (t: Tx) => Promise<T>) => tx(fn);

async function getVar(uid: string, key: string) {
  return (await run((t) => t`SELECT value FROM bot_state WHERE user_id = ${uid} AND key = ${key}`))[0]?.value ?? null;
}
async function setVar(uid: string, key: string, value: unknown) {
  if (value === null) await run((t) => t`DELETE FROM bot_state WHERE user_id = ${uid} AND key = ${key}`);
  else await run((t) => t`INSERT INTO bot_state (user_id, key, value) VALUES (${uid}, ${key}, ${t.json(value as any)})
                          ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value`);
}

// ── commands ─────────────────────────────────────────────────────────
async function start(c: Ctx) {
  const s = await state(c);
  const arg = c.args[0] || "";
  if (arg.startsWith("duel_")) {
    const id = arg.slice(5, 25);
    const [d] = await run((t) => t`SELECT stake FROM duels WHERE id = ${id}`).catch(() => [null]);
    const st = d ? Number(d.stake || 0) : 0, fc = (n: number) => n.toLocaleString("en-US");
    return reply(c, "⚔️ *You've been challenged to a duel!*\nSame level, one attempt each — highest score wins." +
      (st ? `\n💰 *${fc(st)} Coins* on the line: match it to play, winner takes ${fc(st * 2)}.` : ""),
      kb([[app(st ? `💰 Match ${fc(st)} Coins` : "⚔️ Accept duel", `?duel=${encodeURIComponent(id)}`)]]));
  }
  if (arg.startsWith("match_")) {
    const id = arg.slice(6, 26);
    return reply(c, "♟ *You've been challenged to a board game!*\nChess or draughts, 24 hours per move.", kb([[app("♟ Open the match", `?match=${encodeURIComponent(id)}`)]]));
  }
  if (arg && arg !== "arena") { try { await run((t) => eco.applyReferral(t, c.uid, arg, "telegram")); } catch { /* ignore */ } }
  await reply(c, `⚒️ *Welcome to Zyforix, ${c.name}!*\n\n` +
    "🏆 *Arena:* one new level a day for Snake, Tetris and Shooter — same for everyone. " +
    "Top 10 win test $FORGE, and weekly leagues move you from Bronze to Diamond.\n\n" +
    `├ Coins: \`${int(s.coins)}\` 🪙\n├ $FORGE: \`${f(s.balance)}\`\n├ League: ${s.league_name}\n` +
    `├ Level ${s.level} │ XP ${s.xp}/${s.level * 100}\n└ Referral code: \`${s.referral_code}\``, MAIN());
}

async function balance(c: Ctx) {
  const auto = await run((t) => eco.collectAutominer(t, c.uid)).catch(() => null);
  const s = await state(c);
  await reply(c, "💰 *Your Zyforix Balance*\n\n" +
    `├ 🪙 Coins: \`${int(s.coins)}\` (today ${int(s.coins_today)} / ${int(s.coin_cap)})\n` +
    `├ 💎 $FORGE: \`${f(s.balance, 6)}\` (competition prizes, testnet)\n├ 🏆 League: ${s.league_name}\n` +
    `├ Wallet: \`${s.wallet_address || "not linked — open the Web Game"}\`\n` +
    `└ Referrals: ${s.referral_count} → boost \`${f(s.referral_boost, 2)}x\`` + (auto ? `\n\n${autoLine(auto.autominer, auto.credited)}` : ""),
    kb([[cb("⛏️ Mine", "mine"), cb("💸 Withdraw", "withdraw")], [cb("« Menu", "menu")]]));
}

function autoLine(a: any, credited: number | null = 0) {
  const got = (credited ?? 0) >= 1 ? ` — collected +${int(credited ?? 0)} Coins` : "";
  if (!a.active) return `🤖 Auto-miner: off${got}. Buy 1, 8 or 24 hours in the web game's Shop to mine while you're away.`;
  const left = Math.max(0, Date.parse(a.until) - Date.now()), h = Math.floor(left / 3600000), m = Math.floor((left % 3600000) / 60000);
  return `🤖 Auto-miner: running, ${h}h ${m}m left at ${int(a.per_hour)} Coins/hour${got}`;
}

async function mine(c: Ctx) {
  await state(c);
  const { active, mult, auto } = await run(async (t) => {
    const [r] = await t`UPDATE users SET session_active = NOT COALESCE(session_active, FALSE) WHERE user_id = ${c.uid} RETURNING session_active`;
    return { active: r.session_active, mult: await eco.miningMultiplier(t, c.uid), auto: await eco.collectAutominer(t, c.uid) };
  });
  await reply(c, (active ? `⛏️ *Mining session started!*\nUse /tap to mine (1 energy each).\nTap value: \`${mult.mul("0.3").toFixed(2)} Coins\``
    : "⏹️ Mining session stopped.") + "\n\n" + autoLine(auto.autominer, auto.credited), BACK);
}

async function tap(c: Ctx) {
  await state(c);
  try {
    const r = await run((t) => eco.mineTap(t, c.uid));
    await say(c, `⛏️ +${f(r.credited, 2)} Coins${r.capped ? " (daily cap reached)" : ""}`);
  } catch (e) { await say(c, (e as Error).message); }
}

async function daily(c: Ctx) {
  await state(c);
  try { const r = await run((t) => eco.dailyBonus(t, c.uid)); await reply(c, `🎁 *Daily bonus:* +${r.reward} Coins — streak ${r.streak} 🔥`, BACK); }
  catch (e) { await reply(c, `⏰ ${(e as Error).message}`, BACK); }
}

async function shop(c: Ctx) {
  const s = await state(c);
  const lines = [`🛒 *Coin Shop*\nCoins: \`${int(s.coins)}\` 🪙\n\nUse \`/buy <item>\`:`,
    ...Object.entries(eco.SHOP_ITEMS).map(([k, v]) => `• \`${k}\` – ${int(v)} Coins`), "\n⭐ Memberships, Coin packs and skins: /store"];
  await reply(c, lines.join("\n"), BACK);
}

async function buy(c: Ctx) {
  await state(c);
  if (!c.args[0]) return say(c, "Usage: /buy <item>  (see /shop)");
  try { const r = await run((t) => eco.buyItem(t, c.uid, c.args[0].toLowerCase())); await say(c, `${r.message || "✅ " + r.item + " purchased"}\nCoins left: ${int(r.coins)}`); }
  catch (e) { await say(c, `❌ ${(e as Error).message}`); }
}

async function airdrop(c: Ctx, kind?: string) {
  await state(c);
  kind = kind || c.args[0]?.toLowerCase();
  if (!kind) {
    return reply(c, "🪂 *Airdrops* — each once per 24 h", kb([
      [cb("🎰 Spin (100 Coins)", "ad_spin"), cb("🌊 Wave (free)", "ad_wave")],
      [cb("🧪 Tester (free)", "ad_tester"), cb("🏆 Champion", "ad_champion")], [cb("« Menu", "menu")]]));
  }
  try { const r = await run((t) => eco.airdrop(t, c.uid, kind!)); await reply(c, r.message + (r.reward ? ` +${r.reward} Coins` : ""), BACK); }
  catch (e) { await reply(c, `❌ ${(e as Error).message}`, BACK); }
}

async function referral(c: Ctx) {
  const s = await state(c);
  const link = `https://t.me/${config.BOT_USERNAME}?start=${s.referral_code}`;
  await reply(c, `👥 *Referral Program*\nCode: \`${s.referral_code}\`\nLink: ${link}\n\n` +
    `Active friends: ${s.referral_count} → mining boost \`${f(s.referral_boost, 2)}x\` (+1% each, max +50%)\n` +
    "Once friends you invite become active (a few days of real play), you get 5% of the Coins they earn (up to 2,000 per friend) and 5% of their prizes (up to 5 test $FORGE per friend), plus milestone rewards.",
    kb([[{ text: "📋 Share", switch_inline_query: link }], [cb("« Menu", "menu")]]));
}

async function leaderboard(c: Ctx) {
  const rows = await run((t) => eco.leaderboard(t));
  const medals = ["🥇", "🥈", "🥉", ...Array(7).fill("🏅")];
  await reply(c, rows.length ? ["🏆 *Top $FORGE Winners — Season 2*",
    ...rows.slice(0, 10).map((r: any, i: number) => `${medals[i]} \`${String(r.username || "Player").slice(0, 15)}\` – \`${f(r.total_mined)}\``),
    "\nToday's Arena leaderboards are in the web game 👇"].join("\n") : "No players yet this season — be first!", BACK);
}

async function withdraw(c: Ctx) {
  const s = await state(c);
  await reply(c, `💸 *Withdraw*\n$FORGE: \`${f(s.balance, 6)}\`\nWallet: \`${s.wallet_address || "not linked yet"}\`\n\n` +
    "Withdrawals are signed by your own wallet, so they happen in the web game. Tap below, connect with WalletConnect, and claim.",
    kb([[app("💸 Open Withdraw", "?tab=withdraw")], [cb("« Menu", "menu")]]));
}

async function weapons(c: Ctx) {
  const s = await state(c);
  const text = [`🔫 *Arcade Shooter Weapons*\nCoins: \`${int(s.coins)}\`\n`];
  const rows: Btn[][] = [];
  for (const [i, name] of Object.entries(eco.WEAPON_NAMES)) {
    const idx = Number(i);
    if (idx === 0 || s.weapons_owned[idx]) text.push(`✅ ${name}`);
    else {
      text.push(`🔒 ${name} — ${int(eco.WEAPON_COSTS[idx])} Coins`);
      if (Number(s.coins) >= eco.WEAPON_COSTS[idx]) rows.push([cb(`Unlock ${name} (${int(eco.WEAPON_COSTS[idx])})`, `weapon_${idx}`)]);
    }
  }
  await reply(c, text.join("\n"), kb([...rows, [cb("« Menu", "menu")]]));
}

async function buyWeapon(c: Ctx, idx?: number) {
  await state(c);
  try {
    const i = idx ?? Number(c.args[0]);
    const r = await run((t) => eco.unlockWeapon(t, c.uid, i));
    await reply(c, `✅ Unlocked ${r.weapon}!`, BACK);
  } catch (e) { await reply(c, `❌ ${(e as Error).message || "Usage: /buy_weapon 1-4"}`, BACK); }
}

async function award(c: Ctx, source: string, amount: string, xp: number) {
  const r = await run((t) => eco.earnBatch(t, c.uid, [{ source, amount, xp }]));
  return `+${Math.floor(Number(r.credited))} Coins${r.capped ? " (daily cap reached)" : ""}`;
}
const rint = (a: number, b: number) => a + Math.floor(Math.random() * (b - a + 1));
const WORDS: [string, string][] = [["BITCOIN", "First crypto"], ["ETHEREUM", "Smart contracts"], ["POLYGON", "Layer 2"], ["WALLET", "Stores keys"],
  ["MINING", "Proof of work"], ["STAKING", "Earn rewards"], ["FORGE", "Our token"], ["AIRDROP", "Free tokens"]];

async function guess(c: Ctx) {
  const ng = await getVar(c.uid, "ng");
  if (!ng) return say(c, "Start Number Hunt from /games first");
  const g = Number(c.args[0]);
  if (!Number.isInteger(g)) return say(c, "Usage: /guess 42");
  ng[1] -= 1;
  let text: string;
  if (g === ng[0]) { await setVar(c.uid, "ng", null); text = `🎯 Correct! ${await award(c, "numguess", String(0.001 * Math.max(1, ng[1])), 25)}`; }
  else if (ng[1] <= 0) { await setVar(c.uid, "ng", null); text = `❌ Out of tries! It was ${ng[0]}`; }
  else { await setVar(c.uid, "ng", ng); text = `👉 ${g} — go ${g < ng[0] ? "higher" : "lower"}. ${ng[1]} tries left.`; }
  await say(c, text, BACK);
}

async function unscramble(c: Ctx) {
  const word = await getVar(c.uid, "sc");
  if (!word) return say(c, "Start Scramble from /games first");
  await setVar(c.uid, "sc", null);
  await say(c, (c.args[0] || "").toUpperCase() === word ? `✅ Correct! ${await award(c, "scramble", "0.003", 20)}` : `❌ It was ${word}`, BACK);
}

async function arena(c: Ctx) {
  await reply(c, "🏆 *Arena* — today's Snake, Tetris and Shooter levels are the same for everyone.\n" +
    "3 attempts each · top 10 win $FORGE · weekly leagues Bronze → Diamond.",
    kb([[app("▶ Play today's challenge", "?tab=arena")], [cb("« Menu", "menu")]]));
}

async function store(c: Ctx) {
  await state(c);
  const rows: Btn[][] = [];
  for (const [sku, p] of Object.entries(STAR_PRODUCTS)) {
    try { rows.push([{ text: `⭐ ${p.stars} · ${p.title}`, url: await createStarInvoice(c.uid, sku) }]); }
    catch (e) { console.warn(`invoice ${sku}: ${e}`); }
  }
  rows.push([cb("« Menu", "menu")]);
  await reply(c, "⭐ *Zyforix Store* — paid with Telegram Stars.\nCosmetics never change gameplay; Arena runs are pure skill.", kb(rows));
}

const COMMANDS: Record<string, (c: Ctx) => Promise<unknown>> = {
  start, balance, mine, tap, daily, shop, buy, airdrop: (c) => airdrop(c), referral, leaderboard, withdraw, weapons,
  buy_weapon: (c) => buyWeapon(c), guess, unscramble, arena, store,
  paysupport: (c) => say(c, "🧾 Payment support: tell us what you bought and what went wrong, and email zyforixgame@gmail.com " +
    "with your Telegram username. Purchases that weren't delivered are refunded."),
};

async function onCallback(c: Ctx, data: string) {
  if (data === "menu") { const s = await state(c); return reply(c, `⚒️ *Main Menu*\nCoins: \`${int(s.coins)}\` · $FORGE: \`${f(s.balance)}\``, MAIN()); }
  if (data === "games") return reply(c, "🎮 *Games*", GAMES_KB());
  if (data.startsWith("ad_")) return airdrop(c, data.slice(3));
  if (data.startsWith("weapon_")) return buyWeapon(c, Number(data.split("_")[1]));
  if (data === "game_tap") { const n = rint(50, 200); return reply(c, `⚡ *Tap Forge* – ${n} taps → ${await award(c, "tap_forge", String(n * 0.00002), Math.floor(n / 10))}`, GAMES_KB()); }
  if (data === "game_dice") {
    const a = rint(1, 6), b = rint(1, 6), win = a + b >= 8;
    return reply(c, `🎲 ${a} + ${b} = ${a + b}\n` + (win ? `✅ WIN ${await award(c, "dice", "0.001", 10)}` : "❌ Lose (need 8+)"), GAMES_KB());
  }
  if (data === "game_reaction") {
    const ms = rint(120, 600), reward = ms < 150 ? "0.002" : ms < 250 ? "0.001" : ms < 400 ? "0.0005" : "0.0001";
    return reply(c, `⚡ Reaction: ${ms}ms → ${await award(c, "reaction", reward, 15)}`, GAMES_KB());
  }
  if (data === "game_numguess") { await setVar(c.uid, "ng", [rint(1, 100), 7]); return reply(c, "🔢 Guess a number 1–100. 7 tries.\nUse /guess <number>", BACK); }
  if (data === "game_scramble") {
    const [w, hint] = WORDS[rint(0, WORDS.length - 1)];
    await setVar(c.uid, "sc", w);
    const shuffled = w.split("").sort(() => Math.random() - 0.5).join("");
    return reply(c, `🔤 *Scramble*: \`${shuffled}\`\nHint: ${hint}\nUse /unscramble <answer>`, BACK);
  }
  const fn = COMMANDS[data];
  if (fn) return fn(c);
}

/** Entry point for one Telegram update. */
export async function handleUpdate(u: any) {
  if (u.pre_checkout_query) {
    const q = u.pre_checkout_query;
    try { checkStarPayload(q.invoice_payload, String(q.from.id), q.total_amount, q.currency); await tg("answerPreCheckoutQuery", { pre_checkout_query_id: q.id, ok: true }); }
    catch (e) { await tg("answerPreCheckoutQuery", { pre_checkout_query_id: q.id, ok: false, error_message: (e as Error).message }); }
    return;
  }
  const msg = u.message || u.callback_query?.message;
  const from = u.message?.from || u.callback_query?.from;
  if (!msg || !from) return;
  const c: Ctx = { uid: String(from.id), name: from.username || from.first_name || "Player", chatId: msg.chat.id,
                   msgId: u.callback_query ? msg.message_id : undefined, isCallback: !!u.callback_query, args: [] };

  if (u.message?.successful_payment) {
    const sp = u.message.successful_payment;
    let uid: string, sku: string;
    try { [uid, sku] = checkStarPayload(sp.invoice_payload, c.uid, sp.total_amount, sp.currency, true); }
    catch { console.error(`stars: unexpected payload ${sp.invoice_payload}`); return; }
    await run((t) => deliverStarPurchase(t, uid, sku, sp.telegram_payment_charge_id, sp.total_amount));
    await say(c, `✅ Thanks! ${(STAR_PRODUCTS[sku] || { title: "Your purchase" }).title} delivered. Reopen the game to see it.`);
    return;
  }
  if (u.callback_query) {
    tg("answerCallbackQuery", { callback_query_id: u.callback_query.id }).catch(() => {});
    return onCallback(c, u.callback_query.data || "");
  }
  const text: string = u.message?.text || "";
  if (!text.startsWith("/")) return;
  const [cmd, ...args] = text.trim().split(/\s+/);
  c.args = args;
  const fn = COMMANDS[cmd.slice(1).split("@")[0].toLowerCase()];
  if (fn) {
    try { await fn(c); }
    catch (e) { if (!(e instanceof GameError)) console.error("bot error", e); await say(c, `❌ ${(e as Error).message}`).catch(() => {}); }
  }
}

export async function setupWebhook() {
  const url = `${config.PUBLIC_URL.replace(/\/$/, "")}/telegram/webhook`;
  await tg("setWebhook", { url, secret_token: config.TELEGRAM_WEBHOOK_SECRET, allowed_updates: ["message", "callback_query", "pre_checkout_query"],
                           drop_pending_updates: true });
  await tg("setMyCommands", { commands: [
    { command: "arena", description: "Today's Arena challenge" }, { command: "store", description: "Memberships, Coins and skins (Stars)" },
    { command: "daily", description: "Daily Coin bonus" }, { command: "balance", description: "Coins and $FORGE" },
    { command: "mine", description: "Start/stop mining" }, { command: "tap", description: "Mine once" },
    { command: "shop", description: "Coin shop" }, { command: "airdrop", description: "Airdrops" },
    { command: "referral", description: "Invite friends" }, { command: "leaderboard", description: "Top players" },
    { command: "withdraw", description: "Claim test $FORGE" }, { command: "paysupport", description: "Payment help" }] });
  // The chat's menu button always opens the live site (an old URL saved in BotFather can't linger), plus the texts
  // people see before and after they start the bot.
  await tg("setChatMenuButton", { menu_button: { type: "web_app", text: "Play", web_app: { url: config.WEBAPP_URL } } });
  await tg("setMyDescription", { description: BOT_DESCRIPTION });
  await tg("setMyShortDescription", { short_description: BOT_ABOUT });
  return { webhook: url, menu_button: config.WEBAPP_URL };
}

export const BOT_DESCRIPTION = "🕹️ Zyforix: a free retro arcade with 16 games, including chess and 10×10 draughts. Play today's Arena challenge in Snake, Tetris and Shooter, the same " +
  "level for everyone, with every run checked by the server. Climb the weekly leagues, duel friends, play daily trivia and win test $FORGE " +
  "prizes on the Polygon Amoy testnet (no monetary value). Tap Start to play.";
export const BOT_ABOUT = "Free arcade: 16 games incl. chess & draughts, daily Arena, leagues and duels. Test $FORGE prizes. By Swapplee.";

export { D };

// ── Posting to the Zyforix Telegram channel (admin console) ─────────
// The bot posts as the channel once it's an admin of it with "Post messages" allowed.
function channelId(v: unknown) {
  const s = String(v ?? "").trim();
  if (/^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(s)) return s;
  if (/^-100\d{6,}$/.test(s)) return s;
  const m = /^(?:https?:\/\/)?t\.me\/([A-Za-z][A-Za-z0-9_]{3,31})\/?$/.exec(s);
  if (m) return "@" + m[1];
  throw new GameError("Channel must be its @username, its t.me link, or its -100… id", 422);
}
async function tgx(method: string, body: Record<string, unknown>) {
  try { return await tg(method, body); }
  catch (e) {
    const msg = String((e as Error).message || e).replace(/^telegram \w+: /, "");
    throw new GameError(/chat not found/i.test(msg) ? "Telegram can't find that channel — check the @username, and that the bot is a member" : `Telegram says: ${msg}`, 400);
  }
}
/** Is the bot an admin of the channel, allowed to post? */
export async function checkChannel(b: any) {
  const chat = channelId(b.channel);
  const me = await tgx("getMe", {}) as any;
  const info = await tgx("getChat", { chat_id: chat }) as any;
  const mem = await tgx("getChatMember", { chat_id: chat, user_id: me.id }) as any;
  const ok = mem.status === "creator" || (mem.status === "administrator" && mem.can_post_messages !== false);
  return { ok, channel: chat, title: info.title, type: info.type, bot: "@" + me.username, status: mem.status,
           hint: ok ? null : `Add ${"@" + me.username} as an admin of the channel with "Post messages" turned on.` };
}
/** Post text (plus an optional picture and button) to the channel. */
export async function postToChannel(b: any) {
  const chat = channelId(b.channel);
  const text = String(b.text ?? "").trim();
  if (!text) throw new GameError("Write the message first", 422);
  const image = String(b.image_url ?? "").trim();
  if (image && !/^https:\/\/\S+$/.test(image)) throw new GameError("The image must be an https:// link", 422);
  if (text.length > (image ? 1024 : 4096)) throw new GameError(image ? "With a picture, Telegram allows 1,024 characters — shorten it or remove the picture" : "Telegram allows 4,096 characters", 422);
  const btnText = String(b.button_text ?? "").trim().slice(0, 40), btnUrl = String(b.button_url ?? "").trim();
  if (btnText && !/^https:\/\/\S+$/.test(btnUrl)) throw new GameError("The button needs an https:// link", 422);
  const reply_markup = btnText ? { inline_keyboard: [[{ text: btnText, url: btnUrl }]] } : undefined;
  const r = image
    ? await tgx("sendPhoto", { chat_id: chat, photo: image, caption: text, reply_markup }) as any
    : await tgx("sendMessage", { chat_id: chat, text, reply_markup, link_preview_options: { is_disabled: !b.link_preview } }) as any;
  const link = typeof chat === "string" && chat.startsWith("@") ? `https://t.me/${chat.slice(1)}/${r.message_id}` : null;
  return { ok: true, message_id: r.message_id, link };
}

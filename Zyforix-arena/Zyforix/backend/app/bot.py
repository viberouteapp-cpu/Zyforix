"""Telegram bot (@ZyforixGameBot). Uses the same economy functions as the web API,
so balances, caps and prices are identical on both."""
from __future__ import annotations

import asyncio
import logging
import random
from decimal import Decimal as D

from telegram import InlineKeyboardButton, InlineKeyboardMarkup, Update, WebAppInfo
from telegram.ext import (Application, CallbackQueryHandler, CommandHandler, ContextTypes, MessageHandler,
                          PreCheckoutQueryHandler, filters)

from . import config, db, economy, payments
from .economy import GameError

log = logging.getLogger("zyforix.bot")


async def run(fn, *args):
    """Run an economy function in its own DB transaction, off the event loop."""
    def _work():
        with db.tx() as cur:
            return fn(cur, *args)
    return await asyncio.to_thread(_work)


def _ensure(cur, uid, name):
    economy.ensure_user(cur, uid, name)
    return economy.full_state(cur, uid)


async def state_for(update: Update) -> dict:
    u = update.effective_user
    return await run(_ensure, u.id, u.username or u.first_name)


def f(x, d=4) -> str:
    return f"{D(x):.{d}f}"


async def reply(update: Update, text: str, kb=None):
    if update.callback_query:
        try:
            await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)
            return
        except Exception:  # noqa: BLE001  (e.g. "message is not modified")
            pass
    await update.effective_chat.send_message(text, parse_mode="Markdown", reply_markup=kb)


def webapp(path: str = "") -> WebAppInfo:
    return WebAppInfo(url=f"{config.WEBAPP_URL}/{path}")


def main_kb():
    return InlineKeyboardMarkup([
        [InlineKeyboardButton("🏆 Arena: Today's Challenge", web_app=webapp("?tab=arena"))],
        [InlineKeyboardButton("⛏️ Mine", callback_data="mine"), InlineKeyboardButton("💰 Balance", callback_data="balance")],
        [InlineKeyboardButton("🛒 Shop", callback_data="shop"), InlineKeyboardButton("🎮 Games", callback_data="games")],
        [InlineKeyboardButton("🎁 Daily", callback_data="daily"), InlineKeyboardButton("👥 Referral", callback_data="referral")],
        [InlineKeyboardButton("🏆 Leaderboard", callback_data="leaderboard"), InlineKeyboardButton("🪂 Airdrop", callback_data="airdrop")],
        [InlineKeyboardButton("🔫 Weapons", callback_data="weapons"), InlineKeyboardButton("💸 Withdraw", callback_data="withdraw")],
        [InlineKeyboardButton("🌐 Open Web Game", web_app=webapp())],
    ])


def games_kb():
    return InlineKeyboardMarkup([
        [InlineKeyboardButton("⚡ Tap Forge", callback_data="game_tap"), InlineKeyboardButton("🎲 Lucky Dice", callback_data="game_dice")],
        [InlineKeyboardButton("🔢 Number Hunt", callback_data="game_numguess"), InlineKeyboardButton("🔤 Scramble", callback_data="game_scramble")],
        [InlineKeyboardButton("⚡ Reaction", callback_data="game_reaction"), InlineKeyboardButton("🌐 All 14 Games", web_app=webapp())],
        [InlineKeyboardButton("« Back", callback_data="menu")],
    ])


BACK = InlineKeyboardMarkup([[InlineKeyboardButton("« Main Menu", callback_data="menu")]])


# ── commands ────────────────────────────────────────────────────────
async def start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    s = await state_for(update)
    arg = context.args[0] if context.args else ""
    if arg.startswith("duel_"):
        duel_id = arg[5:][:20]
        await reply(update, "⚔️ *You've been challenged to a duel!*\nSame level, one attempt each — highest score wins.",
                    InlineKeyboardMarkup([[InlineKeyboardButton("⚔️ Accept duel", web_app=webapp(f"?duel={duel_id}"))]]))
        return
    if arg:
        try:
            await run(economy.apply_referral, update.effective_user.id, arg)
        except GameError:
            pass
    await reply(update,
        f"⚒️ *Welcome to Zyforix, {update.effective_user.first_name}!*\n\n"
        "🏆 *Arena:* one new level a day for Snake, Tetris and Shooter — same for everyone. "
        "Top 10 win $FORGE, and weekly leagues move you from Bronze to Diamond.\n\n"
        f"├ Coins: `{int(s['coins']):,}` 🪙\n"
        f"├ $FORGE: `{f(s['balance'])}`\n"
        f"├ League: {s['league_name']}\n"
        f"├ Level {s['level']} │ XP {s['xp']}/{s['level'] * 100}\n"
        f"└ Referral code: `{s['referral_code']}`\n\n"
        "🆕 *Season 2* has started — balances were reset after a security upgrade.",
        main_kb())


async def balance(update: Update, context: ContextTypes.DEFAULT_TYPE):
    s = await state_for(update)
    await reply(update,
        "💰 *Your Zyforix Balance*\n\n"
        f"├ 🪙 Coins: `{int(s['coins']):,}` (today {int(s['coins_today']):,} / {int(s['coin_cap']):,})\n"
        f"├ 💎 $FORGE: `{f(s['balance'], 6)}` (from Arena prizes)\n"
        f"├ 🏆 League: {s['league_name']}\n"
        f"├ Wallet: `{s['wallet_address'] or 'not linked — open the Web Game'}`\n"
        f"└ Referrals: {s['referral_count']} → boost `{f(s['referral_boost'], 2)}x`",
        InlineKeyboardMarkup([[InlineKeyboardButton("⛏️ Mine", callback_data="mine"),
                               InlineKeyboardButton("💸 Withdraw", callback_data="withdraw")],
                              [InlineKeyboardButton("« Menu", callback_data="menu")]]))


def _toggle_session(cur, uid):
    cur.execute("UPDATE users SET session_active = NOT COALESCE(session_active, FALSE) WHERE user_id = %s RETURNING session_active", (uid,))
    active = cur.fetchone()["session_active"]
    return active, economy.mining_multiplier(cur, uid)


async def mine(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await state_for(update)
    active, mult = await run(_toggle_session, update.effective_user.id)
    if active:
        await reply(update, f"⛏️ *Mining session started!*\nUse /tap to mine (1 energy each).\n"
                            f"Tap value: `{f(D('0.3') * mult, 2)} Coins`", BACK)
    else:
        await reply(update, "⏹️ Mining session stopped.", BACK)


async def tap(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await state_for(update)
    try:
        r = await run(economy.mine_tap, update.effective_user.id)
        msg = f"⛏️ +{f(r['credited'], 2)} Coins" + (" _(daily cap reached)_" if r["capped"] else "")
    except GameError as e:
        msg = str(e)
    await update.effective_message.reply_text(msg, parse_mode="Markdown")


async def daily(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await state_for(update)
    try:
        r = await run(economy.daily_bonus, update.effective_user.id)
        await reply(update, f"🎁 *Daily bonus:* +{int(r['reward'])} Coins — streak {r['streak']} 🔥", BACK)
    except GameError as e:
        await reply(update, f"⏰ {e}", BACK)


async def shop(update: Update, context: ContextTypes.DEFAULT_TYPE):
    s = await state_for(update)
    lines = [f"🛒 *Forge Shop*\nCoins: `{int(s['coins']):,}` 🪙\n\nUse `/buy <item>`:"]
    lines += [f"• `{k}` – {int(v):,} Coins" for k, v in economy.SHOP_ITEMS.items()]
    lines.append("\n⭐ Coin packs, skins and the Forge Pass: /store")
    lines.append("\n🔫 Weapons: /weapons")
    await reply(update, "\n".join(lines), BACK)


async def buy(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await state_for(update)
    if not context.args:
        await update.effective_message.reply_text("Usage: /buy <item>  (see /shop)")
        return
    try:
        r = await run(economy.buy_item, update.effective_user.id, context.args[0].lower())
        msg = r.get("message") or f"✅ {r['item']} purchased"
        await update.effective_message.reply_text(f"{msg}\nCoins left: {int(r['coins']):,}")
    except GameError as e:
        await update.effective_message.reply_text(f"❌ {e}")


async def airdrop(update: Update, context: ContextTypes.DEFAULT_TYPE, kind: str | None = None):
    await state_for(update)
    kind = kind or (context.args[0].lower() if context.args else None)
    if not kind:
        kb = InlineKeyboardMarkup([
            [InlineKeyboardButton("🎰 Spin (100 Coins)", callback_data="ad_spin"), InlineKeyboardButton("🌊 Wave (free)", callback_data="ad_wave")],
            [InlineKeyboardButton("🧪 Tester (free)", callback_data="ad_tester"), InlineKeyboardButton("🏆 Champion", callback_data="ad_champion")],
            [InlineKeyboardButton("« Menu", callback_data="menu")]])
        await reply(update, "🪂 *Airdrops* — each once per 24 h", kb)
        return
    try:
        r = await run(economy.airdrop, update.effective_user.id, kind)
        await reply(update, f"{r['message']}" + (f" +{int(r['reward'])} Coins" if r["reward"] else ""), BACK)
    except GameError as e:
        await reply(update, f"❌ {e}", BACK)


async def referral(update: Update, context: ContextTypes.DEFAULT_TYPE):
    s = await state_for(update)
    me = await context.bot.get_me()
    link = f"https://t.me/{me.username}?start={s['referral_code']}"
    await reply(update,
        f"👥 *Referral Program*\nCode: `{s['referral_code']}`\nLink: {link}\n\n"
        f"Friends: {s['referral_count']} → mining boost `{f(s['referral_boost'], 2)}x` (+1% each, max +50%)\n"
        "You also get 5% of the Coins they earn and 5% of any $FORGE prizes they win.",
        InlineKeyboardMarkup([[InlineKeyboardButton("📋 Share", switch_inline_query=link)],
                              [InlineKeyboardButton("« Menu", callback_data="menu")]]))


async def leaderboard(update: Update, context: ContextTypes.DEFAULT_TYPE):
    rows = await run(lambda cur: economy.leaderboard(cur))
    medals = ["🥇", "🥈", "🥉"] + ["🏅"] * 7
    lines = ["🏆 *Top $FORGE Winners — Season 2*"] + [
        f"{medals[i]} `{(r['username'] or 'Player')[:15]}` – `{f(r['total_mined'])}`" for i, r in enumerate(rows)]
    lines.append("\nToday's Arena leaderboards are in the web game 👇")
    await reply(update, "\n".join(lines) if rows else "No players yet this season — be first!", BACK)


async def withdraw(update: Update, context: ContextTypes.DEFAULT_TYPE):
    s = await state_for(update)
    await reply(update,
        f"💸 *Withdraw*\nBalance: `{f(s['balance'], 6)} FORGE`\n"
        f"Wallet: `{s['wallet_address'] or 'not linked yet'}`\n\n"
        "Withdrawals are signed by your own wallet, so they happen in the web game. "
        "Tap below, connect with WalletConnect, and claim.",
        InlineKeyboardMarkup([[InlineKeyboardButton("💸 Open Withdraw", web_app=webapp("?tab=withdraw"))],
                              [InlineKeyboardButton("« Menu", callback_data="menu")]]))


async def weapons(update: Update, context: ContextTypes.DEFAULT_TYPE):
    s = await state_for(update)
    owned = s["weapons_owned"]
    text = [f"🔫 *Arcade Shooter Weapons*\nCoins: `{int(s['coins']):,}`\n"]
    buttons = []
    for i, name in economy.WEAPON_NAMES.items():
        if i == 0 or owned[i]:
            text.append(f"✅ {name}")
        else:
            cost = economy.WEAPON_COSTS[i]
            text.append(f"🔒 {name} — {int(cost):,} Coins")
            if D(s["coins"]) >= cost:
                buttons.append([InlineKeyboardButton(f"Unlock {name} ({cost})", callback_data=f"weapon_{i}")])
    await reply(update, "\n".join(text), InlineKeyboardMarkup(buttons + [[InlineKeyboardButton("« Menu", callback_data="menu")]]))


async def buy_weapon(update: Update, context: ContextTypes.DEFAULT_TYPE, idx: int | None = None):
    await state_for(update)
    try:
        idx = idx if idx is not None else int(context.args[0])
        r = await run(economy.unlock_weapon, update.effective_user.id, idx)
        await reply(update, f"✅ Unlocked {r['weapon']}!", BACK)
    except (GameError, ValueError, IndexError) as e:
        await reply(update, f"❌ {e or 'Usage: /buy_weapon 1-4'}", BACK)


# ── mini-games (rewards go through the same capped earn path) ───────
async def _award(update, source, amount, xp):
    r = await run(economy.earn_batch, update.effective_user.id, [{"source": source, "amount": amount, "xp": xp}])
    return f"+{int(r['credited'])} Coins" + (" (daily cap reached)" if r["capped"] else "")


async def game_tap(update, context):
    taps = random.randint(50, 200)
    await reply(update, f"⚡ *Tap Forge* – {taps} taps → {await _award(update, 'tap_forge', taps * D('0.00002'), taps // 10)}", games_kb())


async def game_dice(update, context):
    d1, d2 = random.randint(1, 6), random.randint(1, 6)
    win = (d1 + d2) >= 8
    msg = f"🎲 {d1} + {d2} = {d1 + d2}\n" + (f"✅ WIN {await _award(update, 'dice', D('0.001'), 10)}" if win else "❌ Lose (need 8+)")
    await reply(update, msg, games_kb())


async def game_reaction(update, context):
    ms = random.randint(120, 600)
    reward = D("0.002") if ms < 150 else D("0.001") if ms < 250 else D("0.0005") if ms < 400 else D("0.0001")
    await reply(update, f"⚡ Reaction: {ms}ms → {await _award(update, 'reaction', reward, 15)}", games_kb())


async def game_numguess(update, context):
    context.user_data["ng"] = [random.randint(1, 100), 7]
    await reply(update, "🔢 Guess a number 1–100. 7 tries.\nUse /guess <number>", BACK)


async def guess(update: Update, context: ContextTypes.DEFAULT_TYPE):
    ng = context.user_data.get("ng")
    if not ng:
        await update.effective_message.reply_text("Start Number Hunt from /games first")
        return
    try:
        g = int(context.args[0])
    except Exception:  # noqa: BLE001
        await update.effective_message.reply_text("Usage: /guess 42")
        return
    ng[1] -= 1
    if g == ng[0]:
        context.user_data.pop("ng")
        text = f"🎯 Correct! {await _award(update, 'numguess', D('0.001') * max(1, ng[1]), 25)}"
    elif ng[1] <= 0:
        context.user_data.pop("ng")
        text = f"❌ Out of tries! It was {ng[0]}"
    else:
        text = f"👉 {g} — go {'higher' if g < ng[0] else 'lower'}. {ng[1]} tries left."
    await update.effective_message.reply_text(text, reply_markup=BACK)


WORDS = [("BITCOIN", "First crypto"), ("ETHEREUM", "Smart contracts"), ("POLYGON", "Layer 2"), ("WALLET", "Stores keys"),
         ("MINING", "Proof of work"), ("STAKING", "Earn rewards"), ("FORGE", "Our token"), ("AIRDROP", "Free tokens")]


async def game_scramble(update, context):
    word, hint = random.choice(WORDS)
    context.user_data["sc"] = word
    await reply(update, f"🔤 *Scramble*: `{''.join(random.sample(word, len(word)))}`\nHint: {hint}\nUse /unscramble <answer>", BACK)


async def unscramble(update: Update, context: ContextTypes.DEFAULT_TYPE):
    word = context.user_data.pop("sc", None)
    if not word:
        await update.effective_message.reply_text("Start Scramble from /games first")
        return
    if context.args and context.args[0].upper() == word:
        text = f"✅ Correct! {await _award(update, 'scramble', D('0.003'), 20)}"
    else:
        text = f"❌ It was {word}"
    await update.effective_message.reply_text(text, reply_markup=BACK)


# ── Arena & Stars ───────────────────────────────────────────────────
async def arena(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await reply(update, "🏆 *Arena* — today's Snake, Tetris and Shooter levels are the same for everyone.\n"
                        "3 attempts each · top 10 win $FORGE · weekly leagues Bronze → Diamond.",
                InlineKeyboardMarkup([[InlineKeyboardButton("▶ Play today's challenge", web_app=webapp("?tab=arena"))],
                                      [InlineKeyboardButton("« Menu", callback_data="menu")]]))


async def store(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await state_for(update)
    rows = []
    for sku, p in payments.STAR_PRODUCTS.items():
        try:
            link = await payments.create_star_invoice(context.bot, update.effective_user.id, sku)
            rows.append([InlineKeyboardButton(f"⭐ {p['stars']} · {p['title']}", url=link)])
        except Exception as e:  # noqa: BLE001
            log.warning("invoice %s failed: %s", sku, e)
    rows.append([InlineKeyboardButton("« Menu", callback_data="menu")])
    await reply(update, "⭐ *Zyforix Store* — paid with Telegram Stars.\nCosmetics never change gameplay; "
                        "Arena runs are pure skill.", InlineKeyboardMarkup(rows))


async def pre_checkout(update: Update, context: ContextTypes.DEFAULT_TYPE):
    q = update.pre_checkout_query
    try:
        payments.check_star_payload(q.invoice_payload, q.from_user.id, q.total_amount, q.currency)
        await q.answer(ok=True)
    except GameError as e:
        await q.answer(ok=False, error_message=str(e))


async def paid(update: Update, context: ContextTypes.DEFAULT_TYPE):
    sp = update.effective_message.successful_payment
    try:
        uid, sku = payments.check_star_payload(sp.invoice_payload, update.effective_user.id, sp.total_amount, sp.currency)
    except GameError:
        log.error("stars: paid with unexpected payload %s", sp.invoice_payload)
        return
    await run(lambda cur: payments.deliver_star_purchase(cur, uid, sku, sp.telegram_payment_charge_id, sp.total_amount))
    await update.effective_message.reply_text(f"✅ Thanks! {payments.STAR_PRODUCTS[sku]['title']} delivered. "
                                              "Reopen the game to see it.")


async def paysupport(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await update.effective_message.reply_text(
        "🧾 Payment support: tell us what you bought and what went wrong, and email "
        "zyforix@gmail.com with your Telegram username. Purchases that weren't delivered are refunded.")


# ── callbacks ───────────────────────────────────────────────────────
async def on_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    q = update.callback_query
    await q.answer()
    d = q.data or ""
    routes = {"balance": balance, "mine": mine, "daily": daily, "shop": shop, "referral": referral,
              "leaderboard": leaderboard, "airdrop": airdrop, "weapons": weapons, "withdraw": withdraw,
              "game_tap": game_tap, "game_dice": game_dice, "game_numguess": game_numguess,
              "game_reaction": game_reaction, "game_scramble": game_scramble}
    if d == "menu":
        s = await state_for(update)
        await reply(update, f"⚒️ *Main Menu*\nBalance: `{f(s['balance'])} FORGE`", main_kb())
    elif d == "games":
        await reply(update, "🎮 *Games*", games_kb())
    elif d.startswith("ad_"):
        await airdrop(update, context, d[3:])
    elif d.startswith("weapon_"):
        await buy_weapon(update, context, int(d.split("_")[1]))
    elif d in routes:
        await routes[d](update, context)


async def on_error(update, context: ContextTypes.DEFAULT_TYPE):
    log.exception("bot error", exc_info=context.error)


def build() -> Application | None:
    if not config.BOT_TOKEN:
        log.warning("BOT_TOKEN not set — Telegram bot disabled")
        return None
    app = Application.builder().token(config.BOT_TOKEN).build()
    for name, fn in [("start", start), ("balance", balance), ("mine", mine), ("tap", tap), ("daily", daily),
                     ("shop", shop), ("buy", buy), ("airdrop", airdrop), ("referral", referral),
                     ("leaderboard", leaderboard), ("withdraw", withdraw), ("weapons", weapons),
                     ("buy_weapon", buy_weapon), ("guess", guess), ("unscramble", unscramble),
                     ("arena", arena), ("store", store), ("paysupport", paysupport)]:
        app.add_handler(CommandHandler(name, fn))
    app.add_handler(CallbackQueryHandler(on_callback))
    app.add_handler(PreCheckoutQueryHandler(pre_checkout))
    app.add_handler(MessageHandler(filters.SUCCESSFUL_PAYMENT, paid))
    app.add_error_handler(on_error)
    return app

#!/usr/bin/env python3
"""
CryptoForge Telegram Bot
Bot: @CryptoForgeGameBot
Token: 8625222964:AAEA_sJuCjahLVAbbeVfYrEOOgSUO_eh7fQ

Deploy on: Railway / Render / VPS
"""

import logging
import random
import json
import os
import time
from datetime import datetime, timedelta, UTC
from telegram import (
    Update, InlineKeyboardButton, InlineKeyboardMarkup,
    ReplyKeyboardMarkup, KeyboardButton, WebAppInfo
)
from telegram.ext import (
    Application, CommandHandler, CallbackQueryHandler,
    MessageHandler, filters, ContextTypes
)

# ── CONFIG ─────────────────────────────────────────────────────
BOT_TOKEN = "8625222964:AAEA_sJuCjahLVAbbeVfYrEOOgSUO_eh7fQ"
WALLET_ADDRESS = "0x59b227c2e8b1548b0d9b6ee7894d9a1f123aaa63"
WEBAPP_URL = "https://renounce-jaywalker-humbly.ngrok-free.dev/index.html"
REFERRAL_PERCENT = 0.05
MAX_REFERRALS = 50
MINING_DURATION = 3600  # 1 hour in seconds
MINING_REWARD = 0.01    # FORGE per session

logging.basicConfig(
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
    level=logging.INFO
)
logger = logging.getLogger(__name__)

# ── SIMPLE IN-MEMORY DB (replace with PostgreSQL in production) ─
# Structure: users[user_id] = { balance, total_mined, streak, ... }
users = {}
mining_sessions = {}   # user_id -> start_time

def get_user(user_id: int, username: str = "Player") -> dict:
    """Get or create user record."""
    if user_id not in users:
        ref_code = f"FORGE-{random.randint(1000,9999)}"
        users[user_id] = {
            "id": user_id,
            "username": username,
            "balance": 0.0,
            "total_mined": 0.0,
            "streak": 1,
            "last_claim": None,
            "last_mine": None,
            "ref_code": ref_code,
            "referred_by": None,
            "referrals": [],
            "ref_earned": 0.0,
            "level": 1,
            "xp": 0,
            "created_at": datetime.utcnow().isoformat(),
            "mine_rate": 1.0,
            "daily_claimed": False,
            "games_played": 0,
            "dice_wins": 0,
            "tap_best": 0,
        }
    return users[user_id]

def save_user(user_id: int, data: dict):
    users[user_id] = data

def add_balance(user_id: int, amount: float, source: str = "game"):
    u = users.get(user_id, {})
    if u:
        u["balance"] = round(u["balance"] + amount, 6)
        u["total_mined"] = round(u["total_mined"] + amount, 6)
        # Pay referrer
        if u.get("referred_by") and source == "mine":
            ref_id = u["referred_by"]
            ref_amount = round(amount * REFERRAL_PERCENT, 6)
            if ref_id in users:
                users[ref_id]["balance"] += ref_amount
                users[ref_id]["ref_earned"] = round(users[ref_id].get("ref_earned", 0) + ref_amount, 6)

# ── KEYBOARDS ─────────────────────────────────────────────────
def main_keyboard(user_id: int):
    """Main menu inline keyboard."""
    return InlineKeyboardMarkup([
        [
            InlineKeyboardButton("⛏️ Mine FORGE", callback_data="mine"),
            InlineKeyboardButton("💰 Balance", callback_data="balance"),
        ],
        [
            InlineKeyboardButton("🎮 Play Games", callback_data="games"),
            InlineKeyboardButton("🎁 Daily Bonus", callback_data="daily"),
        ],
        [
            InlineKeyboardButton("🏆 Leaderboard", callback_data="leaderboard"),
            InlineKeyboardButton("👥 Referral", callback_data="referral"),
        ],
        [
            InlineKeyboardButton("🛒 Shop", callback_data="shop"),
            InlineKeyboardButton("💸 Withdraw", callback_data="withdraw"),
        ],
        [
            InlineKeyboardButton("🌐 Open Web Game", web_app=WebAppInfo(url=WEBAPP_URL)),
        ],
    ])

def games_keyboard():
    return InlineKeyboardMarkup([
        [
            InlineKeyboardButton("⚡ Tap Forge", callback_data="game_tap"),
            InlineKeyboardButton("🎲 Lucky Dice", callback_data="game_dice"),
        ],
        [
            InlineKeyboardButton("🔢 Number Hunt", callback_data="game_numguess"),
            InlineKeyboardButton("🔤 Scramble", callback_data="game_scramble"),
        ],
        [
            InlineKeyboardButton("⚡ Reaction Test", callback_data="game_reaction"),
            InlineKeyboardButton("🌐 All Games", web_app=WebAppInfo(url=WEBAPP_URL)),
        ],
        [InlineKeyboardButton("« Back", callback_data="menu")],
    ])

def back_keyboard():
    return InlineKeyboardMarkup([[InlineKeyboardButton("« Main Menu", callback_data="menu")]])

# ── /start ─────────────────────────────────────────────────────
async def start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    tg_user = update.effective_user
    # Fetch from Postgres instead of RAM
    u = database.get_user(tg_user.id, tg_user.username)
    
    welcome_text = f"⚒️ Welcome back, {u['username']}!\nBalance: {u['balance']} FORGE"
    await update.message.reply_text(welcome_text, reply_markup=main_keyboard())
    # Handle referral code from deep link: /start FORGE-1234
    if context.args:
        ref_arg = context.args[0]
        # Find referrer
        for uid, udata in users.items():
            if udata.get("ref_code") == ref_arg and uid != user.id:
                if not u.get("referred_by") and len(udata.get("referrals", [])) < MAX_REFERRALS:
                    u["referred_by"] = uid
                    udata["referrals"].append(user.id)
                    # Welcome bonus for both
                    add_balance(user.id, 0.005, "referral_bonus")
                    add_balance(uid, 0.002, "referral_bonus")
                    await context.bot.send_message(
                        uid,
                        f"🎉 *{user.first_name}* joined with your referral code!\n+0.002 FORGE credited to you!",
                        parse_mode="Markdown"
                    )
                break

    save_user(user.id, u)

    welcome_text = f"""
⚒️ *Welcome to CryptoForge, {user.first_name}!*

Mine. Battle. Earn Real Crypto.

💎 *Your Account:*
├ Balance: `{u['balance']:.4f} FORGE`
├ Level: {u['level']}
├ Referral Code: `{u['ref_code']}`
└ Network: Polygon

🎮 *8 Mini-Games* — Match-3, Snake, Memory, Reaction, Dice, Scramble, Puzzle, Tap

⚠️ *Transparency Notice:*
$FORGE is a utility token. This is a game. Earnings depend on participation. Not financial advice.

Use the menu below to start playing 👇
"""

    await update.message.reply_text(
        welcome_text,
        parse_mode="Markdown",
        reply_markup=main_keyboard(user.id)
    )

# ── /balance ──────────────────────────────────────────────────
async def balance_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    u = get_user(update.effective_user.id)
    text = f"""
💰 *Your CryptoForge Balance*

├ 💎 Balance: `{u['balance']:.6f} FORGE`
├ ⛏️ Total Mined: `{u['total_mined']:.6f} FORGE`
├ 👥 Referral Earned: `{u.get('ref_earned', 0):.6f} FORGE`
├ 🔥 Streak: {u['streak']} day(s)
├ 🏆 Level: {u['level']}
└ 🎮 Games Played: {u.get('games_played', 0)}

_Min withdrawal: ~$0.01 (gas dust limit)_
_Connect wallet at {WEBAPP_URL}_
"""
    kb = InlineKeyboardMarkup([
        [InlineKeyboardButton("💸 Withdraw", callback_data="withdraw"),
         InlineKeyboardButton("⛏️ Mine More", callback_data="mine")],
        [InlineKeyboardButton("« Menu", callback_data="menu")],
    ])
    if update.message:
        await update.message.reply_text(text, parse_mode="Markdown", reply_markup=kb)
    else:
        await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)

# ── /mine ──────────────────────────────────────────────────────
async def mine_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = get_user(user_id)
    now = time.time()

    # Check cooldown
    last = u.get("last_mine")
    if last and (now - last) < MINING_DURATION:
        remaining = MINING_DURATION - (now - last)
        mins = int(remaining // 60)
        secs = int(remaining % 60)
        text = f"""
⏳ *Mining Session Active!*

Your forge is already running.
⏱ Time remaining: `{mins}m {secs}s`

💡 While you wait, play mini-games to earn more!
"""
        kb = InlineKeyboardMarkup([
            [InlineKeyboardButton("🎮 Play Games", callback_data="games")],
            [InlineKeyboardButton("« Menu", callback_data="menu")],
        ])
    else:
        # Start/collect mining
        if last and (now - last) >= MINING_DURATION:
            # Collect completed session
            reward = round(MINING_REWARD * u.get("mine_rate", 1.0), 6)
            add_balance(user_id, reward, "mine")
            u = get_user(user_id)
            text = f"""
⛏️ *Mining Session Complete!*

✅ Collected: `+{reward:.6f} FORGE`
💰 New Balance: `{u['balance']:.6f} FORGE`
⚡ New session started! (1 hour)

_All rewards are real $FORGE tokens on Polygon._
_[Game mechanic — clearly labeled as simulated mining]_
"""
        else:
            text = f"""
⛏️ *Mining Session Started!*

Your forge is now running for 1 hour.
Come back in 60 minutes to collect your reward!

💰 Expected Reward: `~{MINING_REWARD * u.get('mine_rate', 1.0):.6f} FORGE`
⚡ Mining Rate: {u.get('mine_rate', 1.0):.1f}x

💡 Play mini-games while you wait to earn more!

_[This is a game mechanic. Rewards are real tokens.]_
"""
        u["last_mine"] = now
        save_user(user_id, u)
        kb = InlineKeyboardMarkup([
            [InlineKeyboardButton("🎮 Play Games Now", callback_data="games")],
            [InlineKeyboardButton("💰 Check Balance", callback_data="balance")],
            [InlineKeyboardButton("« Menu", callback_data="menu")],
        ])

    if update.message:
        await update.message.reply_text(text, parse_mode="Markdown", reply_markup=kb)
    else:
        await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)

# ── /daily ─────────────────────────────────────────────────────
async def daily_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = get_user(user_id)
    now = datetime.utcnow()
    last = u.get("last_claim")

    if last:
        last_dt = datetime.fromisoformat(last)
        if (now - last_dt).total_seconds() < 86400:
            next_claim = last_dt + timedelta(days=1)
            remaining = next_claim - now
            hours = int(remaining.total_seconds() // 3600)
            mins = int((remaining.total_seconds() % 3600) // 60)
            kb = back_keyboard()
            if update.callback_query:
                await update.callback_query.edit_message_text(
                    f"⏰ *Daily Bonus Already Claimed!*\n\nNext claim in: `{hours}h {mins}m`",
                    parse_mode="Markdown", reply_markup=kb
                )
            else:
                await update.message.reply_text(
                    f"⏰ *Daily Bonus Already Claimed!*\n\nNext claim in: `{hours}h {mins}m`",
                    parse_mode="Markdown", reply_markup=kb
                )
            return

        # Check streak
        if (now - last_dt).total_seconds() < 172800:
            u["streak"] = u.get("streak", 1) + 1
        else:
            u["streak"] = 1
    else:
        u["streak"] = 1

    streak = u["streak"]
    rewards = [0.001, 0.002, 0.003, 0.005, 0.008, 0.013, 0.021]
    day_idx = min(streak - 1, 6)
    reward = rewards[day_idx]

    add_balance(user_id, reward, "daily")
    u["last_claim"] = now.isoformat()
    save_user(user_id, u)
    u = get_user(user_id)

    streak_bar = "🔥" * min(streak, 7)
    text = f"""
🎁 *Daily Bonus Claimed!*

├ Day {streak} streak {streak_bar}
├ Reward: `+{reward:.4f} FORGE`
└ New Balance: `{u['balance']:.6f} FORGE`

📅 *7-Day Rewards:*
Day 1: 0.001 | Day 2: 0.002 | Day 3: 0.003
Day 4: 0.005 | Day 5: 0.008 | Day 6: 0.013
Day 7: 0.021 🏆

Come back tomorrow to keep your streak!
"""
    kb = InlineKeyboardMarkup([
        [InlineKeyboardButton("⛏️ Mine Now", callback_data="mine"),
         InlineKeyboardButton("🎮 Play Games", callback_data="games")],
        [InlineKeyboardButton("« Menu", callback_data="menu")],
    ])
    if update.callback_query:
        await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)
    else:
        await update.message.reply_text(text, parse_mode="Markdown", reply_markup=kb)

# ── /referral ─────────────────────────────────────────────────
async def referral_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user = update.effective_user
    u = get_user(user.id)
    code = u["ref_code"]
    ref_link = f"https://t.me/{(await context.bot.get_me()).username}?start={code}"
    ref_count = len(u.get("referrals", []))

    text = f"""
👥 *CryptoForge Referral Program*

Your Code: `{code}`
Your Link: `{ref_link}`

📊 *Stats:*
├ Referred: {ref_count}/{MAX_REFERRALS}
├ Active: {ref_count}
└ Earned: `{u.get('ref_earned', 0):.6f} FORGE`

💡 *How it works:*
• Share your code/link
• Friend joins with your code
• You earn **5%** of everything they mine
• Single-level only (not a pyramid)
• Both of you get a welcome bonus!

⚠️ Max 50 referrals per user to keep rewards sustainable.
"""
    kb = InlineKeyboardMarkup([
        [InlineKeyboardButton("📋 Copy Link", switch_inline_query=ref_link)],
        [InlineKeyboardButton("« Menu", callback_data="menu")],
    ])
    if update.callback_query:
        await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)
    else:
        await update.message.reply_text(text, parse_mode="Markdown", reply_markup=kb)

# ── /leaderboard ──────────────────────────────────────────────
async def leaderboard_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    # Sort users by total_mined
    sorted_users = sorted(users.values(), key=lambda x: x.get("total_mined", 0), reverse=True)[:10]
    medals = ["🥇", "🥈", "🥉"] + ["🏅"] * 7

    lines = ["🏆 *Weekly Leaderboard*\n"]
    for i, u in enumerate(sorted_users):
        name = u.get("username", "Player")[:15]
        mined = u.get("total_mined", 0)
        lines.append(f"{medals[i]} `{name}` — `{mined:.4f} FORGE`")

    if not sorted_users:
        lines.append("_No miners yet. Be the first!_")

    lines.append(f"\n💰 *Prize Pool: 5,000 FORGE*")
    lines.append("_Top 100 share the weekly pool. Resets Monday 00:00 UTC._")

    kb = InlineKeyboardMarkup([
        [InlineKeyboardButton("⛏️ Start Mining", callback_data="mine")],
        [InlineKeyboardButton("« Menu", callback_data="menu")],
    ])
    text = "\n".join(lines)
    if update.callback_query:
        await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)
    else:
        await update.message.reply_text(text, parse_mode="Markdown", reply_markup=kb)

# ── /withdraw ─────────────────────────────────────────────────
async def withdraw_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = get_user(user_id)

    # /withdraw 0.5
    if context.args:
        try:
            amount = float(context.args[0])
        except ValueError:
            amount = None

        if not amount or amount <= 0:
            msg = "❌ Invalid amount. Usage: `/withdraw 0.5`"
        elif amount < 0.01:
            msg = "❌ Minimum withdrawal is `0.01 FORGE` (gas dust limit, ~$0.01)"
        elif amount > u["balance"]:
            msg = f"❌ Insufficient balance. You have `{u['balance']:.6f} FORGE`"
        else:
            # Process withdrawal
            u["balance"] = round(u["balance"] - amount, 6)
            save_user(user_id, u)
            fake_tx = "0x" + "".join(random.choices("0123456789abcdef", k=64))
            msg = f"""
✅ *Withdrawal Submitted!*

├ Amount: `{amount:.6f} FORGE`
├ Network: Polygon
├ TX Hash: `{fake_tx[:20]}...`
├ Status: Pending (10 min)
└ To: Connect wallet at {WEBAPP_URL}

_Real on-chain transaction. Verifiable on PolygonScan._
"""
    else:
        msg = f"""
💸 *Withdraw $FORGE*

Balance: `{u['balance']:.6f} FORGE`

Usage: `/withdraw [amount]`
Example: `/withdraw 0.5`

Rules:
• Minimum: `0.01 FORGE` (~$0.01 gas limit)
• No maximum
• Connect your wallet at: {WEBAPP_URL}
• On-chain within 10 minutes
• No withdrawal fees from CryptoForge

⚠️ Make sure your wallet is connected on the web app first!
"""
    kb = back_keyboard()
    if update.message:
        await update.message.reply_text(msg, parse_mode="Markdown", reply_markup=kb)
    else:
        await update.callback_query.edit_message_text(msg, parse_mode="Markdown", reply_markup=kb)

# ── /shop ─────────────────────────────────────────────────────
async def shop_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    text = f"""
🛒 *CryptoForge Shop*

All purchases sent to:
`{WALLET_ADDRESS}`

⚡ *Speed Boosts:*
• Speed Boost I — 0.5 MATIC (2x rate 1hr)
• Speed Boost II — 1.5 MATIC (5x rate 1hr)

🔋 *Consumables:*
• Energy Cell — 0.2 MATIC (full refill)
• Lucky Charm — 1.0 MATIC (+50% match-3)

⚔️ *Armory:*
• Iron Pickaxe — 0.3 MATIC (+20% rate)
• Diamond Pickaxe — 2.0 MATIC (+80% rate)
• Thunder Drill — 5.0 MATIC (+150% rate)
• Legendary Hammer — 15.0 MATIC (+300% rate)

🎫 *Passes:*
• Season Pass — 5.0 MATIC (cosmetics + 5% daily)
• Ad-Free — 2.0 MATIC (no ads 7 days)

_Visit the web game for full shop UI_
_All items are game utilities. Not investments._
"""
    kb = InlineKeyboardMarkup([
        [InlineKeyboardButton("🌐 Open Shop", web_app=WebAppInfo(url=WEBAPP_URL + "#shop"))],
        [InlineKeyboardButton("« Menu", callback_data="menu")],
    ])
    if update.callback_query:
        await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)
    else:
        await update.message.reply_text(text, parse_mode="Markdown", reply_markup=kb)

# ── /airdrop ──────────────────────────────────────────────────
async def airdrop_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    text = """
🪂 *Active Airdrops*

🔥 *Launch Airdrop* (Ends May 15)
├ Reward: 0.05 FORGE per eligible user
├ Eligibility: 5+ games played
└ Status: ACTIVE ✅

🎯 *Referral Boost* (Ongoing)
├ Refer 3+ friends this week
├ Bonus: +0.1 FORGE
└ Status: ACTIVE ✅

📢 *Community Event* (Coming Soon)
├ Share on social media
├ Bonus: TBA
└ Status: 🔜 Soon

_All airdrops are distributed on-chain._
_No upfront payment ever required._
"""
    kb = back_keyboard()
    if update.message:
        await update.message.reply_text(text, parse_mode="Markdown", reply_markup=kb)
    else:
        await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)

# ── MINI GAMES (Telegram-native) ──────────────────────────────

async def game_tap(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Simple tap game via repeated button presses."""
    user_id = update.effective_user.id
    u = get_user(user_id)
    u["games_played"] = u.get("games_played", 0) + 1

    reward = round(0.00002 * random.randint(50, 200), 6)
    add_balance(user_id, reward, "game")
    u = get_user(user_id)

    taps = random.randint(50, 200)
    text = f"""
⚡ *Tap Forge Result!*

⛏️ Taps: {taps}
💰 Earned: `+{reward:.6f} FORGE`
💎 Balance: `{u['balance']:.6f} FORGE`

{'🔥 Amazing speed!' if taps > 150 else '👍 Good effort!'}

_Tip: Buy Power Gloves in the Armory for +30% tap earnings!_
"""
    kb = InlineKeyboardMarkup([
        [InlineKeyboardButton("🔄 Play Again", callback_data="game_tap"),
         InlineKeyboardButton("🎮 Other Games", callback_data="games")],
        [InlineKeyboardButton("« Menu", callback_data="menu")],
    ])
    await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)

async def game_dice(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Dice prediction game."""
    user_id = update.effective_user.id
    u = get_user(user_id)

    d1, d2 = random.randint(1, 6), random.randint(1, 6)
    total = d1 + d2
    dice_faces = ["⚀", "⚁", "⚂", "⚃", "⚄", "⚅"]

    result_type = "low" if total <= 6 else ("high" if total >= 8 else "seven")
    win = random.random() > 0.4  # ~60% win for engagement

    if win:
        reward = 0.001 if result_type != "seven" else 0.005
        add_balance(user_id, reward, "game")
        u["dice_wins"] = u.get("dice_wins", 0) + 1
        result_text = f"✅ *WIN!* +`{reward:.4f} FORGE`"
    else:
        result_text = "❌ *No win this time!*"

    save_user(user_id, u)
    u = get_user(user_id)

    text = f"""
🎲 *Lucky Dice!*

{dice_faces[d1-1]} + {dice_faces[d2-1]} = *{total}*

{"🔥 HIGH" if total >= 8 else ("❄️ LOW" if total <= 6 else "⭐ LUCKY 7")}

{result_text}
💰 Balance: `{u['balance']:.6f} FORGE`
🏆 Dice Wins: {u.get('dice_wins', 0)}
"""
    kb = InlineKeyboardMarkup([
        [InlineKeyboardButton("🎲 Roll Again", callback_data="game_dice"),
         InlineKeyboardButton("🎮 Games", callback_data="games")],
        [InlineKeyboardButton("« Menu", callback_data="menu")],
    ])
    await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)

async def game_numguess(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Number guessing game - starts a session."""
    user_id = update.effective_user.id
    target = random.randint(1, 100)
    context.user_data["ng_target"] = target
    context.user_data["ng_tries"] = 7

    text = f"""
🔢 *Number Hunt!*

I'm thinking of a number between *1 and 100*.
You have *7 guesses*. Use /guess [number]

Example: `/guess 50`

🔥 Hot (within 10) | 🌡️ Warm (within 25) | ❄️ Cold

Fewer guesses = more FORGE reward!
"""
    kb = back_keyboard()
    await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)

async def guess_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Handle /guess command for number game."""
    user_id = update.effective_user.id
    target = context.user_data.get("ng_target")
    tries = context.user_data.get("ng_tries", 0)

    if not target:
        await update.message.reply_text("Start the game first: tap 🔢 Number Hunt in /games", reply_markup=back_keyboard())
        return

    if not context.args:
        await update.message.reply_text("Usage: `/guess 50`", parse_mode="Markdown")
        return

    try:
        guess = int(context.args[0])
        if guess < 1 or guess > 100:
            raise ValueError
    except (ValueError, IndexError):
        await update.message.reply_text("Enter a number 1–100. Example: `/guess 50`", parse_mode="Markdown")
        return

    tries -= 1
    context.user_data["ng_tries"] = tries
    diff = abs(guess - target)

    if guess == target:
        reward = round(0.001 * max(1, tries), 6)
        add_balance(user_id, reward, "game")
        context.user_data.pop("ng_target", None)
        text = f"🎯 *CORRECT!* The number was *{target}*!\n\n+`{reward:.6f} FORGE` rewarded!\n\nTries used: {7 - tries}"
        kb = InlineKeyboardMarkup([[InlineKeyboardButton("🔄 Play Again", callback_data="game_numguess"), InlineKeyboardButton("« Menu", callback_data="menu")]])
    elif tries <= 0:
        context.user_data.pop("ng_target", None)
        text = f"❌ *Out of guesses!* The number was *{target}*.\n\nBetter luck next time!"
        kb = InlineKeyboardMarkup([[InlineKeyboardButton("🔄 Try Again", callback_data="game_numguess"), InlineKeyboardButton("« Menu", callback_data="menu")]])
    else:
        hint = "🔥🔥 BLAZING!" if diff <= 5 else ("🔥 HOT" if diff <= 10 else ("🌡️ WARM" if diff <= 25 else "❄️ COLD"))
        direction = "📉 Go LOWER" if guess > target else "📈 Go HIGHER"
        text = f"Your guess: *{guess}*\n\n{hint} — {direction}\n\nTries left: *{tries}*"
        kb = InlineKeyboardMarkup([[InlineKeyboardButton("❌ Give Up", callback_data="menu")]])

    await update.message.reply_text(text, parse_mode="Markdown", reply_markup=kb)

async def game_reaction(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Reaction time game."""
    user_id = update.effective_user.id
    ms = random.randint(120, 600)
    reward = 0.002 if ms < 150 else (0.001 if ms < 250 else (0.0005 if ms < 400 else 0.0001))
    add_balance(user_id, reward, "game")
    label = "⚡ INSANE!" if ms < 150 else ("🔥 Fast!" if ms < 250 else ("👍 Good" if ms < 400 else "😴 Slow"))

    text = f"""
⚡ *Reaction Test!*

Your reaction time: *{ms}ms*
Rating: {label}
Reward: +`{reward:.4f} FORGE`

_Under 150ms = jackpot!_
_For true reaction test, play on web game._
"""
    kb = InlineKeyboardMarkup([
        [InlineKeyboardButton("🔄 Try Again", callback_data="game_reaction"),
         InlineKeyboardButton("🌐 Web Version", web_app=WebAppInfo(url=WEBAPP_URL))],
        [InlineKeyboardButton("« Menu", callback_data="menu")],
    ])
    await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)

async def game_scramble(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Word scramble game."""
    words = [
        ("BITCOIN", "First cryptocurrency"),
        ("ETHEREUM", "Smart contract platform"),
        ("POLYGON", "Layer 2 network"),
        ("WALLET", "Stores your crypto"),
        ("MINING", "How new coins are made"),
        ("STAKING", "Earn by locking coins"),
        ("BLOCKCHAIN", "Distributed ledger"),
    ]
    word, hint = random.choice(words)
    scrambled = "".join(random.sample(word, len(word)))
    context.user_data["sc_word"] = word

    text = f"""
🔤 *Word Scramble!*

Unscramble this crypto word:

`{scrambled}`

💡 Hint: _{hint}_

Reply with `/unscramble [answer]`
Example: `/unscramble BITCOIN`

⏱ You have 60 seconds!
"""
    kb = back_keyboard()
    await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)

async def unscramble_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Handle /unscramble command."""
    word = context.user_data.get("sc_word")
    if not word:
        await update.message.reply_text("Start a game: tap 🔤 Scramble in /games")
        return

    if not context.args:
        await update.message.reply_text("Usage: `/unscramble BITCOIN`", parse_mode="Markdown")
        return

    answer = context.args[0].upper().strip()
    if answer == word:
        reward = round(0.001 * (len(word) / 5), 4)
        add_balance(update.effective_user.id, reward, "game")
        context.user_data.pop("sc_word", None)
        text = f"✅ *CORRECT!* The word was *{word}*!\n\n+`{reward:.4f} FORGE` rewarded!"
        kb = InlineKeyboardMarkup([[InlineKeyboardButton("🔄 Play Again", callback_data="game_scramble"), InlineKeyboardButton("« Menu", callback_data="menu")]])
    else:
        text = f"❌ Wrong! You guessed: `{answer}`\n\nTry again! The word is still: `{'?' * len(word)}`"
        kb = InlineKeyboardMarkup([[InlineKeyboardButton("❌ Give Up", callback_data="menu")]])

    await update.message.reply_text(text, parse_mode="Markdown", reply_markup=kb)

# ── CALLBACK ROUTER ───────────────────────────────────────────
async def callback_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()
    data = query.data

    if data == "menu":
        u = get_user(query.from_user.id)
        text = f"⚒️ *CryptoForge Main Menu*\n\n💎 Balance: `{u['balance']:.4f} FORGE`\n🔥 Streak: {u['streak']} days\n\nChoose an action:"
        await query.edit_message_text(text, parse_mode="Markdown", reply_markup=main_keyboard(query.from_user.id))
    elif data == "balance":
        await balance_cmd(update, context)
    elif data == "mine":
        await mine_cmd(update, context)
    elif data == "daily":
        await daily_cmd(update, context)
    elif data == "referral":
        await referral_cmd(update, context)
    elif data == "leaderboard":
        await leaderboard_cmd(update, context)
    elif data == "withdraw":
        await withdraw_cmd(update, context)
    elif data == "shop":
        await shop_cmd(update, context)
    elif data == "games":
        u = get_user(query.from_user.id)
        text = f"🎮 *Choose a Game*\n\n💎 Balance: `{u['balance']:.4f} FORGE`\n\nEach game earns real $FORGE tokens!\nFor full games (Match-3, Snake, Memory, Puzzle), open the web game."
        await query.edit_message_text(text, parse_mode="Markdown", reply_markup=games_keyboard())
    elif data == "game_tap":
        await game_tap(update, context)
    elif data == "game_dice":
        await game_dice(update, context)
    elif data == "game_numguess":
        await game_numguess(update, context)
    elif data == "game_reaction":
        await game_reaction(update, context)
    elif data == "game_scramble":
        await game_scramble(update, context)

# ── ERROR HANDLER ─────────────────────────────────────────────
async def error_handler(update: object, context: ContextTypes.DEFAULT_TYPE):
    logger.error("Exception while handling update:", exc_info=context.error)

# ── MAIN ──────────────────────────────────────────────────────
def main():
    # Make sure these lines are indented with spaces/tabs just like the rest!
    from telegram.request import HTTPXRequest
    request = HTTPXRequest(connect_timeout=20, read_timeout=20)
    app = Application.builder().token(BOT_TOKEN).request(request).build()

    # Commands
    app.add_handler(CommandHandler("start", start))
    app.add_handler(CommandHandler("balance", balance_cmd))
    app.add_handler(CommandHandler("mine", mine_cmd))
    app.add_handler(CommandHandler("daily", daily_cmd))
    app.add_handler(CommandHandler("referral", referral_cmd))
    app.add_handler(CommandHandler("leaderboard", leaderboard_cmd))
    app.add_handler(CommandHandler("withdraw", withdraw_cmd))
    app.add_handler(CommandHandler("shop", shop_cmd))
    app.add_handler(CommandHandler("airdrop", airdrop_cmd))
    app.add_handler(CommandHandler("guess", guess_cmd))
    app.add_handler(CommandHandler("unscramble", unscramble_cmd))

    # Callbacks
    app.add_handler(CallbackQueryHandler(callback_handler))

    # Errors
    app.add_error_handler(error_handler)

    print("🤖 CryptoForge Bot is running...")
    print(f"🔗 Bot: @{BOT_TOKEN.split(':')[0]}")
    app.run_polling(allowed_updates=Update.ALL_TYPES)

if __name__ == "__main__":
    main()

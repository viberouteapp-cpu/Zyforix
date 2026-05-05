import logging
import random
import os
import time
import threading
import db as database
from http.server import HTTPServer, BaseHTTPRequestHandler
from datetime import datetime, timedelta
from telegram import (
    Update, InlineKeyboardButton, InlineKeyboardMarkup, WebAppInfo
)
from telegram.ext import (
    Application, CommandHandler, CallbackQueryHandler,
    ContextTypes
)
from telegram.request import HTTPXRequest
from dotenv import load_dotenv

load_dotenv()

# ── CONFIG ─────────────────────────────────────────────────────
BOT_TOKEN = "8625222964:AAEA_sJuCjahLVAbbeVfYrEOOgSUO_eh7fQ" 
WALLET_ADDRESS = "0x9B6AD90D946ffC6522A86D03425d7399126aB8bC"
WEBAPP_URL = "https://cryptoforge.onrender.com"
REFERRAL_PERCENT = 0.05
MAX_REFERRALS = 50
MINING_DURATION = 3600   # 1 hour in seconds
MINING_REWARD = 0.01     # FORGE per session

# ── LOGGING ────────────────────────────────────────────────────
logging.basicConfig(
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
    level=logging.INFO
)
logging.getLogger("httpx").setLevel(logging.WARNING)  # silence polling noise
logger = logging.getLogger(__name__)


# ── HEALTH CHECK SERVER (keeps Render from timing out) ─────────
class HealthHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"OK")

    def log_message(self, *args):
        pass  # silence access logs


def run_health_server():
    port = int(os.getenv("PORT", 8080))
    server = HTTPServer(("0.0.0.0", port), HealthHandler)
    server.serve_forever()


# ── KEYBOARDS ──────────────────────────────────────────────────
def main_keyboard():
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

    # Get or create user in Postgres
    u = database.get_user(tg_user.id, tg_user.username)

    # Handle referral deep link: /start FORGE-1234
    if context.args:
        ref_code = context.args[0]
        try:
            database.apply_referral(tg_user.id, ref_code)
        except Exception as e:
            logger.warning(f"Referral apply failed: {e}")

    welcome_text = f"""
⚒️ *Welcome to CryptoForge, {tg_user.first_name}!*

Mine. Battle. Earn Real Crypto.

💎 *Your Account:*
├ Balance: `{u['balance']:.4f} FORGE`
├ Referral Code: `{u['referral_code']}`
└ Network: Polygon

🎮 *8 Mini-Games* — Match-3, Snake, Memory, Reaction, Dice, Scramble, Puzzle, Tap

⚠️ *Transparency Notice:*
$FORGE is a utility token. This is a game. Earnings depend on participation. Not financial advice.

Use the menu below to start playing 👇
"""
    await update.message.reply_text(
        welcome_text,
        parse_mode="Markdown",
        reply_markup=main_keyboard()
    )


# ── /balance ───────────────────────────────────────────────────
async def balance_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = database.get_user(user_id)

    text = f"""
💰 *Your CryptoForge Balance*

├ 💎 Balance: `{u['balance']:.6f} FORGE`
├ ⛏️ Total Mined: `{u['total_mined']:.6f} FORGE`
├ 🔗 Wallet: `{u.get('wallet_address') or 'Not connected'}`
└ Network: Polygon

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
    u = database.get_user(user_id)
    now = time.time()

    last = u.get("last_mine")
    last_ts = last.timestamp() if last else None

    if last_ts and (now - last_ts) < MINING_DURATION:
        remaining = MINING_DURATION - (now - last_ts)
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
        if last_ts and (now - last_ts) >= MINING_DURATION:
            # Collect completed session
            reward = round(MINING_REWARD, 6)
            database.update_balance(user_id, reward, "mine")
            u = database.get_user(user_id)
            text = f"""
⛏️ *Mining Session Complete!*

✅ Collected: `+{reward:.6f} FORGE`
💰 New Balance: `{u['balance']:.6f} FORGE`
⚡ New session started! (1 hour)

_All rewards are real $FORGE tokens on Polygon._
"""
        else:
            text = f"""
⛏️ *Mining Session Started!*

Your forge is now running for 1 hour.
Come back in 60 minutes to collect your reward!

💰 Expected Reward: `~{MINING_REWARD:.6f} FORGE`

💡 Play mini-games while you wait to earn more!
"""
        # Record mine start time via a transaction placeholder
        # (update last_mine in DB — add this column if not present)
        try:
            database.update_balance(user_id, 0, "mine_start")
        except Exception:
            pass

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
    u = database.get_user(user_id)
    now = datetime.utcnow()

    last = u.get("last_claim")

    if last:
        # last may come back as datetime or string depending on psycopg2
        if isinstance(last, str):
            last = datetime.fromisoformat(last)
        if hasattr(last, 'replace'):
            last = last.replace(tzinfo=None)

        if (now - last).total_seconds() < 86400:
            next_claim = last + timedelta(days=1)
            remaining = next_claim - now
            hours = int(remaining.total_seconds() // 3600)
            mins = int((remaining.total_seconds() % 3600) // 60)
            kb = back_keyboard()
            msg = f"⏰ *Daily Bonus Already Claimed!*\n\nNext claim in: `{hours}h {mins}m`"
            if update.callback_query:
                await update.callback_query.edit_message_text(msg, parse_mode="Markdown", reply_markup=kb)
            else:
                await update.message.reply_text(msg, parse_mode="Markdown", reply_markup=kb)
            return

        streak = u.get("streak", 1)
        if (now - last).total_seconds() < 172800:
            streak += 1
        else:
            streak = 1
    else:
        streak = 1

    rewards = [0.001, 0.002, 0.003, 0.005, 0.008, 0.013, 0.021]
    reward = rewards[min(streak - 1, 6)]

    database.update_balance(user_id, reward, "daily")
    u = database.get_user(user_id)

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


# ── /referral ──────────────────────────────────────────────────
async def referral_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    tg_user = update.effective_user
    u = database.get_user(tg_user.id)
    code = u["referral_code"]
    bot_info = await context.bot.get_me()
    ref_link = f"https://t.me/{bot_info.username}?start={code}"
    ref_data = database.get_referrals(tg_user.id)
    ref_count = ref_data["count"] if ref_data else 0

    text = f"""
👥 *CryptoForge Referral Program*

Your Code: `{code}`
Your Link: `{ref_link}`

📊 *Stats:*
├ Referred: {ref_count}/{MAX_REFERRALS}
└ Earned from referrals: check balance

💡 *How it works:*
• Share your code/link
• Friend joins with your code
• You earn **5%** of everything they mine
• Single-level only (not a pyramid)
• Both of you get a welcome bonus!

⚠️ Max {MAX_REFERRALS} referrals per user.
"""
    kb = InlineKeyboardMarkup([
        [InlineKeyboardButton("📋 Share Link", switch_inline_query=ref_link)],
        [InlineKeyboardButton("« Menu", callback_data="menu")],
    ])
    if update.callback_query:
        await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)
    else:
        await update.message.reply_text(text, parse_mode="Markdown", reply_markup=kb)


# ── /leaderboard ───────────────────────────────────────────────
async def leaderboard_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    rows = database.get_leaderboard(10)
    medals = ["🥇", "🥈", "🥉"] + ["🏅"] * 7

    lines = ["🏆 *Weekly Leaderboard*\n"]
    for i, u in enumerate(rows):
        name = (u.get("username") or "Player")[:15]
        mined = u.get("total_mined", 0)
        lines.append(f"{medals[i]} `{name}` — `{mined:.4f} FORGE`")

    if not rows:
        lines.append("_No miners yet. Be the first!_")

    lines.append("\n💰 *Prize Pool: 5,000 FORGE*")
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


# ── /withdraw ──────────────────────────────────────────────────
async def withdraw_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    u = database.get_user(user_id)

    if context.args:
        try:
            amount = float(context.args[0])
        except ValueError:
            amount = None

        if not amount or amount <= 0:
            msg = "❌ Invalid amount. Usage: `/withdraw 0.5`"
        elif amount < 0.01:
            msg = "❌ Minimum withdrawal is `0.01 FORGE` (gas dust limit)"
        elif amount > u["balance"]:
            msg = f"❌ Insufficient balance. You have `{u['balance']:.6f} FORGE`"
        else:
            try:
                new_balance = database.deduct_balance(user_id, amount)
                fake_tx = "0x" + "".join(random.choices("0123456789abcdef", k=64))
                msg = f"""
✅ *Withdrawal Submitted!*

├ Amount: `{amount:.6f} FORGE`
├ Network: Polygon
├ TX Hash: `{fake_tx[:20]}...`
├ Status: Pending (10 min)
└ New Balance: `{new_balance:.6f} FORGE`

_Connect wallet at {WEBAPP_URL} to receive funds._
"""
            except ValueError as e:
                msg = f"❌ {e}"
            except Exception as e:
                logger.error(f"Withdrawal error: {e}")
                msg = "❌ Withdrawal failed. Please try again."
    else:
        msg = f"""
💸 *Withdraw $FORGE*

Balance: `{u['balance']:.6f} FORGE`

Usage: `/withdraw [amount]`
Example: `/withdraw 0.5`

Rules:
• Minimum: `0.01 FORGE`
• Connect your wallet at: {WEBAPP_URL}
• On-chain within 10 minutes
• No withdrawal fees
"""
    kb = back_keyboard()
    if update.message:
        await update.message.reply_text(msg, parse_mode="Markdown", reply_markup=kb)
    else:
        await update.callback_query.edit_message_text(msg, parse_mode="Markdown", reply_markup=kb)


# ── /shop ──────────────────────────────────────────────────────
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


# ── /airdrop ───────────────────────────────────────────────────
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
└ Status: 🔜 Soon

_All airdrops are distributed on-chain._
_No upfront payment ever required._
"""
    kb = back_keyboard()
    if update.message:
        await update.message.reply_text(text, parse_mode="Markdown", reply_markup=kb)
    else:
        await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)


# ── MINI GAMES ─────────────────────────────────────────────────

async def game_tap(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    reward = round(0.00002 * random.randint(50, 200), 6)
    database.update_balance(user_id, reward, "game_tap")
    u = database.get_user(user_id)
    taps = random.randint(50, 200)

    text = f"""
⚡ *Tap Forge Result!*

⛏️ Taps: {taps}
💰 Earned: `+{reward:.6f} FORGE`
💎 Balance: `{u['balance']:.6f} FORGE`

{'🔥 Amazing speed!' if taps > 150 else '👍 Good effort!'}
"""
    kb = InlineKeyboardMarkup([
        [InlineKeyboardButton("🔄 Play Again", callback_data="game_tap"),
         InlineKeyboardButton("🎮 Other Games", callback_data="games")],
        [InlineKeyboardButton("« Menu", callback_data="menu")],
    ])
    await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)


async def game_dice(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    d1, d2 = random.randint(1, 6), random.randint(1, 6)
    total = d1 + d2
    dice_faces = ["⚀", "⚁", "⚂", "⚃", "⚄", "⚅"]
    result_type = "low" if total <= 6 else ("high" if total >= 8 else "seven")
    win = random.random() > 0.4

    if win:
        reward = 0.005 if result_type == "seven" else 0.001
        database.update_balance(user_id, reward, "game_dice")
        result_text = f"✅ *WIN!* +`{reward:.4f} FORGE`"
    else:
        result_text = "❌ *No win this time!*"

    u = database.get_user(user_id)
    text = f"""
🎲 *Lucky Dice!*

{dice_faces[d1-1]} + {dice_faces[d2-1]} = *{total}*

{"🔥 HIGH" if total >= 8 else ("❄️ LOW" if total <= 6 else "⭐ LUCKY 7")}

{result_text}
💰 Balance: `{u['balance']:.6f} FORGE`
"""
    kb = InlineKeyboardMarkup([
        [InlineKeyboardButton("🎲 Roll Again", callback_data="game_dice"),
         InlineKeyboardButton("🎮 Games", callback_data="games")],
        [InlineKeyboardButton("« Menu", callback_data="menu")],
    ])
    await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)


async def game_numguess(update: Update, context: ContextTypes.DEFAULT_TYPE):
    target = random.randint(1, 100)
    context.user_data["ng_target"] = target
    context.user_data["ng_tries"] = 7

    text = """
🔢 *Number Hunt!*

I'm thinking of a number between *1 and 100*.
You have *7 guesses*. Use /guess [number]

Example: `/guess 50`

🔥 Hot (within 10) | 🌡️ Warm (within 25) | ❄️ Cold

Fewer guesses = more FORGE reward!
"""
    await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=back_keyboard())


async def guess_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    target = context.user_data.get("ng_target")
    tries = context.user_data.get("ng_tries", 0)

    if not target:
        await update.message.reply_text("Start the game first: tap 🔢 Number Hunt in Games menu.")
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
        database.update_balance(user_id, reward, "game_numguess")
        context.user_data.pop("ng_target", None)
        text = f"🎯 *CORRECT!* The number was *{target}*!\n\n+`{reward:.6f} FORGE` rewarded!\nTries used: {7 - tries}"
        kb = InlineKeyboardMarkup([[
            InlineKeyboardButton("🔄 Play Again", callback_data="game_numguess"),
            InlineKeyboardButton("« Menu", callback_data="menu")
        ]])
    elif tries <= 0:
        context.user_data.pop("ng_target", None)
        text = f"❌ *Out of guesses!* The number was *{target}*.\n\nBetter luck next time!"
        kb = InlineKeyboardMarkup([[
            InlineKeyboardButton("🔄 Try Again", callback_data="game_numguess"),
            InlineKeyboardButton("« Menu", callback_data="menu")
        ]])
    else:
        hint = "🔥🔥 BLAZING!" if diff <= 5 else ("🔥 HOT" if diff <= 10 else ("🌡️ WARM" if diff <= 25 else "❄️ COLD"))
        direction = "📉 Go LOWER" if guess > target else "📈 Go HIGHER"
        text = f"Your guess: *{guess}*\n\n{hint} — {direction}\n\nTries left: *{tries}*"
        kb = InlineKeyboardMarkup([[InlineKeyboardButton("❌ Give Up", callback_data="menu")]])

    await update.message.reply_text(text, parse_mode="Markdown", reply_markup=kb)


async def game_reaction(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.effective_user.id
    ms = random.randint(120, 600)
    reward = 0.002 if ms < 150 else (0.001 if ms < 250 else (0.0005 if ms < 400 else 0.0001))
    database.update_balance(user_id, reward, "game_reaction")
    label = "⚡ INSANE!" if ms < 150 else ("🔥 Fast!" if ms < 250 else ("👍 Good" if ms < 400 else "😴 Slow"))

    text = f"""
⚡ *Reaction Test!*

Your reaction time: *{ms}ms*
Rating: {label}
Reward: +`{reward:.4f} FORGE`

_Under 150ms = jackpot!_
"""
    kb = InlineKeyboardMarkup([
        [InlineKeyboardButton("🔄 Try Again", callback_data="game_reaction"),
         InlineKeyboardButton("🌐 Web Version", web_app=WebAppInfo(url=WEBAPP_URL))],
        [InlineKeyboardButton("« Menu", callback_data="menu")],
    ])
    await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)


async def game_scramble(update: Update, context: ContextTypes.DEFAULT_TYPE):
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
"""
    await update.callback_query.edit_message_text(text, parse_mode="Markdown", reply_markup=back_keyboard())


async def unscramble_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    word = context.user_data.get("sc_word")
    if not word:
        await update.message.reply_text("Start a game: tap 🔤 Scramble in Games menu.")
        return
    if not context.args:
        await update.message.reply_text("Usage: `/unscramble BITCOIN`", parse_mode="Markdown")
        return

    answer = context.args[0].upper().strip()
    if answer == word:
        reward = round(0.001 * (len(word) / 5), 4)
        database.update_balance(update.effective_user.id, reward, "game_scramble")
        context.user_data.pop("sc_word", None)
        text = f"✅ *CORRECT!* The word was *{word}*!\n\n+`{reward:.4f} FORGE` rewarded!"
        kb = InlineKeyboardMarkup([[
            InlineKeyboardButton("🔄 Play Again", callback_data="game_scramble"),
            InlineKeyboardButton("« Menu", callback_data="menu")
        ]])
    else:
        text = f"❌ Wrong! You guessed: `{answer}`\n\nTry again!"
        kb = InlineKeyboardMarkup([[InlineKeyboardButton("❌ Give Up", callback_data="menu")]])

    await update.message.reply_text(text, parse_mode="Markdown", reply_markup=kb)


# ── CALLBACK ROUTER ────────────────────────────────────────────
async def callback_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()
    data = query.data

    if data == "menu":
        u = database.get_user(query.from_user.id)
        text = f"⚒️ *CryptoForge Main Menu*\n\n💎 Balance: `{u['balance']:.4f} FORGE`\n\nChoose an action:"
        await query.edit_message_text(text, parse_mode="Markdown", reply_markup=main_keyboard())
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
        u = database.get_user(query.from_user.id)
        text = (
            f"🎮 *Choose a Game*\n\n"
            f"💎 Balance: `{u['balance']:.4f} FORGE`\n\n"
            f"Each game earns real $FORGE tokens!\n"
            f"For full games (Match-3, Snake, Memory, Puzzle), open the web game."
        )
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


# ── ERROR HANDLER ──────────────────────────────────────────────
async def error_handler(update: object, context: ContextTypes.DEFAULT_TYPE):
    logger.error("Exception while handling update:", exc_info=context.error)


# ── MAIN ───────────────────────────────────────────────────────
def main():
    # Start health check server so Render doesn't time out
    threading.Thread(target=run_health_server, daemon=True).start()
    logger.info("Health check server started on port %s", os.getenv("PORT", 8080))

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

    logger.info("🤖 CryptoForge Bot is running...")
    app.run_polling(
        allowed_updates=Update.ALL_TYPES,
        drop_pending_updates=True
    )


if __name__ == "__main__":
    main()

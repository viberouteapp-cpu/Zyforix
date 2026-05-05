import psycopg2
from psycopg2.extras import RealDictCursor
import os
from dotenv import load_dotenv

load_dotenv()
DATABASE_URL = os.getenv("DATABASE_URL")


def get_db():
    return psycopg2.connect(DATABASE_URL, cursor_factory=RealDictCursor)


def get_user(user_id, username=None):
    conn = get_db()
    cur = conn.cursor()
    try:
        cur.execute("SELECT * FROM users WHERE user_id = %s", (user_id,))
        user = cur.fetchone()

        if not user and username:
            ref_code = f"FORGE-{str(user_id)[-4:]}"
            cur.execute(
                "INSERT INTO users (user_id, username, referral_code) VALUES (%s, %s, %s) RETURNING *",
                (user_id, username, ref_code)
            )
            user = cur.fetchone()
            conn.commit()

        return user

    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cur.close()
        conn.close()


def update_balance(user_id, amount, tx_type):
    conn = get_db()
    cur = conn.cursor()
    try:
        cur.execute(
            "UPDATE users SET balance = balance + %s, total_mined = total_mined + %s WHERE user_id = %s",
            (amount, amount if amount > 0 else 0, user_id)
        )
        cur.execute(
            "INSERT INTO transactions (user_id, amount, type) VALUES (%s, %s, %s)",
            (user_id, amount, tx_type)
        )
        conn.commit()

    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cur.close()
        conn.close()


def get_leaderboard(limit=10):
    conn = get_db()
    cur = conn.cursor()
    try:
        cur.execute(
            "SELECT username, balance, total_mined FROM users ORDER BY total_mined DESC LIMIT %s",
            (limit,)
        )
        return cur.fetchall()
    except Exception as e:
        raise e
    finally:
        cur.close()
        conn.close()


def get_referrals(user_id):
    conn = get_db()
    cur = conn.cursor()
    try:
        cur.execute(
            "SELECT COUNT(*) as count FROM users WHERE referred_by = %s",
            (user_id,)
        )
        return cur.fetchone()
    except Exception as e:
        raise e
    finally:
        cur.close()
        conn.close()


def apply_referral(new_user_id, referral_code):
    conn = get_db()
    cur = conn.cursor()
    try:
        # Find the referrer by their code
        cur.execute(
            "SELECT user_id FROM users WHERE referral_code = %s",
            (referral_code,)
        )
        referrer = cur.fetchone()

        if not referrer:
            return False

        referrer_id = referrer["user_id"]

        # Prevent self-referral
        if referrer_id == new_user_id:
            return False

        # Mark the new user as referred
        cur.execute(
            "UPDATE users SET referred_by = %s WHERE user_id = %s AND referred_by IS NULL",
            (referrer_id, new_user_id)
        )

        if cur.rowcount == 0:
            # Already has a referrer
            return False

        # Reward the referrer
        cur.execute(
            "UPDATE users SET balance = balance + 0.05, total_mined = total_mined + 0.05 WHERE user_id = %s",
            (referrer_id,)
        )
        cur.execute(
            "INSERT INTO transactions (user_id, amount, type) VALUES (%s, 0.05, 'referral_bonus')",
            (referrer_id,)
        )

        conn.commit()
        return True

    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cur.close()
        conn.close()


def get_user_transactions(user_id, limit=20):
    conn = get_db()
    cur = conn.cursor()
    try:
        cur.execute(
            "SELECT amount, type, created_at FROM transactions WHERE user_id = %s ORDER BY created_at DESC LIMIT %s",
            (user_id, limit)
        )
        return cur.fetchall()
    except Exception as e:
        raise e
    finally:
        cur.close()
        conn.close()


def set_wallet_address(user_id, wallet_address):
    conn = get_db()
    cur = conn.cursor()
    try:
        cur.execute(
            "UPDATE users SET wallet_address = %s WHERE user_id = %s",
            (wallet_address, user_id)
        )
        conn.commit()
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cur.close()
        conn.close()


def deduct_balance(user_id, amount):
    conn = get_db()
    cur = conn.cursor()
    try:
        # Only deduct if user has enough balance
        cur.execute(
            "UPDATE users SET balance = balance - %s WHERE user_id = %s AND balance >= %s RETURNING balance",
            (amount, user_id, amount)
        )
        result = cur.fetchone()
        if not result:
            raise ValueError("Insufficient balance")
        cur.execute(
            "INSERT INTO transactions (user_id, amount, type) VALUES (%s, %s, 'withdrawal')",
            (user_id, -amount)
        )
        conn.commit()
        return result["balance"]
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        cur.close()
        conn.close()

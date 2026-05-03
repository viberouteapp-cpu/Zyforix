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
    cur.execute("SELECT * FROM users WHERE user_id = %s", (user_id,))
    user = cur.fetchone()
    
    if not user and username:
        # Create new user if they don't exist
        ref_code = f"FORGE-{str(user_id)[-4:]}"
        cur.execute(
            "INSERT INTO users (user_id, username, referral_code) VALUES (%s, %s, %s) RETURNING *",
            (user_id, username, ref_code)
        )
        user = cur.fetchone()
        conn.commit()
    
    cur.close()
    conn.close()
    return user

def update_balance(user_id, amount, tx_type):
    conn = get_db()
    cur = conn.cursor()
    try:
        # Update user balance
        cur.execute(
            "UPDATE users SET balance = balance + %s, total_mined = total_mined + %s WHERE user_id = %s",
            (amount, amount if amount > 0 else 0, user_id)
        )
        # Record transaction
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
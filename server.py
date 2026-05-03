# Inside server.py
from database import get_db

@app.post("/api/sign-claim")
async def sign_claim(request: ClaimRequest):
    conn = get_db()
    cur = conn.cursor()
    
    # --- REAL DATABASE CHECK ---
    cur.execute("SELECT balance FROM users WHERE user_id = %s", (request.user_id,))
    result = cur.fetchone()
    
    if not result or result['balance'] < request.amount:
        raise HTTPException(status_code=400, detail="Insufficient balance in database")

    # If check passes, deduct from DB first
    try:
        cur.execute("UPDATE users SET balance = balance - %s WHERE user_id = %s", 
                    (request.amount, request.user_id))
        conn.commit()
    except:
        conn.rollback()
        raise HTTPException(status_code=500, detail="Database update failed")
    finally:
        cur.close()
        conn.close()

    # --- NOW SIGN THE BLOCKCHAIN MESSAGE ---
    # (Same signing code as before...)
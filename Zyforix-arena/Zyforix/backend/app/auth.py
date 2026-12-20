"""Who is calling? Telegram Mini App login, wallet sign-in, and session tokens.

Before v2 the API trusted any `user_id` in the request body, so anyone could act
as anyone. Now every state-changing endpoint needs a session token, and a token
is only issued after a cryptographic proof:

* Telegram: the Mini App's `initData` string, HMAC-signed by Telegram with the bot token.
* Wallet:   a `personal_sign` signature over a one-time nonce message.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qsl

import jwt
from eth_account import Account
from eth_account.messages import encode_defunct
from fastapi import Depends, Header, HTTPException

from . import config, db


class AuthError(Exception):
    pass


# ── Telegram ────────────────────────────────────────────────────────
def verify_telegram_init_data(init_data: str, bot_token: str | None = None,
                              max_age: int | None = None, now: float | None = None) -> dict:
    """Validate Telegram WebApp initData. Returns the `user` dict on success."""
    bot_token = bot_token or config.BOT_TOKEN
    max_age = config.TELEGRAM_INITDATA_MAX_AGE if max_age is None else max_age
    if not bot_token:
        raise AuthError("Telegram login not configured")
    pairs = dict(parse_qsl(init_data, keep_blank_values=True, strict_parsing=False))
    received_hash = pairs.pop("hash", None)
    if not received_hash:
        raise AuthError("Missing hash")
    pairs.pop("signature", None)  # newer third-party signature field; not part of the HMAC check
    check_string = "\n".join(f"{k}={v}" for k, v in sorted(pairs.items()))
    secret = hmac.new(b"WebAppData", bot_token.encode(), hashlib.sha256).digest()
    expected = hmac.new(secret, check_string.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, received_hash):
        raise AuthError("Bad Telegram signature")
    auth_date = int(pairs.get("auth_date", "0"))
    if (now or time.time()) - auth_date > max_age:
        raise AuthError("Telegram login expired, reopen the app")
    try:
        user = json.loads(pairs["user"])
        int(user["id"])
    except Exception as e:  # noqa: BLE001
        raise AuthError("No user in initData") from e
    return user


# ── wallet sign-in ──────────────────────────────────────────────────
def normalize_address(addr: str) -> str:
    addr = (addr or "").strip()
    if not (addr.startswith("0x") and len(addr) == 42):
        raise AuthError("Invalid wallet address")
    try:
        int(addr[2:], 16)
    except ValueError as e:
        raise AuthError("Invalid wallet address") from e
    return addr.lower()


def issue_nonce(address: str, purpose: str = "login") -> str:
    address = normalize_address(address)
    nonce = secrets.token_hex(16)
    issued = datetime.now(timezone.utc)
    action = "link this wallet to your Telegram account" if purpose == "link" else "sign in"
    message = (
        f"Zyforix wants you to {action}.\n\n"
        f"Address: {address}\n"
        f"Chain ID: {config.CHAIN_ID}\n"
        f"Nonce: {nonce}\n"
        f"Issued At: {issued.strftime('%Y-%m-%dT%H:%M:%SZ')}\n\n"
        "Signing only proves you own this wallet. It is free and does not move any funds."
    )
    with db.tx() as cur:
        cur.execute(
            """INSERT INTO auth_nonces (address, nonce, message, expires_at)
               VALUES (%s, %s, %s, %s)
               ON CONFLICT (address) DO UPDATE
               SET nonce = EXCLUDED.nonce, message = EXCLUDED.message, expires_at = EXCLUDED.expires_at""",
            (address, nonce, message, issued + timedelta(minutes=10)),
        )
    return message


def verify_wallet_signature(address: str, signature: str) -> str:
    """Consumes the stored nonce; returns the lower-case address if the signature matches."""
    address = normalize_address(address)
    with db.tx() as cur:
        cur.execute("DELETE FROM auth_nonces WHERE address = %s RETURNING message, expires_at", (address,))
        row = cur.fetchone()
    if not row:
        raise AuthError("No pending sign-in for this wallet; request a new message")
    if row["expires_at"] < datetime.now(timezone.utc):
        raise AuthError("Sign-in message expired; try again")
    try:
        recovered = Account.recover_message(encode_defunct(text=row["message"]), signature=signature)
    except Exception as e:  # noqa: BLE001
        raise AuthError("Unreadable signature") from e
    if recovered.lower() != address:
        raise AuthError("Signature does not match wallet")
    return address


# ── session tokens ──────────────────────────────────────────────────
def make_token(user_id: int, kind: str) -> str:
    now = int(time.time())
    return jwt.encode(
        {"sub": str(user_id), "kind": kind, "iat": now, "exp": now + config.SESSION_TTL_SECONDS},
        config.SESSION_SECRET, algorithm="HS256",
    )


def read_token(token: str) -> dict:
    try:
        data = jwt.decode(token, config.SESSION_SECRET, algorithms=["HS256"])
        return {"user_id": int(data["sub"]), "kind": data["kind"]}
    except Exception as e:  # noqa: BLE001
        raise AuthError("Session expired, please reconnect") from e


def current_user(authorization: str = Header(default="")) -> dict:
    """FastAPI dependency: requires `Authorization: Bearer <token>`."""
    if not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "Sign in first")
    try:
        return read_token(authorization[7:].strip())
    except AuthError as e:
        raise HTTPException(401, str(e)) from e


CurrentUser = Depends(current_user)

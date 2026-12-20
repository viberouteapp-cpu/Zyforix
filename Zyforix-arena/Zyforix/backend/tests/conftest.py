import hashlib
import hmac
import json
import os
import time
from urllib.parse import urlencode

import psycopg
import pytest

TEST_DB = os.environ.get("TEST_DATABASE_URL", "postgresql://postgres@/zyforix_test?host=/tmp&port=5433")
BOT_TOKEN = "123456:TEST_TOKEN"
SIGNER_KEY = "0x" + "11" * 32
CONTRACT = "0x" + "ab" * 20

os.environ.update({
    "DATABASE_URL": TEST_DB, "SESSION_SECRET": "test-secret-" + "x" * 32, "BOT_TOKEN": "",
    "SIGNING_PRIVATE_KEY": SIGNER_KEY, "REWARDS_CONTRACT_ADDRESS": CONTRACT, "ENV": "development",
    "DAILY_EARN_CAP": "3", "MINUTE_EARN_CAP": "0.5", "MIN_WITHDRAW": "0.01",
})


def _admin():
    return psycopg.connect(TEST_DB.replace("/zyforix_test", "/postgres"), autocommit=True)


@pytest.fixture()
def fresh_db():
    with _admin() as c:
        c.execute("DROP DATABASE IF EXISTS zyforix_test WITH (FORCE)")
        c.execute("CREATE DATABASE zyforix_test")
    from app import db
    db.close()
    yield TEST_DB
    db.close()


@pytest.fixture()
def client(fresh_db):
    from fastapi.testclient import TestClient
    from app.main import app
    from app import api
    api._hits.clear()
    from app import economy
    economy._minute.clear()
    with TestClient(app) as c:
        yield c


def tg_init_data(user_id=777, username="alice", bot_token=BOT_TOKEN, auth_date=None):
    fields = {"auth_date": str(auth_date or int(time.time())), "query_id": "AAH",
              "user": json.dumps({"id": user_id, "first_name": "Alice", "username": username}, separators=(",", ":"))}
    check = "\n".join(f"{k}={v}" for k, v in sorted(fields.items()))
    secret = hmac.new(b"WebAppData", bot_token.encode(), hashlib.sha256).digest()
    fields["hash"] = hmac.new(secret, check.encode(), hashlib.sha256).hexdigest()
    return urlencode(fields)

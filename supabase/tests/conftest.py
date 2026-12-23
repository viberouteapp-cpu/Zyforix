import re
"""Black-box tests for the Supabase Edge Function, run against a live local `deno serve`.

    pip install pytest httpx psycopg[binary] eth-account py-mini-racer
    # Postgres on 127.0.0.1:5433 (user postgres, trust auth), Deno on PATH
    pytest supabase/tests

A stub server stands in for the Telegram Bot API and the Polygon RPC.
"""
import hashlib
import hmac
import json
import os
import socket
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlencode

import httpx
import psycopg
import pytest

ROOT = Path(__file__).resolve().parents[2]
PG = os.environ.get("TEST_PG", "postgresql://postgres@127.0.0.1:5433")
DBNAME = "zyforix_ts"
DB = f"{PG}/{DBNAME}"
API_PORT, STUB_PORT = 8788, 8799
BOT_TOKEN = "123456:TEST_TOKEN"
SIGNER_KEY = "0x" + "11" * 32
CONTRACT = "0x" + "ab" * 20
SESSION_SECRET = "test-secret-" + "x" * 32
WEBHOOK_SECRET = "hook-secret"

STUB = {"claimed": False, "tg": [], "stripe": [], "paystack": [], "ps_tx": {}}


class _Stub(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, out, code=200):
        data = json.dumps(out).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _stripe(self, method, form):
        """The handful of Stripe API calls a plan change makes."""
        STUB["stripe"].append((method, self.path.split("?")[0], form))
        p = self.path.split("?")[0]
        if p == "/v1/products" and method == "POST":
            return self._send({"id": "prod_test_" + str(len(STUB["stripe"])), "object": "product"})
        m = re.match(r"^/v1/subscriptions/([\w]+)$", p)
        if m:
            sub = {"id": m.group(1), "object": "subscription", "customer": "cus_test", "status": "active",
                   "current_period_end": int(time.time()) + 30 * 86400,
                   "items": {"object": "list", "data": [{"id": "si_test", "object": "subscription_item"}]}}
            return self._send(sub)
        return self._send({"error": {"type": "invalid_request_error", "message": "not stubbed"}}, 404)

    def _paystack(self, method, body):
        """Paystack API: initialize, verify and refund."""
        p = self.path.split("?")[0][3:]
        STUB["paystack"].append((method, p, body))
        if p == "/transaction/initialize":
            return self._send({"status": True, "data": {"authorization_url": "https://checkout.paystack.com/x", "access_code": "ac", "reference": body["reference"]}})
        if p.startswith("/transaction/verify/"):
            tx = STUB["ps_tx"].get(p.rsplit("/", 1)[-1])
            return self._send({"status": True, "data": tx}) if tx else self._send({"status": False, "message": "Transaction reference not found"}, 400)
        if p == "/refund":
            return self._send({"status": True, "data": {"status": "pending", "transaction": {"reference": body["transaction"]}}})
        self._send({"status": False, "message": "not stubbed"}, 404)

    def do_GET(self):
        if self.path.startswith("/v1/"):
            return self._stripe("GET", {})
        if self.path.startswith("/ps/"):
            return self._paystack("GET", {})
        self._send({}, 404)

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}"
        if self.path.startswith("/ps/"):
            return self._paystack("POST", json.loads(raw or b"{}"))
        if self.path.startswith("/v1/"):
            from urllib.parse import parse_qs
            return self._stripe("POST", {k: v[0] for k, v in parse_qs(raw.decode()).items()})
        body = json.loads(raw)
        if self.path.startswith("/bot"):
            method = self.path.rsplit("/", 1)[-1]
            STUB["tg"].append((method, body))
            result = {"createInvoiceLink": "https://t.me/$invoice-test",
                      "getMe": {"id": 777, "username": "ZyforixGameBot"},
                      "getChat": {"id": -100123, "title": "ZyforixGame", "type": "channel"},
                      "getChatMember": {"status": "administrator", "can_post_messages": True},
                      "sendMessage": {"message_id": 42}, "sendPhoto": {"message_id": 43}}.get(method, True)
            out = {"ok": True, "result": result}
        else:  # JSON-RPC
            c = STUB["claimed"]
            out = {"jsonrpc": "2.0", "id": 1, "error": {"message": "rpc down"}} if c == "error" else \
                  {"jsonrpc": "2.0", "id": 1, "result": "0x" + ("1" if c else "0").rjust(64, "0")}
        data = json.dumps(out).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def _wait(port, timeout=120):
    end = time.time() + timeout
    while time.time() < end:
        try:
            socket.create_connection(("127.0.0.1", port), 0.5).close()
            return
        except OSError:
            time.sleep(0.3)
    raise RuntimeError(f"port {port} never opened")


@pytest.fixture(scope="session")
def server():
    with psycopg.connect(f"{PG}/postgres", autocommit=True) as c:
        c.execute(f"DROP DATABASE IF EXISTS {DBNAME} WITH (FORCE)")
        c.execute(f"CREATE DATABASE {DBNAME}")
    # pg_cron/pg_net exist on Supabase but not in a plain local Postgres → skip the schedule migration
    mig = [m for m in sorted((ROOT / "supabase" / "migrations").glob("*.sql")) if "cron" not in m.name]
    with psycopg.connect(DB, autocommit=True) as c:
        for m in mig:
            c.execute(m.read_text())
    stub = ThreadingHTTPServer(("127.0.0.1", STUB_PORT), _Stub)
    threading.Thread(target=stub.serve_forever, daemon=True).start()
    env = {**os.environ, "DATABASE_URL": DB, "SESSION_SECRET": SESSION_SECRET, "BOT_TOKEN": BOT_TOKEN,
           "TELEGRAM_WEBHOOK_SECRET": WEBHOOK_SECRET, "TELEGRAM_API": f"http://127.0.0.1:{STUB_PORT}",
           "SIGNING_PRIVATE_KEY": SIGNER_KEY, "REWARDS_CONTRACT_ADDRESS": CONTRACT, "CHAIN_ID": "80002",
           "RPC_URL": f"http://127.0.0.1:{STUB_PORT}/rpc", "ENV": "development", "ADMIN_TOKEN": "adm",
           "STRIPE_WEBHOOK_SECRET": "whsec_test", "STRIPE_SECRET_KEY": "sk_test_fake",
           "STRIPE_API_BASE": f"http://127.0.0.1:{STUB_PORT}",
           "PAYSTACK_SECRET_KEY": "sk_test_paystack", "PAYSTACK_WEBHOOK_SECRET": "whsec_paystack_test",
           "PAYSTACK_API": f"http://127.0.0.1:{STUB_PORT}/ps", "WEEKLY_FORGE_POOL": "3", "MIN_DAILY_PLAYERS": "3",
           "DENO_NO_UPDATE_CHECK": "1", "NO_PROXY": "127.0.0.1,localhost", "no_proxy": "127.0.0.1,localhost"}
    env["PORT"] = str(API_PORT)
    proc = subprocess.Popen(["deno", "run", "--allow-all", str(ROOT / "supabase/functions/api/index.ts")], env=env,
                            stdout=open("/tmp/deno-api.log", "w"), stderr=subprocess.STDOUT)
    try:
        _wait(API_PORT)
        yield f"http://127.0.0.1:{API_PORT}"
    finally:
        proc.terminate()
        stub.shutdown()


def reset_db():
    with psycopg.connect(DB, autocommit=True) as c:
        tables = [r[0] for r in c.execute("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> 'schema_flags'")]
        c.execute("TRUNCATE " + ", ".join(tables) + " CASCADE")


@pytest.fixture()
def client(server):
    reset_db()
    STUB["claimed"] = False
    STUB["tg"].clear()
    STUB["stripe"].clear()
    STUB["paystack"].clear()
    STUB["ps_tx"].clear()
    with httpx.Client(base_url=server, timeout=30, trust_env=False) as c:
        yield c


def sql(query, params=()):
    with psycopg.connect(DB, autocommit=True) as c:
        cur = c.execute(query, params)
        try:
            return cur.fetchall()
        except psycopg.ProgrammingError:
            return None


def tg_init_data(user_id=777, username="alice", bot_token=BOT_TOKEN, auth_date=None):
    # Real Telegram initData also carries `signature` (Ed25519, for third parties); the bot-token HMAC covers it too.
    fields = {"auth_date": str(auth_date or int(time.time())), "query_id": "AAH",
              "signature": "VGhpcy1pcy1hLXRlc3Qtc2lnbmF0dXJlLW5vdC1yZWFsLWRhdGEtMDEyMzQ1Njc4OWFiY2RlZg",
              "user": json.dumps({"id": user_id, "first_name": "Alice", "username": username}, separators=(",", ":"))}
    check = "\n".join(f"{k}={v}" for k, v in sorted(fields.items()))
    secret = hmac.new(b"WebAppData", bot_token.encode(), hashlib.sha256).digest()
    fields["hash"] = hmac.new(secret, check.encode(), hashlib.sha256).hexdigest()
    return urlencode(fields)


def jobs(client, *only):
    r = client.post("/api/jobs/run", json={"only": list(only)}, headers={"X-Jobs-Token": "adm"})
    assert r.status_code == 200, r.text
    return r.json()


def tg_update(client, update):
    return client.post("/api/telegram/webhook", json=update, headers={"X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET})

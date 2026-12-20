"""Postgres connection pool (psycopg 3)."""
from __future__ import annotations

from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

import psycopg
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from . import config

_pool: ConnectionPool | None = None


def _conninfo() -> str:
    url = config.DATABASE_URL
    # Managed Postgres (Render, Neon, Supabase) needs TLS; local dev does not.
    if "sslmode" not in url and not any(h in url for h in ("localhost", "127.0.0.1", "host=/")):
        url += ("&" if "?" in url else "?") + "sslmode=require"
    return url


def pool() -> ConnectionPool:
    global _pool
    if _pool is None:
        _pool = ConnectionPool(
            _conninfo(), min_size=1, max_size=10, open=True,
            kwargs={"row_factory": dict_row, "autocommit": False},
        )
    return _pool


def close() -> None:
    global _pool
    if _pool is not None:
        _pool.close()
        _pool = None


@contextmanager
def tx() -> Iterator[psycopg.Cursor]:
    """One transaction: commits on success, rolls back on any exception."""
    with pool().connection() as conn:
        with conn.transaction():
            with conn.cursor() as cur:
                yield cur


def init_schema() -> None:
    sql = (Path(__file__).parent / "schema.sql").read_text()
    with pool().connection() as conn:
        conn.execute(sql)
        # claimIds must never repeat on-chain, even if this DB is recreated or restored
        # from an old backup while the contract lives on. Start the sequence at "now" in ms.
        seq = conn.execute("SELECT is_called FROM claims_id_seq").fetchone()
        if not seq["is_called"]:
            conn.execute("SELECT setval('claims_id_seq', (extract(epoch from clock_timestamp()) * 1000)::bigint, false)")
        conn.commit()

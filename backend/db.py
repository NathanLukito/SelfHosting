"""SQLite connection handling, WAL setup and migrate-on-start.

One phone, one process, one file. WAL is what makes that safe: readers never
block the writer, so a slow media upload cannot stall the dashboard polling
telemetry every 15 seconds.

Everything here is deliberately boring. There is no ORM, no connection pool and
no migration framework -- schema.sql is replayed on every start and is written
to be idempotent, and ADDED_COLUMNS below covers the one thing CREATE TABLE
IF NOT EXISTS cannot do.
"""

from __future__ import annotations

import math
import os
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

from flask import current_app, g

BACKEND_DIR = Path(__file__).resolve().parent
DEFAULT_DB_PATH = BACKEND_DIR / "blog.db"
SCHEMA_PATH = BACKEND_DIR / "schema.sql"

# Additive migrations for databases created by an older schema.sql.
# (table, column, full column definition). Applied with ALTER TABLE ADD COLUMN
# only when the column is missing, which is the only schema change SQLite does
# cheaply and without rewriting the table.
ADDED_COLUMNS: list[tuple[str, str, str]] = [
    ("posts", "reading_minutes", "INTEGER NOT NULL DEFAULT 1"),
    ("posts", "heart_count", "INTEGER NOT NULL DEFAULT 0"),
    ("posts", "comment_count", "INTEGER NOT NULL DEFAULT 0"),
    ("posts", "view_count", "INTEGER NOT NULL DEFAULT 0"),
    ("media", "thumb_filename", "TEXT"),
    ("media", "original_name", "TEXT NOT NULL DEFAULT ''"),
]


# --------------------------------------------------------------- helpers ----

def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime | None = None) -> str:
    """ISO 8601 UTC with a trailing Z, which is what docs/API.md promises."""
    dt = dt or utcnow()
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def iso_ago(**kwargs) -> str:
    """ISO timestamp for `now - timedelta(**kwargs)`, for rate-limit windows."""
    return iso(utcnow() - timedelta(**kwargs))


def today_utc() -> str:
    return utcnow().strftime("%Y-%m-%d")


def db_path() -> Path:
    env = os.environ.get("DB_PATH", "").strip()
    return Path(env).expanduser() if env else DEFAULT_DB_PATH


# ----------------------------------------------------------- connections ----

def connect(path: Path | str | None = None) -> sqlite3.Connection:
    """Open a tuned connection. Safe to call outside a request context."""
    target = Path(path) if path else db_path()
    target.parent.mkdir(parents=True, exist_ok=True)

    conn = sqlite3.connect(
        str(target),
        timeout=15.0,            # wait on a writer rather than raising 'locked'
        isolation_level="",      # implicit transactions, explicit commit()
    )
    conn.row_factory = sqlite3.Row

    # WAL survives in the file itself, but the rest are per-connection.
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")   # WAL + NORMAL is crash-safe
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 15000")
    conn.execute("PRAGMA temp_store = MEMORY")

    # The trending score needs a power function. SQLite only exposes pow() when
    # it was compiled with SQLITE_ENABLE_MATH_FUNCTIONS, which we cannot count on
    # in Termux, so we always register our own and the SQL always calls that.
    conn.create_function("sh_pow", 2, _sh_pow, deterministic=True)

    return conn


def _sh_pow(base, exponent):
    try:
        return math.pow(float(base), float(exponent))
    except (TypeError, ValueError, OverflowError):
        return None


def get_db() -> sqlite3.Connection:
    """The request-scoped connection. Closed by close_db in teardown."""
    if "db" not in g:
        g.db = connect()
    return g.db


def close_db(exc: BaseException | None = None) -> None:
    conn = g.pop("db", None)
    if conn is None:
        return
    try:
        if exc is None:
            conn.commit()
        else:
            conn.rollback()
    except sqlite3.Error:
        pass
    finally:
        conn.close()


# ------------------------------------------------------------- migration ----

def _columns(conn: sqlite3.Connection, table: str) -> set[str]:
    try:
        rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    except sqlite3.Error:
        return set()
    return {r["name"] for r in rows}


def migrate(conn: sqlite3.Connection) -> None:
    """Replay schema.sql, then add any column a previous version lacked."""
    schema = SCHEMA_PATH.read_text(encoding="utf-8")
    conn.executescript(schema)

    for table, column, definition in ADDED_COLUMNS:
        existing = _columns(conn, table)
        if existing and column not in existing:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")

    conn.execute(
        "INSERT INTO meta (key, value) VALUES ('schema_applied_at', ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (iso(),),
    )
    conn.commit()


def init_app(app) -> None:
    """Wire teardown and run the migration once, at import/boot time."""
    app.teardown_appcontext(close_db)
    conn = connect()
    try:
        migrate(conn)
        app.logger.info("database ready at %s", db_path().name)
    finally:
        conn.close()


# ------------------------------------------------------------ small sugar ----

def query_one(sql: str, params: tuple = ()) -> sqlite3.Row | None:
    return get_db().execute(sql, params).fetchone()


def query_all(sql: str, params: tuple = ()) -> list[sqlite3.Row]:
    return get_db().execute(sql, params).fetchall()


def execute(sql: str, params: tuple = ()) -> sqlite3.Cursor:
    return get_db().execute(sql, params)


def commit() -> None:
    get_db().commit()


def count_requests_today(conn: sqlite3.Connection | None = None) -> int | None:
    """Telemetry reads this on its own connection; never raise at the caller."""
    own = conn is None
    conn = conn or connect()
    try:
        row = conn.execute(
            "SELECT count FROM request_counter WHERE day = ?", (today_utc(),)
        ).fetchone()
        return int(row["count"]) if row else 0
    except sqlite3.Error:
        return None
    finally:
        if own:
            conn.close()


def bump_request_counter() -> None:
    """Called from after_request. Never allowed to break a response."""
    try:
        get_db().execute(
            "INSERT INTO request_counter (day, count) VALUES (?, 1) "
            "ON CONFLICT(day) DO UPDATE SET count = count + 1",
            (today_utc(),),
        )
    except sqlite3.Error:
        # A telemetry counter is not worth a 500.
        try:
            current_app.logger.warning("request counter write failed")
        except Exception:
            pass

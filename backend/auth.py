"""Single-blogger auth: Argon2id verification, JWTs, and the login limiter.

There is one account. It is not in the database -- it is a username and an
Argon2id hash in the phone's .env, which means there is nothing to register,
nothing to reset, and no user table to leak. See docs/API.md -> Auth.

Nothing in this module ever logs a password, a hash, a token or a full IP
address. IPs exist here only as salted hashes, for rate limiting.
"""

from __future__ import annotations

import hmac
import os
import secrets
from datetime import datetime, timedelta, timezone
from functools import wraps
from hashlib import sha256

import jwt
from argon2 import PasswordHasher
from argon2 import exceptions as argon2_exceptions
from flask import current_app, g, request

from db import execute, iso, iso_ago, query_all, query_one, utcnow
from errors import ApiError

# --------------------------------------------------------------- limits ----

LOGIN_MAX_ATTEMPTS = 5                 # per window, per IP (docs/API.md)
LOGIN_WINDOW_MINUTES = 15

COMMENT_MAX_PER_TOKEN = 3              # per 10 minutes, per visitor token
COMMENT_TOKEN_WINDOW_MINUTES = 10
COMMENT_MAX_PER_IP = 10                # per hour, per IP
COMMENT_IP_WINDOW_MINUTES = 60

TOKEN_TTL_DAYS = 30                    # JWT expiry, docs/API.md
VISITOR_COOKIE = "vt"
VISITOR_COOKIE_MAX_AGE = 365 * 24 * 60 * 60

# Argon2id with parameters that are sane on a phone. The library defaults are
# tuned for a server and take roughly a second on an old ARM core, which is too
# slow for a sign-in that should feel instant; these are still comfortably above
# the RFC 9106 second-recommended option.
_hasher = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=2, hash_len=32)

ARGON2ID_PREFIX = "$argon2id" + "$"


# ----------------------------------------------------------------- env -----

def _env(name: str, default: str = "") -> str:
    return (os.environ.get(name) or default).strip()


def jwt_secret() -> str:
    secret = _env("JWT_SECRET")
    if not secret or len(secret) < 16:
        # Refuse rather than silently signing with something guessable.
        raise ApiError(
            503,
            "not_configured",
            "The server has no signing key set yet. Add JWT_SECRET to .env and restart it.",
        )
    return secret


def admin_username() -> str:
    return _env("ADMIN_USERNAME")


def admin_password_hash() -> str:
    return _env("ADMIN_PASSWORD_HASH")


def _ip_salt() -> str:
    # A dedicated salt is better, but falling back to JWT_SECRET means IP hashes
    # are never unsalted just because one key is missing.
    return _env("IP_HASH_SALT") or _env("JWT_SECRET") or "selfhosting-dev-salt"


# ------------------------------------------------------------ identities ----

def client_ip() -> str:
    """The visitor's address, as reported by the tunnel.

    Cloudflare sets CF-Connecting-IP and rewrites X-Forwarded-For. waitress sits
    behind it on 127.0.0.1, so remote_addr is always the tunnel itself and is
    useless on its own. The value returned here is only ever hashed.
    """
    for header in ("CF-Connecting-IP", "X-Real-IP"):
        value = request.headers.get(header, "").strip()
        if value:
            return value
    forwarded = request.headers.get("X-Forwarded-For", "")
    if forwarded:
        # Left-most entry is the client; the rest are proxies.
        first = forwarded.split(",")[0].strip()
        if first:
            return first
    return request.remote_addr or "unknown"


def hash_ip(ip: str | None = None) -> str:
    """Salted hash of an address. The raw value is never stored or logged."""
    raw = ip if ip is not None else client_ip()
    digest = hmac.new(_ip_salt().encode("utf-8"), raw.encode("utf-8"), sha256)
    return digest.hexdigest()[:32]


def new_visitor_token() -> str:
    return secrets.token_urlsafe(24)


def _looks_like_our_token(value: str) -> bool:
    if not (16 <= len(value) <= 128):
        return False
    return value.replace("-", "").replace("_", "").isalnum()


def visitor_token() -> str:
    """The caller's vt cookie, minting one for this request if absent.

    A freshly minted token is stashed on g so app.py's after_request can put it
    on the response; that way a first-time commenter is not rejected merely for
    not having a cookie yet.
    """
    if "visitor_token" in g:
        return g.visitor_token
    existing = (request.cookies.get(VISITOR_COOKIE) or "").strip()
    if existing and _looks_like_our_token(existing):
        g.visitor_token = existing
        g.visitor_token_is_new = False
    else:
        # Anything that is not our shape is treated as absent.
        g.visitor_token = new_visitor_token()
        g.visitor_token_is_new = True
    return g.visitor_token


def cookie_kwargs() -> dict:
    """Cookie attributes from docs/API.md, with the two that differ between
    local dev and production read from the environment."""
    domain = _env("COOKIE_DOMAIN")
    secure = _env("COOKIE_SECURE", "true").lower() not in ("0", "false", "no")
    kwargs = {
        "max_age": VISITOR_COOKIE_MAX_AGE,
        "httponly": True,
        "secure": secure,
        "samesite": "Lax",
        "path": "/",
    }
    if domain:
        kwargs["domain"] = domain
    return kwargs


# -------------------------------------------------------------- password ----

def hash_password(password: str) -> str:
    """Produce an Argon2id hash for .env. Used by the CLI at the bottom."""
    return _hasher.hash(password)


def verify_password(password: str) -> bool:
    stored = admin_password_hash()
    if not stored:
        raise ApiError(
            503,
            "not_configured",
            "No blogger account is set up on this server yet.",
        )
    if not stored.startswith(ARGON2ID_PREFIX):
        # argon2-cffi will happily verify argon2i and argon2d hashes too. Only
        # argon2id is accepted, because that is what the contract says is stored.
        raise ApiError(
            503,
            "not_configured",
            "The stored password hash is not Argon2id. Regenerate it and restart the server.",
        )
    try:
        _hasher.verify(stored, password)
        return True
    except argon2_exceptions.VerifyMismatchError:
        return False
    except argon2_exceptions.InvalidHashError:
        raise ApiError(
            503,
            "not_configured",
            "The stored password hash is unreadable. Regenerate it and restart the server.",
        )
    except argon2_exceptions.Argon2Error:
        return False


# ------------------------------------------------------------------ JWT -----

def issue_token(username: str) -> tuple[str, str]:
    """Return (token, expires_at_iso)."""
    now = utcnow()
    expires = now + timedelta(days=TOKEN_TTL_DAYS)
    payload = {
        "sub": username,
        "iat": int(now.timestamp()),
        "exp": int(expires.timestamp()),
        "typ": "access",
    }
    token = jwt.encode(payload, jwt_secret(), algorithm="HS256")
    # PyJWT 1.x returned bytes, 2.x returns str. Be explicit either way.
    if isinstance(token, bytes):
        token = token.decode("utf-8")
    return token, iso(expires)


def verify_token(token: str) -> dict:
    try:
        return jwt.decode(
            token,
            jwt_secret(),
            algorithms=["HS256"],      # never trust the header's own alg
            options={"require": ["exp", "sub"]},
            leeway=30,
        )
    except jwt.ExpiredSignatureError:
        raise ApiError(401, "token_expired", "Your session has expired. Sign in again.")
    except jwt.InvalidTokenError:
        raise ApiError(401, "unauthorized", "That sign-in is not valid. Sign in again.")


def _bearer_token() -> str | None:
    header = request.headers.get("Authorization", "")
    if not header.lower().startswith("bearer "):
        return None
    token = header[7:].strip()
    return token or None


def current_user() -> str | None:
    """Username if a valid token is present, else None. Never raises.

    Used by routes that are public but behave differently for the blogger, like
    GET /api/posts/:slug returning a draft instead of 404.
    """
    if "auth_user" in g:
        return g.auth_user
    token = _bearer_token()
    user = None
    if token:
        try:
            user = verify_token(token).get("sub")
        except ApiError:
            user = None
    g.auth_user = user
    return user


def require_auth(view):
    """Gate for every [auth] route in docs/API.md."""

    @wraps(view)
    def wrapper(*args, **kwargs):
        token = _bearer_token()
        if not token:
            raise ApiError(401, "unauthorized", "Sign in to do that.")
        claims = verify_token(token)          # raises 401 with a usable message
        username = claims.get("sub")
        if not username or (admin_username() and username != admin_username()):
            raise ApiError(
                401, "unauthorized", "That sign-in is no longer valid. Sign in again."
            )
        g.auth_user = username
        return view(*args, **kwargs)

    return wrapper


# ---------------------------------------------------------- rate limiting ----

def _seconds_until_free(rows, window_minutes: int, allowance: int) -> int:
    """How long until the oldest attempt in the window ages out."""
    if len(rows) < allowance:
        return 1
    oldest = rows[allowance - 1]["created_at"]   # rows are newest-first
    try:
        when = datetime.strptime(oldest, "%Y-%m-%dT%H:%M:%SZ").replace(
            tzinfo=timezone.utc
        )
    except (ValueError, TypeError):
        return window_minutes * 60
    free_at = when + timedelta(minutes=window_minutes)
    return max(1, int((free_at - utcnow()).total_seconds()) + 1)


def enforce_login_rate_limit() -> None:
    """5 attempts per 15 minutes per IP, then 429 with Retry-After."""
    ip_hash = hash_ip()
    since = iso_ago(minutes=LOGIN_WINDOW_MINUTES)
    rows = query_all(
        "SELECT created_at FROM login_attempts "
        "WHERE ip_hash = ? AND created_at >= ? ORDER BY created_at DESC",
        (ip_hash, since),
    )
    if len(rows) >= LOGIN_MAX_ATTEMPTS:
        retry = _seconds_until_free(rows, LOGIN_WINDOW_MINUTES, LOGIN_MAX_ATTEMPTS)
        raise ApiError(
            429,
            "rate_limited",
            "Too many sign-in attempts. Try again in a few minutes.",
            retry_after=retry,
        )


def record_login_attempt() -> None:
    """Recorded before the password is checked, so nothing can skip it."""
    execute(
        "INSERT INTO login_attempts (ip_hash, created_at) VALUES (?, ?)",
        (hash_ip(), iso()),
    )
    # Housekeeping: this table only exists to cover a 15 minute window.
    execute("DELETE FROM login_attempts WHERE created_at < ?", (iso_ago(hours=24),))


def clear_login_attempts() -> None:
    """Called on a successful sign-in, so the blogger is never locked out by
    somebody else guessing from the same address."""
    execute("DELETE FROM login_attempts WHERE ip_hash = ?", (hash_ip(),))


def enforce_comment_rate_limit(token: str) -> None:
    """Both limits from docs/API.md, counted straight off the comments table.

    No bucket table and no in-memory counters: the comments are the record, so
    the limits survive a restart for free and cannot drift out of sync.
    """
    by_token = query_one(
        "SELECT COUNT(*) AS n FROM comments WHERE visitor_token = ? AND created_at >= ?",
        (token, iso_ago(minutes=COMMENT_TOKEN_WINDOW_MINUTES)),
    )
    if by_token and by_token["n"] >= COMMENT_MAX_PER_TOKEN:
        raise ApiError(
            429,
            "rate_limited",
            "You have posted a few comments just now. Give it ten minutes and try again.",
            retry_after=COMMENT_TOKEN_WINDOW_MINUTES * 60,
        )

    by_ip = query_one(
        "SELECT COUNT(*) AS n FROM comments WHERE ip_hash = ? AND created_at >= ?",
        (hash_ip(), iso_ago(minutes=COMMENT_IP_WINDOW_MINUTES)),
    )
    if by_ip and by_ip["n"] >= COMMENT_MAX_PER_IP:
        raise ApiError(
            429,
            "rate_limited",
            "That is a lot of comments from one place. Try again in an hour.",
            retry_after=COMMENT_IP_WINDOW_MINUTES * 60,
        )


def login(username: str, password: str) -> tuple[str, str]:
    """The whole sign-in flow. Raises ApiError on anything but success."""
    enforce_login_rate_limit()
    record_login_attempt()

    expected_user = admin_username()
    if not expected_user:
        raise ApiError(
            503, "not_configured", "No blogger account is set up on this server yet."
        )

    # Compare the username in constant time, and still run the verify on a
    # mismatch, so a wrong username and a wrong password take the same time.
    user_ok = hmac.compare_digest(username or "", expected_user)
    password_ok = verify_password(password or "")

    if not (user_ok and password_ok):
        current_app.logger.info("failed sign-in attempt")   # no name, no address
        raise ApiError(401, "invalid_credentials", "That username or password is wrong.")

    clear_login_attempts()
    current_app.logger.info("blogger signed in")
    return issue_token(expected_user)


# --------------------------------------------------------------- the CLI ----

def _generate_hash_interactively() -> None:
    """Running this module directly prints a hash to paste into .env. The
    password is read from a prompt so it never lands in shell history."""
    import getpass

    first = getpass.getpass("New blogger password: ")
    second = getpass.getpass("Again: ")
    if first != second:
        raise SystemExit("Those did not match. Nothing was written.")
    if len(first) < 10:
        raise SystemExit("Use at least 10 characters. Nothing was written.")
    print()
    print("Paste this into backend/.env as one line:")
    print()
    print("ADMIN_PASSWORD_HASH=" + hash_password(first))


if __name__ == "__main__":
    _generate_hash_interactively()

"""Flask app factory and every route in docs/API.md.

Served by waitress on 127.0.0.1:5000 behind a Cloudflare Tunnel:

    waitress-serve --listen=127.0.0.1:5000 app:app

so `app` has to exist at import time -- see the bottom of the file.

Route layout follows the contract exactly: everything under /api/ returns JSON,
and /media/ is deliberately outside it because it returns files.
"""

from __future__ import annotations

import json
import logging
import os
import re
import sqlite3
from pathlib import Path

from flask import Flask, Response, g, jsonify, request
from flask_cors import CORS
from werkzeug.exceptions import HTTPException, RequestEntityTooLarge

import db
import media as media_lib
import telemetry
from auth import (
    VISITOR_COOKIE,
    cookie_kwargs,
    current_user,
    enforce_comment_rate_limit,
    hash_ip,
    login,
    require_auth,
    visitor_token,
)
from db import execute, get_db, iso, iso_ago, query_all, query_one
from errors import ApiError, error_response
from sanitize import safe_url, sanitize_html, strip_tags

VERSION = "1.0.0"
BACKEND_DIR = Path(__file__).resolve().parent

# Pagination, docs/API.md -> Conventions.
DEFAULT_LIMIT = 20
MAX_LIMIT = 50

# Content bounds. The comment ones are from the contract; the post ones are ours
# and exist so a runaway autosave cannot fill the phone's storage.
NAME_MIN, NAME_MAX = 1, 40
BODY_MIN, BODY_MAX = 1, 2000
TITLE_MAX = 200
SUMMARY_MAX = 400
SLUG_MAX = 80
MAX_TAGS = 8
TAG_MAX = 32
MAX_BLOCKS = 500
MAX_TEXT_FIELD = 4000
MAX_CODE_FIELD = 20000
MAX_GALLERY_ITEMS = 48

# The trending score from the project brief. Hearts are worth more than views
# because they cost the reader something; the 1.5 exponent is what stops a post
# from three weeks ago outranking today's just by having accumulated views.
TRENDING_SCORE_SQL = """
    (2.0 * p.heart_count + 3.0 * p.comment_count + 0.2 * p.view_count)
    / sh_pow(
        MAX(0.0, (julianday('now') - julianday(p.published_at)) * 24.0) + 2.0,
        1.5
      )
"""

BLOCK_SIZES = ("inline", "wide", "full")
BLOCK_TONES = ("note", "warn", "success")
BLOCK_VARIANTS = ("plain", "feature")
VIDEO_PROVIDERS = ("youtube", "vimeo")

_SLUG_STRIP = re.compile(r"[^a-z0-9]+")


# ============================================================ environment ====

def load_env(path: Path | None = None) -> None:
    """Read backend/.env into os.environ.

    python-dotenv would do this, but it is one more wheel on the phone for
    twenty lines of parsing. Real environment variables always win, so a service
    file or a shell export can override the file without editing it.
    """
    env_path = path or Path(os.environ.get("ENV_FILE") or BACKEND_DIR / ".env")
    try:
        # utf-8-sig, because a .env edited with a Windows tool arrives with a
        # byte-order mark and the first key would otherwise be named "﻿KEY".
        raw = env_path.read_text(encoding="utf-8-sig")
    except (OSError, UnicodeDecodeError):
        return
    for line in raw.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip()
        if key.startswith("export "):
            key = key[7:].strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if key and key not in os.environ:
            os.environ[key] = value


def cors_origins() -> list[str]:
    """Exact origins from CORS_ORIGINS. Never '*', which the browser refuses to
    combine with credentials (docs/API.md -> CORS)."""
    raw = (os.environ.get("CORS_ORIGINS") or "").strip()
    origins = [o.strip().rstrip("/") for o in raw.split(",") if o.strip()]
    if origins:
        return origins
    # Local dev default: the ports a static frontend usually gets served on.
    return [
        "http://localhost:8000",
        "http://127.0.0.1:8000",
        "http://localhost:5500",
        "http://127.0.0.1:5500",
        "http://localhost:8080",
        "http://127.0.0.1:8080",
    ]


# ================================================================ helpers ====

def json_body() -> dict:
    data = request.get_json(silent=True)
    if data is None:
        return {}
    if not isinstance(data, dict):
        raise ApiError(400, "invalid_body", "That request body was not understood.")
    return data


def clamp_limit(value) -> int:
    try:
        limit = int(value)
    except (TypeError, ValueError):
        return DEFAULT_LIMIT
    return max(1, min(MAX_LIMIT, limit))


def clamp_offset(value) -> int:
    try:
        offset = int(value)
    except (TypeError, ValueError):
        return 0
    return max(0, min(offset, 1_000_000))


def text_field(value, maximum: int = MAX_TEXT_FIELD) -> str:
    """Plain text, trimmed and capped. Never HTML -- the frontend escapes it."""
    if value is None:
        return ""
    if not isinstance(value, str):
        value = str(value)
    # Strip control characters; keep newlines and tabs.
    cleaned = "".join(c for c in value if c in "\n\t" or c.isprintable())
    return cleaned.strip()[:maximum]


def slugify(value: str, fallback: str = "post") -> str:
    slug = _SLUG_STRIP.sub("-", (value or "").lower()).strip("-")
    slug = re.sub(r"-{2,}", "-", slug)
    return (slug or fallback)[:SLUG_MAX].strip("-") or fallback


def unique_slug(base: str, post_id: int | None = None) -> str:
    """base, base-2, base-3 ... until nothing else holds it."""
    candidate = base
    suffix = 2
    while True:
        row = query_one("SELECT id FROM posts WHERE slug = ?", (candidate,))
        if row is None or (post_id is not None and row["id"] == post_id):
            return candidate
        tail = f"-{suffix}"
        candidate = base[: SLUG_MAX - len(tail)] + tail
        suffix += 1
        if suffix > 500:                     # cannot happen; not going to loop
            import secrets

            return f"{base[:60]}-{secrets.token_hex(4)}"


def normalise_tags(value) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise ApiError(422, "invalid_tags", "Tags must be a list of words.")
    tags: list[str] = []
    for item in value:
        if not isinstance(item, str):
            continue
        tag = slugify(item, fallback="")[:TAG_MAX]
        if tag and tag not in tags:
            tags.append(tag)
        if len(tags) >= MAX_TAGS:
            break
    return tags


# ------------------------------------------------------------- blocks ------

def _media_block(block: dict, extra_text_keys: tuple[str, ...] = ()) -> dict:
    out: dict = {}
    media_id = block.get("media_id")
    if media_id is not None:
        try:
            out["media_id"] = int(media_id)
        except (TypeError, ValueError):
            pass
    for key in extra_text_keys:
        out[key] = text_field(block.get(key), 600)
    return out


def clean_block(block) -> dict | None:
    """One block, validated to its row in the Blocks table of docs/API.md.

    Unknown types are kept verbatim: the contract promises the reader renders an
    unrecognised type as nothing, and dropping them on save would quietly
    destroy a post written by a newer editor than this server.
    """
    if not isinstance(block, dict):
        return None
    block_type = block.get("type")
    if not isinstance(block_type, str) or not block_type:
        return None

    if block_type == "paragraph":
        html = sanitize_html(block.get("html"))
        return {"type": "paragraph", "html": html}

    if block_type == "heading":
        try:
            level = int(block.get("level", 2))
        except (TypeError, ValueError):
            level = 2
        return {
            "type": "heading",
            "level": level if level in (2, 3) else 2,
            "text": text_field(block.get("text"), 300),
        }

    if block_type == "image":
        out = _media_block(block, ("alt", "caption"))
        size = block.get("size")
        out["type"] = "image"
        out["size"] = size if size in BLOCK_SIZES else "inline"
        return out

    if block_type == "gallery":
        items = block.get("items")
        cleaned = []
        if isinstance(items, list):
            for item in items[:MAX_GALLERY_ITEMS]:
                if isinstance(item, dict):
                    cleaned.append(_media_block(item, ("alt", "caption")))
        return {"type": "gallery", "items": cleaned}

    if block_type == "file":
        out = _media_block(block, ("label",))
        out["type"] = "file"
        return out

    if block_type == "video":
        provider = block.get("provider")
        return {
            "type": "video",
            "provider": provider if provider in VIDEO_PROVIDERS else "youtube",
            "url": safe_url(block.get("url"), allow_relative=False) or "",
            # The id is extracted by the editor; keep it to a sane charset so it
            # cannot carry anything into an iframe src on the frontend.
            "embed_id": re.sub(r"[^A-Za-z0-9_-]", "", str(block.get("embed_id") or ""))[:40],
            "title": text_field(block.get("title"), 300),
        }

    if block_type == "quote":
        return {
            "type": "quote",
            "text": text_field(block.get("text"), MAX_TEXT_FIELD),
            "cite": text_field(block.get("cite"), 200),
        }

    if block_type == "code":
        return {
            "type": "code",
            "lang": re.sub(r"[^A-Za-z0-9+#._-]", "", str(block.get("lang") or ""))[:24],
            "code": text_field(block.get("code"), MAX_CODE_FIELD),
        }

    if block_type == "callout":
        tone = block.get("tone")
        return {
            "type": "callout",
            "tone": tone if tone in BLOCK_TONES else "note",
            "text": text_field(block.get("text"), MAX_TEXT_FIELD),
        }

    if block_type == "card":
        out = _media_block(block)
        variant = block.get("variant")
        out.update(
            {
                "type": "card",
                "title": text_field(block.get("title"), 200),
                "body": text_field(block.get("body"), MAX_TEXT_FIELD),
                "href": safe_url(block.get("href")) or "",
                "variant": variant if variant in BLOCK_VARIANTS else "plain",
            }
        )
        return out

    if block_type == "carousel":
        slides = block.get("slides")
        cleaned = []
        if isinstance(slides, list):
            for slide in slides[:MAX_GALLERY_ITEMS]:
                if not isinstance(slide, dict):
                    continue
                item = _media_block(slide, ("title", "body"))
                item["href"] = safe_url(slide.get("href")) or ""
                cleaned.append(item)
        return {"type": "carousel", "slides": cleaned}

    if block_type == "divider":
        return {"type": "divider"}

    return block            # unknown type: forward compatibility, see docstring


def clean_blocks(value) -> list[dict]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise ApiError(422, "invalid_blocks", "The post body must be a list of blocks.")
    cleaned = []
    for block in value[:MAX_BLOCKS]:
        result = clean_block(block)
        if result is None:
            continue
        # `design` is the named visual treatment the writer picked. The server
        # does not own the list of designs - that lives in the frontend, and a
        # new one must not need a backend deploy - so this only enforces that
        # it is a short, safe slug and passes it through untouched.
        design = block.get("design") if isinstance(block, dict) else None
        if isinstance(design, str):
            design = design.strip().lower()[:32]
            if design and re.fullmatch(r"[a-z0-9-]+", design):
                result["design"] = design
        cleaned.append(result)
    return cleaned


def reading_minutes(blocks: list[dict]) -> int:
    """Rounded to whole minutes at 200 words per minute, floor of 1."""
    words = 0
    for block in blocks:
        if not isinstance(block, dict):
            continue
        kind = block.get("type")
        if kind == "paragraph":
            words += len(strip_tags(block.get("html", ""), MAX_CODE_FIELD).split())
        elif kind in ("heading", "quote", "callout"):
            words += len(str(block.get("text", "")).split())
        elif kind == "card":
            words += len(str(block.get("body", "")).split())
        elif kind == "code":
            # Code is scanned, not read. Count it at a fifth of its length.
            words += len(str(block.get("code", "")).split()) // 5
        elif kind in ("image", "gallery", "carousel"):
            words += 20          # looking at a picture is not free either
    return max(1, round(words / 200) or 1)


# ------------------------------------------------------------ post shapes ---

def _tags_of(row) -> list[str]:
    try:
        tags = json.loads(row["tags"] or "[]")
    except (ValueError, TypeError):
        return []
    return [t for t in tags if isinstance(t, str)]


def _cover_url(row) -> str | None:
    if row["cover_media_id"] and row["cover_filename"]:
        return media_lib.media_url(row["cover_media_id"], row["cover_filename"])
    return None


POST_SELECT = """
    SELECT p.*, m.filename AS cover_filename
    FROM posts p
    LEFT JOIN media m ON m.id = p.cover_media_id AND m.deleted_at IS NULL
"""


def post_summary(row) -> dict:
    """The list shape from docs/API.md. Never includes blocks."""
    return {
        "id": row["id"],
        "slug": row["slug"],
        "title": row["title"],
        "summary": row["summary"],
        "cover_url": _cover_url(row),
        "tags": _tags_of(row),
        "published_at": row["published_at"],
        "reading_minutes": row["reading_minutes"],
        "heart_count": row["heart_count"],
        "comment_count": row["comment_count"],
        "view_count": row["view_count"],
    }


def post_full(row) -> dict:
    out = post_summary(row)
    try:
        blocks = json.loads(row["blocks"] or "[]")
    except (ValueError, TypeError):
        blocks = []
    out["blocks"] = blocks if isinstance(blocks, list) else []
    out["cover_media_id"] = row["cover_media_id"]
    out["created_at"] = row["created_at"]
    out["updated_at"] = row["updated_at"]
    out["is_draft"] = row["published_at"] is None
    return out


def fetch_post(post_id: int, include_deleted: bool = False):
    sql = POST_SELECT + " WHERE p.id = ?"
    if not include_deleted:
        sql += " AND p.deleted_at IS NULL"
    row = query_one(sql, (post_id,))
    if row is None:
        raise ApiError(404, "not_found", "That post does not exist.")
    return row


def sync_tags(post_id: int, tags: list[str]) -> None:
    execute("DELETE FROM post_tags WHERE post_id = ?", (post_id,))
    for tag in tags:
        execute(
            "INSERT OR IGNORE INTO post_tags (post_id, tag) VALUES (?, ?)",
            (post_id, tag),
        )


def refresh_counts(post_id: int) -> None:
    """Recompute the denormalised counters from the source tables.

    Cheaper than it looks -- all three are indexed by post_id -- and it means a
    counter can never drift away from the rows it summarises.
    """
    execute(
        "UPDATE posts SET "
        "  heart_count = (SELECT COUNT(*) FROM hearts WHERE post_id = posts.id), "
        "  comment_count = (SELECT COUNT(*) FROM comments "
        "                   WHERE post_id = posts.id AND deleted_at IS NULL), "
        "  view_count = (SELECT COUNT(*) FROM views WHERE post_id = posts.id) "
        "WHERE id = ?",
        (post_id,),
    )


# ============================================================== factory ======

def create_app(config: dict | None = None) -> Flask:
    load_env()

    app = Flask(__name__, static_folder=None)
    app.url_map.strict_slashes = False
    app.json.sort_keys = False

    # Werkzeug rejects an oversized body before any route runs. The slack above
    # 25 MB covers multipart boundaries and the field name.
    app.config["MAX_CONTENT_LENGTH"] = media_lib.MAX_UPLOAD_BYTES + (1 << 20)
    app.config["MAX_FORM_MEMORY_SIZE"] = 1 << 20
    if config:
        app.config.update(config)

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
    )
    app.logger.setLevel(logging.INFO)

    origins = cors_origins()
    CORS(
        app,
        resources={r"/api/*": {"origins": origins}, r"/media/*": {"origins": origins}},
        supports_credentials=True,            # the vt cookie rides on these
        allow_headers=[
            "Authorization",
            "Content-Type",
            # Added so an ngrok-fronted deployment does not fail at preflight.
            "ngrok-skip-browser-warning",
        ],
        expose_headers=["Retry-After", "Content-Range", "Accept-Ranges"],
        methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        max_age=86400,
    )

    db.init_app(app)
    register_routes(app)
    register_hooks(app)
    register_error_handlers(app)

    app.logger.info(
        "backend ready: %d CORS origin(s), media at %s",
        len(origins),
        media_lib.media_root().name,
    )
    return app


# ================================================================ hooks ======

def register_hooks(app: Flask) -> None:
    # Not counted in requests_today:
    #   * OPTIONS -- a preflight is the browser talking, not a visitor
    #   * /api/health -- docs/API.md promises it is "cheap, no DB hit", and a
    #     counter write is a DB hit
    #   * /api/telemetry -- the dashboard polls it every 15 seconds, so counting
    #     it would make the number mostly a measure of the console being open
    UNCOUNTED_PATHS = ("/api/health", "/api/telemetry")

    @app.after_request
    def finish(response: Response) -> Response:
        if (
            request.method != "OPTIONS"
            and request.path.startswith("/api/")
            and request.path not in UNCOUNTED_PATHS
        ):
            db.bump_request_counter()

        # Hand out the visitor token to anyone a route minted one for.
        if g.get("visitor_token_is_new") and g.get("visitor_token"):
            response.set_cookie(VISITOR_COOKIE, g.visitor_token, **cookie_kwargs())

        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        return response


# ======================================================= error handling ======

def register_error_handlers(app: Flask) -> None:
    @app.errorhandler(ApiError)
    def handle_api_error(exc: ApiError):
        if exc.status >= 500:
            app.logger.error("api error %s %s", exc.status, exc.code)
        return exc.response()

    @app.errorhandler(RequestEntityTooLarge)
    def handle_too_large(_exc):
        return error_response(
            413,
            "file_too_large",
            "That file is over the 25 MB limit. Shrink it and try again.",
        )

    @app.errorhandler(404)
    def handle_404(_exc):
        return error_response(404, "not_found", "There is nothing at that address.")

    @app.errorhandler(405)
    def handle_405(_exc):
        return error_response(405, "method_not_allowed", "That is not something you can do here.")

    @app.errorhandler(HTTPException)
    def handle_http(exc: HTTPException):
        return error_response(
            exc.code or 500,
            "http_error",
            exc.description or "Something went wrong.",
        )

    @app.errorhandler(sqlite3.Error)
    def handle_sqlite(exc: sqlite3.Error):
        # Log the type, never the statement: a statement can carry a comment
        # body or a token in its parameters.
        app.logger.error("database error: %s", type(exc).__name__)
        return error_response(
            503,
            "database_unavailable",
            "The server could not reach its database. Try again in a moment.",
        )

    @app.errorhandler(Exception)
    def handle_unexpected(exc: Exception):
        app.logger.exception("unhandled error")
        return error_response(
            500, "server_error", "Something broke on the phone. Try again in a moment."
        )


# =============================================================== routes ======

def register_routes(app: Flask) -> None:

    # ---------------------------------------------- health and telemetry ---

    @app.get("/api/health")
    def health():
        # No database, no disk, no subprocess: this is what the frontend polls
        # to decide whether to show the offline state.
        return jsonify({"status": "ok", "version": VERSION})

    @app.get("/api/telemetry")
    def get_telemetry():
        return jsonify(telemetry.snapshot())

    # ------------------------------------------------------------- auth ----

    @app.post("/api/auth/login")
    def auth_login():
        body = json_body()
        username = body.get("username")
        password = body.get("password")
        if not isinstance(username, str) or not isinstance(password, str):
            raise ApiError(422, "missing_fields", "Enter a username and a password.")
        token, expires_at = login(username, password)
        get_db().commit()
        return jsonify({"token": token, "expires_at": expires_at})

    @app.get("/api/auth/me")
    @require_auth
    def auth_me():
        return jsonify({"username": g.auth_user})

    # ------------------------------------------------------------ posts ----

    @app.get("/api/posts")
    def list_posts():
        limit = clamp_limit(request.args.get("limit"))
        offset = clamp_offset(request.args.get("offset"))
        tag = request.args.get("tag")
        sort = request.args.get("sort", "new")
        status = (request.args.get("status") or "published").lower()

        # Reading a list is the moment to hand out a visitor token, so hearting
        # the first post the visitor opens already has one to dedupe on.
        visitor_token()

        is_blogger = current_user() is not None
        if not is_blogger or status not in ("draft", "all"):
            status = "published"

        where = ["p.deleted_at IS NULL"]
        params: list = []
        if status == "published":
            where.append("p.published_at IS NOT NULL")
        elif status == "draft":
            where.append("p.published_at IS NULL")

        if tag:
            clean_tag = slugify(tag, fallback="")
            if not clean_tag:
                return jsonify({"items": [], "total": 0})
            where.append("EXISTS (SELECT 1 FROM post_tags t WHERE t.post_id = p.id AND t.tag = ?)")
            params.append(clean_tag)

        where_sql = " WHERE " + " AND ".join(where)

        total_row = query_one(
            "SELECT COUNT(*) AS n FROM posts p" + where_sql, tuple(params)
        )
        total = int(total_row["n"]) if total_row else 0

        if sort == "trending" and status == "published":
            # Time-decayed score, computed in SQL so the ordering happens in the
            # same pass as the scan and nothing is sorted in Python.
            order = f"ORDER BY ({TRENDING_SCORE_SQL}) DESC, p.published_at DESC"
        elif status == "draft" or (status == "all" and sort != "trending"):
            order = "ORDER BY p.updated_at DESC"
        else:
            order = "ORDER BY p.published_at DESC, p.id DESC"

        rows = query_all(
            POST_SELECT + where_sql + f" {order} LIMIT ? OFFSET ?",
            tuple(params) + (limit, offset),
        )
        return jsonify({"items": [post_summary(r) for r in rows], "total": total})

    @app.get("/api/posts/<slug>")
    def get_post(slug: str):
        visitor_token()
        row = query_one(POST_SELECT + " WHERE p.slug = ? AND p.deleted_at IS NULL", (slug,))
        if row is None:
            raise ApiError(404, "not_found", "That post does not exist.")
        # A draft is the blogger's business only. 404, not 403: an unpublished
        # slug should not be discoverable by probing.
        if row["published_at"] is None and current_user() is None:
            raise ApiError(404, "not_found", "That post does not exist.")
        out = post_full(row)
        # Whether THIS visitor has already hearted it. Without this the reader
        # has to guess from localStorage, which is wrong on a second device.
        token = visitor_token()
        out["hearted"] = bool(
            token
            and query_one(
                "SELECT 1 FROM hearts WHERE post_id = ? AND visitor_token = ?",
                (row["id"], token),
            )
        )
        return jsonify(out)

    @app.post("/api/posts")
    @require_auth
    def create_post():
        body = json_body()
        title = text_field(body.get("title"), TITLE_MAX)
        if not title:
            raise ApiError(422, "missing_title", "Give the post a title to start.")

        now = iso()
        slug = unique_slug(slugify(title))
        blocks = clean_blocks(body.get("blocks"))
        tags = normalise_tags(body.get("tags"))

        cursor = execute(
            "INSERT INTO posts (slug, title, summary, blocks, tags, reading_minutes, "
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                slug,
                title,
                text_field(body.get("summary"), SUMMARY_MAX),
                json.dumps(blocks, ensure_ascii=False),
                json.dumps(tags, ensure_ascii=False),
                reading_minutes(blocks),
                now,
                now,
            ),
        )
        post_id = int(cursor.lastrowid)
        sync_tags(post_id, tags)
        get_db().commit()
        return jsonify(post_full(fetch_post(post_id))), 201

    @app.put("/api/posts/<int:post_id>")
    @require_auth
    def update_post(post_id: int):
        """Partial update. This is the autosave endpoint, so it only writes the
        fields the editor actually sent and is safe to repeat."""
        row = fetch_post(post_id)
        body = json_body()

        updates: list[str] = []
        params: list = []
        new_tags: list[str] | None = None

        if "title" in body:
            updates.append("title = ?")
            params.append(text_field(body.get("title"), TITLE_MAX))

        if "summary" in body:
            updates.append("summary = ?")
            params.append(text_field(body.get("summary"), SUMMARY_MAX))

        if "slug" in body and body.get("slug"):
            desired = slugify(str(body.get("slug")))
            if desired != row["slug"]:
                taken = query_one(
                    "SELECT id FROM posts WHERE slug = ? AND id != ?", (desired, post_id)
                )
                if taken is not None:
                    raise ApiError(
                        409, "slug_taken", "Another post already uses that address."
                    )
                updates.append("slug = ?")
                params.append(desired)

        if "tags" in body:
            new_tags = normalise_tags(body.get("tags"))
            updates.append("tags = ?")
            params.append(json.dumps(new_tags, ensure_ascii=False))

        if "cover_media_id" in body:
            cover = body.get("cover_media_id")
            if cover in (None, "", 0):
                updates.append("cover_media_id = NULL")
            else:
                try:
                    cover_id = int(cover)
                except (TypeError, ValueError):
                    raise ApiError(422, "invalid_cover", "That cover image is not valid.")
                exists = query_one(
                    "SELECT id FROM media WHERE id = ? AND deleted_at IS NULL", (cover_id,)
                )
                if exists is None:
                    raise ApiError(422, "invalid_cover", "That cover image no longer exists.")
                updates.append("cover_media_id = ?")
                params.append(cover_id)

        if "blocks" in body:
            blocks = clean_blocks(body.get("blocks"))
            updates.append("blocks = ?")
            params.append(json.dumps(blocks, ensure_ascii=False))
            updates.append("reading_minutes = ?")
            params.append(reading_minutes(blocks))

        if updates:
            updates.append("updated_at = ?")
            params.append(iso())
            execute(
                f"UPDATE posts SET {', '.join(updates)} WHERE id = ?",
                tuple(params) + (post_id,),
            )
            if new_tags is not None:
                sync_tags(post_id, new_tags)
            get_db().commit()

        return jsonify(post_full(fetch_post(post_id)))

    @app.post("/api/posts/<int:post_id>/publish")
    @require_auth
    def publish_post(post_id: int):
        row = fetch_post(post_id)
        missing = []
        if not (row["title"] or "").strip():
            missing.append("a title")
        if not (row["summary"] or "").strip():
            missing.append("a summary")
        if missing:
            raise ApiError(
                422,
                "incomplete_post",
                f"This post still needs {' and '.join(missing)} before it can go out.",
            )

        now = iso()
        # Idempotent: publishing an already-published post keeps its original
        # date, so a double tap does not move it to the top of the list.
        published_at = row["published_at"] or now
        execute(
            "UPDATE posts SET published_at = ?, updated_at = ? WHERE id = ?",
            (published_at, now, post_id),
        )
        get_db().commit()
        return jsonify(post_full(fetch_post(post_id)))

    @app.post("/api/posts/<int:post_id>/unpublish")
    @require_auth
    def unpublish_post(post_id: int):
        fetch_post(post_id)
        execute(
            "UPDATE posts SET published_at = NULL, updated_at = ? WHERE id = ?",
            (iso(), post_id),
        )
        get_db().commit()
        return jsonify(post_full(fetch_post(post_id)))

    @app.delete("/api/posts/<int:post_id>")
    @require_auth
    def delete_post(post_id: int):
        fetch_post(post_id)
        now = iso()
        execute("UPDATE posts SET deleted_at = ?, updated_at = ? WHERE id = ?", (now, now, post_id))
        # "Cascades to hide comments": the comment routes read through the post,
        # and this marks them too so a future export does not resurrect them.
        execute(
            "UPDATE comments SET deleted_at = ? WHERE post_id = ? AND deleted_at IS NULL",
            (now, post_id),
        )
        execute("DELETE FROM post_tags WHERE post_id = ?", (post_id,))
        get_db().commit()
        return "", 204

    @app.post("/api/posts/<int:post_id>/view")
    def record_view(post_id: int):
        """Fire-and-forget, always 204 -- a view counter is never worth an error
        in front of a reader."""
        token = visitor_token()
        try:
            row = query_one(
                "SELECT id FROM posts WHERE id = ? AND deleted_at IS NULL "
                "AND published_at IS NOT NULL",
                (post_id,),
            )
            if row is not None:
                cursor = execute(
                    "INSERT OR IGNORE INTO views (post_id, visitor_token, day, created_at) "
                    "VALUES (?, ?, ?, ?)",
                    (post_id, token, db.today_utc(), iso()),
                )
                # Only count it if the insert was not deduped by the primary key.
                if cursor.rowcount:
                    execute(
                        "UPDATE posts SET view_count = view_count + 1 WHERE id = ?", (post_id,)
                    )
                get_db().commit()
        except sqlite3.Error:
            app.logger.warning("view counter write failed")
        return "", 204

    # --------------------------------------------------------- comments ----

    @app.get("/api/posts/<int:post_id>/comments")
    def list_comments(post_id: int):
        limit = clamp_limit(request.args.get("limit"))
        offset = clamp_offset(request.args.get("offset"))

        post = query_one(
            "SELECT id, published_at FROM posts WHERE id = ? AND deleted_at IS NULL",
            (post_id,),
        )
        if post is None or (post["published_at"] is None and current_user() is None):
            raise ApiError(404, "not_found", "That post does not exist.")

        total_row = query_one(
            "SELECT COUNT(*) AS n FROM comments WHERE post_id = ? AND deleted_at IS NULL",
            (post_id,),
        )
        rows = query_all(
            "SELECT id, name, body, created_at FROM comments "
            "WHERE post_id = ? AND deleted_at IS NULL "
            "ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?",
            (post_id, limit, offset),
        )
        return jsonify(
            {
                "items": [
                    {
                        "id": r["id"],
                        "name": r["name"],
                        "body": r["body"],
                        "created_at": r["created_at"],
                    }
                    for r in rows
                ],
                "total": int(total_row["n"]) if total_row else 0,
            }
        )

    @app.post("/api/posts/<int:post_id>/comments")
    def create_comment(post_id: int):
        body = json_body()

        # The honeypot. A real form leaves `website` empty because the field is
        # hidden; a bot fills everything. Answering 204 means the bot is told it
        # worked and does not come back to try a different shape.
        honeypot = body.get("website")
        if isinstance(honeypot, str) and honeypot.strip():
            return "", 204

        token = visitor_token()

        post = query_one(
            "SELECT id FROM posts WHERE id = ? AND deleted_at IS NULL "
            "AND published_at IS NOT NULL",
            (post_id,),
        )
        if post is None:
            raise ApiError(404, "not_found", "That post does not exist.")

        name = text_field(body.get("name"), NAME_MAX)
        text = text_field(body.get("body"), BODY_MAX)
        if len(name) < NAME_MIN:
            raise ApiError(422, "missing_name", "Add a name so people know who wrote this.")
        if len(text) < BODY_MIN:
            raise ApiError(422, "missing_body", "Write something before posting.")
        if len(str(body.get("body") or "")) > BODY_MAX:
            raise ApiError(
                422,
                "body_too_long",
                f"Comments are capped at {BODY_MAX} characters. Trim it a little.",
            )
        if len(str(body.get("name") or "")) > NAME_MAX:
            raise ApiError(
                422, "name_too_long", f"Names are capped at {NAME_MAX} characters."
            )

        enforce_comment_rate_limit(token)

        now = iso()
        cursor = execute(
            "INSERT INTO comments (post_id, name, body, visitor_token, ip_hash, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (post_id, name, text, token, hash_ip(), now),
        )
        comment_id = int(cursor.lastrowid)
        execute(
            "UPDATE posts SET comment_count = comment_count + 1 WHERE id = ?", (post_id,)
        )
        get_db().commit()

        # Posted immediately, no moderation queue (docs/API.md).
        return (
            jsonify({"id": comment_id, "name": name, "body": text, "created_at": now}),
            201,
        )

    # ------------------------------------------------------- newsletter ----

    @app.post("/api/subscribe")
    def subscribe():
        """Newsletter sign-up. Stores an address and nothing else.

        Deliberately tells the caller nothing about whether an address was
        already on the list - that would turn the form into a way to test
        whether a given person reads this blog.
        """
        body = json_body()

        honeypot = body.get("website")
        if isinstance(honeypot, str) and honeypot.strip():
            return "", 204

        email = text_field(body.get("email"), 254)
        # Not a full RFC check on purpose: the only thing worth rejecting here
        # is input that cannot possibly be an address.
        if len(email) < 5 or email.count("@") != 1 or "." not in email.split("@")[-1]:
            raise ApiError(422, "bad_email", "That does not look like an email address.")
        if any(c.isspace() for c in email):
            raise ApiError(422, "bad_email", "That does not look like an email address.")

        ip = hash_ip()
        recent = query_one(
            "SELECT COUNT(*) AS n FROM subscribers WHERE ip_hash = ? AND created_at >= ?",
            (ip, iso_ago(minutes=60)),
        )
        if recent and recent["n"] >= 5:
            raise ApiError(
                429,
                "rate_limited",
                "That is a lot of sign-ups from one place. Try again in an hour.",
                retry_after=3600,
            )

        execute(
            "INSERT INTO subscribers (email, ip_hash, created_at) VALUES (?, ?, ?) "
            "ON CONFLICT(email) DO UPDATE SET deleted_at = NULL",
            (email, ip, iso()),
        )
        get_db().commit()
        return jsonify({"subscribed": True}), 201

    @app.get("/api/subscribers")
    @require_auth
    def list_subscribers():
        rows = query_all(
            "SELECT id, email, created_at FROM subscribers WHERE deleted_at IS NULL "
            "ORDER BY created_at DESC LIMIT 500"
        )
        return jsonify(
            {
                "items": [
                    {"id": r["id"], "email": r["email"], "created_at": r["created_at"]}
                    for r in rows
                ],
                "total": len(rows),
            }
        )

    @app.delete("/api/comments/<int:comment_id>")
    @require_auth
    def delete_comment(comment_id: int):
        row = query_one(
            "SELECT id, post_id FROM comments WHERE id = ? AND deleted_at IS NULL",
            (comment_id,),
        )
        if row is None:
            raise ApiError(404, "not_found", "That comment is already gone.")
        execute("UPDATE comments SET deleted_at = ? WHERE id = ?", (iso(), comment_id))
        refresh_counts(row["post_id"])
        get_db().commit()
        return "", 204

    # ----------------------------------------------------------- hearts ----

    def _heart_response(post_id: int, hearted: bool):
        row = query_one("SELECT heart_count FROM posts WHERE id = ?", (post_id,))
        return jsonify(
            {"heart_count": int(row["heart_count"]) if row else 0, "hearted": hearted}
        )

    @app.post("/api/posts/<int:post_id>/heart")
    def add_heart(post_id: int):
        token = visitor_token()
        post = query_one(
            "SELECT id FROM posts WHERE id = ? AND deleted_at IS NULL "
            "AND published_at IS NOT NULL",
            (post_id,),
        )
        if post is None:
            raise ApiError(404, "not_found", "That post does not exist.")

        cursor = execute(
            "INSERT OR IGNORE INTO hearts (post_id, visitor_token, created_at) "
            "VALUES (?, ?, ?)",
            (post_id, token, iso()),
        )
        if cursor.rowcount:
            execute(
                "UPDATE posts SET heart_count = heart_count + 1 WHERE id = ?", (post_id,)
            )
        get_db().commit()
        return _heart_response(post_id, True)

    @app.delete("/api/posts/<int:post_id>/heart")
    def remove_heart(post_id: int):
        token = visitor_token()
        post = query_one("SELECT id FROM posts WHERE id = ? AND deleted_at IS NULL", (post_id,))
        if post is None:
            raise ApiError(404, "not_found", "That post does not exist.")

        cursor = execute(
            "DELETE FROM hearts WHERE post_id = ? AND visitor_token = ?", (post_id, token)
        )
        if cursor.rowcount:
            execute(
                "UPDATE posts SET heart_count = MAX(0, heart_count - 1) WHERE id = ?",
                (post_id,),
            )
        get_db().commit()
        return _heart_response(post_id, False)

    # ------------------------------------------------------------ media ----

    @app.post("/api/media")
    @require_auth
    def upload_media():
        if "file" not in request.files:
            raise ApiError(422, "no_file", "Choose a file to upload.")
        storage = request.files["file"]
        if not storage or not storage.filename:
            raise ApiError(422, "no_file", "Choose a file to upload.")
        return jsonify(media_lib.save_upload(storage)), 201

    @app.get("/api/media")
    @require_auth
    def list_media():
        """Not in the contract -- the editor's media picker needs it. Additive
        and blogger-only, so it cannot change anything the frontend relies on."""
        limit = clamp_limit(request.args.get("limit"))
        offset = clamp_offset(request.args.get("offset"))
        total_row = query_one("SELECT COUNT(*) AS n FROM media WHERE deleted_at IS NULL")
        rows = query_all(
            "SELECT * FROM media WHERE deleted_at IS NULL "
            "ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
            (limit, offset),
        )
        return jsonify(
            {
                "items": [media_lib.row_to_json(r) for r in rows],
                "total": int(total_row["n"]) if total_row else 0,
            }
        )

    @app.delete("/api/media/<int:media_id>")
    @require_auth
    def delete_media(media_id: int):
        media_lib.delete(media_id)
        return "", 204

    @app.get("/media/<int:media_id>/<path:filename>")
    def serve_media(media_id: int, filename: str):
        return media_lib.serve(media_id, filename)

    # Post blocks carry only `media_id`, so clients need a URL they can build
    # from an id alone. Same bytes, same caching, no filename required.
    @app.get("/media/<int:media_id>")
    def serve_media_by_id(media_id: int):
        return media_lib.serve_canonical(media_id, "full")

    @app.get("/media/<int:media_id>/thumb")
    def serve_media_thumb(media_id: int):
        return media_lib.serve_canonical(media_id, "thumb")

    # --------------------------------------------------------- fallback ----

    @app.get("/")
    def root():
        # The API has no UI. Say so plainly rather than 404ing, because this is
        # the URL someone will paste into a browser to check the tunnel.
        return jsonify(
            {
                "status": "ok",
                "service": "selfhosting-blog-api",
                "version": VERSION,
                "docs": "docs/API.md in the repository",
            }
        )


# waitress-serve imports this name. Keep it last so every helper exists first.
app = create_app()


if __name__ == "__main__":
    # Development only. Production is waitress, via backend/service/run.
    app.run(host="127.0.0.1", port=5000, debug=False)

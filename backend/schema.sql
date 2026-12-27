-- SelfHosting blog schema (SQLite, WAL).
--
-- This file is the whole migration story: db.py executes it on every start, so
-- every statement must be idempotent (CREATE ... IF NOT EXISTS). Column
-- additions to existing tables are handled by db.py's ensure_columns(), which
-- reads this file's intent from MIGRATIONS in db.py -- see the note there.
--
-- Conventions:
--   * times are ISO 8601 UTC strings ('2026-12-24T16:40:00Z') so they sort
--     lexicographically and need no conversion on the way out
--   * soft delete is `deleted_at IS NOT NULL`
--   * counters on `posts` are denormalised so the list and trending queries are
--     a single indexed scan with no correlated subqueries
--   * no IP is ever stored in the clear: only salted hashes, in ip_hash columns

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------- posts ----

CREATE TABLE IF NOT EXISTS posts (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  slug             TEXT    NOT NULL UNIQUE,
  title            TEXT    NOT NULL DEFAULT '',
  summary          TEXT    NOT NULL DEFAULT '',
  -- JSON array of typed blocks; see the Blocks table in docs/API.md.
  blocks           TEXT    NOT NULL DEFAULT '[]',
  -- JSON array of tag strings, kept for display order. post_tags is the
  -- queryable copy.
  tags             TEXT    NOT NULL DEFAULT '[]',
  cover_media_id   INTEGER REFERENCES media(id) ON DELETE SET NULL,
  published_at     TEXT,            -- NULL = draft
  reading_minutes  INTEGER NOT NULL DEFAULT 1,
  heart_count      INTEGER NOT NULL DEFAULT 0,
  comment_count    INTEGER NOT NULL DEFAULT 0,
  view_count       INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT    NOT NULL,
  updated_at       TEXT    NOT NULL,
  deleted_at       TEXT
);

-- The public list: WHERE deleted_at IS NULL AND published_at IS NOT NULL
-- ORDER BY published_at DESC. A partial index keeps drafts and deleted rows out
-- of the index entirely.
CREATE INDEX IF NOT EXISTS idx_posts_published
  ON posts (published_at DESC)
  WHERE deleted_at IS NULL AND published_at IS NOT NULL;

-- Trending uses the same index. It cannot be indexed on its own: the score
-- depends on the current time, so the rows are always sorted into a temp B-tree
-- after the scan. EXPLAIN QUERY PLAN confirms a covering index over the
-- counters is never chosen, and it would be paid for on every heart, comment and
-- view, so it is deliberately absent. (Dropped here for databases created by an
-- earlier version of this file.)
DROP INDEX IF EXISTS idx_posts_trending;

-- The admin list wants drafts newest-first.
CREATE INDEX IF NOT EXISTS idx_posts_updated
  ON posts (updated_at DESC)
  WHERE deleted_at IS NULL;

-- ------------------------------------------------------------ post_tags ----

-- Normalised copy of posts.tags, rewritten whenever tags change. Exists purely
-- so ?tag= is an index lookup instead of a JSON scan of every row.
CREATE TABLE IF NOT EXISTS post_tags (
  post_id  INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  tag      TEXT    NOT NULL,
  PRIMARY KEY (post_id, tag)
);

CREATE INDEX IF NOT EXISTS idx_post_tags_tag ON post_tags (tag, post_id);

-- ---------------------------------------------------------------- media ----

CREATE TABLE IF NOT EXISTS media (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  -- Served filename, e.g. 'cover.webp'. Files live in media/<id>/<filename>.
  filename       TEXT    NOT NULL,
  thumb_filename TEXT,
  mime           TEXT    NOT NULL,
  bytes          INTEGER NOT NULL DEFAULT 0,
  width          INTEGER,
  height         INTEGER,
  -- What the blogger called it on upload, for the admin media list only.
  original_name  TEXT    NOT NULL DEFAULT '',
  created_at     TEXT    NOT NULL,
  deleted_at     TEXT
);

CREATE INDEX IF NOT EXISTS idx_media_created
  ON media (created_at DESC)
  WHERE deleted_at IS NULL;

-- ------------------------------------------------------------- comments ----

CREATE TABLE IF NOT EXISTS comments (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id       INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  name          TEXT    NOT NULL,
  -- Plain text, always. Never HTML: the frontend escapes on render.
  body          TEXT    NOT NULL,
  visitor_token TEXT,
  ip_hash       TEXT,            -- salted hash, never a raw address
  created_at    TEXT    NOT NULL,
  deleted_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_comments_post
  ON comments (post_id, created_at)
  WHERE deleted_at IS NULL;

-- The two comment rate limits are counted straight off these indexes rather
-- than from a separate bucket table, so they survive a restart for free.
CREATE INDEX IF NOT EXISTS idx_comments_token_time ON comments (visitor_token, created_at);
CREATE INDEX IF NOT EXISTS idx_comments_ip_time    ON comments (ip_hash, created_at);

-- --------------------------------------------------------------- hearts ----

CREATE TABLE IF NOT EXISTS hearts (
  post_id       INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  visitor_token TEXT    NOT NULL,
  created_at    TEXT    NOT NULL,
  PRIMARY KEY (post_id, visitor_token)
);

CREATE INDEX IF NOT EXISTS idx_hearts_post ON hearts (post_id);

-- ---------------------------------------------------------------- views ----

-- One row per visitor per post per day: the 24h dedup in docs/API.md is a
-- calendar-day dedup, which the primary key enforces without a read first.
CREATE TABLE IF NOT EXISTS views (
  post_id       INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  visitor_token TEXT    NOT NULL,
  day           TEXT    NOT NULL,   -- 'YYYY-MM-DD' UTC
  created_at    TEXT    NOT NULL,
  PRIMARY KEY (post_id, visitor_token, day)
);

CREATE INDEX IF NOT EXISTS idx_views_post_day ON views (post_id, day);

-- ----------------------------------------------------- request counter ----

-- Telemetry's requests_today. One row per UTC day, upserted in after_request.
CREATE TABLE IF NOT EXISTS request_counter (
  day   TEXT    PRIMARY KEY,        -- 'YYYY-MM-DD' UTC
  count INTEGER NOT NULL DEFAULT 0
);

-- ------------------------------------------------------- login attempts ----

-- Backs the 5-per-15-minutes login limit. Rows are pruned on write.
CREATE TABLE IF NOT EXISTS login_attempts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ip_hash    TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_login_attempts ON login_attempts (ip_hash, created_at);

-- ----------------------------------------------------------------- meta ----

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- ---------------------------------------------------------- subscribers ----

-- Newsletter sign-ups from the footer and the end of each post. Email is the
-- only thing stored; the IP hash exists purely to rate-limit the form.
CREATE TABLE IF NOT EXISTS subscribers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  ip_hash    TEXT,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_subscribers_created ON subscribers (created_at DESC);

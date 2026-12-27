# API contract

Frozen interface between `frontend/` and `backend/`. Agents on either side build
against this document, not against each other's code. Changes go through the
supervisor.

Base URL comes from `frontend/shared/config.js` (`API_BASE`). All responses are
JSON except media files. All times are ISO 8601 UTC strings.

## Conventions

- Auth: `Authorization: Bearer <token>` on blogger-only routes, marked **[auth]**.
- Errors: HTTP status + `{"error": {"code": "slug", "message": "human text"}}`.
  The `message` is shown to users, so write it in the voice from `docs/DESIGN.md`.
- Rate limited routes return `429` with `Retry-After` in seconds.
- Pagination: `?limit=` (default 20, max 50) and `?offset=`. List responses are
  `{"items": [...], "total": n}`.

## Health and telemetry

### `GET /api/health`
`{"status": "ok", "version": "1.0.0"}` — cheap, no DB hit.

### `GET /api/telemetry`
Drives the dashboard console. Safe for anonymous callers — **no secrets, no
paths, no IPs**. Cache 10s server-side.

```json
{
  "uptime_seconds": 184021,
  "battery_percent": 87,
  "battery_charging": true,
  "storage_used_bytes": 4123000000,
  "storage_total_bytes": 128000000000,
  "requests_today": 1420,
  "posts_published": 12,
  "server_time": "2026-12-24T16:40:00Z"
}
```

Any field the phone cannot report comes back `null` — the UI must degrade, not
break. Battery comes from `termux-battery-status` if Termux:API is present.

## Auth

One blogger. Credentials are a username plus an Argon2id hash in the phone's
`.env`. There is no registration route and no password reset — deliberate.

### `POST /api/auth/login`
Body `{"username": "...", "password": "..."}` → `{"token": "...", "expires_at": "..."}`.
JWT, 30 day expiry, signed with `JWT_SECRET`. Rate limited: 5 attempts per 15
minutes per IP, then 429.

### `GET /api/auth/me` **[auth]**
`{"username": "..."}`. Used by the admin panel to check a stored token is still
valid on load.

## Posts

A post's body is an array of typed blocks (see **Blocks** below), not HTML. The
renderer and the editor both switch on `type`.

### `GET /api/posts`
Public list. Query: `limit`, `offset`, `tag`, `sort` = `new` (default) or
`trending`. Returns **summary objects only** — never block content:

```json
{"items": [{
  "id": 7, "slug": "running-flask-on-a-phone",
  "title": "Running Flask on a phone",
  "summary": "Two sentences the blogger writes by hand.",
  "cover_url": "/media/31/cover.webp",
  "tags": ["termux", "python"],
  "published_at": "2026-12-20T09:00:00Z",
  "reading_minutes": 6,
  "heart_count": 14, "comment_count": 3, "view_count": 210
}], "total": 12}
```

### `GET /api/posts/:slug`
Full post including `"blocks": [...]`. Drafts return 404 unless **[auth]**.

### `POST /api/posts` **[auth]**
Creates a draft. Body `{"title"}` minimum. Returns the full post.

### `PUT /api/posts/:id` **[auth]**
Body may contain `title`, `summary`, `slug`, `tags`, `cover_media_id`, `blocks`.
Partial updates allowed. Used for autosave — must be cheap and idempotent.

### `POST /api/posts/:id/publish` **[auth]** / `POST /api/posts/:id/unpublish` **[auth]**
Sets `published_at`. Publishing requires a non-empty `title` and `summary`;
otherwise 422 explaining which is missing.

### `DELETE /api/posts/:id` **[auth]**
Soft delete. Cascades to hide comments.

### `POST /api/posts/:id/view`
Fire-and-forget counter. Deduped per visitor token per 24h. Always 204.

## Blocks

The editor produces these; the reader renders them. Unknown types render as
nothing, never as an error — this keeps old posts safe when types are added.

| `type` | Fields |
|---|---|
| `paragraph` | `html` (sanitized subset: `b i em strong a code br`) |
| `heading` | `level` (2 or 3), `text` |
| `image` | `media_id`, `alt`, `caption`, `size` (`inline`\|`wide`\|`full`) |
| `gallery` | `items[]` of `{media_id, alt, caption}` |
| `file` | `media_id`, `label` |
| `video` | `provider` (`youtube`\|`vimeo`), `url`, `embed_id`, `title` |
| `quote` | `text`, `cite` |
| `code` | `lang`, `code` |
| `callout` | `tone` (`note`\|`warn`\|`success`), `text` |
| `card` | `title`, `body`, `href`, `media_id`, `variant` (`plain`\|`feature`) |
| `carousel` | `slides[]` of `{media_id, title, body, href}` |
| `divider` | — |

**Video is embed-only by design.** There is no video upload. The backend rejects
`video/*` uploads with a 415 explaining why, and the editor's video block takes a
YouTube or Vimeo URL and extracts the id.

## Media

Images, PDFs and documents only.

### `POST /api/media` **[auth]**
`multipart/form-data`, field `file`. Returns:
`{"id": 31, "url": "/media/31/cover.webp", "mime": "image/webp", "bytes": 81200, "width": 1600, "height": 900}`

Limits enforced server-side: **25 MB** per file, images re-encoded to WebP with a
max edge of 2000px and a thumbnail generated. Accepted: `image/*` (not gif
animation beyond 10 MB), `application/pdf`, common office and text types.
Rejected: `video/*` (415), executables, anything else (415).

### `GET /media/:id/:filename`
Public, no auth. Long cache headers, supports range requests. This path is
deliberately outside `/api/`.

### `DELETE /api/media/:id` **[auth]**
422 if the media is still referenced by any post block.

## Engagement

### `GET /api/posts/:id/comments`
`{"items": [{"id": 3, "name": "Sam", "body": "...", "created_at": "..."}], "total": 3}`

### `POST /api/posts/:id/comments`
Body `{"name", "body"}`. Posts immediately — no moderation queue. Constraints:
name 1–40 chars, body 1–2000 chars, both stored as plain text and escaped on
render. Rate limited: 3 per 10 minutes per visitor token, 10 per hour per IP.
Honeypot field `website` must be empty or the request 204s without saving.

### `DELETE /api/comments/:id` **[auth]**
The blogger's cleanup tool.

### `POST /api/posts/:id/heart` / `DELETE /api/posts/:id/heart`
Anonymous toggle, deduped by visitor token cookie. Returns
`{"heart_count": 15, "hearted": true}`. Must feel instant — the UI updates
optimistically and reconciles with the response.

## Visitor token

Comments, hearts and view-dedup all need to tell visitors apart without
accounts. The backend sets `vt`, an opaque random cookie: `HttpOnly`, `Secure`,
`SameSite=Lax`, `Domain=.<your-domain>`, 1 year.

`SameSite=Lax` works here **only because** the Pages site and the API are
subdomains of one registered domain, which makes them same-site. This is the
main technical reason the custom domain matters — see `docs/DOMAIN.md`.

## CORS

Allowed origins come from the `CORS_ORIGINS` env var. `Access-Control-Allow-
Credentials: true`, and the allowed origin is echoed exactly — never `*`, which
is invalid with credentials.

Allowed headers must include `Authorization` and `Content-Type`. If a tunnel
requires an extra request header, it must be added here too, or the browser's
preflight `OPTIONS` fails before any route runs.

---

# Additions made during implementation

The backend added these after the contract was frozen. They are additive — no
contracted field or status code changed — and are recorded here so this document
stays the single source of truth.

## Extra routes

### `GET /api/media` **[auth]**
Lists uploaded media. The admin panel's media picker needs this and the original
contract had no route for it.

### `GET /api/posts?status=draft|all` **[auth]**
Includes drafts in the list. Honoured **only** for an authenticated caller —
anonymous requests always get published posts regardless of this parameter.


### `GET /media/:id` and `GET /media/:id/thumb`
Public. Serve media **by id alone**, because post blocks carry only `media_id`
and never the stored filename — a client rendering a block cannot build the
canonical `/media/:id/:filename` URL. Same bytes, same caching. `/thumb` falls
back to the full file when there is no thumbnail (PDFs, documents).

The named form stays canonical for covers and direct links. Blocks use the
id-only form.

### `hearted` on `GET /api/posts/:slug`
Boolean: whether **this** visitor has already hearted the post, resolved from
the `vt` cookie. Without it the reader has to guess from `localStorage`, which
is wrong on a second device.

### `GET /`
A plain service banner. Exists because this URL gets pasted into a browser to
check whether the tunnel is up.

## Extra fields

`thumb_url` on media objects and on the `POST /api/media` response. Prefer it
over the full image anywhere a thumbnail will do — every byte leaves the phone.

## Status codes the contract left open

| Code | Meaning |
|---|---|
| `413 file_too_large` | Upload over the 25 MB cap (10 MB for animated GIFs). Distinct from 415, which is wrong *type*. |
| `409 slug_taken` | A `PUT` tried to take a slug another post already owns. |
| `503 not_configured` | The phone's `.env` is missing a required key. |

## Behaviour worth knowing when building against this

- **Media URLs are relative** (`/media/31/cover.webp`). Clients must prepend
  `MEDIA_BASE`. A bare relative URL resolves against the Pages origin and 404s.
- **`paragraph.html` has no wrapping `<p>`** — the renderer supplies the block
  element. The sanitizer strips `<p>` and adds `rel="noopener noreferrer"`.
- **Comment `name` and `body` are plain text**, never HTML. Escape on render.
  This is the main XSS surface on the public site.
- **Images are stripped of EXIF** on upload, so phone-camera GPS never ships.
- **`requests_today` excludes** `/api/health` and `/api/telemetry`, so dashboard
  polling does not inflate the number shown to visitors.
- **`uptime_seconds` is the backend process's uptime**, not the phone's boot
  time. Label it honestly in UI.
- **Animated GIFs stay GIFs** (capped at 10 MB) rather than being re-encoded —
  re-encoding animation on a phone is slow and lossy. A still thumbnail is still
  generated.
- **The login limiter clears on success**, so the blogger is never locked out by
  someone else guessing from the same address.

## Newsletter

### `POST /api/subscribe`
Body `{"email", "website"}`. Stores an address and nothing else. Returns `201
{"subscribed": true}`.

Deliberately returns the same `201` whether or not the address was already on
the list — anything else would turn the form into a way to test whether a given
person reads this blog. Honeypot `website` silently `204`s. Rate limited to 5
sign-ups per hour per hashed IP. `422 bad_email` for input that cannot be an
address.

### `GET /api/subscribers` **[auth]**
`{"items": [{"id", "email", "created_at"}], "total": n}`, newest first, capped
at 500. There is no send mechanism yet — this is the list, not a mailer.

## Block designs

Every block may carry `design`: a lowercase slug naming a visual treatment the
writer chose, e.g. `{"type": "quote", "design": "pull", ...}`.

**The server does not own the list.** It validates only that the value is a
short `[a-z0-9-]` slug and stores it verbatim, so adding a design is a frontend
change and needs no backend deploy. The catalogue lives in
`frontend/shared/designs.js`, and each entry has a matching
`[data-design="…"]` rule in `frontend/styles/read.css`.

An unrecognised design falls back to the first one listed for that block type,
so a post written against a newer editor still renders.

The renderer puts the chosen design on the element as `data-design`, alongside
`data-block` with the block type. **The markup never differs between designs** —
that is what lets the editor's preview tiles be the real thing rather than
illustrations of it.

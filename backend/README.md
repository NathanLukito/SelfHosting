# Backend

Flask + SQLite, served by waitress on `127.0.0.1:5000`, running in Termux on an
Android phone behind a Cloudflare Tunnel. It implements `docs/API.md` exactly;
that document is the contract, this one is the operating manual.

```
backend/
  app.py            app factory + every route
  db.py             connections, WAL, migrate-on-start
  auth.py           Argon2id + JWT + rate limits   (also the hash generator CLI)
  media.py          uploads, WebP re-encoding, serving
  telemetry.py      uptime, battery, storage, request counter
  sanitize.py       the paragraph-HTML allowlist
  errors.py         the one error envelope
  schema.sql        the whole schema, replayed on every start
  service/run       termux-services run script
  .env.example      every key, no values
```

## Install on the phone

Termux, no root, aarch64, CPython 3.13.

```sh
pkg update
pkg install python python-pip git build-essential libffi libwebp libjpeg-turbo
pkg install termux-api          # optional: battery telemetry
pkg install termux-services     # if not already installed

git clone https://github.com/<you>/SelfHosting.git ~/SelfHosting
cd ~/SelfHosting/backend

python -m venv venv
./venv/bin/pip install --upgrade pip wheel
./venv/bin/pip install -r requirements.txt
```

Notes on the dependencies, because two of them are the ones that can go wrong:

- **argon2-cffi** builds a small C extension through cffi. That is what
  `build-essential` and `libffi` are for. It is the one package here that
  compiles, and it takes a minute or two on an old phone.
- **Pillow** has a Termux wheel; if pip decides to build it anyway,
  `libwebp` and `libjpeg-turbo` are what it needs. WebP support is not optional
  here -- every uploaded image is re-encoded to WebP.

Everything else (Flask, flask-cors, waitress, PyJWT) is pure Python.

## Configure

```sh
cp .env.example .env
nano .env
```

Three values have to be generated rather than invented:

```sh
# 1. The password hash. Prompts twice, prints one line to paste into .env.
#    The password itself is never echoed and never reaches shell history.
./venv/bin/python auth.py

# 2. The JWT signing key.
./venv/bin/python -c "import secrets; print(secrets.token_urlsafe(48))"

# 3. The IP hash salt. Same command, a different value.
./venv/bin/python -c "import secrets; print(secrets.token_urlsafe(48))"
```

The hash starts with `$argon2id$` and contains `$` characters. Paste it into
`.env` **unquoted** -- `.env` is parsed by `app.load_env()`, not by a shell, so
the dollars are safe, but wrapping it in double quotes in a shell `export` would
mangle it.

`ADMIN_PASSWORD_HASH` is the only copy of the credential. There is no password
reset route by design: to change the password, generate a new hash and restart.
Changing `JWT_SECRET` signs every existing session out, which is the manual
"log out everywhere".

For production, `CORS_ORIGINS` must list the Pages origin exactly
(`https://www.example.com`, scheme and host, no trailing slash, no path), and
`COOKIE_DOMAIN` must be `.example.com` so the `vt` cookie is shared between the
Pages site and the API. That shared registered domain is the whole reason
`SameSite=Lax` works here -- see `docs/DOMAIN.md`.

## Run

```sh
cd ~/SelfHosting/backend
./venv/bin/waitress-serve --listen=127.0.0.1:5000 app:app
curl http://127.0.0.1:5000/api/health
```

Then as a service, so it survives a reboot:

```sh
mkdir -p $PREFIX/var/service/backend/log
ln -sf ~/SelfHosting/backend/service/run $PREFIX/var/service/backend/run
ln -sf $PREFIX/share/termux-services/svlogger $PREFIX/var/service/backend/log/run
chmod +x ~/SelfHosting/backend/service/run
sv-enable backend
sv status backend
```

| Task | Command |
|---|---|
| Status | `sv status backend` |
| Logs | `tail -f $PREFIX/var/log/sv/backend/current` |
| Restart | `sv restart backend` |
| Deploy | `cd ~/SelfHosting && git pull && sv restart backend` |

`service/run` hard-codes `$HOME/SelfHosting/backend`; edit the one line at the
top if the clone lives somewhere else. It must keep its LF line endings and its
`#!/data/data/com.termux/files/usr/bin/sh` shebang -- `backend/.gitattributes`
pins the line endings so a Windows checkout cannot break it. If git did not
preserve the executable bit, `chmod +x` it (above) or the service will not start.

Bind address is `127.0.0.1` deliberately. The Cloudflare Tunnel runs on the same
device and is the only thing that should be able to reach the app; `0.0.0.0`
would publish it to every wifi network the phone ever joins.

## What lives where

| Thing | Path | In git? |
|---|---|---|
| Database | `backend/blog.db` (+ `-wal`, `-shm`) | no |
| Uploads | `backend/media/<id>/<filename>` | no |
| Secrets | `backend/.env` | no |

All three are gitignored. They exist on exactly one phone and are not replicated
anywhere, which `docs/ARCHITECTURE.md` records as a deliberate choice rather than
an oversight: losing the data is an accepted tradeoff on a personal project. If
that ever changes, `sqlite3 blog.db ".backup out.db"` plus a copy of `media/` is
the whole blog -- but nothing in this backend assumes a backup exists, and
nothing here should be rewritten to add one without the supervisor asking.

## Design decisions worth knowing

**WAL.** `db.py` turns on WAL on every connection. Readers never block the
writer, so a 20 MB upload does not stall the dashboard polling telemetry. WAL
also means the database is three files, not one -- copy all three, or use
`.backup`.

**Migrations.** `schema.sql` is replayed on every start and is written to be
idempotent. New columns on an existing table go in `ADDED_COLUMNS` in `db.py`;
anything larger than that needs a real migration and a thought about downtime.

**Trending.** Computed in SQL, in one pass over the same index the list query
uses:

```
(2*hearts + 3*comments + 0.2*views) / pow(hours_since_published + 2, 1.5)
```

Hearts count more than views because they cost the reader something; the 1.5
exponent is what stops a three-week-old post from outranking today's purely by
having accumulated views. `pow()` is registered from Python as `sh_pow` rather
than relying on SQLite's own, which only exists when it was compiled with
`SQLITE_ENABLE_MATH_FUNCTIONS` -- not something to count on in Termux.

**Comments** post immediately, with no moderation queue, and are stored as plain
text. The frontend escapes them on render. Three limits hold the line: 1-40 and
1-2000 characters, 3 per 10 minutes per visitor token, 10 per hour per IP, and a
`website` honeypot field that answers `204` without saving so a bot believes it
succeeded. The rate limits are counted straight off the `comments` table, so
they survive a restart without a bucket table to keep in sync.

**Paragraph HTML** is sanitised on save by `sanitize.py` against a six-tag
allowlist (`b i em strong a code br`), written by hand rather than pulling in
bleach and html5lib. Nothing is passed through: text is re-escaped and allowed
tags are re-emitted from scratch with only `href` on `a`, restricted to http,
https, mailto, root-relative and fragment URLs.

**No raw IP is ever stored or logged.** The rate limiters work on a salted
HMAC-SHA256 of the address, truncated to 32 hex characters. Behind the tunnel
the address comes from `CF-Connecting-IP`, because `remote_addr` is always
`127.0.0.1`.

**Uploads** are re-encoded, which is also how metadata gets stripped: a WebP
written from pixels carries no EXIF, so a photo straight off a phone loses its
GPS coordinates on the way in. Animated GIFs are the one exception -- they are
stored as uploaded, capped at 10 MB, with a still thumbnail.

**Video uploads are refused with 415.** Not a limitation to work around: the
phone's upload bandwidth is the ceiling for the whole site, so video is an
embed. The error message says so.

## Telemetry, honestly

`GET /api/telemetry` returns `null` for anything the phone cannot report, and
never errors. Three fields need a footnote:

- **`uptime_seconds`** is this process's uptime -- how long the backend has been
  answering, which is what `sv restart backend` resets. Not Android's boot time.
- **`battery_percent` / `battery_charging`** come from `termux-battery-status`,
  which needs both the `termux-api` package and the Termux:API app. Without
  either, both fields are `null` forever: the probe remembers its first failure
  rather than spawning a subprocess that hangs every ten seconds.
- **`requests_today`** counts requests to `/api/*` for the current UTC day,
  excluding preflights, `/api/health` (the contract promises it never touches
  the database) and `/api/telemetry` (the dashboard polls it every 15 seconds,
  which would make the number a measure of the console being open).

The whole report is cached for 10 seconds; `uptime_seconds` and `server_time`
are refreshed on every call inside that window so the console's live values keep
ticking.

## Developing on a PC

Same steps, minus Termux:

```sh
python -m venv venv
venv/Scripts/pip install -r requirements.txt      # venv/bin/pip on Linux/macOS
cp .env.example .env
venv/Scripts/python auth.py                       # generate a dev hash
```

In `.env`, set `COOKIE_SECURE=false` (a `Secure` cookie is dropped over plain
http), leave `COOKIE_DOMAIN` empty, and point `CORS_ORIGINS` at whatever serves
`frontend/`. Then:

```sh
venv/Scripts/waitress-serve --listen=127.0.0.1:5000 app:app
```

Two things cannot be exercised off a phone, and both are written to degrade
rather than fail: `termux-battery-status` does not exist, so battery is `null`,
and `os.statvfs` does not exist on Windows, so storage falls back to
`shutil.disk_usage` on the backend directory.

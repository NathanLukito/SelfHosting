# SelfHosting

A small blog whose backend runs on an old Android phone in a cupboard. The
static site is served by GitHub Pages; the API, the database and the uploaded
media live on the phone and reach the internet through a Cloudflare Tunnel.

The dashboard is a status console for that phone — real uptime, battery and
request counts, not decoration. Reading a post is deliberately the opposite: a
quiet page with none of it visible.

```
visitor's browser
   │
   ├─ HTML/CSS/JS  ──────────────►  GitHub Pages   (www.nathanspersonal.win)
   │                                 static, free, always up
   │
   └─ fetch() JSON + media ───────►  Cloudflare Tunnel  (api.nathanspersonal.win)
                                        │
                                        └─► phone, Termux
                                              waitress → Flask → SQLite
                                              media files on disk
```

The phone never talks to GitHub. The browser talks to both. When the phone is
off the site still loads and shows an offline state — that is a requirement, not
a fallback.

## Layout

```
frontend/   everything GitHub Pages serves. No build step.
backend/    Flask app, SQLite schema, termux-service run script.
docs/       the contracts and the operational docs.
.github/    Pages deploy + PR checks.
```

## Branches

| Branch | Role |
|---|---|
| `main` | Production. Pages deploys from here; the phone pulls from here. Protected. |
| `develop` | Integration. Work lands here first. |
| `feat/<area>-<thing>` | Short-lived feature work. |
| `fix/<thing>` | Short-lived bug work. |

Flow: `feat/*` → `develop` → `main`.

## Running locally

The frontend is plain ES modules, so it needs a static server — `file://` will
not work with imports.

```
cd frontend
```
```
python -m http.server 8000
```

Open `http://localhost:8000/`. `frontend/shared/config.js` points `API_BASE` at
`http://127.0.0.1:5000` automatically when the host is `localhost`.

For the backend, in a second terminal:

```
cd backend
```
```
python -m venv venv
```
```
venv\Scripts\activate
```
```
pip install -r requirements.txt
```
```
copy .env.example .env
```

Then fill in `.env`. `backend/.env.example` documents every key; `python auth.py`
generates the Argon2 password hash, and `docs/DEPLOY.md` section 1.4 has the
rest. For local work set `CORS_ORIGINS=http://localhost:8000`, leave
`COOKIE_DOMAIN` empty and set `COOKIE_SECURE=false`, then:

```
python -m flask --app app run --port 5000
```

## Docs

| File | What it answers |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How the pieces fit, and the constraints that are deliberate. Frozen. |
| [docs/API.md](docs/API.md) | The frontend/backend contract, route by route. Frozen. |
| [docs/DESIGN.md](docs/DESIGN.md) | Tokens, type, motion, voice, and the patterns that are banned. Frozen. |
| [docs/DOMAIN.md](docs/DOMAIN.md) | **What domain to buy and where.** Why it is a cookie problem, which DNS records to create, and the Cloudflare proxy gotcha. |
| [docs/DEPLOY.md](docs/DEPLOY.md) | First-time setup: phone, boot hook, tunnel, Pages, verification. |
| [docs/RUNBOOK.md](docs/RUNBOOK.md) | Logs, restarts, triage when the site says offline, secret rotation, open security issues. |

Start with `docs/DOMAIN.md` — the custom domain is what makes the visitor cookie
work, and nothing else can be finished without it.

## Known constraints

- Availability is the phone's availability.
- Upload bandwidth is the ceiling: images and documents only, video is embedded.
- One SQLite file on one device. No scaling, and **no backups by choice** — see
  `docs/ARCHITECTURE.md`.

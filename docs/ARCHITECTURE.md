# Architecture and repo structure

## Shape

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

The phone never talks to GitHub. The visitor's browser talks to both. If the
phone is off, the site still loads and shows an offline state — that is a design
requirement, not a fallback.

## Layout

```
frontend/              everything GitHub Pages serves
  index.html           dashboard (the console)
  post.html            reading view, ?slug=...
  admin/index.html     blogger login + editor
  shared/
    tokens.css         design tokens  [supervisor-owned]
    config.js          API_BASE       [supervisor-owned]
    api.js             fetch wrapper  [supervisor-owned]
  assets/
backend/
  app.py               Flask app factory + routes
  db.py  auth.py  media.py  telemetry.py
  schema.sql
  requirements.txt
  .env.example         never commit a real .env
  service/run          termux-services run script
docs/                  this contract set
.github/workflows/     Pages deploy
```

## Branches

| Branch | Role |
|---|---|
| `main` | Production. GitHub Pages deploys from here. Protected — merge only. |
| `develop` | Integration. Agent work lands here first and is tested together. |
| `feat/<area>-<thing>` | Short-lived. `feat/backend-auth`, `feat/admin-editor`. |
| `fix/<thing>` | Short-lived bug work. |

Flow: `feat/*` → `develop` → `main`. The phone deploys by pulling `main` and
running `sv restart backend`, so nothing reaches the phone until it is merged.

`testGithubPages` was the throwaway branch from the placeholder site. Delete it
once `main` is live.

## Deployment

**Frontend** — a GitHub Action publishes `frontend/` to Pages on every push to
`main`. No build step: the site is ES modules and plain CSS, so what is in the
repo is what ships. Pages source must be set to **GitHub Actions**, not a branch.

**Backend** — on the phone:

```
cd ~/SelfHosting && git pull && sv restart backend
```

Secrets live only in `backend/.env` on the phone, which is gitignored. The repo
is public; `.env.example` documents the keys without values.

## Why a monorepo

One history, one issue tracker, and an API change that touches both sides is a
single atomic commit. The cost — the backend being public — is acceptable
because every secret is in the phone's `.env` and nothing in `backend/` is
sensitive on its own.

## Known constraints

- **Availability is the phone's availability.** Posts, comments and hearts are
  unavailable when it is off. The static shell always loads.
- **Upload bandwidth is the ceiling.** Hence images and documents only; video is
  embedded from YouTube or Vimeo. See `docs/API.md`.
- **No horizontal scaling, ever.** SQLite with WAL on one device. For ~10 users
  this is correct and simple; it is not a starting point for more.
- **No backups, by choice.** The SQLite file and `media/` live on one phone and
  are not replicated anywhere. This is a personal project and losing the data is
  an accepted tradeoff — it is not an oversight, so please don't "fix" it.

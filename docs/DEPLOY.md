# First-time setup

Start-to-finish, in order. Follow it top to bottom once; after that, day-to-day
operations live in `docs/RUNBOOK.md`.

## How to read this

- **One command per line, always.** Your SSH client splits long lines and the
  result is a half-executed command. Never paste a multi-line block into the
  shell; paste one line, press enter, read the output, then the next line.
- When a file has to be written, use a heredoc (`cat > file <<'EOF'`). Those do
  paste reliably. Everything else is one line at a time.
- If you see `^[[200~` in the prompt, that is bracketed-paste junk. `Ctrl+C`,
  then paste again.
- Avoid `!` in any password typed on a command line — bash history expansion
  eats it. Single-quote it, or use the `getpass` one-liners below, which never
  put the password on the command line at all.
- `$PREFIX` is `/data/data/com.termux/files/usr`. `~` is
  `/data/data/com.termux/files/home`. Service `run` scripts cannot rely on `~`
  or `$PREFIX` being set, so they use the full paths.

Connect:

```
ssh -p 8022 u0_a358@100.123.238.12
```

Replace `nathanspersonal.win` throughout with the real domain from `docs/DOMAIN.md`.
The phone steps (1 and 2) work without a domain. Step 3 needs one.

---

## 1. Phone: the backend

### 1.1 Packages

```
pkg update -y
```
```
pkg upgrade -y
```
```
pkg install -y python git openssl-tool clang make libffi sqlite termux-services termux-api
```

`clang`, `make` and `libffi` are only needed so `argon2-cffi` can build its C
extension. `termux-api` is what lets the telemetry route read the battery; the
companion **Termux:API app** must also be installed, from the same source as
Termux (see 2.1 — the same-source rule applies to every Termux add-on).

Pillow is painful to build from source on a phone. Take the prebuilt one:

```
pkg install -y python-pillow
```

Confirm the interpreter:

```
python -V
```

Expect `Python 3.13.x` on aarch64.

### 1.2 Clone the repo

```
git clone https://github.com/nathanlukito/SelfHosting.git ~/SelfHosting
```
```
cd ~/SelfHosting
```
```
git checkout main
```

The phone only ever runs `main`. Nothing reaches it until it is merged.

### 1.3 Virtualenv and dependencies

The service runs the app out of a virtualenv at `backend/venv` — that is the
interpreter path hardcoded in `backend/service/run`, so the name matters.

```
cd ~/SelfHosting/backend
```
```
python -m venv venv
```
```
./venv/bin/pip install --upgrade pip wheel
```
```
./venv/bin/pip install -r requirements.txt
```

This takes a few minutes; `argon2-cffi` compiles. If it fails, the cause is
almost always a missing `clang` or `libffi` from 1.1.

Pillow is the other likely failure. If building it from source stalls or dies,
let the venv borrow the Termux build instead of compiling its own:

```
./venv/bin/pip uninstall -y Pillow
```
```
python -c "import PIL, os; print(os.path.dirname(os.path.dirname(PIL.__file__)))"
```

Put that directory in a `.pth` file inside the venv so the system Pillow is
importable from it:

```
echo "/data/data/com.termux/files/usr/lib/python3.13/site-packages" > ~/SelfHosting/backend/venv/lib/python3.13/site-packages/termux.pth
```

Check everything imports:

```
./venv/bin/python -c "import flask, waitress, jwt, argon2, PIL; print('imports ok')"
```

### 1.4 Create the .env

`backend/.env.example` is the source of truth for the keys. Copy it and fill it
in — do not retype it from memory, and if anything below disagrees with it,
`.env.example` wins:

```
cd ~/SelfHosting/backend
```
```
cp .env.example .env
```
```
chmod 600 .env
```

Generate the secrets, one at a time, and keep each output.

JWT signing secret:

```
./venv/bin/python -c "import secrets; print(secrets.token_urlsafe(48))"
```

IP hash salt — run the same command again for a second, different value:

```
./venv/bin/python -c "import secrets; print(secrets.token_urlsafe(48))"
```

Argon2id password hash. The backend ships a helper that prompts for the
password, so it never lands in your shell history, and prints the finished
`ADMIN_PASSWORD_HASH=` line ready to paste:

```
./venv/bin/python auth.py
```

Now fill in the file:

```
nano .env
```

What each key needs:

| Key | Value |
|---|---|
| `ADMIN_USERNAME` | your blogger username |
| `ADMIN_PASSWORD_HASH` | the whole `$argon2id$...` string. **No quotes** — it contains `$` |
| `JWT_SECRET` | the first generated token |
| `IP_HASH_SALT` | the second generated token |
| `CORS_ORIGINS` | `https://www.nathanspersonal.win,https://nathanspersonal.win` — comma-separated, exact origins, no trailing slash |
| `COOKIE_DOMAIN` | `.nathanspersonal.win` — leading dot |
| `COOKIE_SECURE` | `true` |
| `DB_PATH` | leave empty (defaults to `backend/blog.db`) |
| `MEDIA_ROOT` | leave empty (defaults to `backend/media`) |

Before the domain exists, set `CORS_ORIGINS` to the origin you are actually
testing from (`http://localhost:8000`), leave `COOKIE_DOMAIN` empty so the
cookie is host-only, and set `COOKIE_SECURE=false` if you are testing over plain
HTTP. Change all three back before going public.

`.env` is gitignored, so `git pull` will never touch or overwrite it. It is the
only file on the phone that is not in the repo.

### 1.5 Initialise the database

The backend applies `schema.sql` on first run. If you want it to exist up front:

```
sqlite3 ~/SelfHosting/backend/blog.db < ~/SelfHosting/backend/schema.sql
```

Check the tables landed:

```
sqlite3 ~/SelfHosting/backend/blog.db ".tables"
```

The database, its `-wal`/`-shm` sidecars and `media/` are all gitignored.

### 1.6 Install the backend as a termux-service

`termux-services` is already installed and working, and `backend/service/run` is
already in the repo — do not write your own. Symlink to the repo copy so that a
`git pull` picks up any change to it:

```
mkdir -p $PREFIX/var/service/backend/log
```
```
ln -sf ~/SelfHosting/backend/service/run $PREFIX/var/service/backend/run
```
```
ln -sf $PREFIX/share/termux-services/svlogger $PREFIX/var/service/backend/log/run
```

Enable and start it:

```
sv-enable backend
```
```
sv status backend
```

Expect `run: backend: (pid NNNN) Ns`. If it says `down`, read the log:

```
tail -40 $PREFIX/var/log/sv/backend/current
```

> The run script does **not** export `.env` — the app loads it itself at import
> time. A real environment variable overrides the file, which is how you
> temporarily change one setting without editing `.env`.

### 1.7 Verify locally

```
curl -s http://127.0.0.1:5000/api/health
```

Expect `{"status": "ok", "version": "1.0.0"}`.

```
curl -s http://127.0.0.1:5000/api/telemetry
```

Null fields are fine and expected — the UI degrades. Non-null `battery_percent`
means Termux:API is working.

Now prove the bind is correct. From the **PC**, over the tailnet:

```
curl -s --max-time 5 http://100.123.238.12:5000/api/health
```

This must **fail** (connection refused / timeout). The backend binds
`127.0.0.1` only and is reachable solely through the tunnel. A success here is a
misconfiguration, not a convenience.

---

## 2. Fix the boot gap

**This is a real open problem right now.** `~/.termux/` does not exist on the
phone — there is no boot hook of any kind. After a reboot, nothing starts: not
the backend, not the tunnel, and **not even sshd**, so you cannot SSH in to fix
it. You have to pick up the phone, unlock it, and open Termux by hand.

Fix it before you depend on anything above.

### 2.1 Install Termux:Boot — from the same source as Termux

Termux and its add-ons must come from the **same source**. F-Droid builds and
GitHub builds are signed with different keys, and Android refuses to let
differently-signed apps share data. The failure is silent: Termux:Boot installs
fine, opens fine, and simply never runs your script.

Termux here was installed from F-Droid/GitHub, not Play Store. So:

- If Termux came from **F-Droid**, install Termux:Boot from F-Droid.
- If Termux came from **GitHub releases**, install the Termux:Boot APK from
  `github.com/termux/termux-boot/releases`.

Check which, if you do not remember — on the phone, long-press the Termux icon →
App info → the installer is listed as "App installed from F-Droid" or
"Installed from unknown source". Match it.

Same rule for Termux:API from 1.1.

### 2.2 Open Termux:Boot once

Launch the Termux:Boot app from the launcher, once, and let it show its (empty)
screen. Until it has been opened at least once, Android never grants it the
`RECEIVE_BOOT_COMPLETED` broadcast and it will not fire. This single tap is the
most commonly missed step in the whole setup.

### 2.3 Create the boot script

```
mkdir -p ~/.termux/boot
```

```
cat > ~/.termux/boot/start-services <<'EOF'
#!/data/data/com.termux/files/usr/bin/sh
termux-wake-lock
. /data/data/com.termux/files/usr/etc/profile
EOF
```

```
chmod +x ~/.termux/boot/start-services
```

What the two lines do:

- `termux-wake-lock` stops Android suspending the CPU out from under the
  services. Without it everything "runs" but stops answering within minutes of
  the screen going off.
- Sourcing `$PREFIX/etc/profile` runs the `profile.d` snippet that
  `termux-services` installs, which starts `runsvdir`. That in turn starts every
  enabled service. Nothing else needs to be listed here — enabling a service with
  `sv-enable` is what puts it in the boot path.

The path is hardcoded because `$PREFIX` is not guaranteed to be set in the
Termux:Boot environment.

### 2.4 Make sure sshd is enabled, not just running

`sshd` is currently up, but being up is not the same as being enabled:

```
sv-enable sshd
```

Idempotent. Do it so that a reboot gets you remote access back without touching
the phone.

### 2.5 Exempt Termux from battery optimisation

Without this, Android kills Termux in the background within hours and the
services die with it. The wake lock alone is not enough.

On the phone:

1. Settings → Apps → **Termux** → Battery → **Unrestricted** (some builds call
   it "Don't optimise" or "No restrictions").
2. Do the same for **Termux:Boot** and **Termux:API**.
3. On Xiaomi/MIUI, Samsung, Huawei, Oppo and OnePlus there is a *second*,
   separate setting — "Autostart", "Auto-launch" or "Allow background activity".
   Enable it for Termux too. These OEM layers ignore the standard Android
   exemption.
4. Samsung also has Settings → Battery → Background usage limits → **Never
   sleeping apps** → add Termux.

Pull down the Termux notification and confirm it shows the wake lock is held.

### 2.6 Verify the boot gap is actually closed

The only honest test is a reboot. Do it now, while you are still next to the
phone, rather than discovering it in six months:

1. Reboot the phone.
2. Unlock it once — on most Android versions, boot-completed broadcasts only
   fire after first unlock. Do not open Termux.
3. Wait about a minute.
4. From the PC: `ssh -p 8022 u0_a358@100.123.238.12`
5. Then: `sv status backend`

If the SSH connection works and the service is up without you having opened
Termux, the gap is closed. If not, check in order: was Termux:Boot opened at
least once (2.2), is the script executable (`ls -l ~/.termux/boot/`), does it
come from the same source as Termux (2.1).

---

## 3. Cloudflare Tunnel

Needs the domain, with its nameservers already pointed at Cloudflare and the
Pages records created per `docs/DOMAIN.md`.

### 3.1 Install cloudflared

Try the Termux package first:

```
pkg install -y cloudflared
```

If that package does not exist in the repo, fetch the official static aarch64
binary instead:

```
curl -L -o $PREFIX/bin/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64
```
```
chmod +x $PREFIX/bin/cloudflared
```

Either way:

```
cloudflared --version
```

### 3.2 Authenticate

```
cloudflared tunnel login
```

It prints a URL. Open it in a browser (the PC is easier than the phone), log
into Cloudflare, and pick the zone. This writes `~/.cloudflared/cert.pem`, which
is a credential — treat it like a password and never copy it into the repo.

### 3.3 Create the tunnel

```
cloudflared tunnel create phone-api
```

It prints a UUID and writes `~/.cloudflared/<UUID>.json`. Keep the UUID; you
need it in the config below.

```
cloudflared tunnel list
```

### 3.4 Route the hostname

```
cloudflared tunnel route dns phone-api api.nathanspersonal.win
```

This creates the proxied `CNAME` for you. Check the Cloudflare DNS tab: `api`
should be orange-clouded, pointing at `<UUID>.cfargotunnel.com`. The GitHub
records stay grey. See the proxy gotcha in `docs/DOMAIN.md`.

### 3.5 Write the config

Substitute the real UUID:

```
cat > ~/.cloudflared/config.yml <<'EOF'
tunnel: phone-api
credentials-file: /data/data/com.termux/files/home/.cloudflared/UUID_HERE.json
no-autoupdate: true
ingress:
  - hostname: api.nathanspersonal.win
    service: http://127.0.0.1:5000
  - service: http_status:404
EOF
```

```
nano ~/.cloudflared/config.yml
```

Replace `UUID_HERE` with the UUID from 3.3 and `nathanspersonal.win` with the real
domain.

The catch-all `http_status:404` rule at the end is required — `cloudflared`
refuses to start without a final rule that has no hostname.

> Once this file exists, quick tunnels pick it up and fail. To run a throwaway
> quick tunnel afterwards: `cloudflared tunnel --config /dev/null --url http://127.0.0.1:5000`

### 3.6 Run it as a service

```
mkdir -p $PREFIX/var/service/cloudflared/log
```

```
cat > $PREFIX/var/service/cloudflared/run <<'EOF'
#!/data/data/com.termux/files/usr/bin/sh
exec 2>&1
export HOME=/data/data/com.termux/files/home
exec cloudflared --no-autoupdate tunnel run phone-api
EOF
```

```
chmod +x $PREFIX/var/service/cloudflared/run
```
```
ln -sf $PREFIX/share/termux-services/svlogger $PREFIX/var/service/cloudflared/log/run
```
```
sv-enable cloudflared
```
```
sv status cloudflared
```

`HOME` is exported explicitly because `cloudflared` finds `config.yml` and the
credentials file relative to it, and service scripts start with a bare
environment.

Order does not matter. `runit` restarts whichever dies, and `cloudflared` retries
the origin on its own if the backend is down — the visitor sees Cloudflare error
1033 or 502 in that window, which the frontend renders as the offline state.

```
tail -20 $PREFIX/var/log/sv/cloudflared/current
```

Look for `Registered tunnel connection` four times — four edge connections is
normal and healthy.

---

## 4. GitHub

All in the repo's web UI.

1. **Settings → Pages → Build and deployment → Source: GitHub Actions.** Not
   "Deploy from a branch". The workflow deploys nothing until this is set.
2. Commit `frontend/CNAME` containing one line: `www.nathanspersonal.win`. This is a
   frontend-directory task — see the `CNAME` section of `docs/DOMAIN.md` for why
   the repo setting alone is not enough when deploying from Actions.
3. **Settings → Pages → Custom domain:** `www.nathanspersonal.win`, then Save. GitHub
   runs a DNS check; it passes once the grey-cloud records from section 4 of
   `docs/DOMAIN.md` have propagated.
4. Wait for "certificate provisioning" to finish — usually minutes, occasionally
   up to 24 hours. Then tick **Enforce HTTPS**. The checkbox is greyed out until
   the certificate exists; if it never ungreys, the `www` record is proxied.
5. Merge `develop` into `main` to trigger the first real deploy. Watch it under
   the **Actions** tab.
6. **Settings → Branches:** protect `main`. Require a pull request, and require
   the `PR checks` workflow to pass.
7. Delete the `testGithubPages` branch once `main` is live.

---

## 5. Verification ladder

Run these in order. Each one isolates a layer, so the first failure tells you
exactly which part is broken.

**On the phone — is the app alive?**

```
curl -s http://127.0.0.1:5000/api/health
```

**On the phone — are both services up?**

```
sv status backend cloudflared sshd
```

**From the PC — is the bind still private?** (must fail)

```
curl -s --max-time 5 http://100.123.238.12:5000/api/health
```

**From the PC — does the tunnel carry the API?**

```
curl -s https://api.nathanspersonal.win/api/health
```

**From the PC — is the tunnel actually Cloudflare, not something else?**

```
curl -sI https://api.nathanspersonal.win/api/health
```

Expect a `server: cloudflare` header and a `cf-ray` header.

**From the PC — is the Pages site up on the real domain?**

```
curl -sI https://www.nathanspersonal.win/
```

Expect `HTTP/2 200` and `server: GitHub.com`. `server: cloudflare` here means
the `www` record is proxied — go fix the grey cloud.

**From the PC — does the apex redirect to www?**

```
curl -sI https://nathanspersonal.win/
```

Expect a `301` with `location: https://www.nathanspersonal.win/`.

**From the PC — does CORS preflight pass?** This is the check that catches the
most common post-launch failure, because a failed preflight means no route ever
runs and the browser console shows only a generic CORS message:

```
curl -si -X OPTIONS https://api.nathanspersonal.win/api/posts -H "Origin: https://www.nathanspersonal.win" -H "Access-Control-Request-Method: GET"
```

Expect `204`, plus `access-control-allow-origin: https://www.nathanspersonal.win`
echoed exactly (never `*`) and `access-control-allow-credentials: true`.

**From the PC — is the visitor cookie scoped to the parent domain?**

```
curl -si https://api.nathanspersonal.win/api/posts | grep -i set-cookie
```

Expect `vt=...; Domain=.nathanspersonal.win; Path=/; HttpOnly; Secure; SameSite=Lax`.
If `Domain` is missing or shows `api.nathanspersonal.win`, `COOKIE_DOMAIN` in `.env` is
wrong and hearts will not work from the Pages site.

**In a browser — the real thing.** Open `https://www.nathanspersonal.win/`:

- The dashboard loads and telemetry values tick in amber. Static values mean the
  API is unreachable and the UI is in its offline state.
- DevTools → Console: no CORS errors, no mixed-content warnings.
- DevTools → Application → Cookies: `vt` is listed under `.nathanspersonal.win`.
- Heart a post, reload: the heart stays filled. That proves the cookie round-trip
  end to end, which is the thing the whole domain exercise was for.
- Log in at `/admin/`, publish a draft, and confirm it appears on the dashboard.
- Finally, open the site in **Safari** if you have an iPhone or a Mac to hand.
  Safari is the strictest cookie implementation and the one that would have
  broken without the shared parent domain.

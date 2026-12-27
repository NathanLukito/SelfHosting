# Runbook

Day-two operations. First-time setup is in `docs/DEPLOY.md`.

Same rule as everywhere else: **one command per line**, because the SSH client
splits long ones. Connect with:

```
ssh -p 8022 u0_a358@100.123.238.12
```

## Services

| Service | What it is | Must be running |
|---|---|---|
| `backend` | waitress → Flask on `127.0.0.1:5000` | yes |
| `cloudflared` | named tunnel, `api.<domain>` → the backend | yes |
| `sshd` | remote access on port 8022 | yes |
| `cloud` | rclone WebDAV file share on `:8080` | optional — see **Security** |
| `ssh-agent` | key agent, currently down | no |

Service directories are `$PREFIX/var/service/<name>/`. Logs are
`$PREFIX/var/log/sv/<name>/current`.

---

## Logs

```
tail -f $PREFIX/var/log/sv/backend/current
```
```
tail -40 $PREFIX/var/log/sv/cloudflared/current
```
```
tail -40 $PREFIX/var/log/sv/sshd/current
```

Search for a specific error:

```
grep -i traceback $PREFIX/var/log/sv/backend/current
```

Older rotated logs sit alongside `current` as `@<timestamp>.s` files:

```
ls -lh $PREFIX/var/log/sv/backend/
```

Lines are prefixed with a TAI64N timestamp (`@400000006...`), which is not
human-readable. Decode it if you care:

```
tail -40 $PREFIX/var/log/sv/backend/current | tai64nlocal
```

If `tai64nlocal` is missing, ignore the prefix — relative ordering is all you
usually need.

---

## Restarting things

```
sv status backend cloudflared sshd
```
```
sv restart backend
```
```
sv restart cloudflared
```

Stop and start separately when you want it to stay down:

```
sv down backend
```
```
sv up backend
```

Enable or disable at boot:

```
sv-enable backend
```
```
sv-disable cloud
```

`sv-enable` both starts the service now and puts it in the boot path. A service
that was only ever started by hand will not come back after a reboot.

If `sv` itself reports `warning: ... unable to open supervise/ok`, `runsvdir` is
not running at all — see **After a reboot** below.

## Deploying a backend change

Merge to `main` first; the phone only runs `main`.

```
cd ~/SelfHosting
```
```
git pull
```
```
sv restart backend
```
```
curl -s http://127.0.0.1:5000/api/health
```

If `requirements.txt` changed, add this between the pull and the restart:

```
cd ~/SelfHosting/backend && ./venv/bin/pip install -r requirements.txt
```

Frontend changes need nothing on the phone — pushing to `main` deploys Pages via
Actions.

---

## The site says "offline"

The static shell always loads, so "offline" means the browser could not reach
the API. Work down the layers; stop at the first failure.

**1. Is it only the API?** Load `https://www.<domain>/` — if the page renders at
all, Pages is fine and the problem is the phone or the tunnel.

**2. Is the phone reachable?**

```
ssh -p 8022 u0_a358@100.123.238.12
```

No answer → the phone is off, off the tailnet, or `sshd` is dead after a reboot.
Check Tailscale is still connected in the Android app, and check the charger.

**3. Are the services up?**

```
sv status backend cloudflared
```

**4. Is the app itself answering?**

```
curl -s http://127.0.0.1:5000/api/health
```

Fails → the backend is the problem. Read the log, then restart:

```
tail -40 $PREFIX/var/log/sv/backend/current
```

Common causes: a syntax error from the last `git pull`, a missing key in `.env`
after an env rename, or a port 5000 collision from a stray manual run
(`pkill -f waitress-serve`, then `sv up backend`).

**5. Is the tunnel up?**

```
tail -40 $PREFIX/var/log/sv/cloudflared/current
```

Healthy looks like four `Registered tunnel connection` lines. `Unauthorized` or
`cert.pem not found` means the credentials moved — check `HOME` is still
exported in the run script.

**6. Does the tunnel answer from outside?**

```
curl -s https://api.<domain>/api/health
```

Cloudflare error codes, in plain terms:

| Code | Means |
|---|---|
| **1033** | No tunnel connected. `cloudflared` is down on the phone **or** running without a live connection - check the log, not just `sv status`. |
| **1016** | DNS points at a tunnel UUID that does not exist. The `api` CNAME is wrong. |
| **502 / 1016 variants** | Tunnel is up but the origin is not — backend down, or the wrong port in `config.yml`. |

**7. API answers on curl but the browser still shows offline.** Then it is CORS
or cookies, not reachability. Open DevTools → Network, find the failing request,
and look at the preflight `OPTIONS`:

```
curl -si -X OPTIONS https://api.<domain>/api/posts -H "Origin: https://www.<domain>" -H "Access-Control-Request-Method: GET"
```

The allowed origin must be echoed exactly with no trailing slash and no path,
and `access-control-allow-credentials` must be `true`. Fix `CORS_ORIGINS` in
`.env`, then `sv restart backend`.

### The tunnel flaps

`sv status cloudflared` says `run`, the backend answers on localhost, but the
public hostname gives 1033 intermittently. The process is alive and failing to
stay connected, which is why runit does not help.

Look for this in the log:

```
ERR Failed to dial a quic connection error="failed to dial to edge with quic: timeout: no recent network activity"
```

That is QUIC, which is UDP/443. Some networks pass a single UDP probe but drop
long-lived UDP flows - a short NAT timeout on the router will do it - so
cloudflared keeps reconnecting and dropping. Count the churn:

```
L=$PREFIX/var/log/sv/cloudflared/current
grep -c "Registered tunnel connection" $L; grep -c "Connection terminated" $L
```

Healthy is 4 registrations and ~0 terminations. On 27 Dec 2026 this showed 66
and 88 over 7.5 hours.

The fix is already in `backend/service/cloudflared-run`: `--protocol http2`
runs the tunnel over TCP/443 instead. If it is ever lost, put it back:

```
exec cloudflared --no-autoupdate --protocol http2 tunnel run blog 2>&1
```

then `sv restart cloudflared`. Confirm with `grep -o "protocol=[a-z0-9]*" $L |
tail` - it should say `http2`. A backup of the pre-fix script is at
`$PREFIX/var/service/cloudflared/run.bak.before-http2`.

Note the watchdog will *not* rescue this case: when its `https://1.1.1.1` probe
also fails it logs `phone has no route out, leaving the tunnel alone` and backs
off deliberately, which is correct - restarting a tunnel cannot fix a network
that is dropping its packets.

### After a reboot

If everything is down at once and the phone is on, the boot hook did not fire.

```
ls -l ~/.termux/boot/
```
```
pgrep -f runsvdir
```

Nothing from `pgrep` → `runsvdir` never started. Bring it up by hand for now:

```
. $PREFIX/etc/profile
```
```
sv status backend cloudflared
```

Then go back to section 2 of `docs/DEPLOY.md` and work out why the boot script
did not run — nine times out of ten it is Termux:Boot never having been opened,
or Termux:Boot installed from a different source than Termux.

---

## Data

There are no backups, deliberately. The SQLite database and `media/` exist only
on the phone; if the phone dies, the posts and uploads are gone. That is an
accepted tradeoff for a personal project, not an oversight — please do not add a
backup system in response to reading this line.

---

## Rotating the JWT secret

Do this if the secret may have leaked, or if you want to force every session to
end.

Generate a new one:

```
cd ~/SelfHosting/backend
```
```
./venv/bin/python -c "import secrets; print(secrets.token_urlsafe(48))"
```

Edit the `JWT_SECRET` line:

```
nano ~/SelfHosting/backend/.env
```

```
sv restart backend
```

Effect: every issued token stops verifying immediately, so the admin panel
bounces you to the login screen. With exactly one blogger, that costs one login.

The `vt` visitor cookie is unaffected. It is `secrets.token_urlsafe(24)` —
random and opaque, not signed with anything — so hearts, comment limits and view
dedup all survive a `JWT_SECRET` rotation untouched.

`IP_HASH_SALT` is separate and can be rotated the same way. Doing so resets the
rate-limiter's IP buckets, which just means everyone gets a fresh allowance.

Check it took:

```
curl -s http://127.0.0.1:5000/api/health
```
```
tail -5 $PREFIX/var/log/sv/backend/current
```

Then log in at `/admin/` to confirm a fresh token is issued.

## Rotating the blogger password

The backend ships the helper. It prompts for the password rather than taking it
as an argument, so it never reaches your shell history, and prints the finished
`ADMIN_PASSWORD_HASH=` line:

```
cd ~/SelfHosting/backend
```
```
./venv/bin/python auth.py
```

Replace the `ADMIN_PASSWORD_HASH` line with the whole `$argon2id$v=19$...`
string. Do not wrap it in double quotes — it contains `$`:

```
nano ~/SelfHosting/backend/.env
```

```
sv restart backend
```

Log in with the new password to confirm before you close the SSH session.

If the old password was exposed rather than merely stale, **rotate the JWT
secret in the same sitting**. Changing the password does not invalidate tokens
already issued, so anyone holding one stays logged in until it expires — thirty
days.

---

## Security

Two live issues found on the phone this session. Neither is hypothetical.

### 1. `cloud` (rclone WebDAV) listens on all interfaces

The `cloud` service binds `:8080` on **every** interface, not `127.0.0.1`. Right
now that WebDAV share is reachable from anything on the same Wi-Fi network, from
anything on the tailnet, and from any device that can route to the phone — not
only through a tunnel you control. Everything in the backend was deliberately
bound to `127.0.0.1` for this exact reason; this service missed that rule.

Check what is actually listening:

```
pkg install -y iproute2
```
```
ss -ltn
```

Look for `0.0.0.0:8080` or `:::8080`. That is the problem. `127.0.0.1:8080` is
the fix.

Edit the run script and change the `--addr` argument:

```
nano $PREFIX/var/service/cloud/run
```

Use `--addr 127.0.0.1:8080` if you only need it from the phone, or
`--addr 100.123.238.12:8080` to keep PC access over the tailnet while shutting
out the local network. Do not leave it on `:8080`.

```
sv restart cloud
```
```
ss -ltn
```

Verify from the PC that the LAN address is now refused, while the address you
chose still answers.

**Best fix: if you do not use it, remove it.** It is the only service with no
role in the blog:

```
sv-disable cloud
```

While you are there, `copyparty` is still pip-installed from an earlier
experiment and is no longer a service. It is unused attack surface:

```
pip uninstall -y copyparty
```

### 2. The WebDAV password is in plaintext and has been exposed

The `cloud` run script contains its WebDAV password as a literal string, and
that password has already been exposed outside the phone. Treat it as public.
Combined with issue 1, assume anything that share exposed was readable by anyone
who could reach port 8080.

**Rotate it, regardless of whether you fix the bind.** Changing the bind limits
who can reach the service; it does not un-expose a password that is already out.

Generate a new one:

```
python -c "import secrets; print(secrets.token_urlsafe(24))"
```

Keep it out of the run script. Put it in a file only you can read:

```
cat > ~/.config/cloud.env <<'EOF'
WEBDAV_USER=nathan
WEBDAV_PASS=<paste the new value>
EOF
```

```
chmod 600 ~/.config/cloud.env
```

Then have the run script source it and pass the variables through, rather than
hardcoding the literal:

```
nano $PREFIX/var/service/cloud/run
```

The pattern is the same as the backend service — `set -a`, source the file,
`set +a`, then reference `$WEBDAV_USER` and `$WEBDAV_PASS` in the rclone
arguments.

```
sv restart cloud
```

Also:

- **Check for reuse.** If this password was ever the copyparty password, or is
  used anywhere else at all, change it there too.
- Never commit any of this. `backend/.env`, `~/.config/cloud.env`,
  `~/.cloudflared/cert.pem` and `~/.cloudflared/<uuid>.json` all stay on the
  phone. The repo is public, and the `PR checks` workflow will fail the PR if a
  `.env` or an obvious secret pattern is ever committed — but do not rely on it
  to catch everything.

---

## Monthly five-minute check

```
df -h ~
```
```
du -sh ~/SelfHosting/backend/media
```
```
du -sh $PREFIX/var/log/sv
```
```
sv status backend cloudflared sshd
```
```
pip list --outdated
```
```
cloudflared --version
```

And physically: the phone is a lithium battery running at 100% charge
permanently. Look at the back of the case for swelling, confirm it is not hot to
the touch, and use the vendor charge-limit setting (80–85%) if the phone has
one. A swollen battery in a cupboard is the one failure mode here that is not
just a data problem.

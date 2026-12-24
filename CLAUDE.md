# Project context: phone-hosted backend + GitHub Pages frontend

Handoff notes from a previous chat. Read this before helping.

## Goal
Run a small web app for 5–10 users:
- **Frontend:** static HTML/JS on GitHub Pages (already live with basic HTML).
- **Backend:** Python API running on an old Android phone (Termux), reachable from the public internet through a tunnel.
- Also planned: small scheduled scripts on the phone (e.g. a Carousell listing checker every 5 min with push alerts via ntfy).

## The phone (server)
- Android phone running **Termux** (installed from F-Droid/GitHub, not the Play Store).
- **SSH:** `ssh -p 8022 u0_a358@100.123.238.12` (Termux user `u0_a358`, Termux has no root).
- **Tailscale** (official Android app) gives it the tailnet IP `100.123.238.12`. The PC is on the same tailnet.
- `termux-setup-storage` has been run, so phone storage is at `/sdcard` and `~/storage/shared`.
- Boot script: `~/.termux/boot/start-services` (termux-wake-lock + sources `$PREFIX/etc/profile`, which starts termux-services). The old `start-cloud.sh` was deleted.
- Services are meant to run under **termux-services** (`sv-enable`, `sv status`, `sv restart`). Service dirs are in `$PREFIX/var/service/<name>/`, each with a `run` script and `log/run` symlinked to `$PREFIX/share/termux-services/svlogger`. Logs are in `$PREFIX/var/log/sv/<name>/current`.

**Not confirmed. Check these on the phone:**
- whether `termux-services` and Termux:Boot are installed, and Termux:Boot has been opened once (Termux and Termux:Boot must come from the same source)
- whether `cloudflared` is installed or has an existing service or `~/.cloudflared/config.yml` (a config.yml stops quick tunnels from starting)
- whether **copyparty** (pip) is still installed or running as a service. The user disliked its UI. To remove it: `sv-disable copyparty; pip uninstall copyparty`. The copyparty password used earlier was exposed and shouldn't be reused.

## The PC (Windows, user folder `C:\Users\table`)
- SSH client with a saved "Phone server" connection (host `100.123.238.12`, port `8022`, user `u0_a358`).
- Tailscale installed.
- `Startup\Connect phone drive.vbs` was broken ("Invalid character", line 1 char 7). Delete it if the phone drive is mounted another way.
- Mounting the phone in File Explorer: RaiDrive (SFTP) or WinFsp + SSHFS-Win (`\\sshfs\u0_a358@100.123.238.12!8022`) were suggested. It's unknown whether either is installed.

## Backend plan (in progress)
- Flask + flask-cors, served by **waitress** on `127.0.0.1:5000`, in `~/backend/app.py`.
- CORS origin must be exactly `https://<github-username>.github.io` (no path).
- The frontend calls the backend with `fetch()` from the visitor's browser. The phone never talks to GitHub Pages directly.
- Run the backend as a termux-service:
  `exec waitress-serve --listen=127.0.0.1:5000 app:app 2>&1` (after `cd ~/backend`).

## Public access for the backend (decision still open)
| Option | Address | Notes |
|---|---|---|
| **ngrok** (leaning this way) | free permanent `*.ngrok-free.dev` | Interstitial page is skipped for API calls by sending the header `ngrok-skip-browser-warning: 1`. Free plan has a 1 GB/month cap, which is fine for JSON. Linux ARM64 binary may have DNS issues in Termux. |
| Tailscale Funnel | `*.ts.net`, free | Needs the unofficial TailSocks app on Android in place of the official Tailscale app. Public ports 443/8443/10000 only. |
| Cloudflare quick tunnel | random `trycloudflare.com` | Free, but the URL changes on every restart. For testing only. |
| Cloudflare named tunnel | e.g. `api.<number>.xyz` | Needs an owned domain. A numeric 6–9 digit `.xyz` costs $0.99/yr permanently. Run with `cloudflared tunnel run --token <TOKEN>`. Allows same-domain login cookies if Pages is put on `www.` of the same domain. |

## Gotchas already hit
- Long commands split across lines in the SSH client. Keep each command on one line.
- `^[[200~` (bracketed paste junk) shows up when pasting. Clear the line with Ctrl+C and retype or paste again.
- Avoid `!` in passwords on the command line (bash history expansion), or use single quotes.
- Heredocs with `<< 'EOF'` work well for writing files over SSH.

## Security reminders
- Bind apps to `127.0.0.1` so they're only reachable through the tunnel.
- No Flask debug mode in public. Hash passwords if logins are added.
- Never commit tunnel tokens or the ngrok authtoken to the public Pages repo.
- Phone plugged in 24/7: use the battery charge limit and watch for swelling.

## Suggested next steps
1. Check the unconfirmed items on the phone (`pkg list-installed`, `sv status $PREFIX/var/service/*`).
2. Create `~/backend/app.py` and test locally with `curl http://127.0.0.1:5000/api/hello`.
3. Pick the tunnel (likely ngrok), install it in Termux, and run it as a termux-service.
4. Update the GitHub Pages `index.html` to `fetch()` the backend URL, with a "server offline" fallback.
5. Keep the backend code in a (private) GitHub repo; deploy with `git pull && sv restart backend`.

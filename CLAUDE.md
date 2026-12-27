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

**Verified 27 Dec 2026 (these replace the old unconfirmed list):**
- **termux-services is installed and working.** Services: `sshd`, `backend`
  (this blog), `cloudflared` (the tunnel), `watchdog` (keep-alive), and `cloud`
  (an rclone WebDAV server, now disabled).
- **Termux came from the Google Play Store** (`installer=com.android.vending`),
  NOT F-Droid/GitHub as previously recorded. This matters: Termux:Boot must be
  installed from the same source or signatures differ and it silently fails.
- **Termux:Boot is not a separate app any more, and is not needed.** It was
  pulled from Google Play in Sep 2024 and merged into the main Termux app
  (termux-play-store PR #47). Verified 27 Dec 2026 by reading the installed
  APK: it declares `android.permission.RECEIVE_BOOT_COMPLETED`, registers
  `com.termux.app.TermuxBootReceiver`, and its dex references `/.termux/boot`.
  RECEIVE_BOOT_COMPLETED is a normal permission, so it is granted at install
  with nothing to toggle. `~/.termux/boot/start-services` exists and is
  executable, so the Termux side of boot is already complete.
  **What actually blocks it is Xiaomi, not Termux** - see below.
- **Termux:API is NOT installed**, so `termux-battery-status` is unavailable and
  the dashboard shows battery as "not reported". Everything degrades gracefully.
- **cloudflared 2026.6.1** installed from the Termux repo (`pkg install
  cloudflared` works - no need for the GitHub binary). Named tunnel `blog`
  routes `api.nathanspersonal.win` to `127.0.0.1:5000`.
  **Runs with `--protocol http2` since 27 Dec 2026.** The default QUIC
  transport (UDP/443) would not stay up on this network: 88 drops in 7.5 hours,
  all "failed to dial to edge with quic". TCP/443 is stable. See the "tunnel
  flaps" section in docs/RUNBOOK.md.
- **copyparty** is still pip-installed but is not a service and is not running.

**Staying up.** The phone is kept plugged in and online. Three layers:
- `runit` restarts any service whose process dies.
- The `watchdog` service (`backend/service/watchdog-run`) covers what runit
  cannot see: a backend that is alive but wedged, and a tunnel process that is
  running but no longer reachable from the internet. It restarts only after 3
  consecutive failed checks, 60s apart, and deliberately does nothing when the
  phone has no route out at all - a network outage is not the tunnel's fault.
  Verified 27 Dec 2026 by stopping the backend: recovered unattended in ~3 min.
- `termux-wake-lock` is re-acquired every time the watchdog starts.

**Still manual (HyperOS 3.0 / Android 16 on a POCO X6 5G, 23122PCD1G):**
- **Autostart** for Termux. Xiaomi withholds BOOT_COMPLETED from apps that do
  not have it, so the boot receiver never fires however correct the script is.
  Settings > Apps > Manage apps > Termux > Autostart.
- **Battery optimisation exemption** for Termux. Status UNKNOWN, and not
  checkable from Termux: `dumpsys deviceidle whitelist` and `cmd deviceidle`
  both return "Permission Denial: ... missing android.permission.DUMP". An
  earlier note here claimed the exemption was confirmed absent; that was a
  misread of the denial text by a grep for "termux", which of course does not
  appear in an error message. Do not re-run that check and believe it.
  Verify on the phone instead: Settings search > Battery optimization >
  All apps > Termux should read "Don't optimize". Note also that `am start`
  over ssh cannot open that screen - Android blocks background activity
  launches, so the intent reports "Starting:" and is then discarded unless
  Termux is already in the foreground.

Until the Autostart toggle is on, nothing restarts after a reboot.

**Security, resolved 27 Dec 2026:**
- The `cloud` rclone WebDAV service was reachable on the wifi with a plaintext,
  exposed password. It is now stopped and `sv-disable`d (a `down` file exists in
  its service dir). Port 8080 is closed. If it is ever re-enabled, rotate the
  password first and bind it to `127.0.0.1`.
- SSH is now **key-only**: `PasswordAuthentication no` in `sshd_config`, with a
  backup at `sshd_config.bak.before-keyonly`. The PC's ed25519 key is in
  `~/.ssh/authorized_keys`. Recovery path if the key is lost is physical access
  to the phone.
- Verified from the LAN: only 8022 (ssh, key-only) is reachable. Ports 5000
  (backend), 8080 (rclone) and 3923 (copyparty) are all closed. The backend is
  reachable only through the Cloudflare Tunnel.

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

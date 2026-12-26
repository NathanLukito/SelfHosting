# Buying the domain

You have not bought one yet. This is the whole decision, start to finish: why
you need one, what kind, where from, and exactly which DNS records to create the
moment you own it.

Nothing in the build is blocked on this — see **Before you buy** at the end.

---

## 1. Why a domain is needed at all

Not for looks. For cookies.

The site is served from two different machines:

| Part | Served by | Default hostname |
|---|---|---|
| HTML, CSS, JS | GitHub Pages | `nathanlukito.github.io` |
| API, media | the phone, via Cloudflare Tunnel | `<random>.trycloudflare.com` |

The backend identifies anonymous visitors with a cookie called `vt`. It is what
makes hearts toggle per person, keeps comment rate limits honest, and dedupes
view counts — see **Visitor token** in `docs/API.md`. That cookie is set by the
API host and has to come back on every `fetch()` the browser makes from the
Pages site to the API.

Browsers decide whether to send a cookie on a cross-origin request using
**site**, not origin. "Site" means the registrable domain: the name you buy plus
its TLD. So:

- `www.nathanspersonal.win` → `api.nathanspersonal.win` is **cross-origin but same-site**, so a
  `SameSite=Lax` cookie is sent. This is the arrangement we want.
- `nathanlukito.github.io` → `x.trycloudflare.com` is **cross-site**, so the
  cookie has to be declared `SameSite=None; Secure` — a third-party cookie.

Both `github.io` and `trycloudflare.com` are on the Public Suffix List, which
means `nathanlukito.github.io` counts as its own site. You cannot work around
this by picking a nicer GitHub subdomain. Nothing hosted under `*.github.io`
can ever be same-site with anything hosted elsewhere.

And third-party cookies are exactly what browsers are in the middle of killing:

- **Safari** (ITP) blocks third-party cookie *writes* outright. The `vt` cookie
  is simply never stored. Hearts and comment limits stop working — and
  "silently" is the bad part. No console error; the API just sees a brand new
  visitor on every single request.
- **Firefox** (Total Cookie Protection, on by default) partitions third-party
  cookies per top-level site, so `vt` differs depending on which page the
  visitor arrived from.
- **Chrome** still allows them but has spent years narrowing them, and anyone
  running tracking protection or a content blocker loses them today.

So without a shared parent domain the engagement features are broken for a large
share of real visitors, in a way that is nearly invisible from your own browser.
One domain, two subdomains, `SameSite=Lax`, and the problem is gone permanently.

Secondary benefits — real, but not the reason — are that the API URL stops
changing every time `cloudflared` restarts, and you stop renting your identity
from GitHub.

> CORS is a separate mechanism and still applies. Same-site subdomains are still
> cross-*origin*, so the backend must keep echoing the exact `Origin` and
> sending `Access-Control-Allow-Credentials: true`. The domain fixes cookies,
> not CORS.

---

## 2. What kind of domain

Any normal, registrable domain. There is no special product to buy: no "API
domain", no SSL add-on, no hosting, no email. A plain registration is all of it.

Hard requirements:

1. **You can change the nameservers to Cloudflare's.** A named Cloudflare Tunnel
   needs Cloudflare running the zone's DNS, because the tunnel hostname is a
   `*.cfargotunnel.com` record that only resolves inside Cloudflare's network.
   Nearly every registrar allows an NS change; the exception is bundled "free
   domain with your hosting plan" deals, which often lock the zone.
2. **You can create `CNAME` and `A` records**, ideally `AAAA` too.
3. **The TLD is not a liability.** See below.

Nice to have, not required: a short name — you will type `api.<domain>` into a
terminal far more often than anyone will read it.

### Avoid free TLDs

`.tk`, `.ml`, `.ga`, `.cf`, `.gq` — the Freenom family. Do not use them:

- You never really own them. Registrations have been revoked with no notice and
  no appeal, including for domains whose only offence was getting traffic.
- They are blanket-blocklisted. Corporate DNS resolvers, mail providers and some
  mobile carriers drop them wholesale because of the abuse history, so your API
  requests fail for some visitors in ways you cannot reproduce or fix.
- Freenom halted new registrations during its dispute with Meta, so even
  availability is unreliable.

Paying one dollar for a real TLD is strictly better than paying nothing for one
of these.

### TLDs worth knowing about

- `.com` — boring, universally trusted, the default answer.
- `.dev`, `.app` — HSTS-preloaded, so browsers refuse plain HTTP on them at all.
  That is a feature here: every hostname in this project is HTTPS anyway, and it
  does not affect local dev on `http://localhost`.
- `.xyz`, `.me`, `.blog`, `.sh` — all fine, cheap enough, no blocklist problem.
- Numeric `.xyz` — see below.

---

## 3. Where to buy it

Rough annual prices for a `.com`. Treat them as a guide and check at purchase
time. What matters more than the first year is the **renewal** price, which is
where registrars make their money.

| Registrar | `.com` / yr | WHOIS privacy | Notes |
|---|---|---|---|
| **Cloudflare Registrar** | ~$10.50 (at cost) | free | Sells at wholesale with zero markup, so renewal equals year one, forever. DNS is already Cloudflare, which is where the zone has to live anyway. No upsells. Does not carry every TLD, and cannot host DNS for a domain registered elsewhere as part of the same product. |
| **Porkbun** | ~$11 | free | Widest cheap-TLD selection, genuinely good control panel, honest renewals. The place to buy whatever Cloudflare does not carry. |
| **Namecheap** | ~$11–15 | free | Fine, but the headline price is usually a first-year promo and renewals jump. Checkout pushes hosting, email and "PremiumDNS" you do not need. |

Also fine, not tabled: Gandi, Hover, Dynadot. Avoid GoDaddy — markup, aggressive
upsells, and a history of changing DNS settings underneath people.

### The $1 numeric `.xyz` option

`.xyz` prices 6–9 digit all-numeric names (`482913.xyz`, `20451178.xyz`) in a
separate tier at roughly **$0.99–1.11/yr, at renewal too, permanently** — not a
first-year promo. Porkbun and Namecheap both sell this tier. Cloudflare
Registrar carries `.xyz`, but confirm the numeric tier price in its search
before committing.

The honest tradeoff:

- **Good for:** a pure infrastructure domain. `api.482913.xyz` in a config file
  is completely fine, and at a dollar a year it costs nothing to own one forever
  as a permanent home for the tunnel and test environments.
- **Bad for:** anything a human reads. Six digits as the address of your personal
  blog reads as disposable, and digits-plus-`.xyz` is a pattern spam filters
  have seen a great deal of. Put that URL in a bio or on a CV once and you will
  want to change it.

The trap: **the blog and the API must share one registrable domain**, so you
cannot put the blog on a nice name later while keeping the API on the cheap one.
Moving means moving both — redoing the Pages custom domain, the tunnel route and
the cookie domain. Therefore:

- If a numeric `.xyz` is genuinely all you want, buy one and never think about
  it again.
- If you suspect you will eventually want a real name, **skip the interim domain
  entirely** and use a Cloudflare quick tunnel until you buy the real one. A
  dollar saved is not worth doing the migration twice.

### Recommendation

**Buy a real, short name at Cloudflare Registrar.** A `.com` if the name is
free, otherwise `.dev` or a word-based `.xyz`. Budget about $10–12/yr.

Why: the zone has to be on Cloudflare for the named tunnel regardless, so buying
there collapses registrar and DNS into one dashboard, one login and one renewal
to forget about. At-cost pricing means no year-two surprise. And since this blog
is explicitly built as a thing of yours — a server you could hold in your hand —
the address should be something you are willing to say out loud.

Fallback, if you want the cookie path working this week for a dollar: a numeric
`.xyz` from Porkbun with nameservers pointed at Cloudflare, accepting that the
name is effectively permanent per the trap above.

---

## 4. DNS records to create

Do this once, after the zone is on Cloudflare. Replace `nathanspersonal.win` with the
real domain, and confirm the GitHub username — `nathanlukito`, per the old Pages
URL — before pasting anything.

The canonical site address is **`www.nathanspersonal.win`**; the apex redirects to it.

| Type | Name | Value | Proxy | Created by |
|---|---|---|---|---|
| `CNAME` | `www` | `nathanlukito.github.io` | **DNS only** (grey) | you |
| `A` | `@` | `185.199.108.153` | **DNS only** (grey) | you |
| `A` | `@` | `185.199.109.153` | **DNS only** (grey) | you |
| `A` | `@` | `185.199.110.153` | **DNS only** (grey) | you |
| `A` | `@` | `185.199.111.153` | **DNS only** (grey) | you |
| `CNAME` | `api` | `<tunnel-uuid>.cfargotunnel.com` | **Proxied** (orange) | `cloudflared` |

Notes:

- The `CNAME` target is `nathanlukito.github.io` — the user site, **with no repo
  path**. Pages works out which repository to serve from the custom domain
  setting. This is a project repo, so `www.nathanspersonal.win/` ends up serving what is
  currently at `nathanlukito.github.io/SelfHosting/`.
- Create all four apex `A` records. GitHub rotates between them; three out of
  four gives you a site that works most of the time, which is harder to diagnose
  than one that never works.
- Optional IPv6, same grey cloud: `AAAA @` to `2606:50c0:8000::153`,
  `2606:50c0:8001::153`, `2606:50c0:8002::153`, `2606:50c0:8003::153`.
- **Do not create the `api` record by hand.** `cloudflared tunnel route dns`
  creates it for you with the right UUID and the right proxy flag — see
  `docs/DEPLOY.md`. Hand-typing a tunnel UUID is how you end up staring at a
  Cloudflare 1016 error.

### The Cloudflare proxy gotcha

This is the most common way to break a Pages + Cloudflare setup, and the correct
answer is the opposite for each kind of record.

**GitHub Pages records (`www` and the apex `A`s) → DNS only, grey cloud.**

With the orange cloud on, two things go wrong:

1. **Certificate provisioning hangs.** GitHub issues the certificate for your
   custom domain via an ACME HTTP challenge against the domain itself. With
   Cloudflare proxying, that challenge request lands on Cloudflare's edge rather
   than on Pages, so the Pages settings page sits on "certificate provisioning"
   more or less forever and the **Enforce HTTPS** checkbox stays greyed out.
2. **Redirect loops.** If the zone's SSL/TLS mode is *Flexible*, Cloudflare
   fetches from Pages over plain HTTP, Pages 301s to HTTPS, Cloudflare passes
   that redirect to the browser, the browser returns over HTTPS, Cloudflare
   fetches over HTTP again. `ERR_TOO_MANY_REDIRECTS`, with the cause visible in
   neither GitHub's logs nor yours.

Grey cloud avoids both. What you give up is Cloudflare caching and analytics in
front of Pages, which you do not need: Pages has its own global CDN and its own
certificate.

If you ever do want Pages proxied, the order matters — set the custom domain and
let GitHub's certificate issue **first** with the record grey, then switch to
orange with SSL/TLS mode on *Full (strict)*. Only bother if you want something
the proxy actually provides, like WAF rules. It is not an upgrade by default.

**The `api` record → proxied, orange cloud. Mandatory.**

The opposite rule, for a mechanical reason: `<uuid>.cfargotunnel.com` is not a
real public hostname. It resolves only inside Cloudflare's network, which is
where the other end of your tunnel is connected. Grey-cloud that record and it
resolves to nothing at all — a tunnel cannot work DNS-only. The proxy *is* the
transport.

Sanity check in the Cloudflare DNS tab: **everything pointing at GitHub is grey,
the one thing pointing at your phone is orange.**

### The `CNAME` file

GitHub Pages needs a file called `CNAME` at the root of the published site,
containing the custom domain and nothing else:

```
www.nathanspersonal.win
```

One line. No `https://`, no trailing slash, no blank second line.

Normally GitHub writes this file into the default branch for you when you type
the domain into Settings → Pages. **That does not work here**, because this repo
deploys through Actions from `frontend/` rather than from a branch. The
published artifact is the contents of `frontend/`, so the file has to be
committed at **`frontend/CNAME`** — that is what lands at the site root. Without
it, the custom domain setting can be cleared on the next deploy, the site
reverts to the `github.io` address, and the cookie fix goes with it.

`frontend/` belongs to the frontend agents, so `frontend/CNAME` is a one-line
task for whoever is in that directory once the domain exists. It is listed in
the GitHub section of `docs/DEPLOY.md`.

---

## 5. Before you buy

**Nothing is blocked.** Do not let this gate the build.

- **Local dev needs no domain.** `frontend/shared/config.js` already points
  `API_BASE` at `http://127.0.0.1:5000` when the page is served from `localhost`
  or `127.0.0.1`. Serve `frontend/` with any static server on the PC and it
  talks to a local backend.
- **Public testing needs no domain either.** A Cloudflare quick tunnel gives you
  a free temporary HTTPS URL with no account and no DNS:

  ```
  cloudflared tunnel --url http://127.0.0.1:5000
  ```

  It prints a random `*.trycloudflare.com` hostname that lives until you stop the
  process. `cloudflared` is not installed on the phone yet and there is no
  `~/.cloudflared/config.yml`, so quick tunnels will start cleanly today. Once
  you create the *named* tunnel in `docs/DEPLOY.md` a config.yml will exist, and
  quick tunnels then need `--config /dev/null` so they do not pick it up.

  One caveat, so the result is not misread: over a quick tunnel the Pages site
  and the API are still cross-site, so `vt` behaves exactly as in section 1 —
  absent in Safari, partitioned in Firefox. Use a quick tunnel to test routes,
  auth, uploads and rendering. Do **not** use it to judge whether hearts, comment
  limits or view dedup work. Those are only truthfully testable once the real
  domain is in place.

### What changes the day the domain exists

Four edits and three settings:

| Where | Change |
|---|---|
| `frontend/shared/config.js` | `HOSTS.prod` → `https://api.nathanspersonal.win` |
| `frontend/CNAME` | new file, one line: `www.nathanspersonal.win` |
| phone `backend/.env` | `CORS_ORIGINS` → `https://www.nathanspersonal.win,https://nathanspersonal.win` — the *frontend* origins, not the API's |
| phone `backend/.env` | `COOKIE_DOMAIN` → `.nathanspersonal.win` — leading dot, so `vt` is sent to `api.` too |
| phone `backend/.env` | `COOKIE_SECURE` → `true` |
| Cloudflare | `cloudflared tunnel route dns phone-api api.nathanspersonal.win` |
| GitHub → Settings → Pages | custom domain `www.nathanspersonal.win`, then Enforce HTTPS |
| phone | `sv restart backend` to pick up the new `.env` |

Then run the verification ladder at the end of `docs/DEPLOY.md`.

## The CNAME file is held back deliberately

`frontend/CNAME.pending` contains `www.nathanspersonal.win`. It is **not**
published yet, and that is on purpose: a `CNAME` file in the Pages artifact
makes Pages redirect to that hostname, so publishing it before the domain
resolves would make the site unreachable at the `github.io` address too.

Once `nathanspersonal.win` is registered and its DNS records exist:

```
git mv frontend/CNAME.pending frontend/CNAME
```

Commit, push to `main`, then set the custom domain in Settings → Pages and
enforce HTTPS.

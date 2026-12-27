# Design contract

Warm editorial minimalism. The site should read as a publication, not a
product. Everything here is binding; if something is missing, ask rather than
improvise.

Supersedes the earlier "instrument console" direction. The dashboard still
exists at `dashboard.html`, but it is now a back room, not the front page.

## The idea

A digital magazine about technology and AI: paper, ink, and one muted accent.
Hierarchy comes from **type and whitespace**, never from boxes, shadows or
colour. If a thing needs separating, use a 1px rule.

Three surfaces, deliberately different:

- **Front page** — a featured lead, then a ruled feed. Generous, unhurried.
- **Article** — a single column at a 65ch measure. The piece and nothing else.
- **Dashboard / writing desk** — functional. Dense is fine here, and only here.

## Colour

| Token | Light | Use |
|---|---|---|
| `--bg` | `#faf9f6` | Warm paper |
| `--surface` | `#ffffff` | Raised panels, inputs |
| `--surface-2` | `#f3f1ec` | Code blocks, hover |
| `--line` | `#e5e7eb` | Hairline rules — the main structural device |
| `--text` | `#1a1a1a` | Deep charcoal, never `#000` |
| `--muted` | `#6b6861` | Secondary text |
| `--accent` | `#2d5a27` | Forest green. Links, focus, interactive state only |

Dark mode is a real mode, not an inversion: warm near-black `#14130f` so the
paper feeling survives, with the accent lifted to `#8fc47f` to clear 4.5:1.

**The accent is never decorative.** It marks something you can act on.

## Type

- **Newsreader** — headlines, drop caps, pull quotes. Expressive, high contrast.
- **Inter** — UI, navigation, and body copy. Hyper-legible at small sizes.
- **JetBrains Mono** — code and telemetry figures only.

Article body: **1.1875rem / 1.75 / 65ch**. Headlines set tight
(`-0.025em`, `line-height: 1.05`); body set loose. That contrast is the whole
typographic idea.

## Banned patterns

These read as templated. Do not ship them:

- Generic SaaS cards — identical rounded boxes with a soft grey shadow
- Drop shadows of any kind, and neon or gradient fills
- Cluttered sidebars
- ALL-CAPS tracked-out eyebrow labels
- Meta strings joined with middle dots (`A · B · C`) — use a real separator element
- `→` appended to button or link text
- Accenting one word of a headline in a different colour
- Fade-and-slide-up entrances on every section
- Numbered markers (01 / 02 / 03) unless the content is genuinely a sequence

## Motion

Motion answers an action or shows live data changing. One orchestrated reveal
on page load (the lead), and nothing else unprompted. Hover may scale an image
by 2–3% or draw an underline; that is the ceiling.

Everything respects `prefers-reduced-motion: reduce`.

## Quality floor

Non-negotiable, every view:

- **Mobile-first.** Design at 360px, enhance upward. Breakpoints 720 / 900 / 1200.
- Visible keyboard focus everywhere (`:focus-visible`, 2px accent ring)
- Text contrast ≥ 4.5:1 in both themes
- 44px minimum touch targets
- No horizontal page scroll at any width
- Works when the API is down — a written offline state, never a spinner that
  never resolves

## Voice

Plain, active, specific. Buttons say what happens: "Subscribe", and the message
afterwards says "Subscribed". Errors say what broke and what to do next. Empty
states invite an action. No filler, sentence case.

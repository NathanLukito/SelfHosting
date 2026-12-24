# Design contract

Every agent building UI follows this. Do not invent tokens, fonts, or colors
outside it. If something is missing, ask the supervisor rather than improvising.

## The concept

This blog is served from an old Android phone in a cupboard, over a tunnel. That
is the identity. The site knows where it lives and says so: the dashboard is a
**status console for a server you could hold in your hand**, and the reading view
is a quiet room with none of that visible.

Two modes, deliberately different:

- **Console** (dashboard, index, admin) — dense, instrumented, alive. Real
  telemetry, not decorative animation.
- **Page** (reading a post) — calm, typographic, almost no chrome. The post is
  the only thing on screen that matters.

Never let console styling leak into the reading view.

## Color

Cold graphite, like instrument housing rather than black. Two accents, and each
one *means* something — never use them decoratively.

| Token | Hex | Use |
|---|---|---|
| `--bg` | `#131820` | Page base |
| `--surface` | `#1A212B` | Raised panels, inputs |
| `--surface-2` | `#222B38` | Hover, nested panels |
| `--line` | `#2E3947` | Hairlines, borders |
| `--text` | `#E8EDF2` | Primary text |
| `--muted` | `#8E9BAB` | Secondary text, meta |
| `--accent` | `#4C8DFF` | Interactive: links, focus, buttons, active state |
| `--live` | `#FFB020` | **Reserved for genuinely live telemetry only** |

`--live` is the rule that keeps this from looking generic. Amber appears only
where a value is actually updating from the phone right now — uptime ticking,
battery, request counter, tunnel state. If it is not live data, it is not amber.

Light mode is a real requirement, not an afterthought. Same tokens, redefined
under `:root[data-theme="light"]` and the `prefers-color-scheme` media query.
The reading view especially must be comfortable in light mode.

## Type

Three families, each with a job. Load from Google Fonts.

- **Archivo** — all UI, navigation, dashboard, headings. Grotesque, slightly
  technical, not a default.
- **Newsreader** — post body text only. Screen-optimized serif, generous
  line-height, built for long reading.
- **JetBrains Mono** — numeric telemetry values only. Not labels, not meta
  strings, not captions. Only numbers that come off the phone.

Scale: 0.8125 / 0.9375 / 1.0625 / 1.25 / 1.5 / 2 / 2.75 rem.
Post body is 1.125rem with `line-height: 1.75` and a measure of **66ch**.

## Banned patterns

These read as templated. Do not ship them:

- ALL-CAPS tracked-out eyebrow labels above headings
- Meta strings joined with middle dots (`A · B · C`)
- `→` appended to button or link text
- Identical rounded cards with the same soft grey shadow on everything
- Accenting one word in a headline in a different color
- Fade-and-slide-up entrance animation on every section
- Monospace for decoration — see the Type rule above
- Numbered markers (01 / 02 / 03) unless the content is genuinely a sequence

## Motion

Motion answers an action or shows live data changing. It does not decorate.

Allowed: one orchestrated page-load reveal on the dashboard; state changes
(opening, saving, hearting); live telemetry updating in place.

Everything respects `@media (prefers-reduced-motion: reduce)` — under reduced
motion, live values still update, they just do not animate between states.

## Quality floor

Non-negotiable, every view:

- **Mobile-first.** Design at 360px, enhance upward. Breakpoints 600 / 900 / 1200.
- Visible keyboard focus everywhere (`:focus-visible`, 2px `--accent` ring)
- Text contrast ≥ 4.5:1 in both themes
- 44px minimum touch targets
- No horizontal page scroll at any width, 16px side gutter minimum
- Works with JavaScript slow or the API down — show a real empty/offline state,
  never a permanently spinning skeleton

## Voice

Plain, active, specific. Buttons say what happens: "Publish", not "Submit", and
the toast afterward says "Published". Errors say what broke and what to do next.
Empty states invite an action. No filler, sentence case.

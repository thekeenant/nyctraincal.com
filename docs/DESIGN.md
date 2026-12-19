# NYC Train Cal design

The calendar page does one job: pick a line, subscribe, preview its upcoming
changes. The live map at `/live` is the exception to the plain look on
purpose: a hand-drawn canvas (marker lines, cars full of riders, made-up
walkers) that still takes its colors from the tokens and line colors here.
These are the principles, where the tokens live, and the copy rules. Each
principle ends with a rule a reviewer can check.

## 1. Principles

1. **The line is the hero.** The MTA bullet (colored circle, letter or
   number) is the first and biggest thing for a line, everywhere it appears.
   *So in practice:* a line is never shown as plain text when a bullet fits.
2. **One job per screen.** Pick a line, then subscribe. *So in practice:*
   one primary action in view at a time; on a phone it sits at the bottom,
   where the thumb is.
3. **Rank, don't list.** Each alert shows one most important fact (what
   changes) biggest; when and which lines come after. *So in practice:* no
   `" · "` joined facts.
4. **Few words, plain words.** *So in practice:* one short line max under a
   heading, button labels start with a verb, no em-dashes.
5. **One change per load.** A skeleton, then the alerts fade in once. *So
   in practice:* no placeholder text that is replaced a moment later; an
   empty state shows only after a load returned nothing.
6. **Light and dark from the same tokens.** *So in practice:* no literal
   colors outside the token blocks and the line color data.
7. **No dependencies.** Plain HTML, CSS and one script; no framework, no
   CDN, no web fonts. *So in practice:* `web/` has no `<script src>` or
   stylesheet from another origin, except the optional analytics loader.

## 2. References

- MTA subway line colors and bullets:
  https://new.mta.info/developers (GTFS `route_color`) and the signs in the
  stations.
- Web Content Accessibility Guidelines 2.2 (contrast, target size,
  reduced motion): https://www.w3.org/TR/WCAG22/

## 3. Foundations

Tokens are CSS custom properties at the top of `web/app.css`, in a light
block (`:root`) and a dark block (`:root[data-theme="dark"]`, also applied
under `prefers-color-scheme: dark` unless the reader chose light). Components
use tokens only. Read the values there; this doc lists the roles.

| Role | Tokens (see `web/app.css`) |
| --- | --- |
| Page and surfaces | `--bg`, `--surface`, `--surface-2`, `--border`, `--border-strong` |
| Text | `--text`, `--text-muted` |
| Station-sign header | `--sign`, `--sign-text`, `--sign-rule` |
| Primary action | `--primary`, `--primary-text`, `--primary-hover` |
| Focus ring | `--focus` |
| Status | `--danger`, `--warning`, `--info`, each with a `-soft` fill |
| Loading | `--skeleton` |
| Type | `--font` (system Helvetica stack, like the signs), `--mono` |
| Spacing | `--space-1` to `--space-8` |
| Size | `--bullet`, `--bullet-lg`, `--target` (48px hit target), `--max`, `--gutter` |
| Shape and depth | `--radius-sm`, `--radius`, `--radius-lg`, `--shadow`, `--shadow-dock` |
| Motion | `--ease`, `--dur` |

### Line colors are data

The official MTA color for each line is defined once in `web/app.css`, as
`--line` and `--line-text` on `[data-line="X"]`. Markup sets `data-line`;
components read `var(--line)`. These are the only literal colors outside the
token blocks. Lines that share a trunk share a color (A, C and E are blue).
Text on a yellow bullet (N, Q, R, W) is dark, per the MTA's signs.

### Theme

The reader's choice (stored in `localStorage`) wins; otherwise the system
setting. A small inline script in `index.html` applies it before first
paint, so the page never flashes the wrong theme.

## 4. Components

| Need | Where |
| --- | --- |
| Line bullet | `web/app.css` (bullet styles), `data-line` in markup |
| Line picker grid | `web/index.html`, grouped by trunk like the station signs |
| Subscribe actions (Google, Apple, Outlook, Copy link) | `web/index.html`, links built in `web/app.js` |
| Upcoming changes list, skeleton, empty and error states | `web/app.js` |
| Theme toggle | `web/index.html`, `web/app.js` |
| Live map backdrop behind the title (no people, cards or gestures; one link to `/live`) | `web/index.html`, `web/app.css`, `live/src/backdrop/` |

### Usage rules

- Buttons: one primary in view; secondary actions look secondary. Labels
  are verbs ("Add to Google Calendar", "Copy link").
- The control confirms its own action ("Copied") instead of a separate
  message.
- Errors sit where the content would have been, with a way to retry.
- Rows and buttons: the whole element is the target, at least 48px tall.

## 5. Patterns

- **Loading:** skeleton rows, then one fade in.
- **Empty:** a short line that this line has no planned changes, after a
  completed load only.
- **Error:** what happened and what to do ("Check your connection and try
  again.") with a "Try again" button.
- **No JavaScript:** the line picker still shows; subscribing says it needs
  JavaScript.
- **Times:** always New York time, labeled once. "Today" and "Tomorrow"
  for near dates.

## 6. Copy voice

- Plain words that say what happens. Sentence case.
- No em-dashes; use a period, a colon or a comma. CI fails on one in `web/`
  or `docs/`.
- Numbers and names over adjectives.
- Errors say what happened and what to do.
- English only: one short page, no i18n library (docs/DECISIONS.md).

### Glossary

| Meaning | Say | Not |
| --- | --- | --- |
| A, 7, Q and so on | line | train, route (except in URLs, which stay as they are) |
| An MTA alert | service change, or planned work when it is planned | incident, disruption |
| Adding the feed to a calendar app | subscribe, add to calendar | import, sync |
| The `.ics` URL | calendar link | feed, iCal |

## 7. Enforcement

| Rule | Guard |
| --- | --- |
| No em-dashes in `web/` and `docs/` | `scripts/dev/check-conventions.sh` in CI |
| No file over 1,000 lines | the same script |
| Tokens only, no literal colors | review |
| Light and dark look right | screenshots in the PR, both themes |
| 48px targets, labels on icon-only buttons | review |

## 8. For agents doing design work

Before changing the page:

1. Find the existing pattern in section 4 and extend it; do not add a
   second version.
2. Name the one most important fact in what you are adding; rank the rest.
3. Tokens only (section 3). A new token goes into both theme blocks.
4. One primary action in view, verb-first label.
5. Every tappable thing: 48px target, focus ring, label if icon-only.
6. Loading is a skeleton then one fade; empty only after a completed load.
7. Copy: one short line max, words from the glossary, no em-dashes.
8. Animate only opacity and transform; respect `prefers-reduced-motion`.
9. Run `scripts/dev/check-conventions.sh` and screenshot at a phone width
   and a desktop width, light and dark.

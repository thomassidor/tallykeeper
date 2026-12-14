# tallykeeper's visual identity

## The idea: a tally

The mark is a tally of five: four strokes and one across. A tally counts things without saying
anything about them, which is what tallykeeper does with visits: the site's owner keeps the count,
and the people behind it stay out of it. Line: **You keep the tally. Your visitors keep their
privacy.**

- `mark.svg`: the mark, a navy tile with paper strokes and a lime cross-stroke. Use it from 16 px up.
- `mark-mono.svg`: one colour (`currentColor`), for print, stamps and places where the tile won't fit.
- `wordmark.svg`: mark and name side by side, ink text for light backgrounds. The name is always lowercase: **tallykeeper**.
- `wordmark-dark.svg`: the same with paper text, for dark backgrounds (the README uses it in GitHub's dark mode).

Keep clear space of a quarter of the tile around the mark. Don't recolour the strokes, rotate the
tile or add a sixth stroke.

## Colours

| Token | Hex | Use |
|---|---|---|
| Ink | `#14213d` | The tile, headers, primary buttons, body text on paper |
| Lime | `#c9f24d` | The cross-stroke; one highlight per view (never text on paper: too little contrast) |
| Paper | `#f4f1e8` | Page backgrounds, the four strokes, text on ink |
| Slate | `#5b6275` | Secondary text on paper |
| Night | `#0d1322` / `#151c2e` | Dark-mode page and surface |

Lime on ink is 12.4:1 and ink on lime is the same, so lime buttons carry ink text.

**Charts don't use the brand colours.** Series colours stay the dataviz skill's validated reference
palette (blue `#257de0`, orange `#f47230`; dark `#338ced`, `#e76624`), checked against the white
light surface and against the navy dark surface `#151c2e` (all checks pass). Brand colours are for
the chrome around the data, so a series is never mistaken for a button.

## Type

System sans (`system-ui`), so nothing is downloaded and the CSP stays `'self'`. The name and
headings are bold with tight tracking (`-0.03em`); numbers are tabular. Code and the hash formula
use the system monospace.

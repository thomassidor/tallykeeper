# The API

| Endpoint | For | Auth |
|---|---|---|
| `POST /_tk/e` | The tracker | None; same-origin only |
| `POST /api/v1/event` | Apps and servers | `X-Site-Key: tk_…` |
| `GET /api/v1/sites` | Widgets and scripts | Read token |
| `GET /api/v1/stats` | Widgets and scripts | Read token |
| `POST /api/v1/annotations` | Deploy scripts | Annotate token |
| `GET /live/tkl_…` | Live-count widgets | The secret URL ([live feeds](dashboard.md#live-feeds)) |
| `GET /healthz` | Health checks | None; returns `ok` |

## Send events from the tracker

`POST /_tk/e` takes JSON sent as `text/plain`, so the browser makes no CORS preflight:

```json
{ "n": "pageview", "u": "https://example.com/path?utm_source=x", "r": "https://referrer.example", "d": "example.com", "p": {} }
```

`n` is the event name, `u` the page URL, `r` the referring site's address, `d` the site's domain and `p` the properties.

When a page is hidden or left, the tracker also sends `{ "n": "engagement", "u": …, "e": 15000, "s": 70 }`: milliseconds in use and percent scrolled. It's added to that page view, not stored as an event.

tallykeeper refuses browser events whose `Origin` is another site, unless they come through that site's own `/_tk/` proxy.

## Send events from an app or server

`POST /api/v1/event` takes the same body, with `path` in place of `u` if you like, and needs the header `X-Site-Key: tk_…` from the site's settings page. These events skip the bot filter and get no browser, OS or device buckets.

The [`tallykeeper` package on npm](../sdk/README.md) (`npm install tallykeeper`) is a small client for this endpoint, with no dependencies and with types, for Node and browsers.

## Read the stats

Make a *read* token in the dashboard's *Settings*, or with `tallykeeper token add <name>`, and send it as `Authorization: Bearer tkt_…`. A token is shown once. Only its hash is stored, and backups leave tokens out.

- **`/api/v1/sites`** lists every site with its live count and today's visitors, visits and page views.
- **`/api/v1/stats?site=example.com`** returns what the dashboard shows for one site: the summary and the period before it, the chart's series, every list, custom events with their properties, goals and funnels. It takes the dashboard's query parameters:
  - `period`: `today`, `7d`, `30d`, `90d`, `12mo`, or `custom` with `from` and `to`;
  - filters, such as `f.referrer=github.com`;
  - `limit`: rows per list, up to 100.

Both answer JSON with counts only.

## Limits and filtering

- Event endpoints answer `202` and rate-limit by IP address, in memory. The stats API rate-limits per token.
- Bots are dropped silently: a browser event is a bot's when its user agent doesn't start with `Mozilla/5.0` or names a known crawler, monitor or automation tool (`lib/ua.js`).
- Events from known referrer-spam sites are dropped too (`lib/blocklist.js`). Add your own with `TK_REFERRER_BLOCKLIST`.

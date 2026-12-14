<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/wordmark-dark.svg">
    <img src="brand/wordmark.svg" alt="tallykeeper" width="330" height="64">
  </picture>
</p>

<h3 align="center">You keep the tally. Your visitors keep their privacy.</h3>

<p align="center">
  <a href="https://tallykeeper.thomassidor.com">Website</a> ·
  <a href="PRIVACY.md">Privacy</a> ·
  <a href="#run-it">Run it</a> ·
  <a href="LICENSE">AGPL-3.0</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="website/img/dashboard-dark.webp">
    <img src="website/img/dashboard.webp" alt="tallykeeper's dashboard for example.com: unique visitors, visits, page views, bounce rate, visit duration and custom events for the last 30 days, a line chart of visitors and page views, and the top pages" width="800">
  </picture>
</p>

**tallykeeper** is privacy- and GDPR-first web analytics you host yourself: page views, visits, bounce rate, custom events, goals, referrers, campaigns, countries and devices, without cookies, without storing personal data, and so without a consent banner.

- **No cookies and nothing stored in the browser.** Unique visitors are counted with a hash that changes every day and can't be linked back afterwards ([PRIVACY.md](PRIVACY.md)).
- **No personal data stored.** IP addresses and user agents are used for an instant and thrown away. Query strings never leave the browser.
- **Small.** It's one Node process with one SQLite file and one runtime dependency (for the country lookup). The tracker is about 2.5 KB gzipped.
- **First-party.** It's meant to be served from each site's own origin (`/_tk/`), so it needs no third-party domain and fits a strict CSP.
- **Free software** under the [AGPL-3.0](LICENSE).

## Run it

You need Node 22.13 or newer (Node 24 recommended).

```sh
npm ci
bin/tallykeeper admin set-password          # create the dashboard login (12+ characters)
bin/tallykeeper site add example.com
bin/tallykeeper geoip fetch                 # optional: country lookup (DB-IP Lite, CC BY 4.0)
bin/tallykeeper serve --port 4322           # dashboard at http://127.0.0.1:4322
```

`bin/tallykeeper` with no arguments lists every command and option. `bin/tallykeeper backup <file>` writes a consistent copy of the database while it runs. Data lives in `./data` (`--data` or `TK_DATA`).

When tallykeeper runs behind a reverse proxy, it uses the proxy's `X-Forwarded-For` header, but only from addresses listed in `--trust-proxy` (default `127.0.0.1,::1`). Behind plain HTTP, such as on a home network, add `--insecure-cookies` so the login cookie works.

### With Docker

See [`Dockerfile`](Dockerfile) and [`compose.example.yaml`](compose.example.yaml). Images are built from version tags by [`.github/workflows/image.yml`](.github/workflows/image.yml) and published as `ghcr.io/thomassidor/tallykeeper:<version>`.

A deployment that can't run commands in the container sets things up from the environment:

| Variable | What it does |
|---|---|
| `TK_SITES` | Comma-separated domains. Any that are missing are added at start. None are ever removed; sites are deleted from the dashboard. |
| `TK_ADMIN_PASSWORD_HASH` | Sets the dashboard login. Make one with `tallykeeper admin hash-password`; it's a scrypt hash, never the password itself. Logins survive a restart unless the hash changes. |
| `TK_ADMIN_USERNAME` | The login's name. Default `admin`. |
| `TK_TRUST_PROXY` | `all` when only the reverse proxy can reach the port (published on 127.0.0.1); otherwise a list of proxy addresses. |
| `TK_TZ` | The dashboard's time zone. Default `Europe/Copenhagen`. |
| `TK_GEOIP_UPDATE` | `1` (set in the image) downloads a new DB-IP Lite country file into the data directory when the one in use is more than a month old. `0` turns it off. |
| `TK_BACKUPS` | Writes a consistent copy of the database to `/data/backups` each day and keeps the newest N (for example `7`). Copies hold no salt and no logins. Back up those files rather than the live database. |
| `TK_INSECURE_COOKIES` | `1` lets the login cookie work over plain HTTP, like `--insecure-cookies`. |
| `TK_REFERRER_BLOCKLIST` | Comma-separated referrer hosts to drop, on top of the built-in referrer-spam list. |

`TK_DATA`, `TK_HOST`, `TK_PORT`, `TK_GEOIP` and `TK_GEOIP_UPDATE` are already set in the image.

## Track a site

Proxy `/_tk/*` on the site to tallykeeper. With Caddy:

```caddy
handle /_tk/* {
	log_skip
	reverse_proxy 127.0.0.1:4380
}
```

Then add the snippet to every page:

```html
<script defer src="/_tk/script.js" data-outbound data-downloads></script>
```

- `data-outbound` tracks clicks on links to other sites, and `data-downloads` tracks clicks on file links. Both store the link without its query string. Leave either attribute out to turn that tracking off.
- `data-404` goes on the snippet in the site's not-found page. That page then sends a `404` event with the path (`props.path`) instead of a page view, so broken links show up under custom events and not among the pages. A single-page app can call `tallykeeper('404', { path: location.pathname })` itself.
- `data-domain="example.com"` sets the site's domain. By default it is the page's host name without `www.`.
- `data-api="https://…/_tk/e"` sends events somewhere other than next to the script. The page must then be on the site's domain or a subdomain of it: tallykeeper refuses browser events whose `Origin` is another site, unless they arrive through that site's own `/_tk/` proxy.
- On `localhost` nothing is sent, unless `data-debug` is set; that also logs each event to the console.
- `data-respect-gpc` makes the tracker send nothing at all for visitors whose browser sends [Global Privacy Control](https://globalprivacycontrol.org/) or Do Not Track. tallykeeper stores nothing that identifies or follows a person either way, so this is for sites that want to be strictly cautious.

### Custom events

Without writing JavaScript, which works under `script-src 'self'`:

```html
<button data-tk-event="Signup" data-tk-prop-plan="pro">Sign up</button>
```

From JavaScript:

```js
tallykeeper('Signup', { plan: 'pro' });
```

Properties are a flat object of at most 10 strings, numbers or booleans, each value up to 100 characters. Don't put personal data in them. As a safety net, the server replaces email addresses, tokens, IDs and long numbers in paths, UTM tags and properties with `:email`, `:token`, `:id` or `:number`, and the values of properties named like `email` or `phone` with `:redacted` ([PRIVACY.md](PRIVACY.md#personal-data-sent-by-mistake)).

### Path rules

In a site's settings, a path rule either stops tracking matching paths (*Don't track* `/admin/*`), or stores every matching path as the pattern, so they count as one page (*Count as one page* `/u/*`, for profile pages). `*` matches anything, slashes included.

### The dashboard

- **Start page:** all sites at a glance for today, the last 7 days or the last 30 days. It shows the totals across sites, then one card per site (busiest first) with visitors, a line of visitors over the period, page views, bounce rate, goal completions, top page and top referrer. Above the cards, *Worth a look* lists what stands out:
  - a **spike**: a day with at least 20 visitors and 3 times the period's median day, with the referrer that sent the most;
  - a **new referrer**: one that sent at least 5 visitors in the period and none in the 30 days before (sites with no history are skipped);
  - **not found**: a path that showed the not-found page (`data-404`) at least 3 times;
  - **quiet**: a site with no events for 2 days, or with none at all yet.
- **Periods:** today, the last 7, 30 or 90 days, the last 12 months, or a custom range. Changes are shown against the period of the same length before it.
- **Visits:** a visit ends after 30 minutes without activity. A bounce is a visit with one page view and nothing else. Visit duration runs from the first event to the last, so the time spent on the last page isn't counted. *Engaged time* is the time a visit's pages were shown and in use (with input in the last 30 seconds), last page included; the tracker reports it, with how far each page was scrolled, when a page is hidden or left. *Pages* shows each page's average time and scroll depth. A visit counts in the period it started in.
- **Filters:** click any page, referrer, country, device, browser, OS or campaign to filter the whole dashboard by it. Filters stack, and each one is removed from the chips above the numbers. Referrer and UTM filters select whole visits, because a visit keeps its landing page's source on every event.
- **Live:** the count next to the site's name is the visitors with an event in the last 5 minutes. It refreshes every 30 seconds, on the start page too, where `/live` gives the counts for every site.
- **Speed:** long periods read daily rollups: the totals and lists of each UTC day that is over, counted once. They are exact, because a visitor hash only lasts one UTC day. A background job builds them (a month per site at a time); a filtered view reads the tables directly.
- **Export:** *Export CSV* downloads what the dashboard shows, for the same period and filters, with up to 1,000 rows per list. It holds counts only.

### Goals

Goals are set per site in the dashboard. A goal is either a custom event name or a page path, where `*` is a wildcard (for example `/blog/*`). Paths are stored without a trailing slash, so `/blog/` and `/blog` are one page. The dashboard shows how many visitors reached each goal, and what share of all visitors that is.

### Annotations

Annotations are short notes on a site's chart, such as "Deployed v1.2" or "Posted on HN". They show as a dashed line with a marker, in the chart's readout and under it. Add them in a site's settings, or from a script with an *annotate* token, which can do nothing else:

```sh
curl -H "Authorization: Bearer tkt_…" -d '{"site": "example.com", "text": "Deployed v1.2"}' https://stats.example.com/api/v1/annotations
```

`ts` (ms since epoch, or an ISO 8601 time) sets when it happened; the default is now. A deploy script can send one on every deploy.

### Funnels

A funnel is 2 to 8 steps, set in a site's settings one per line: a page path (`/pricing`, `/blog/*`) or a custom event name (`Signup`). The dashboard shows how many visitors took the steps in that order within one visit, with anything in between, and how many dropped off at each step. A visitor counts once, at the furthest step any of their visits reached. Filters apply to funnels, except a page filter.

## The API

**`POST /_tk/e`**: what the tracker uses. The body is JSON sent as `text/plain`, so the browser makes no CORS preflight:

```json
{ "n": "pageview", "u": "https://example.com/path?utm_source=x", "r": "https://referrer.example/", "d": "example.com", "p": {} }
```

The tracker also sends `{ "n": "engagement", "u": …, "e": 15000, "s": 70 }` (milliseconds in use, percent scrolled) when a page is hidden or left. It is added to that page view rather than stored as an event, so `engagement` can't be used as a custom event name.

**`POST /api/v1/event`**: for apps and servers. It needs the header `X-Site-Key: tk_…`, which the site's settings page shows. The body is the same, with `path` in place of `u` if you like. These events skip the bot filter and the browser/OS buckets.

For apps, [`sdk/`](sdk/README.md) has a small client for this endpoint with no dependencies, for Node and browsers.

**`GET /api/v1/sites`** and **`GET /api/v1/stats`**: the stats API, for a widget or a script. They need a *read* token, made in the dashboard's *Settings* (or with `tallykeeper token add <name>`) and sent as `Authorization: Bearer tkt_…`. A token is shown once; only its hash is stored, and backups leave tokens out.

- `/api/v1/sites` lists every site with its live count and today's visitors, visits and page views.
- `/api/v1/stats?site=example.com` returns what the dashboard shows for one site: the summary and the period before it, the chart's series, the lists (pages with time and scroll, entry and exit pages, referrers, countries, devices, browsers, OS, UTM sources and campaigns), custom events with their properties, goals and funnels. It takes the dashboard's query parameters: `period` (`today`, `7d`, `30d`, `90d`, `12mo` or `custom` with `from` and `to`), filters like `f.referrer=github.com`, and `limit` (rows per list, up to 100).

Both answer JSON with counts only, like the dashboard, and are rate-limited per token.

**`GET /healthz`**: returns `ok`.

Both event endpoints answer `202`, rate-limit by IP in memory, and drop bots silently. A browser event counts as a bot's when its user agent doesn't start with `Mozilla/5.0` or names a known crawler, monitor or automation tool (`lib/ua.js`). Events from known referrer-spam sites are dropped too (`lib/blocklist.js`); add hosts with `TK_REFERRER_BLOCKLIST=spam.example,other.example`.

## Develop

```sh
npm test                    # node --test
.buildbox/serve.sh          # on the buildbox: http://<NAS>:4322, with a demo page at /_tk/demo
```

The code is laid out like this:
- `bin/tallykeeper`: the CLI.
- `lib/`:
  - `ingest.js`: an event in; a row out, and its visit's row updated.
  - `visitor.js`: the daily hash.
  - `redact.js`: personal data in paths and props to placeholders, and path rules.
  - `blocklist.js`: referrer spam.
  - `queries.js`: the dashboard numbers.
  - `rollup.js`: daily rollups, so long periods stay fast.
  - `tokens.js` and `annotations.js`: API tokens and chart notes.
  - `overview.js`: the start page, every site at once.
  - `server.js`: HTTP.
  - `dashboard/`: the pages.
- `public/script.js`: the tracker.
- `brand/`: the mark, the wordmark (light and dark) and the visual identity ([BRAND.md](brand/BRAND.md)).
- `website/`: tallykeeper.thomassidor.com, one static page with no build step.

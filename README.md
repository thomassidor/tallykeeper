# eventkeeper

Privacy- and GDPR-first web analytics you host yourself: page views, visits, bounce rate, custom events, goals, referrers, campaigns, countries and devices, without cookies, without storing personal data, and so without a consent banner.

- **No cookies and nothing stored in the browser.** Unique visitors are counted with a hash that changes every day and can't be linked back afterwards ([PRIVACY.md](PRIVACY.md)).
- **No personal data stored.** IP addresses and user agents are used for an instant and thrown away. Query strings never leave the browser.
- **Small.** It's one Node process with one SQLite file and one runtime dependency (for the country lookup). The tracker is about 1.7 KB gzipped.
- **First-party.** It's meant to be served from each site's own origin (`/_ek/`), so it needs no third-party domain and fits a strict CSP.
- **Free software** under the [AGPL-3.0](LICENSE).

## Run it

You need Node 22.13 or newer (Node 24 recommended).

```sh
npm ci
bin/eventkeeper admin set-password          # create the dashboard login (12+ characters)
bin/eventkeeper site add example.com
bin/eventkeeper geoip fetch                 # optional: country lookup (DB-IP Lite, CC BY 4.0)
bin/eventkeeper serve --port 4322           # dashboard at http://127.0.0.1:4322
```

`bin/eventkeeper` with no arguments lists every command and option. `bin/eventkeeper backup <file>` writes a consistent copy of the database while it runs. Data lives in `./data` (`--data` or `EK_DATA`).

When eventkeeper runs behind a reverse proxy, it uses the proxy's `X-Forwarded-For` header, but only from addresses listed in `--trust-proxy` (default `127.0.0.1,::1`). Behind plain HTTP, such as on a home network, add `--insecure-cookies` so the login cookie works.

### With Docker

See [`Dockerfile`](Dockerfile) and [`compose.example.yaml`](compose.example.yaml). Images are built from version tags by [`.github/workflows/image.yml`](.github/workflows/image.yml) and published as `ghcr.io/thomassidor/eventkeeper:<version>`.

A deployment that can't run commands in the container sets things up from the environment:

| Variable | What it does |
|---|---|
| `EK_SITES` | Comma-separated domains. Any that are missing are added at start. None are ever removed; sites are deleted from the dashboard. |
| `EK_ADMIN_PASSWORD_HASH` | Sets the dashboard login. Make one with `eventkeeper admin hash-password`; it's a scrypt hash, never the password itself. Logins survive a restart unless the hash changes. |
| `EK_ADMIN_USERNAME` | The login's name. Default `admin`. |
| `EK_TRUST_PROXY` | `all` when only the reverse proxy can reach the port (published on 127.0.0.1); otherwise a list of proxy addresses. |
| `EK_TZ` | The dashboard's time zone. Default `Europe/Copenhagen`. |
| `EK_GEOIP_UPDATE` | `1` (set in the image) downloads a new DB-IP Lite country file into the data directory when the one in use is more than a month old. `0` turns it off. |
| `EK_BACKUPS` | Writes a consistent copy of the database to `/data/backups` each day and keeps the newest N (for example `7`). Copies hold no salt and no logins. Back up those files rather than the live database. |

`EK_DATA`, `EK_HOST`, `EK_PORT`, `EK_GEOIP` and `EK_GEOIP_UPDATE` are already set in the image.

## Track a site

Proxy `/_ek/*` on the site to eventkeeper. With Caddy:

```caddy
handle /_ek/* {
	log_skip
	reverse_proxy 127.0.0.1:4380
}
```

Then add the snippet to every page:

```html
<script defer src="/_ek/script.js" data-outbound data-downloads></script>
```

- `data-outbound` tracks clicks on links to other sites, and `data-downloads` tracks clicks on file links. Both store the link without its query string. Leave either attribute out to turn that tracking off.
- `data-404` goes on the snippet in the site's not-found page. That page then sends a `404` event with the path (`props.path`) instead of a page view, so broken links show up under custom events and not among the pages. A single-page app can call `eventkeeper('404', { path: location.pathname })` itself.
- `data-domain="example.com"` sets the site's domain. By default it is the page's host name without `www.`.
- `data-api="https://…/_ek/e"` sends events somewhere other than next to the script. The page must then be on the site's domain or a subdomain of it: eventkeeper refuses browser events whose `Origin` is another site, unless they arrive through that site's own `/_ek/` proxy.
- On `localhost` nothing is sent, unless `data-debug` is set; that also logs each event to the console.

### Custom events

Without writing JavaScript, which works under `script-src 'self'`:

```html
<button data-ek-event="Signup" data-ek-prop-plan="pro">Sign up</button>
```

From JavaScript:

```js
eventkeeper('Signup', { plan: 'pro' });
```

Properties are a flat object of at most 10 strings, numbers or booleans, each value up to 100 characters. Don't put personal data in them.

### The dashboard

- **Periods:** today, the last 7, 30 or 90 days, the last 12 months, or a custom range. Changes are shown against the period of the same length before it.
- **Visits:** a visit ends after 30 minutes without activity. A bounce is a visit with one page view and nothing else. Visit duration runs from the first event to the last, so the time spent on the last page isn't counted. A visit counts in the period it started in.
- **Filters:** click any page, referrer, country, device, browser, OS or campaign to filter the whole dashboard by it. Filters stack, and each one is removed from the chips above the numbers. Referrer and UTM filters select whole visits, because a visit keeps its landing page's source on every event.
- **Live:** the count next to the site's name is the visitors with an event in the last 5 minutes. It refreshes every 30 seconds.
- **Export:** *Export CSV* downloads what the dashboard shows, for the same period and filters, with up to 1,000 rows per list. It holds counts only.

### Goals

Goals are set per site in the dashboard. A goal is either a custom event name or a page path, where `*` is a wildcard (for example `/blog/*`). Paths are stored without a trailing slash, so `/blog/` and `/blog` are one page. The dashboard shows how many visitors reached each goal, and what share of all visitors that is.

## The API

**`POST /_ek/e`**: what the tracker uses. The body is JSON sent as `text/plain`, so the browser makes no CORS preflight:

```json
{ "n": "pageview", "u": "https://example.com/path?utm_source=x", "r": "https://referrer.example/", "d": "example.com", "p": {} }
```

**`POST /api/v1/event`**: for apps and servers. It needs the header `X-Site-Key: ek_…`, which the site's settings page shows. The body is the same, with `path` in place of `u` if you like. These events skip the bot filter and the browser/OS buckets.

For apps, [`sdk/`](sdk/README.md) has a small client for this endpoint with no dependencies, for Node and browsers.

**`GET /healthz`**: returns `ok`.

Both event endpoints answer `202`, rate-limit by IP in memory, and drop bots silently.

## Develop

```sh
npm test                    # node --test
.buildbox/serve.sh          # on the buildbox: http://<NAS>:4322, with a demo page at /_ek/demo
```

The code is laid out like this:
- `bin/eventkeeper`: the CLI.
- `lib/`:
  - `ingest.js`: an event in; a row out, and its visit's row updated.
  - `visitor.js`: the daily hash.
  - `queries.js`: the dashboard numbers.
  - `server.js`: HTTP.
  - `dashboard/`: the pages.
- `public/script.js`: the tracker.
- `brand/`: the mark, the wordmark and the visual identity ([BRAND.md](brand/BRAND.md)).
- `website/`: eventkeeper.thomassidor.com, one static page with no build step.

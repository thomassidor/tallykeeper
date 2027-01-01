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
  <a href="#documentation">Docs</a> ·
  <a href="LICENSE">AGPL-3.0</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="website/img/dashboard-dark.webp">
    <img src="website/img/dashboard.webp" alt="tallykeeper's dashboard for example.com: unique visitors, visits, page views, bounce rate, visit duration and custom events for the last 30 days, a line chart of visitors and page views, and the top pages" width="800">
  </picture>
</p>

**tallykeeper** is web analytics you host yourself, built privacy- and GDPR-first. It shows page views, visits, bounce rate, referrers, campaigns, countries, devices, custom events, goals and funnels, without cookies and without storing personal data, so there's no consent banner.

- **Nothing stored in the browser.** No cookies, no local storage. Unique visitors are counted with a hash that changes every day and can't be linked back afterwards.
- **No personal data stored.** IP addresses and user agents are used for an instant and thrown away. Query strings never leave the browser, apart from UTM tags.
- **Small.** One Node process, one SQLite file, two runtime dependencies. The tracker is about 3 KB gzipped.
- **First-party.** The tracker is served from each site's own origin, so it needs no third-party domain and fits a strict CSP.

[PRIVACY.md](PRIVACY.md) lists exactly what is stored and why.

## How it works

```mermaid
flowchart LR
    browser["Visitor's browser<br/>tracker script"] -->|"/_tk/*"| site["Your site<br/>reverse proxy"]
    site --> tk["tallykeeper"]
    app["Your apps"] -->|"/api/v1/event"| tk
    tk --> db[("SQLite<br/>no personal data")]
    you["You"] -->|"dashboard"| tk
```

Each site forwards `/_tk/*` to tallykeeper. The tracker sends the page's path and referrer there. tallykeeper turns the request into one short row (path, referrer host, country, browser group, daily visitor hash) and forgets the IP address and user agent.

## Run it

You need a machine with [Docker](https://docs.docker.com/engine/install/) that the internet can reach, with ports 80 and 443 free, and a name for the dashboard, such as `stats.example.com`.

1. **Point the name at the machine**, with a DNS record.
2. **Start it**, with your own name in the third line:

   ```sh
   mkdir tallykeeper && cd tallykeeper
   curl -fsSLO https://raw.githubusercontent.com/thomassidor/tallykeeper/main/compose.yaml
   echo "TK_DOMAIN=stats.example.com" > .env
   docker compose up -d
   ```

3. **Find the setup code** with `docker compose logs tallykeeper`. The log also says whether the address works yet, and what is missing if it doesn't.
4. **Choose a password:** open the address and enter the code.

HTTPS is taken care of: [compose.yaml](compose.yaml) runs Caddy in front, which gets the certificate by itself.

## Track a site

5. **Add your site** in the dashboard. It shows the next two things filled in for you.
6. **Connect the site:** forward `/_tk/*` on it to tallykeeper, and add the snippet to every page:

   ```html
   <script defer src="/_tk/script.js" data-outbound data-downloads></script>
   ```

7. **Visit your site.** The dashboard says when the first visit is counted, and *Check my site* says what is missing if it isn't.

**[The full guide](docs/setup.md)** has what you should see at each step and what to do when it goes wrong, how to update, back up and restore, and how to run it behind your own web server or without Docker.

To count more than page views, track custom events with an attribute, or with `tallykeeper('Signup', { plan: 'pro' })`:

```html
<button data-tk-event="Signup" data-tk-prop-plan="pro">Sign up</button>
```

[Tracking a site](docs/tracking.md) explains every option.

## Documentation

| | |
|---|---|
| [Setting it up](docs/setup.md) | Every step, what can go wrong, updating, backups, other ways to install |
| [Tracking a site](docs/tracking.md) | The proxy, the snippet's options, custom events, path rules |
| [The dashboard](docs/dashboard.md) | What the numbers mean; filters, goals, funnels, annotations, export, share links, live feeds |
| [The API](docs/api.md) | Sending events from apps, and reading stats with a token |
| [Configuration](docs/configuration.md) | Every command and setting |
| [Changelog](CHANGELOG.md) | What each version changed, and going back to an older one |
| [Privacy](PRIVACY.md) | What is stored and why, the visitor hash, GDPR, text for a privacy notice |
| [App client](sdk/README.md) | A small client in one file, for sending events from Node or a browser app |
| [Brand](brand/BRAND.md) | The mark, colours and type |

## Develop

```sh
npm test                              # node --test
bin/tallykeeper serve --demo          # adds a test page at /_tk/demo that tracks into demo.local
```

| Path | What's there |
|---|---|
| `bin/tallykeeper` | The CLI |
| `lib/ingest.js` | An event in, a row out |
| `lib/visitor.js` | The daily visitor hash |
| `lib/redact.js` | Personal data to placeholders, and path rules |
| `lib/queries.js`, `lib/rollup.js` | The dashboard's numbers, and daily rollups for long periods |
| `lib/server.js`, `lib/dashboard/` | HTTP and the pages |
| `public/script.js` | The tracker |
| `sdk/` | The app client: one file to copy. An `sdk-v*` tag publishes it to npm, which hasn't been done yet |
| `website/` | tallykeeper.thomassidor.com, static with no build step |

## Related projects

By the same maker, and made to work together.

<table>
<tr>
<td width="96"><a href="https://sitekeeper.thomassidor.com/"><img src="docs/related/sitekeeper.svg" width="80" alt="sitekeeper"></a></td>
<td><a href="https://sitekeeper.thomassidor.com/"><b>sitekeeper</b></a>: Hosting you can rebuild from git: DNS zones as YAML, one hardened Hetzner server running Caddy, and static sites deployed in atomic releases, all through one command, hostctl.<br><i>sitekeeper runs tallykeeper as one of its apps and adds it to any site with analytics: true.</i></td>
</tr>
</table>

## License

[AGPL-3.0](LICENSE). Country data is DB-IP Lite, under CC BY 4.0.

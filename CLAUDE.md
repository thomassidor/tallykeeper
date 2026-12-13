# eventkeeper: notes for Claude

eventkeeper is analytics for Thomas's own websites (the sites sitekeeper hosts, such as thomassidor.com), built privacy- and GDPR-first, and meant to be open source. It is named like his other projects (sitekeeper, widgetkeeper, lightkeeper, panelkeeper): it keeps the events of his sites (page views, clicks, goals).

## Decided

Thomas decided these on 2026-12-13:

- **Privacy and GDPR come first.** When a feature and privacy conflict, privacy wins, and the feature goes or changes. [PRIVACY.md](PRIVACY.md) is the contract. Update it with any change to what is collected, and never add a column that identifies a person.
- **Open source, AGPL-3.0.** The repo is private for now. Keep secrets and private details (addresses, tokens, the internals of his other repos) out of it, so it can go public later without rewriting history.
- **Visitors** are counted with a daily salted hash: sha256(salt, site, IP, UA). Only today's salt is kept. There are no cookies and nothing is stored in the browser.
- **v1 collects:**
  - page views (path, referrer host, UTM);
  - custom events with small props;
  - browser, OS, device and country buckets;
  - outbound links and downloads;
  - goals.
- **Visits** (added 2026-12-13, 0.2.0): an event joins the visitor's visit if it comes less than 30 minutes after their previous one. Each event stores `session_start` and the visit's landing referrer and UTM tags, so filters select whole visits.
- **Scope:** websites first. The ingest API stays generic (`/api/v1/event` with a site key) so apps can send events later.
- **Stack:** Node (22.13+, 24 in Docker) with the built-in `node:sqlite` and plain `node:http`. The code is CommonJS, tested with `node --test`, in the same style as sitekeeper. Keep dependencies minimal; `maxmind` is the only one.
- **Where it runs:** a public Docker image on GHCR (`ghcr.io/thomassidor/eventkeeper`), configured by env (`EK_SITES`, `EK_ADMIN_PASSWORD_HASH`) because sitekeeper's compose helper allows no `exec`, run with compose on the Hetzner server by sitekeeper (live since 2026-12-13, as uid 10380, data in /data). A release is a `v*` tag here, then `hostctl app deploy eventkeeper --tag <version>` in sitekeeper.
- **Ingest:** a same-origin proxy. Each site's Caddy block proxies `/_ek/*` to eventkeeper, switched on by an `analytics:` key in sitekeeper's `site.yaml`.
- **Dashboard:** server-rendered, with a login just for Thomas, at stats.thomassidor.com. The CSP is strict (`script-src 'self'`, no inline styles), with no CDN and no chart library. Charts follow the dataviz skill's reference palette.

## Identity and website

- The identity is in [brand/BRAND.md](brand/BRAND.md): a tally mark, ink `#14213d`, lime `#c9f24d`, paper `#f4f1e8`, system type, and the line "Counts, not people." The dashboard's chrome uses it; chart series keep the dataviz palette.
- `website/` is eventkeeper.thomassidor.com: static, no build, deployed from sitekeeper with `hostctl deploy eventkeeper.thomassidor.com --dir <eventkeeper>/website`. It loads only its own files and the tracker, so it fits a `'self'` CSP. While the repo is private, it links no source.

## Not decided yet

Ask Thomas before settling any of these:
- passkey login;
- shared read-only dashboard links;
- publishing `sdk/` to npm, and which apps use it first;
- moving barleybay.net off Aptabase.

## On the buildbox

This repo is cloned on Thomas's NAS build box at `/work/eventkeeper` and worked on through Claude Code's Remote Control there. The box gives it:

- **Setup**: an executable `.buildbox/setup.sh` runs after a clone; without one, a Node project gets `npm ci`/`npm install`.
- **A service**: an executable `.buildbox/serve.sh` is kept running in its own window, for trying the app on the home network. It must listen on `0.0.0.0` at a port in 4300-4399. eventkeeper uses **4322** (Feedback Desk has 4321), so it's at `http://<NAS>:4322`. `.buildbox/serve.sh` runs it with `--demo` (a test page at `/_ek/demo` that tracks into `demo.local`).
- Commits are authored as Claude, and `gh` is logged in to push and open PRs.

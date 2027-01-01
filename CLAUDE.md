# tallykeeper: notes for Claude

tallykeeper is self-hosted, privacy- and GDPR-first web analytics, open source. It keeps the tally of its owner's sites (page views, clicks, goals), counting without knowing who.

## Rules

- **Privacy and GDPR come first.** When a feature and privacy conflict, privacy wins, and the feature goes or changes. [PRIVACY.md](PRIVACY.md) is the contract. Update it with any change to what is collected, and never add a column that identifies a person.
- **The repo is public (AGPL-3.0).** Keep secrets and private details (addresses, tokens, servers, other projects' internals) out of it. What is in it suits anyone who runs tallykeeper: a default is a sensible one for a stranger, and one installation's own values are settings, kept outside the repo.
- **Visitors** are counted with a daily salted hash: sha256(salt, site, IP, UA). Only today's salt is kept. No cookies, nothing stored in the browser.
- **What is collected:**
  - page views (path, referrer host, UTM);
  - custom events with small props;
  - browser, OS, device and country buckets;
  - outbound links and downloads;
  - goals;
  - engaged time and scroll depth per page view, sent when a page is hidden and added to the page view, not stored as events. Scroll depth is a percentage in steps of 10; no window or page size is sent.
- **Visits:** an event joins the visitor's visit if it comes less than 30 minutes after their previous one. Each event stores `session_start` and the visit's landing referrer and UTM tags, so filters select whole visits.
- **Scope:** websites first. The ingest API stays generic (`/api/v1/event` with a site key) so apps can send events.
- **Stack:** Node (22.13+, 24 in Docker) with the built-in `node:sqlite` and plain `node:http`. CommonJS, tested with `node --test`. Keep dependencies minimal: `maxmind`, and `keeperkit` for the login (users, sessions, passkeys, tokens and links). Improve keeperkit rather than working around it here.
- **Deployment:** a public Docker image on GHCR (`ghcr.io/thomassidor/tallykeeper`), built from `v*` tags and configured by env, so it works where no command can be run in the container.
- **Setup:** `docs/setup.md` is the one path from nothing to the first visit, with `compose.yaml` (Caddy included, one setting: `TK_DOMAIN`). The README, the website and the program's messages say the same. `test/setup.sh` follows its commands in CI (`setup.yml`), so change them together.
- **Ingest:** a same-origin proxy: each site proxies `/_tk/*` to tallykeeper. From another machine it sends the visitor's address in `X-Tk-Visitor`, believed only with a site's key in `X-Site-Key`. Loading the script from the dashboard's address is the fallback.
- **Dashboard:** server-rendered, with a single admin login (password or passkey). The CSP is strict (`script-src 'self'`, no inline styles), with no CDN and no chart library. Charts follow the chart palette in `brand/BRAND.md`.
- **Names:** the short form is `tk` (`/_tk/`, `TK_*`, `tk_` keys, `data-tk-*`, `tallykeeper()`). There are no aliases for the project's old name; only the database file move in `lib/db.js` and `lib/migrations/005-tk-keys.sql` mention it.
- **Docs:** README.md is the landing page; details live in `docs/`. Keep them current, short and plain, describing how things are now, not how they got there. `CHANGELOG.md` has what each version changed for whoever runs it, and whether the one before still starts on its database.

## Identity and website

- The identity is in [brand/BRAND.md](brand/BRAND.md): a tally mark, ink `#14213d`, lime `#c9f24d`, paper `#f4f1e8`, system type, and the line "You keep the tally. Your visitors keep their privacy." The dashboard's chrome uses it; chart series keep their own palette.
- `website/` is tallykeeper.thomassidor.com: static, no build. It loads only its own files and the tracker, so it fits a `'self'` CSP. It links the source on GitHub.

## Decided

- **Passkeys** sit next to the password, which stays as a fallback.
- **Share links** show one site's dashboard read-only, with no export, live count or settings.
- **Alerts** go to a webhook only (no SMTP).
- **The SDK** is to be published to npm as `tallykeeper`. Until it is, the docs say to copy the file.

## Local development

`.buildbox/serve.sh` runs the server on port 4322 with `--demo`, a test page at `/_tk/demo` that tracks into `demo.local`.

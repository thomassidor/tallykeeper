# Privacy

tallykeeper puts privacy first. When a feature and privacy conflict, privacy wins and the feature goes or changes. This page says exactly what tallykeeper stores, what it never stores, and why. It also explains why a site using it shouldn't need a consent banner, and what to put in a site's privacy notice.

This is a technical description, not legal advice. Whoever runs a site is the data controller for that site, and the decision is theirs.

## What is stored

```mermaid
flowchart LR
    req["A request<br/>IP address, user agent,<br/>page URL, referrer"] --> server["tallykeeper"]
    server --> row[("One event row<br/>path, referrer host, country,<br/>browser group, visitor hash")]
    server -.->|thrown away| gone["IP address, user agent,<br/>query string, full referrer"]
```

Each event is one row with these fields (see `lib/schema.sql`):

| Field | Example | How it is made |
|---|---|---|
| Time | 2026-12-13 10:04 | When the server received the event |
| Event name | `pageview`, `Signup` | Sent by the page |
| Path | `/blog/post` | The page's path. The query string and fragment are removed in the browser and again on the server; only the UTM tags are kept, in their own fields. Personal data in the path is replaced (see below), and a site can stop tracking some paths or count them as one page. |
| Referrer | `news.ycombinator.com` | Only the referring site's host name, never the full URL. The browser sends just the site's address, without the path. It is the visit's referrer: the landing page's value, kept on the visit's other events. |
| UTM source, medium, campaign | `newsletter` | Taken from the landing page URL's `utm_*` parameters, and also kept per visit. Personal data in them is replaced (see below). |
| Browser, OS, device type | `Firefox`, `Android`, `Mobile` | Coarse groups taken from the user agent. The user agent itself is thrown away. |
| Country | `DK` | Looked up on the server in a local DB-IP Lite file. The IP address is then thrown away. The server may download a new copy of the file each month; that request carries nothing about visitors. |
| Visitor | 16 random-looking bytes | The daily visitor hash: see below |
| Visit start | 2026-12-13 10:01 | When the visit this event belongs to began. A visit ends after 30 minutes without events. |
| Time in use, scroll depth | `42s`, `70%` | Per page view: how long the page was shown and in use (input in the last 30 seconds), and how far down it was scrolled, in steps of 10%. The browser works the percentage out from the page's and window's heights and sends only the percentage; neither height is sent. |
| Properties | `{"plan": "pro"}` | Whatever the site attaches to a custom event. There are at most 10, and they are short. Personal data in them is replaced (see below). |

## Personal data sent by mistake

A page can put personal data where tallykeeper doesn't expect it: an email address in a path (`/unsubscribe/jane@example.com`), a reset token, a customer number, or a property like `{ "email": … }`. Before anything is stored, the server replaces what looks like it, anywhere in a path segment, UTM tag, property value, or the name of an event or property (`lib/redact.js`):

- an email address becomes `:email`;
- a UUID or long hexadecimal string becomes `:id`, a long random-looking string of letters and digits becomes `:token`, and a run of 8 or more digits (a phone or personal number, but not a date such as 20261214) becomes `:number`, as does a personal number written in parts (`123-45-6789`, `010190-1234`);
- a property whose name says it holds personal data (`email`, `phone`, `first_name`, `address`, `ip`, `password`, `ssn`, `national_id`, `passport` and the like) becomes `:redacted`, whatever its value.

On top of that, each site can have path rules in its settings: paths that aren't tracked at all (such as `/admin/*`), and paths that count as one page (such as `/u/*` for profile pages). This is a safety net, not a licence: a site should still not send personal data.

## What is never stored or logged

- IP addresses
- Full user agent strings
- Full page URLs with query strings, or full referrer URLs
- Cookies, localStorage, sessionStorage or any other storage in the browser. The tracker sets and reads none.
- Device IDs, advertising IDs or fingerprints. The tracker reads no screen size, fonts, canvas or similar. It reads the window's and the page's height only to work out a scroll percentage, and sends just that.
- Anything that follows a person across days or across sites

The tallykeeper server writes no access log.

A site's web server on another machine passes the visitor's IP address on to tallykeeper with each event, in the header `X-Tk-Visitor`. It is the same address the server would otherwise see itself, and is treated the same: used for an instant and thrown away.

The dashboard's own logins are the one place a browser's details are kept: each logged-in session keeps its browser's user agent and when it was last used, so the admin can tell their sessions apart. Never a visitor's: visitors have no sessions. A session is deleted when it ends (logging out, a new password, or 30 days).

Logging in sets two cookies in the admin's browser, and never in a visitor's: the session, and one that says this browser has logged in before, so that a stranger guessing at the password can't hold the admin up. The second lasts a year, holds random characters, an expiry time and a signature, no name, and signs nobody in. To limit guessing, the server also remembers the addresses that log in or try to. That is in memory only, never on disk, and gone at a restart.

Backups, when turned on (`TK_BACKUPS`), are daily copies of the database in the data directory. They hold no salt and no logins (names, password hashes, passkeys or sessions), and only the newest few are kept, so an event deleted by retention is gone from them after that many days. Turning backups off leaves the last copies where they are; delete them yourself. `compose.yaml` turns them on, with 7. Restoring one keeps what was there before as `before-restore.db`, which isn't deleted by itself.

## Counting unique visitors without cookies

When an event arrives, the server computes:

```
visitor = sha256(daily salt + site + IP address + user agent), cut to 16 bytes
```

The **daily salt** is 32 random bytes. A new one is made every day (UTC), and the old one is deleted within minutes of midnight, and overwritten in the file. That file (`tallykeeper-salt.db`) holds nothing else, so a copy of the database never holds the salt. So:

- Within one day, one browser on one network counts as one visitor on one site.
- On the next day, the same person gets a different hash that can't be linked to the old one, by anyone, including whoever runs tallykeeper. The salt that could recompute it no longer exists.
- The same person on two sites gets two unrelated hashes, because the site is part of the hash.

```mermaid
flowchart LR
    mon["Monday<br/>salt deleted"] --> h1["7c1e…a904<br/>can't be recomputed"]
    tue["Tuesday<br/>salt deleted"] --> h2["e05b…31fd<br/>can't be recomputed"]
    today["Today<br/>salt kept"] --> h3["4a9f…c2d8<br/>counts as one visitor"]
```

The trade-off: a person who visits on two days counts as two visitors, and "unique visitors" over a month is really the sum of daily uniques. The dashboard says so.

**Visits** (for bounce rate, visit duration, and entry and exit pages) use the same hash. An event joins the visit of an earlier event with the same hash if that event came less than 30 minutes before. Visits add no new information: the daily hash already links the same day's events, and a visit never spans two days. To keep the dashboard fast, each visit also has one summary row (its start and end, its counts, its first and last page, and the same buckets as its events). It is made from the events, holds nothing they don't, and is deleted with them.

## Why no consent banner should be needed

**ePrivacy Directive Art. 5(3)** (the "cookie law") requires consent for storing information on a visitor's device, or for gaining access to information already stored there. Information that is strictly necessary for a service the user asked for is exempt.

- tallykeeper's tracker stores nothing on the device and reads nothing stored there. It doesn't use cookies, web storage or fingerprinting.
- It does send the page path and the referring site's address to the server, and the request carries the IP address and user agent, as every request does. The site's cookies and the page's query string are left out of the request. (A browser without `fetch` keepalive, such as Firefox before 133, adds them to the request's headers by itself; the server doesn't read them.)
- The EDPB's *Guidelines 2/2023 on the technical scope of Art. 5(3)* take a broad view. They say that script-triggered sending of information, such as tracking pixels and URL tracking, can count as "gaining access" too.
- Some regulators read this differently:
  - Several national authorities, such as the French CNIL, exempt audience measurement from consent when it is strictly limited. It must serve only the site's own statistics, produce only anonymous aggregate output, not follow people across sites or over time, and not be shared with others. tallykeeper is built to meet those conditions.
  - Other authorities have not taken a clear position.

Check how your own country's authority reads it. If a site wants to be strictly cautious, it can load the tracker only after consent, or add `data-respect-gpc` to the snippet so that nothing is sent for visitors whose browser signals Global Privacy Control or Do Not Track. tallykeeper is still useful then.

**GDPR.**
- The visitor hash is pseudonymous data for as long as the day's salt exists, so it should be treated as personal data until the salt is deleted.
- The IP address is processed for an instant to make the hash and look up the country, and then dropped.
- The lawful basis is legitimate interest under Art. 6(1)(f): knowing how one's own site is used, done with this level of data minimisation.
- There is no profiling, nothing is shared with third parties, and nothing about visitors leaves the server. tallykeeper is self-hosted, for example in the EU. If alerts are turned on (*Settings → Alerts*), the webhook is sent what the start page's *Worth a look* shows: counts, referrer hosts and paths, nothing about a visitor.
- **Requests from visitors.** tallykeeper can't tell which events belong to a person, and keeps no way to find out once the day's salt is deleted. Requests to see or delete one's data can therefore be answered under Art. 11.

## Retention

Events are deleted once they are older than each site's retention period, and with them the daily rollups (per-day counts that keep long periods fast) of the days they fall in. The default is 730 days, and it can be changed in the dashboard. The job runs every few minutes, together with the salt rotation.

A site and all of its events can be deleted at any time from the dashboard, or with `tallykeeper site remove`.

## The reverse proxy's logs

The Caddy in `compose.yaml` keeps no access log. A reverse proxy of your own, such as Caddy or nginx, may log every request with its IP address. That includes requests to `/_tk/`. Turn logging off for `/_tk/*`, or keep those logs short, so the proxy doesn't undo what tallykeeper avoids. In Caddy this is `log_skip` inside the `/_tk/*` handle, and in nginx `access_log off`. The forwarding that a site's settings show has it.

## Text for a site's privacy notice

Change what is in [brackets] to what is true for your site.

> We use tallykeeper, a self-hosted, privacy-friendly analytics tool, to see how our site is used. It doesn't use cookies or store anything on your device, and it doesn't collect personal data. We store the page you visited, the site that referred you (only its domain), your country, and your browser, operating system and device type, in coarse groups. Your IP address is never stored. To count unique visitors, a random code is computed from your IP address and browser with a secret that changes every day and is then deleted. This means we can't recognise you on another day or on another site. The data stays on our own server [in the EU] and is kept for [24 months]. Our legal basis is our legitimate interest in understanding and improving our site (GDPR Art. 6(1)(f)).

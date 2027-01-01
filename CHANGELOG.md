# Changelog

What each version changed for those who run tallykeeper, newest first. How to update is in [the guide](docs/setup.md#afterwards).

## Going back

An older version starts on a newer one's database, as far back as 0.10.1, and everything counted is kept.

Versions before 0.10.0 don't, because the logins moved to other tables there. Going back past it takes a copy of the database that such a version made itself (`tallykeeper backup`, or `TK_BACKUPS`). Stop the server, delete `tallykeeper.db-wal` and `tallykeeper.db-shm` from the data directory, put the copy there as `tallykeeper.db`, and start the older version. What was counted after the copy was made is lost.

## 0.15.0

- **The time zone is UTC until one is chosen.** It was `Europe/Copenhagen`. This only changes installations that have neither `TK_TZ` nor a time zone chosen in the dashboard: their days now begin at midnight UTC, for earlier days too. Choose another under *Settings*.
- US social security numbers (`123-45-6789`) are replaced before an event is stored, and so are the values of properties named like `national_id`, `passport` or `tax_id`. Events already stored stay as they are.
- Every page of the dashboard asks search engines not to index it.
- `compose.yaml` and `compose.example.yaml` limit tallykeeper to 512 MB of memory and 256 processes. An update of the image doesn't change your own copy of the file.
- The guide says how to run tallykeeper as its own user, with the data in a folder.
- This changelog.

## 0.14.0 (2026-12-23)

- `admin set-password --remove-passkeys` removes a login's passkeys along with its old password.

## 0.13.0 (2026-12-22)

- `compose.yaml` brings Caddy, which gets the HTTPS certificate, and needs one setting: `TK_DOMAIN`.
- *Check my site* says what a site is missing, and the log says whether the dashboard's address works.
- `restore` puts a backup back.
- The time zone can be chosen in the dashboard.

## 0.12.0 (2026-12-22)

- Personal data is replaced anywhere in a path or value, and in the names of events and properties. What was stored before is cleaned once, at the first start.
- The daily salt has a file of its own, `tallykeeper-salt.db`. Never back it up.
- Backups hold no logins: after restoring one, log in with the setup code in the log.
- The tracker sends no cookies or query string, and counts a page again when the visitor goes back to it.

## 0.11.0 (2026-12-22)

- Wrong passwords are limited by login name too, and passwords are kept as stronger hashes.

## 0.10.0 and 0.10.1 (2026-12-21 and 2026-12-22)

- The first login uses a setup code from the server's log. `TK_ADMIN_PASSWORD_HASH` is no longer read.
- Everyone has to log in again once. Passwords, passkeys, API tokens, share links and live feeds keep working.
- The database changes in a way that older versions can't read: see [Going back](#going-back).

## 0.9.0 and 0.9.1 (2026-12-15 and 2026-12-17)

- Live feeds: a secret URL with the number of visitors now, for one site or all.

## 0.8.0 (2026-12-15)

- The alert webhook is set in the dashboard. Versions 0.8.0 to 0.12.0 copy `TK_ALERT_WEBHOOK`, `TK_ALERT_FORMAT` and `TK_DASHBOARD_URL` into it once; later ones don't read them.

## 0.7.0 and 0.7.1 (2026-12-15)

- Alerts to a webhook, share links, passkeys, and an image for arm64.

## 0.6.0 and 0.6.1 (2026-12-14 and 2026-12-15)

- Funnels, annotations, engaged time and scroll depth, API tokens and the stats API.
- Personal data in paths and properties is replaced, sites can have path rules, and referrer spam is dropped.
- Logins are limited by address, and the dashboard sends HSTS.

## 0.5.0 (2026-12-14)

- A start page with every site at a glance.

## 0.4.0 (2026-12-14)

- The project is named tallykeeper. Settings start with `TK_`, and the tracker is at `/_tk/`. The database is moved to its new name at the first start.

## 0.3.0 (2026-12-14)

- Backups, CSV export, a live count, not-found pages (`data-404`), and a country database that stays fresh.
- Browser events from pages on other sites are refused.

## 0.2.0 and 0.2.1 (2026-12-13)

- Visits, bounce rate, filters, custom periods, and the app client.

## 0.1.0 (2026-12-13)

- The first version.

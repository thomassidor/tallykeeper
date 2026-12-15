# Configuration

## Commands

`bin/tallykeeper` with no arguments lists every command and option.

| Command | What it does |
|---|---|
| `serve` | Runs the server: dashboard, tracker and API. |
| `admin set-password` | Sets the dashboard login (12+ characters). Logins are limited to 10 tries per address (an IPv6 /64) in 15 minutes, and 30 a minute in all. |
| `admin hash-password` | Prints a hash for `TK_ADMIN_PASSWORD_HASH`. |
| `site add <domain>`, `site list`, `site remove <domain>` | Manages sites. Removing one deletes its events. |
| `token add <name> [--scope read\|annotate]`, `token list`, `token remove <id>` | Manages API tokens. |
| `geoip fetch` | Downloads the DB-IP Lite country database (CC BY 4.0). Without it, countries aren't looked up. |
| `backup <file>` | Writes a consistent copy of the database, also while it runs. |
| `alerts test`, `alerts check` | Sends a test alert to the webhook, or checks for alerts now. |

## Environment

Every `serve` option can also be set in the environment, which is how the Docker image is configured.

| Variable | Option | What it does |
|---|---|---|
| `TK_DATA` | `--data` | Where the database lives. Default `./data`; `/data` in the image. |
| `TK_HOST`, `TK_PORT` | `--host`, `--port` | Where to listen. Default `127.0.0.1:4322`; `0.0.0.0:4322` in the image. |
| `TK_TRUST_PROXY` | `--trust-proxy` | Which reverse proxies' `X-Forwarded-For` to believe. Default `127.0.0.1,::1`. Use `all` only when nothing but the proxy can reach the port. |
| `TK_TZ` | `--tz` | The dashboard's time zone. Default `Europe/Copenhagen`. |
| `TK_GEOIP` | `--geoip` | The country database file. Set in the image. |
| `TK_GEOIP_UPDATE=1` | `--geoip-update` | Downloads a new country database into the data directory when the one in use is over a month old. On in the image; `0` turns it off. |
| `TK_BACKUPS=N` | `--backups N` | Writes a copy of the database to `<data>/backups` each day and keeps the newest N. Copies hold no salt, logins, tokens or share links, so back these up rather than the live file. |
| `TK_INSECURE_COOKIES=1` | `--insecure-cookies` | Lets the login cookie work over plain HTTP, such as on a home network. Without it, the dashboard also sends HSTS. |
| `TK_REFERRER_BLOCKLIST` | | Comma-separated referrer hosts to drop, on top of the built-in spam list. |
| `TK_ALERT_WEBHOOK` | | Turns on [alerts](#alerts): the URL they are posted to. `{text}` in it takes the message instead. |
| `TK_ALERT_FORMAT` | | `json` (default) or `text`. |
| `TK_DASHBOARD_URL` | | The dashboard's public address, such as `https://stats.example.com`, so alerts can link to it. |

For deployments that can't run commands in the container:

| Variable | What it does |
|---|---|
| `TK_SITES` | Comma-separated domains. Missing ones are added at start. None are ever removed; delete sites in the dashboard. |
| `TK_ADMIN_PASSWORD_HASH` | The dashboard login, from `tallykeeper admin hash-password`. It's a scrypt hash, never the password itself. Logins survive a restart unless the hash changes. |
| `TK_ADMIN_USERNAME` | The login's name. Default `admin`. |

## Passkeys

Once logged in, add a passkey under *Settings*: a phone, the computer's fingerprint or face unlock, or a password manager. The login page then offers *Log in with a passkey*, with no username needed. The password keeps working; `admin set-password` and `TK_ADMIN_PASSWORD_HASH` change it without touching passkeys.

Browsers allow passkeys only over HTTPS, or on `localhost`. A passkey belongs to the dashboard's host name, so one made at `stats.example.com` won't work at another address. Logins with a passkey count towards the same limits as passwords.

## Behind a reverse proxy

tallykeeper reads the visitor's address from the proxy's `X-Forwarded-For` header, but only from the addresses in `TK_TRUST_PROXY`. The address is used to make the daily visitor hash and look up the country, and is then thrown away.

[compose.example.yaml](../compose.example.yaml) publishes the port on `127.0.0.1` only, so the proxy on the same host is the only thing that can reach it and `TK_TRUST_PROXY=all` is safe. Turn off the proxy's logging for `/_tk/*` ([why](../PRIVACY.md#the-reverse-proxys-logs)).

## Alerts

With `TK_ALERT_WEBHOOK` set, tallykeeper checks every hour for what the start page's *Worth a look* finds in the last 7 days: a spike, a new referrer, a path that keeps showing the not-found page, or a site gone quiet. It posts what's new in one request, and sends each finding once. If the webhook fails, it tries again the next hour.

The JSON body has `text` and `content`, which Slack, Mattermost, Google Chat and Discord show as a message, and `alerts`, a list with `site`, `kind`, `title`, `text` and `url` for anything else. `TK_ALERT_FORMAT=text` sends the message as plain text instead, which suits ntfy:

```sh
TK_ALERT_WEBHOOK=https://ntfy.sh/my-secret-topic TK_ALERT_FORMAT=text
```

For a webhook that reads only its URL, put `{text}` in it: tallykeeper puts the message there, URL-encoded and cut to 500 characters, and sends a GET instead. With [Homey](https://support.homey.app/hc/en-us/articles/18292876827548), whose ID is under *More → Settings → General*, a Flow that starts with *Event received* `tallykeeper` gets the message as its tag:

```sh
TK_ALERT_WEBHOOK=https://webhook.homey.app/<homey-id>/tallykeeper?tag={text}
```

Run `tallykeeper alerts test` to check the webhook.

## Retention

Each site keeps events for 730 days by default. Change it in the site's settings. Older events, and the daily rollups of their days, are deleted every few minutes.

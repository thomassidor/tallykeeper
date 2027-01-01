# Configuration

For a first installation, follow [Setting up tallykeeper](setup.md). This page has every command and setting.

## Commands

`bin/tallykeeper` with no arguments lists every command and option. In the Docker image, put `docker compose exec tallykeeper` before it: `docker compose exec tallykeeper tallykeeper site list`.

| Command | What it does |
|---|---|
| `serve` | Runs the server: dashboard, tracker and API. |
| `admin set-password [--remove-passkeys]` | Sets the dashboard login's password (12+ characters), and adds the login if there is none. It logs that login out everywhere. Its passkeys keep working, unless you add `--remove-passkeys`. |
| `site add <domain>`, `site list`, `site remove <domain>` | Manages sites. Removing one deletes its events. |
| `token add <name> [--scope read\|annotate]`, `token list`, `token remove <id>` | Manages API tokens. |
| `geoip fetch` | Downloads the DB-IP Lite country database (CC BY 4.0). Without it, countries aren't looked up. |
| `backup <file>` | Writes a consistent copy of the database, also while it runs. |
| `restore <file>` | Puts such a copy back as the database. Stop the server first; it refuses while one runs. What was there before is kept as `backups/before-restore.db` in the data directory. |
| `alerts test`, `alerts check` | Sends a test alert to the webhook, or checks for alerts now. |

## Environment

Every `serve` option can also be set in the environment, which is how the Docker image is configured.

| Variable | Option | What it does |
|---|---|---|
| `TK_DATA` | `--data` | Where the database lives. Default `./data`; `/data` in the image. |
| `TK_HOST`, `TK_PORT` | `--host`, `--port` | Where to listen. Default `127.0.0.1:4322`; `0.0.0.0:4322` in the image. |
| `TK_TRUST_PROXY` | `--trust-proxy` | Which reverse proxies' `X-Forwarded-For` to believe: addresses or ranges such as `10.0.0.0/8`, separated by commas. Default `127.0.0.1,::1`. Use `all` only when nothing but the proxy can reach the port, and `none` to ignore the header when there is no proxy. |
| `TK_DOMAIN` | `--domain` | The dashboard's own name, such as `stats.example.com`. With it, the log says whether `https://` and that name lead to this tallykeeper, and what is missing if they don't. The check asks only that address. |
| `TK_TZ` | `--tz` | The dashboard's time zone, such as `Europe/Paris`. Without it, the one chosen in the dashboard counts: at the first login, or later under *Settings*. Until one is chosen, it is UTC. |
| `TK_GEOIP` | `--geoip` | The country database file. Set in the image. |
| `TK_GEOIP_UPDATE=1` | `--geoip-update` | Downloads a new country database into the data directory when the one in use is over a month old. On in the image; `0` turns it off. |
| `TK_BACKUPS=N` | `--backups N` | Writes a copy of the database to `<data>/backups` each day and keeps the newest N. Copies hold no salt, logins, tokens, share links, live feeds or alert webhook, so back these up rather than the live file. (The salt has a file of its own, `tallykeeper-salt.db`: never back that up.) Turning this off leaves the last copies in the folder; delete them yourself. `restore` puts one back; then log in with the setup code in the server's log. |
| `TK_INSECURE_COOKIES=1` | `--insecure-cookies` | Lets the login cookie work over plain HTTP, such as on a home network. Without it, the dashboard also sends HSTS. |
| `TK_REFERRER_BLOCKLIST` | | Comma-separated referrer hosts to drop, on top of the built-in spam list. |

For deployments that can't run commands in the container:

| Variable | What it does |
|---|---|
| `TK_SITES` | Comma-separated domains or addresses. Missing ones are added at start. None are ever removed; delete sites in the dashboard. |
| `TK_ADMIN_USERNAME` | The first login's name. Default `admin`. |

## The first login

While no login has a password, `serve` prints a setup code in its log (`docker compose logs`). Enter it on the login page once, within 24 hours, and choose the password; each start prints a new one until then. `admin set-password` sets one from the command line instead.

Wrong logins are limited in two ways:

- **By address** (an IPv6 /64): each one makes the next wait longer, 1 second, then 2, 4 … up to a minute, and after 10 in 15 minutes the address waits out the 15 minutes.
- **By login name:** after 20 wrong passwords, wherever they come from, there is one more try every 30 seconds. A login is never locked, and a browser or address that has logged in to it before has its own tries, so strangers don't hold it up. The browser is known by a cookie that lasts a year.

Passwords are kept as scrypt hashes (N=2^15, r=8, p=3). One made with weaker settings keeps working, and is made again at the next login. A check takes 32 MiB of memory and about half a second on a small NAS. Checks take turns, 2 at a time with a short queue, so many at once are told to try again in a moment.

Each browser has its own session, for 30 days; logging out ends that one, and a new password ends them all.

## Passkeys

Once logged in, add a passkey under *Settings*: a phone, the computer's fingerprint or face unlock, or a password manager. The login page then offers *Log in with a passkey*, with no username needed. The password keeps working; `admin set-password` changes it and leaves the passkeys working. Removing a passkey under *Settings* stops it logging in. If someone else may have got into the dashboard, use `admin set-password --remove-passkeys`: it removes them all, in case one of them is theirs. Then add your own again, and revoke the API tokens and links you don't know.

Browsers allow passkeys only over HTTPS, or on `localhost`. A passkey belongs to the dashboard's host name, so one made at `stats.example.com` won't work at another address. Passkeys can't be guessed, so wrong passwords don't hold them up; passkeys that don't work are limited by address, apart from passwords.

## Behind a reverse proxy

tallykeeper reads the visitor's address from the proxy's `X-Forwarded-For` header, but only from the addresses in `TK_TRUST_PROXY`. The address is used to make the daily visitor hash and look up the country, and is then thrown away. The limits on wrong logins count by the same address, so if the proxy isn't in `TK_TRUST_PROXY`, everyone shares one.

In [compose.yaml](../compose.yaml) only its own Caddy can reach tallykeeper. [compose.example.yaml](../compose.example.yaml) publishes the port on `127.0.0.1` only, so the proxy on the same host is the only thing that can reach it. So `TK_TRUST_PROXY=all` is safe in both. Turn off the proxy's logging for `/_tk/*` ([why](../PRIVACY.md#the-reverse-proxys-logs)).

Every page of the dashboard asks search engines not to index it (`X-Robots-Tag`), so the proxy needn't.

Both compose files limit tallykeeper to 512 MB of memory and 256 processes, far more than it normally uses. If a very busy site needs more, raise `mem_limit`.

## Alerts

Set a webhook under *Settings → Alerts* in the dashboard, and tallykeeper checks every hour for what the start page's *Worth a look* finds in the last 7 days: a spike, a new referrer, a path that keeps showing the not-found page, or a site gone quiet. It posts what's new in one request, and sends each finding once. If the webhook fails, it tries again the next hour, and the settings show the failure. *Send a test alert* checks the webhook; links in alerts point to the address the webhook was saved from.

Sent as JSON, the body has `text` and `content`, which Slack, Mattermost, Google Chat and Discord show as a message, and `alerts`, a list with `site`, `kind`, `title`, `text` and `url` for anything else. Plain text suits ntfy (`https://ntfy.sh/my-secret-topic`).

For a webhook that reads only its address, put `{text}` in it: tallykeeper puts the message there, URL-encoded and at most 500 characters, and sends a GET instead. Findings that don't fit in one message go with the next check. With [Homey](https://support.homey.app/hc/en-us/articles/18292876827548), whose ID is under *More → Settings → General*, a Flow that starts with *Event received* `tallykeeper` gets the message as its tag:

```
https://webhook.homey.app/<homey-id>/tallykeeper?tag={text}
```

Backups leave the webhook out.

## Retention

Each site keeps events for 730 days by default. Change it in the site's settings. Older events, and the daily rollups of their days, are deleted every few minutes.

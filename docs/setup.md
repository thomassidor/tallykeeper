# Setting up tallykeeper

From nothing to the first counted visit, in 7 steps. The other ways to install it come after that.

**You need:**

- **A machine with [Docker](https://docs.docker.com/engine/install/)** that the internet can reach, such as a small rented server. Ports 80 and 443 have to be open and free. If a web server already uses them, follow [With your own web server](#with-your-own-web-server) instead.
- **A site to count**, where you can add a line of HTML to the pages.
- **A domain** where you can add a DNS record. The dashboard gets a name of its own under it, such as `stats.example.com`.

You don't need to make up any keys or certificates: tallykeeper and Caddy, the web server that comes with it, make their own.

## The steps

### 1. Point a name at the machine

Where your domain's DNS is managed, add an `A` record for `stats` with the machine's public IPv4 address (and an `AAAA` record if it has IPv6).

*You should see:* `ping stats.example.com` shows that address. A new name can take a few minutes.

### 2. Start it

On the machine, with your own name in the third line:

```sh
mkdir tallykeeper && cd tallykeeper
curl -fsSLO https://raw.githubusercontent.com/thomassidor/tallykeeper/main/compose.yaml
echo "TK_DOMAIN=stats.example.com" > .env
docker compose up -d
```

*You should see:* two containers started, `tallykeeper` and `caddy`.

### 3. Find the setup code

```sh
docker compose logs tallykeeper
```

*You should see:* that `https://stats.example.com` works, and these lines:

```
No one has a password yet. To choose one:
  1. Open https://stats.example.com/login
  2. Enter the setup code abcd-efgh-jkmn
```

Only someone who can read this log can claim the installation. If the log says that the address doesn't work yet, it also says what is missing. It keeps checking, so look again after a minute.

### 4. Choose a password

Open the address, enter the code, and choose a password of at least 12 characters. The time zone is your browser's; change it if days should begin somewhere else.

*You should see:* an empty dashboard that asks for your first site.

### 5. Add your site

Type its domain, such as `example.com`.

*You should see:* **Start counting example.com**, with the two things to put on the site, filled in for you.

### 6. Connect the site

Do what the page says:

1. **Forward `/_tk/`.** Copy the block for Caddy or nginx into the site's web server and reload it. The tracker then comes from the site's own address. If the site's host can't forward, the page has another snippet that works without it.
2. **Add the snippet** to every page's `<head>`, and publish the site.

*You should see:* `https://example.com/_tk/script.js` shows a page of code.

### 7. See the first visit

Open your site in a browser without an ad blocker.

*You should see:* within a few seconds, the dashboard says **The first visit is counted**. If it doesn't, press **Check my site**, which says what is missing.

## When something goes wrong

| What you see | What to do |
|---|---|
| `Put TK_DOMAIN=… in the file .env` | The file `.env` is missing, or isn't in the folder you are in. Do step 2 again. |
| `port is already allocated` or `address already in use` | Another web server uses port 80 or 443. Stop it, or follow [With your own web server](#with-your-own-web-server). |
| The log says the name doesn't lead anywhere | Check the DNS record of step 1, and give it a few minutes. |
| The log says nothing answers | Open ports 80 and 443 in the machine's firewall, and at your server host if it has one of its own. At home, forward both in the router. |
| No valid HTTPS certificate | Caddy gets one once the name and the ports are right. `docker compose logs caddy` says what stops it. |
| The setup code doesn't work | It works once, for 24 hours. `docker compose restart tallykeeper` makes a new one; it is last in the log. |
| The setup code brings you back to the login page | The page is open over `http://`. Use the `https://` address. |
| No visits are counted | Press **Check my site** in the site's settings. Visits from bots, and from `localhost`, aren't counted, and some ad blockers stop the tracker. |
| You forgot the password | `docker compose exec tallykeeper tallykeeper admin set-password` |

## Afterwards

**From other devices.** The dashboard is at the same address everywhere, on a phone too. Under *Settings*, add a passkey to log in without the password.

**Update.** In the `tallykeeper` folder:

```sh
docker compose pull && docker compose up -d
```

Nothing updates by itself. The database is kept, and moved to the new version at the start. [The changelog](../CHANGELOG.md) says what changed.

**Go back to an older version.** In `compose.yaml`, put its number in place of `latest` in tallykeeper's `image`, such as `ghcr.io/thomassidor/tallykeeper:0.14.0`, and run `docker compose up -d`. Any version from 0.10.1 on starts on a newer one's database. For an older one than that, see [the changelog](../CHANGELOG.md#going-back).

**Back up.** Each day tallykeeper writes a copy of its database, and keeps the newest 7. They are on the same machine, so copy them somewhere else now and then:

```sh
docker compose cp tallykeeper:/data/backups ./backups
```

A copy holds your sites, their settings and all counts. It holds no logins, API tokens, share links or alert webhook, so make those again after restoring one.

**Restore.** List the copies, stop the server, and put one back:

```sh
docker compose exec tallykeeper ls /data/backups
docker compose stop tallykeeper
docker compose run --rm tallykeeper tallykeeper restore /data/backups/tallykeeper-2026-12-22.db
docker compose up -d
docker compose logs tallykeeper   # a new setup code
```

What was there before is kept in `/data/backups/before-restore.db` until you delete it. On a new machine, do steps 1 and 2 first, and bring the copy in with `docker compose cp ./backups/tallykeeper-2026-12-22.db tallykeeper:/data/backups/`.

## As its own user, with the data in a folder

tallykeeper runs as user 1000 in its container and keeps its data in a Docker volume. On many machines user 1000 is also a person's login, and a folder is easier to back up than a volume. tallykeeper writes only to `/data`, so any user will do. Pick a number that no one on the machine has, and in the `tallykeeper` folder:

```sh
mkdir data && sudo chown 10001:10001 data
cat > compose.override.yaml <<'END'
services:
  tallykeeper:
    user: "10001:10001"
    volumes:
      - ./data:/data
END
docker compose up -d
```

Docker reads `compose.override.yaml` along with `compose.yaml`, so an update leaves it alone.

If tallykeeper already has data in the volume, bring it along: run `docker compose stop tallykeeper`, then `docker compose cp tallykeeper:/data/. ./data` after the `mkdir` and before the `chown`, and use `sudo chown -R`. To back the folder up, take `data/backups`, not the database in use or `tallykeeper-salt.db`.

## With your own web server

If Caddy or nginx already runs on the machine, let it serve the dashboard too. Save [compose.example.yaml](../compose.example.yaml) in place of `compose.yaml`; steps 1 and 3 to 7 stay the same:

```sh
mkdir tallykeeper && cd tallykeeper
curl -fsSL -o compose.yaml https://raw.githubusercontent.com/thomassidor/tallykeeper/main/compose.example.yaml
echo "TK_DOMAIN=stats.example.com" > .env
docker compose up -d
```

Then give the web server the dashboard's name. Caddy gets the certificate by itself:

```caddy
stats.example.com {
	reverse_proxy 127.0.0.1:4380
}
```

With nginx, get the certificate the way you do for your other sites, and add this to the name's `server` block:

```nginx
location / {
	proxy_pass http://127.0.0.1:4380;
	proxy_set_header Host $host;
	proxy_set_header X-Forwarded-For $remote_addr;
}
```

Reload the web server, and go on with step 3.

## Without Docker

You need [Node](https://nodejs.org) 22.13 or newer, and git.

```sh
git clone https://github.com/thomassidor/tallykeeper.git && cd tallykeeper
npm ci
bin/tallykeeper geoip fetch     # optional: which countries visitors are in
bin/tallykeeper serve --domain stats.example.com --backups 7
```

It listens on `127.0.0.1:4322`, so the web server forwards to that port, as in [With your own web server](#with-your-own-web-server). Have the machine start it again after a reboot, for example with a systemd service.

To only try it on your own computer, leave out `--domain` and open the `http://localhost:4322/login` that it prints.

## At home, without HTTPS

To reach the dashboard on a home network over plain HTTP, set `TK_INSECURE_COOKIES=1`, or browsers won't keep the login. Sites on the internet can only be counted if their web server can reach tallykeeper, so this suits sites on the same network.

All commands and settings are in [Configuration](configuration.md).

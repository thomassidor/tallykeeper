#!/usr/bin/env bash
# Sets tallykeeper up from an empty folder with the commands of docs/setup.md, on
# a machine with Docker: install, first login, a site on a web server of its own,
# the first visit, a backup and a restore. CI runs it (.github/workflows/setup.yml)
# with the image built from this code as :latest. The names end in .internal, for
# which Caddy makes its own certificates.
#   docker build -t ghcr.io/thomassidor/tallykeeper:latest . && test/setup.sh
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d); cd "$work"
say() { printf '\n== %s\n' "$*"; }
die() { echo "FAILED: $*" >&2; docker compose logs --tail 60 >&2 || true; exit 1; }
trap 'cd "$work" && [ -f compose.yaml ] && docker compose down -v >/dev/null 2>&1 || true' EXIT
until_ok() { for _ in $(seq 60); do "$@" && return 0; sleep 1; done; return 1; }

say "The commands of step 2, from the guide"
awk '/^### 2\./{on=1} on&&/^```$/{exit} on&&code{print} on&&/^```sh$/{code=1}' "$repo/docs/setup.md" \
  | sed -e "s#^curl .*/main/\(.*\)#cp $repo/\1 .#" -e 's/stats\.example\.com/stats.internal/' > step2.sh
cat step2.sh
grep -q 'docker compose up -d' step2.sh || die "step 2 has no commands"
# what only this test needs: the names, and trust in Caddy's own certificates
mkdir tallykeeper site nginx
cat > tallykeeper/compose.override.yaml <<'Y'
services:
  tallykeeper:
    environment: { NODE_TLS_REJECT_UNAUTHORIZED: "0" }
  caddy:
    networks: { default: { aliases: [stats.internal] } }
  site:
    image: caddy:2
    volumes: ["../site:/etc/caddy:ro"]
    networks: { default: { aliases: [site.internal] } }
    profiles: [site]
  nginx:
    image: nginx:alpine
    volumes: ["../nginx:/etc/nginx/conf.d:ro", "../site:/usr/share/nginx/html:ro"]
    networks: { default: { aliases: [nginx.internal] } }
    profiles: [site]
Y
sed -i 's/^mkdir tallykeeper/mkdir -p tallykeeper/' step2.sh
cp "$repo/compose.yaml" tallykeeper/
missing=$(cd tallykeeper && docker compose config 2>&1 || true)
[[ $missing == *'Put TK_DOMAIN=stats.example.com'* ]] || die "a missing name isn't explained: $missing"
bash -e step2.sh
work=$work/tallykeeper; cd "$work"

say "Step 3: the log"
works() { docker compose logs tallykeeper | grep -q 'https://stats.internal works'; }
until_ok works || die "the address check never said that the address works"
code() { docker compose logs tallykeeper | sed -n 's/.*setup code \([a-z0-9-]*\).*/\1/p' | tail -1; }
docker compose logs tallykeeper

B=https://stats.internal
web() { curl -sSk --resolve stats.internal:443:127.0.0.1 -b ../jar -c ../jar -H "Origin: $B" "$@"; }
csrf() { web "$B$1" | grep -o 'name="_csrf" value="[^"]*"' | head -1 | cut -d'"' -f4; }
login() { # with the setup code in the log, choosing a password
  rm -f ../jar
  web -o /dev/null --data-urlencode "code=$(code)" "$B/login"
  web -o /dev/null -w '%{redirect_url}\n' --data-urlencode "_csrf=$(csrf /setup)" -d 'password=a long enough password&again=a long enough password&tz=Europe/Paris' "$B/setup"
}

say "Step 4: choose a password"
login
web "$B/" | grep -q 'Add a site' || die "no dashboard after the first login"

say "Step 5: add the site"
for d in site.internal https://nginx.internal/; do web -o /dev/null --data-urlencode "_csrf=$(csrf /)" --data-urlencode "domain=$d" "$B/sites"; done
web "$B/sites/site.internal/settings" > ../page.html
grep -q 'Start counting site.internal' ../page.html || die "the new site doesn't show its steps"

say "Step 6: connect it, with the block and the snippet from the page"
block=$(sed -n '/<summary>Caddy/,/<\/pre>/p' ../page.html | sed -e 's/.*<pre><code>//' -e 's#</code></pre>.*##')
snippet=$(grep -o '&lt;script defer src=&quot;/_tk/script.js.*&lt;/script&gt;' ../page.html | head -1 | sed 's/&lt;/</g; s/&gt;/>/g; s/&quot;/"/g')
printf 'site.internal {\n%s\nroot * /etc/caddy\nfile_server\n}\n' "$block" \
  | sed 's/^\t\theader_up Host.*/&\n\t\ttransport http {\n\t\t\ttls_insecure_skip_verify\n\t\t}/' > ../site/Caddyfile
printf '<!DOCTYPE html><head>%s</head><h1>hello</h1>' "$snippet" > ../site/index.html
nginx=$(web "$B/sites/nginx.internal/settings" | sed -n '/<summary>nginx/,/<\/pre>/p' | sed -e 's/.*<pre><code>//' -e 's#</code></pre>.*##')
printf 'server {\nlisten 80;\nserver_name nginx.internal;\nroot /usr/share/nginx/html;\n%s\n}\n' "$nginx" > ../nginx/default.conf
chmod -R a+rX ..
cat ../site/Caddyfile ../nginx/default.conf ../site/index.html; echo
docker compose --profile site up -d site nginx
check() { web --data-urlencode "_csrf=$(csrf "/sites/$1/settings")" "$B/sites/$1/check" > ../check.html; grep -q '<b>All set</b>' ../check.html; }
for d in site.internal nginx.internal; do
  ok=; for _ in 1 2 3 4 5; do check $d && ok=1 && break; sleep 2; done
  [ "$ok" ] || { grep -o '<li class="bad">.*' ../check.html; die "Check my site isn't satisfied with $d"; }
done

say "Step 7: two visitors"
visit() { docker run --rm --network tallykeeper_default curlimages/curl -sSk -o /dev/null -w '%{http_code}\n' \
  -A 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0' -d '{"n":"pageview","u":"https://site.internal/"}' "$@" https://site.internal/_tk/e; }
visit
web "$B/sites/site.internal/live" | tee ../live; grep -q '"counted":true' ../live || die "the visit isn't counted"
# a second address on the same network, while the first is taken
hold=$(docker run -d --rm --network tallykeeper_default --entrypoint sleep curlimages/curl 30); visit; docker kill "$hold" >/dev/null
web "$B/sites/site.internal/live" | grep -q '"visitors":2' || die "two visitors count as one"

say "Afterwards: back up, restore, a new password"
docker compose exec -T tallykeeper tallykeeper backup /data/backups/tallykeeper-2000-01-01.db
docker compose cp tallykeeper:/data/backups ./backups; ls -l backups
! docker compose run --rm -T tallykeeper tallykeeper restore /data/backups/tallykeeper-2000-01-01.db || die "restored under a running server"
docker compose stop tallykeeper
docker compose cp ./backups/tallykeeper-2000-01-01.db tallykeeper:/data/backups/brought.db
docker compose run --rm -T tallykeeper tallykeeper restore /data/backups/brought.db
docker compose up -d
up() { web -o /dev/null -f "$B/healthz"; }
until_ok up || die "not up after the restore"
login
web "$B/sites/site.internal/live" | grep -q '"counted":true' || die "the restored counts are gone"
echo 'another long password' | docker compose exec -T tallykeeper tallykeeper admin set-password

say "With your own web server: compose.example.yaml"
docker compose --profile site down -v
rm compose.override.yaml; cp "$repo/compose.example.yaml" compose.yaml
docker compose up -d
own() { curl -sf http://127.0.0.1:4380/healthz; }
until_ok own || die "compose.example.yaml doesn't answer on 4380"

say "As its own user, with the data in a folder: the commands from the guide"
docker compose down -v
awk '/^## As its own user/{on=1} on&&/^```$/{exit} on&&code{print} on&&/^```sh$/{code=1}' "$repo/docs/setup.md" > ../own-user.sh
cat ../own-user.sh; grep -q 'compose.override.yaml' ../own-user.sh || die "that section has no commands"
bash -e ../own-user.sh
until_ok own || die "tallykeeper doesn't answer as its own user"
[ "$(stat -c %u data/tallykeeper.db)" = 10001 ] || die "the database isn't in the folder, or not that user's"
say "All of it works"

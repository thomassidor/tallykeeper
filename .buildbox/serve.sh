#!/bin/sh
# Runs tallykeeper on port 4322 for trying it during development, over plain
# HTTP (hence --insecure-cookies). Data lives in ./data.
# --demo serves a test page at /_tk/demo that tracks into the site demo.local.
set -e
cd "$(dirname "$0")/.."
[ -d node_modules ] || npm ci
exec node --disable-warning=ExperimentalWarning bin/tallykeeper serve \
  --host 0.0.0.0 --port 4322 --data ./data --insecure-cookies --trust-proxy none --demo

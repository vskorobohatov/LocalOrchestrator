#!/usr/bin/env bash
# Start the orchestrator, rebuilding first when any source file is newer than
# the build output, so the running service always matches the tree it was
# started from (the orchestrator has no hot reload).
set -euo pipefail
cd "$(dirname "$0")/.."

# npm-spawned tools resolve their interpreters via PATH; keep it sane even if
# the service supervisor starts us with a minimal environment.
export PATH="/usr/bin:/bin:$PATH"

NODE=/usr/bin/node
NPM=/usr/bin/npm

server_stale=0
if [ ! -f dist/index.js ] || [ -n "$(find src -name '*.ts' -newer dist/index.js -print -quit)" ]; then
  server_stale=1
fi

web_stale=0
if [ ! -f dist/web/index.html ] || [ -n "$(find web -newer dist/web/index.html -print -quit)" ]; then
  web_stale=1
fi

if [ "$server_stale" = "1" ] || [ "$web_stale" = "1" ]; then
  echo "[start] build output is stale - running npm run build" >&2
  "$NPM" run build
fi

exec "$NODE" dist/index.js
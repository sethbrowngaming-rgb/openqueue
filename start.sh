#!/usr/bin/env sh
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 22 or newer is needed. Get the LTS version from https://nodejs.org"
  exit 1
fi
exec node server.js --open

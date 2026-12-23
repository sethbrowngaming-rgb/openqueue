#!/bin/sh
# Makes sure the data folder (a mounted disk on a server) belongs to the app's user, then drops from
# root to that user before starting. A fresh disk is owned by root, which would otherwise block saving.
set -e
DATA="${OQ_DATA:-/data}"
mkdir -p "$DATA"
if [ "$(id -u)" = "0" ]; then
  if [ "$(stat -c %U "$DATA")" != "node" ]; then chown -R node:node "$DATA"; fi
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"

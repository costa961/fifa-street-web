#!/bin/sh
# To your server over SSH: the image build.sh made and this folder's compose and Caddy files; with --game, also your
# game folder (FIFA_GAME in ../.env, 4.6 GB: once). .env is never sent: it is made on the server.
#   sh deploy/ship.sh user@server [/srv/fifastreet] [--game]
# The image goes straight from this computer to your server: no registry.
set -eu
game=
for a; do
  shift
  if [ "$a" = --game ]; then game=1; else set -- "$@" "$a"; fi
done
[ $# -ge 1 ] || { echo "usage: sh deploy/ship.sh user@server [dir, default /srv/fifastreet] [--game]" >&2; exit 2; }
host=$1 dir=${2:-/srv/fifastreet}
cd "$(dirname "$0")/.."
ssh "$host" "mkdir -p '$dir/game'"
docker save "${FIFA_IMAGE:-fifastreet-web:latest}" | gzip | ssh "$host" 'gunzip | docker load'
tar -C deploy -cf - compose.yml compose.shared.yml Caddyfile caddy-entry.sh caddy-site.example .env.example | ssh "$host" "tar -C '$dir' -xf -"
if [ "$game" ]; then
  from=$(sed -n 's/^FIFA_GAME=//p' .env | tr -d '\r"')
  [ -f "$from/default.xex" ] || { echo "ship.sh: no default.xex in FIFA_GAME ($from)" >&2; exit 1; }
  # --force-local: "C:" is a drive, not a host. The console's own update stays home.
  tar --force-local -C "$from" --exclude='$SystemUpdate' -cf - . | ssh "$host" "tar -C '$dir/game' -xf - && chmod -R u=rwX,go=rX '$dir/game'"
fi
echo "ship.sh: $host has it in $dir. The first time: .env there, from .env.example. Then: docker compose up -d"

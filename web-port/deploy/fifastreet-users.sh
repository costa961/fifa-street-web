#!/bin/sh
# FIFA Street web's players on the shared VPS, next to compose.fifastreet.yml (in /srv/nfsu2): the same names and
# passwords as the other games there (users.caddy, made by caddy-users.sh), with this game's cookie and proxy.
# Again after each caddy-users.sh, then  docker compose restart caddy
set -eu
umask 077
cd "$(dirname "$0")"
sed 's/nfsu2_member/fifastreet_member/g; s/import game$/import fifastreet/' users.caddy > users-fifastreet.caddy
grep -q 'import fifastreet' users-fifastreet.caddy || { echo "fifastreet-users.sh: no 'import game' in users.caddy" >&2; exit 1; }
echo "fifastreet-users.sh: users-fifastreet.caddy from users.caddy" >&2

# FIFA Street in the browser on your own private server

> **Private servers only.** This is for running the game on a server of your own, for yourself and at most a few
> people who own the game too, behind a login. The server holds **your** game files and a module recompiled from
> them, so keep the login on, never make the site public, and never push the image to a public registry.

Whoever logs in plays in their own browser: the files come from the server, the game runs on the player's computer,
the saves stay in that browser. For a match with a friend one of them hosts and sends a link; the friend needs no
login and gets only picture and sound.

**The server needs** Docker with compose, about 6 GB of disk, a name that points at it (or `sslip.io`, see
`.env.example`), and these ports open: 80 and 443 TCP, 443 UDP, 3478 TCP and UDP, 49160-49200 UDP.

## Steps

On your computer, in `web-port/`, with the game already built there (`docker compose up -d`, see the
[README](../README.md)). On Windows, in Git Bash:

1. `sh deploy/build.sh` makes the image `fifastreet-web:latest`.
2. `sh deploy/ship.sh user@server /srv/fifastreet --game` sends the image, the compose files and the game folder.

On the server, in `/srv/fifastreet`:

3. `cp .env.example .env && chmod 600 .env`, then fill it in.
4. `docker compose up -d && docker compose logs -f`, then open `https://<FIFA_HOST>/` in Chrome or Edge.

**An update:** steps 1 and 2 without `--game`, then `docker compose up -d` on the server.

**Ports 80 and 443 already taken** by another Caddy: `docker compose -f compose.shared.yml up -d`, and
`caddy-site.example` goes into that Caddy's configuration.

**On the VPS shared with the other games** (one Caddy, in `/srv/nfsu2`, serves them all): `compose.fifastreet.yml` and
`fifastreet-users.sh` go to `/srv/nfsu2/`; their first lines say what to run. `.env` in `/srv/fifastreet` then needs only `FIFA_HOST`, `FIFA_PUBLIC_IP`, `FIFA_TURN_SECRET` and `FIFA_GAME`.

## Playing

- **Download game data** on the start page, once per browser: 4.6 GB. Without it every load waits for the server.
- **With a friend:** Play with a friend, Create link, send it, press Play. In Select Sides the friend moves their
  controller to the other team. The link works until the host's page has been closed for ten minutes.
- The host needs about 8 Mbit/s of upload, and the page must stay visible: the game pauses in a hidden tab. The
  friend's buttons take about 120 ms longer than the host's, plus the network.
- Saves made on `localhost` don't follow: Export saves there, Import saves here.

## Notes

- A login lasts a year in a cookie. A new password, or a new `FIFA_COOKIE_SECRET`, ends it at the next
  `docker compose up -d`.
- Outside the login there are only `/join`, its script and the rooms (`tools/rooms.mjs`), whose names can't be guessed. They have
  a port of their own inside, which has no game files at all.
- When the players' routers refuse a direct connection the match goes through `turn`, and costs the server the
  stream's 8 Mbit/s in and out.

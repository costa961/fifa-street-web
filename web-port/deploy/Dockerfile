# The private server's image: the page, its server and the game module. Built by build.sh.
#
# PRIVATE: the module is recompiled from YOUR copy of the game. Never push this image to a public registry and
# never attach it to a release. The game's files are not in it: compose.yml mounts your game folder.
FROM node:24-alpine AS page
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npx tsc -p . && node build.mjs

FROM node:24-alpine
WORKDIR /app
COPY tools/serve.mjs tools/rooms.mjs tools/
COPY --from=page /web/dist web/dist
COPY out/deploy/fifastreet.wasm out/deploy/fifastreet.wasm.zst out/deploy/pipelines.json out/
USER node
EXPOSE 8080 8081
HEALTHCHECK --interval=30s --start-period=5s --start-interval=1s CMD wget -qO /dev/null http://127.0.0.1:8080/
CMD ["node", "tools/serve.mjs", "--game", "/game", "--host", "0.0.0.0", "--friend-port", "8081"]

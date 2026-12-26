# The page and its server. Nothing of the game is in this image: the module and the game's files are
# mounted (compose.yaml).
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
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --start-period=5s --start-interval=1s CMD wget -qO /dev/null http://127.0.0.1:8080/
CMD ["node", "tools/serve.mjs", "--game", "/game", "--wasm", "/work/web/fifastreet.wasm", "--host", "0.0.0.0"]

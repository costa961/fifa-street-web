# FIFA Street in the browser

The recompiled game of this repository, built for WebAssembly and WebGPU. It runs in Chrome or Edge,
from **your own** extracted Xbox 360 disc: nothing of the game is in this folder, and the module you
build contains code derived from your copy, so keep it to yourself.

## Play

Needs Docker with Compose (about 15 GB free) and the extracted game folder (the one with `default.xex`).

```bash
cd web-port
cp .env.example .env       # then set FIFA_GAME in it to the game folder
docker compose up -d       # http://localhost:8080
docker compose down        # stops it; the build stays
```

The first `up` builds the game from your copy, which takes a long time; `docker compose logs -f build`
shows how far it is. Later ones only check that it is up to date. After changing the page or the server,
`docker compose up -d --build`. `docker compose down -v` also deletes the build.

The page answers only on this computer, since it serves your game's files. Saves stay in the browser
(Export / Import saves on the start screen), under the address and port used.

| Service | Image | What it does |
| --- | --- | --- |
| `build` | `fifastreet-build` | `tools/make.sh`: code generator, your XEX files -> C++, decoders, module. Ends when done |
| `play` | `fifastreet-play` | The page and `tools/serve.mjs`. Has nothing of the game inside |

The module and everything derived from your disc is in the `fifastreet-work` volume.

Keyboard: WASD left stick, Enter or Space = A, K = B, J = X, I = Y, Esc = Start, F full screen, F8 saves the log.
**Save log** on the start screen gives the log of the last game, also after a reload.

On a laptop's integrated Radeon 860M at 1080p: 60 fps in menus, 55 to 60 in a match, goals and replays included
(about 5 ms of GPU time per frame).

Known problems: a few stops of 0.1 to 0.4 s while a match loads, an object missing for a few frames when its pipeline is not known yet (below); now and then the whole
crowd is black for a match; the game's own online modes are not connected (EA's servers are gone).

## Pipelines compiled ahead

The browser compiles a GPU pipeline the first time a scene needs it, 0.1 to 0.5 s each. The page remembers the ones each game used
and compiles them in the background from the start screen on (`web/src/gpu/pipelines.ts`). For the first game in a
browser the server can have a list too: play every part of the game you care about, then, in the browser's console,
`copy(JSON.stringify(gamePipelines.list()))`, and save it as `pipelines.json` beside the module (`/work/web` in the
`fifastreet-work` volume; `deploy/build.sh` takes it from there). It holds the game's shaders: keep it to yourself, like the module.

When one is in neither list, an object of the 3D scene is left out for the few frames its pipeline takes, and the
picture goes on. Anything else (whole-picture effects, shirts, portraits) holds the picture until it is ready: the log
then says `the picture waited`, and for which shaders.

## On a private server, and with a friend

[`deploy/`](deploy/README.md) puts the page, the module and your game files on a server of your own, behind HTTPS and
a login. There, **Play with a friend** gives a link: the friend sees the host's game in their browser and plays as
controller 2 in the local two-player match.

| Part | Where |
| --- | --- |
| Rooms and connection messages | `tools/rooms.mjs` |
| Host's side / friend's side | `web/src/friend.ts` / `web/src/guest.ts`, both on `web/src/room.ts` |
| Game files kept in the browser | `web/src/host/gamecache.ts`, `web/src/host/download-worker.ts` |

The special teams (African All Stars, Euro All Stars...) are open from the start, without beating them in World Tour
(`runtime/game/unlocks.cpp`); `?env=FIFA_UNLOCK_TEAMS=0` puts the game's locks back.

## Finding rendering problems

Page parameters, for the browser's console:

- `?debug=1`: `gameLog` (the log), `gameShaders` (WGSL by name), `gameExecutor`.
  `gameExecutor.probe('58d073', 'vec4f(r[1].xyz, 1.0)')` replaces what the pixel shaders of that hash
  write while the game runs; an empty string puts them back.
- `?probe=HASH:EXPRESSION`: the same from the start (URL-encoded, repeatable).
- `?env=CRASH_GPU_TRACE_SWAP=4650`: logs every draw of that frame. `?arg=--log=info`: the kernel's log.
- `?env=FIFA_GPU_STATS=1`: where the graphics thread's time goes. `?env=FIFA_AUDIO_STATS=1`: how the game answers
  the sound's requests, each second.
- `?env=FIFA_READBACK=0`: images drawn by the GPU are not copied back to the game's memory (the portraits of players
  without a photo then stay empty); `=log` lists the copies. `?env=FIFA_FIXED_VBLANK=1`: late frames wait for the next 60 Hz tick.

## How it fits together

| Part | Where |
| --- | --- |
| Guest code: ReXGlue's generator, then `tools/fix_generated.py` | Docker volume, `/work/recomp` |
| Kernel, files, sound decoding: ReXGlue with `patches/rexglue-web.patch` | `/work/rexweb` |
| Start-up, sound ring, controllers, GPU glue | `runtime/` (`runtime/game/`: changes to the game's own functions) |
| Xenos renderer recording WebGPU commands | `renderer/` (see its README for origin and licence) |
| Page: worker pool, WASI, WebGPU executor, input, saves | `web/src/` |

- Guest addresses are linear-memory addresses. The runtime's own data stays below 0x20000000.
- Guest threads and fibers are Web Workers from a pool of 96.
- `tools/run-node.mjs` boots the module without a page; `tools/shot.mjs` drives the page in headless
  Chromium and takes screenshots. `FIFA_PRESS="12:A,15:START"` presses buttons at those seconds.

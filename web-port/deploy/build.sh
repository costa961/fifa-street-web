#!/bin/sh
# The private server's image, on your computer, from the module `docker compose up` built (../README.md).
#   sh deploy/build.sh
# The image holds code recompiled from your game: it stays private (Dockerfile).
set -eu
cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1                    # Git Bash on Windows: the paths below go to docker as they are
src=$(pwd -W 2>/dev/null || pwd)
image=${FIFA_IMAGE:-fifastreet-web:latest}
mkdir -p out/deploy
# without its debug data (the function names stay, for error reports), and a compressed copy: 340 MB -> 30 MB
docker run --rm -v "${FIFA_VOLUME:-fifastreet-work}:/work:ro" -v "$src/out/deploy:/out" fifastreet-build sh -euc '
  [ -f /work/web/fifastreet.wasm ] || { echo "build.sh: no game module yet: docker compose up -d first" >&2; exit 1; }
  # the pipelines to compile ahead, if you made that list (../README.md)
  cp /work/web/pipelines.json /out/pipelines.json 2>/dev/null || echo "{}" > /out/pipelines.json
  $(ls -d /opt/wasi-sdk-*/bin/llvm-strip | head -1) --strip-debug -o /out/fifastreet.wasm /work/web/fifastreet.wasm
  node -e "
    const z = require(\"zlib\"), fs = require(\"fs\"), c = z.constants;
    fs.writeFileSync(\"/out/fifastreet.wasm.zst\", z.zstdCompressSync(fs.readFileSync(\"/out/fifastreet.wasm\"), { params: {
      [c.ZSTD_c_compressionLevel]: 15, [c.ZSTD_c_windowLog]: 23, [c.ZSTD_c_nbWorkers]: 4 } }));"'
docker build -f deploy/Dockerfile -t "$image" .
echo "build.sh: image $image (private: never push it to a public registry)" >&2

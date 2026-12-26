#!/bin/bash
# The whole browser build, doing only what is missing or out of date. Runs inside the fifastreet-build
# image (compose.yaml): the repository at /src, the extracted game at /game, a volume at /work.
set -euo pipefail
T="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$T/../.." && pwd)"
export GAME="${GAME:-/game}" WORK="${WORK:-/work}"
if [ -z "${J:-}" ]; then
  # about 1.5 GB for each compiler
  J=$(( $(awk '/MemTotal/{print $2}' /proc/meminfo) / 1500000 )); N=$(nproc)
  [ "$J" -gt "$N" ] && J=$N; [ "$J" -lt 1 ] && J=1
fi
export J
COMP="dlc/dlc_FootballCompEng/dlc/FootballCompEng/FootballCompEngzf.xex.dll"
for f in default.xex fifadllzf.xex.dll "$COMP"; do
  [ -f "$GAME/$f" ] || { echo "$f not found: FIFA_GAME must be the extracted game folder"; exit 1; }
done
mkdir -p "$WORK/stamps" "$WORK/web"

# step NAME FILES...: true when NAME was not completed with these files as they are now
stamp() { cat "$@" | tr -d '\r' | sha256sum | cut -d' ' -f1; }
due() { local name=$1; shift; [ "$(cat "$WORK/stamps/$name" 2>/dev/null)" != "$(stamp "$@")" ]; }
done_() { local name=$1; shift; stamp "$@" > "$WORK/stamps/$name"; }

GEN=("$T/build_codegen.sh" "$T/speed_codegen.py" "$ROOT/patches/rexglue-local-changes.patch")
REC=("${GEN[@]}" "$T/recomp.sh" "$T/fix_generated.py" "$ROOT"/Installer/recomp-template/config/*.toml
  "$GAME/default.xex" "$GAME/fifadllzf.xex.dll" "$GAME/$COMP")
if [ "${1:-}" = adopt ]; then done_ codegen "${GEN[@]}"; done_ recomp "${REC[@]}"; exit; fi  # a volume built by hand

if due codegen "${GEN[@]}"; then
  echo "[1/4] the code generator"
  rm -rf "$WORK/rexglue" "$WORK/rexglue-build"
  bash "$T/build_codegen.sh"; done_ codegen "${GEN[@]}"
fi
if due recomp "${REC[@]}"; then
  echo "[2/4] your game's code -> C++"
  rm -rf "$WORK/recomp/generated"
  bash "$T/recomp.sh"; done_ recomp "${REC[@]}"
fi
echo "[3/4] sound and video decoders"; bash "$T/ffmpeg_wasm.sh"
echo "[4/4] the browser module ($J at once)"; bash "$T/wasm_build.sh" wasm
echo "Ready: $(du -h "$WORK/web/fifastreet.wasm" | cut -f1) module"

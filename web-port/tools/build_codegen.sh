#!/bin/bash
# Step 0 of the browser build: ReXGlue's code generator (native Linux), at the revision and with the
# patch docs/BUILDING.md pins. Runs inside the fifastreet-build image, with a Docker volume at /work.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; WORK="${WORK:-/work}"; J="${J:-$(nproc)}"
COMMIT=c94f5ebdcb3c9d1a460ca48e04f9758448f8d518
SRC="$WORK/rexglue"
if [ ! -e "$SRC/.git" ]; then
  git clone -q https://github.com/rexglue/rexglue-sdk.git "$SRC"
  git -C "$SRC" checkout -q "$COMMIT"
  git -C "$SRC" submodule update -q --init --recursive --depth 1 --jobs 8
  git -C "$SRC" apply --ignore-whitespace --whitespace=nowarn "$ROOT/patches/rexglue-local-changes.patch"
fi
# The patch was written for Windows: _fseeki64 is MSVC's name for fseeko.
sed -i 's/\b_fseeki64\b/fseeko/g; s/\b_ftelli64\b/ftello/g' "$SRC/src/ui/game_ui_fonts.cpp"
python3 "$ROOT/web-port/tools/speed_codegen.py" "$SRC"
# clang 18 reports an older __cpp_concepts than libstdc++'s <expected> asks for, though it has
# everything <expected> uses.
FLAGS="-march=x86-64-v2"
cmake -S "$SRC" -B "$WORK/rexglue-build" -G Ninja -Wno-dev -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_C_COMPILER=clang -DCMAKE_CXX_COMPILER=clang++ -DCMAKE_C_FLAGS="$FLAGS" \
  -DCMAKE_CXX_FLAGS="$FLAGS -D__cpp_concepts=202002L -Wno-builtin-macro-redefined" \
  -DREXGLUE_USE_VULKAN=ON -DREXGLUE_ENABLE_TRACY=OFF > "$WORK/configure.log" 2>&1 ||
  { grep -A10 "CMake Error" "$WORK/configure.log"; exit 1; }
cmake --build "$WORK/rexglue-build" --target rexglue -j "$J" -- -k 0 > "$WORK/build.log" 2>&1 ||
  { grep -E "error:|FAILED" "$WORK/build.log" | head -30; exit 1; }
echo "[codegen] built"

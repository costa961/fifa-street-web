#!/bin/bash
# Step 2 of the browser build: runtime + recompiled game -> $WORK/web/fifastreet.wasm.
# Runs inside the fifastreet-build image, after build_codegen.sh and recomp.sh.
#   tools/wasm_build.sh [ninja target, default wasm]
# REXWEB_EDIT: a ReXGlue tree whose include/, src/ and resources/ replace the patched ones (development).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; WORK="${WORK:-/work}"
REX="$WORK/rexweb"; OUT="$WORK/web"; J="${J:-$(nproc)}"
PATCH="$ROOT/web-port/patches/rexglue-web.patch"
if [ -z "${REXWEB_EDIT:-}" ] && ! cmp -s "$PATCH" "$REX/.web.patch"; then
  # A fresh tree whenever the patch changed; sync_tree.py keeps the times of the files that did not.
  rm -rf "$REX.new"; cp -r "$WORK/rexglue" "$REX.new"
  tr -d '\r' < "$PATCH" | git -C "$REX.new" apply --ignore-whitespace --whitespace=nowarn -
  cp "$PATCH" "$REX.new/.web.patch"
  mkdir -p "$REX"; python3 "$ROOT/web-port/tools/sync_tree.py" "$REX.new" "$REX"; rm -rf "$REX.new"
fi
if [ -n "${REXWEB_EDIT:-}" ]; then
  for d in include src resources; do python3 "$ROOT/web-port/tools/sync_tree.py" "$REXWEB_EDIT/$d" "$REX/$d"; done
fi
mkdir -p "$OUT/src"
for f in stubs.cpp native_libc_hooks.cpp; do
  # The hooks' own guest -> host translation is the desktop one; REX's folds the physical views.
  sed 's/return base + address + (address >= 0xE0000000u ? 0x1000u : 0u);/return rex::memory::GuestPtr<uint8_t*>(nullptr, address);/' \
    "$ROOT/Installer/recomp-template/src/$f" > "$OUT/src/$f.new"
  cmp -s "$OUT/src/$f.new" "$OUT/src/$f" || cp "$OUT/src/$f.new" "$OUT/src/$f"
done
python3 "$ROOT/web-port/tools/gen_ninja.py" --rex "$REX" --rex-build "$WORK/rexglue-build" --gen "$WORK/recomp/generated" \
  --out "$OUT" --opt="${OPT:--O2}" --game-opt="${GAME_OPT:--O2}"
ninja -C "$OUT" -j "$J" -k "${KEEP:-1}" "${1:-wasm}"

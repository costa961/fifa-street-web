#!/bin/bash
# Step 1 of the browser build: the player's XEX modules -> C++ (in $WORK/recomp/generated).
# Runs inside the fifastreet-build image, with the repository at /src, the extracted game at /game
# (read-only) and a Docker volume at /work:
#   docker run --rm -v "$PWD:/src" -v "<game folder>:/game:ro" -v fifastreet-work:/work -w /src \
#     fifastreet-build web-port/tools/recomp.sh
#
# It uses the same code generator, patch and function overrides as the Windows build
# (Installer/BuildFifaStreet.ps1). The generated code is derived from the player's own copy of the
# game: it stays in the volume and is never committed or published.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
GAME="${GAME:-/game}"; WORK="${WORK:-/work}"
TEMPLATE="$ROOT/Installer/recomp-template"
OUT="$WORK/recomp"
COMP="dlc/dlc_FootballCompEng/dlc/FootballCompEng/FootballCompEngzf.xex.dll"
REXGLUE="${REXGLUE:-$(find "$WORK/rexglue" "$WORK/rexglue-build" -name rexglue -type f -perm -u+x 2>/dev/null | head -1)}"
[ -x "$REXGLUE" ] || { echo "The code generator is missing: build it first"; exit 1; }
for f in default.xex fifadllzf.xex.dll "$COMP"; do
  [ -f "$GAME/$f" ] || { echo "$GAME/$f not found: mount your extracted game folder at /game"; exit 1; }
done

mkdir -p "$OUT/config"
for f in "$TEMPLATE"/config/*.toml; do tr -d '\r' < "$f" > "$OUT/config/$(basename "$f")"; done
cat > "$OUT/fifastreet_manifest.toml" <<TOML
[project]
name = "fifastreet"
sdk_version = "0.10.0"
game_root = "$GAME"

[entrypoint]
file_path = "$GAME/default.xex"
out_directory_path = "generated/default"
includes = []

[[modules]]
guest_path = "game:\\\\fifadllzf.xex.dll"
file_path = "$GAME/fifadllzf.xex.dll"
out_directory_path = "generated/fifadllzf_xex"
includes = ["config/fifadllzf_overrides.toml"]

[[modules]]
guest_path = "game:\\\\FootballCompEngzf.xex.dll"
file_path = "$GAME/$COMP"
out_directory_path = "generated/FootballCompEngzf_xex"
includes = ["config/footballcompeng_overrides.toml"]
TOML
cd "$OUT"
"$REXGLUE" --log-file "$OUT/codegen.log" codegen "$OUT/fifastreet_manifest.toml"
python3 "$ROOT/web-port/tools/fix_generated.py" "$OUT/generated"
for m in default fifadllzf_xex FootballCompEngzf_xex; do
  echo "[recomp] $m: $(ls "$OUT/generated/$m" | wc -l) files, $(du -sh "$OUT/generated/$m" | cut -f1)"
done

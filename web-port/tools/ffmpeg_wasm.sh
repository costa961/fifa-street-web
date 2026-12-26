#!/bin/bash
# FFmpeg for the browser module: ReXGlue decodes the game's XMA audio with the "xmaframes" decoder of
# its own FFmpeg tree (thirdparty/FFmpeg). Static libraries in $WORK/web/ffmpeg.
# Runs inside the fifastreet-build image. FFmpeg is LGPL 2.1+: built here, never committed.
set -euo pipefail
WORK="${WORK:-/work}"; WASI="${WASI:-/opt/wasi-sdk}"
SRC="$WORK/ffmpeg-src"; PREFIX="$WORK/web/ffmpeg"
[ -f "$PREFIX/lib/libavcodec.a" ] && { echo "[ffmpeg] up to date"; exit 0; }
if [ ! -d "$SRC" ]; then
  cp -r "$WORK/rexglue/thirdparty/FFmpeg" "$SRC.tmp"
  # The configurations the desktop build uses; configure writes this target's own.
  rm -f "$SRC.tmp"/config*.h "$SRC.tmp"/libavutil/avconfig.h "$SRC.tmp"/libavutil/ffversion.h \
    "$SRC.tmp"/libavcodec/{codec_list,parser_list,bsf_list}.c
  find "$SRC.tmp" \( -name configure -o -name '*.sh' -o -name Makefile -o -name '*.mak' -o -name '*.[chv]' -o -name RELEASE -o -name VERSION \) -exec sed -i 's/\r$//' {} +
  # wasi-libc has no tempnam (web-port/runtime/libc_extra.c supplies one that fails).
  sed -i '1i char *tempnam(const char *, const char *);' "$SRC.tmp/libavutil/file_open.c"
  mv "$SRC.tmp" "$SRC"
fi
cd "$SRC"
CFLAGS="--target=wasm32-wasip1-threads -pthread -O2 -msimd128 -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_MMAN -w -Wno-incompatible-function-pointer-types -Wno-int-conversion"
bash ./configure --prefix="$PREFIX" --enable-cross-compile --target-os=none --arch=wasm32 \
  --cc="$WASI/bin/clang" --cxx="$WASI/bin/clang++" --ar="$WASI/bin/llvm-ar" --ranlib="$WASI/bin/llvm-ranlib" \
  --nm="$WASI/bin/llvm-nm" --strip="$WASI/bin/llvm-strip" --host-cc=clang \
  --extra-cflags="$CFLAGS" --extra-ldflags="--target=wasm32-wasip1-threads -pthread" \
  --enable-static --disable-shared --disable-programs --disable-doc --disable-debug \
  --disable-everything --enable-decoder=xmaframes --enable-decoder=wmapro --enable-decoder=vp6 \
  --disable-avformat --disable-avdevice --disable-avfilter --disable-swscale --disable-swresample --disable-postproc \
  --disable-network --disable-pthreads --disable-w32threads --disable-os2threads \
  --disable-asm --disable-inline-asm --disable-x86asm --disable-runtime-cpudetect \
  --disable-autodetect > "$WORK/web/ffmpeg-configure.log" 2>&1 || { tail -20 "$WORK/web/ffmpeg-configure.log" ffbuild/config.log; exit 1; }
make -j"${J:-$(nproc)}" > "$WORK/web/ffmpeg-make.log" 2>&1 || { grep -m 20 -i "error" "$WORK/web/ffmpeg-make.log"; exit 1; }
make install > /dev/null
echo "[ffmpeg] $(du -h "$PREFIX/lib/libavcodec.a" | cut -f1) libavcodec.a"

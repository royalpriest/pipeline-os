#!/usr/bin/env bash
# Rebuilds build/aac.js (JS glue + WASM inlined) from FFmpeg's AAC decoder.
# Needs Emscripten on PATH. Usage: scripts/build.sh /path/to/FFmpeg
# Pinned inputs are listed in README.md; the result is committed so normal
# installs never need Emscripten.
set -euo pipefail
FFMPEG=${1:?usage: build.sh /path/to/FFmpeg}
HERE=$(cd "$(dirname "$0")/.." && pwd)

cd "$FFMPEG"
emmake make distclean >/dev/null 2>&1 || true
emconfigure ./configure \
  --target-os=none --arch=x86_32 --enable-cross-compile \
  --disable-asm --disable-x86asm --disable-inline-asm \
  --disable-programs --disable-doc --disable-debug \
  --disable-all --disable-everything --disable-autodetect \
  --disable-pthreads --disable-runtime-cpudetect \
  --enable-avcodec --enable-decoder=aac \
  --cc=emcc --cxx=em++ --ar=emar --ranlib=emranlib \
  --extra-cflags="-DNDEBUG -Oz -flto -msimd128" \
  --extra-ldflags="-Oz -flto"
emmake make -j"$(nproc)"

cd "$HERE"
emcc src/bridge.c \
  "$FFMPEG/libavcodec/libavcodec.a" "$FFMPEG/libavutil/libavutil.a" \
  -I"$FFMPEG" \
  -s MODULARIZE=1 -s EXPORT_ES6=1 -s SINGLE_FILE=1 -s SINGLE_FILE_BINARY_ENCODE=0 \
  -s ALLOW_MEMORY_GROWTH=1 -s ENVIRONMENT=worker,web \
  -s FILESYSTEM=0 -s MALLOC=emmalloc -s SUPPORT_LONGJMP=0 \
  -s EXPORTED_RUNTIME_METHODS=cwrap,HEAPU8 \
  -s EXPORTED_FUNCTIONS=_malloc,_free \
  -msimd128 -flto -Oz \
  -o build/aac.js
echo "build/aac.js: $(wc -c < build/aac.js) bytes"

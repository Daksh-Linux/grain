#!/bin/bash
# Build LibRaw 0.21.5 to WebAssembly, exposing the same decode grain's server
# does. Single-threaded: SharedArrayBuffer needs cross-origin isolation, and
# measuring the honest baseline first is the point.
set -e
BUILD_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$BUILD_ROOT"
if ! command -v em++ >/dev/null 2>&1; then
  if [ -n "${GRAIN_EMSDK_ROOT:-}" ] && [ -f "$GRAIN_EMSDK_ROOT/emsdk_env.sh" ]; then
    source "$GRAIN_EMSDK_ROOT/emsdk_env.sh" >/dev/null 2>&1
  else
    printf '%s\n' 'Activate Emscripten 6.0.9 first, or set GRAIN_EMSDK_ROOT to its emsdk checkout.' >&2
    exit 1
  fi
fi
em++ --version | head -1

SRC=LibRaw-0.21.5
OUT=dist
mkdir -p "$OUT"

# LibRaw ships three *_ph.cpp "placeholder" files holding stub versions of
# dcraw_process(), mem_image() and friends, for builds that leave those out.
# Compile them alongside the real implementations and every one of those
# symbols is defined twice. Its own Makefile compiles 75 of the 78 sources -
# these three are the difference.
SOURCES=$(cat compiled-sources.txt)

echo "== compiling $(echo "$SOURCES" | wc -l) LibRaw sources + wrapper =="

# em++, not emcc: emcc does not link the C++ runtime, so operator delete,
# __cxa_throw and std::length_error all come back undefined. LibRaw throws,
# so exceptions have to be on - native wasm EH rather than the JS emulation,
# which would tax every call and make the benchmark pessimistic.
em++ -O3 -fwasm-exceptions \
  -I "$SRC" \
  -DNO_JPEG -DNO_LCMS -DNO_JASPER -DLIBRAW_NODLL \
  -Wno-unused-variable -Wno-unused-but-set-variable -Wno-sign-compare \
  -Wno-deprecated-declarations -Wno-parentheses \
  $SOURCES wrapper.cpp \
  -o "$OUT/libraw.js" \
  --no-entry \
  -s MODULARIZE=1 \
  -s EXPORT_NAME=createLibRaw \
  -s ENVIRONMENT=web,worker \
  -s ALLOW_MEMORY_GROWTH=1 \
  -s MAXIMUM_MEMORY=2GB \
  -s INITIAL_MEMORY=64MB \
  -s STACK_SIZE=5MB \
  -s EXPORTED_FUNCTIONS='["_malloc","_free","_grain_decode","_grain_width","_grain_height","_grain_colors","_grain_bits","_grain_bytes","_grain_data","_grain_error","_grain_camera","_grain_meta","_grain_release"]' \
  -s EXPORTED_RUNTIME_METHODS='["ccall","cwrap","UTF8ToString","HEAPU8","HEAPU16"]'

echo "== built =="
ls -la "$OUT"
echo
echo "wasm: $(wc -c < "$OUT/libraw.wasm") bytes"
echo "js  : $(wc -c < "$OUT/libraw.js") bytes"
gzip -9 -c "$OUT/libraw.wasm" | wc -c | sed 's/^/wasm gzipped: /'

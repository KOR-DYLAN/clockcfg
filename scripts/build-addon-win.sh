#!/bin/sh
# npm run build:addon:win [x64|arm64]
#
# The addon for 64-bit Windows, made on Linux with MinGW-w64: gcc-mingw-w64-x86-64 for x64 (the
# default), or llvm-mingw for both. On Windows itself "npm run build:addon" does this with Visual
# Studio.
set -eu
cd "$(dirname "$0")/../native"

ARCH="${1:-x64}"
case "$ARCH" in
    x64) cpu=x86_64 from="sudo apt install gcc-mingw-w64-x86-64" ;;
    arm64) cpu=aarch64 from="put the bin directory of llvm-mingw in the PATH" ;;
    *)
        echo "usage: npm run build:addon:win [x64|arm64]" >&2
        exit 1
        ;;
esac
CROSS="${CROSS:-$cpu-w64-mingw32-}"
NODE_INCLUDE="${NODE_INCLUDE:-/usr/include/node}"
OUT=build-win32-$ARCH/Release

if ! command -v "${CROSS}gcc" >/dev/null; then
    echo "${CROSS}gcc is missing: $from" >&2
    exit 1
fi
if [ ! -f "$NODE_INCLUDE/node_api.h" ]; then
    echo "node_api.h is not in $NODE_INCLUDE: set NODE_INCLUDE" >&2
    exit 1
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
grep -oE 'napi_[a-z0-9_]+\(' clk_sim_addon.c | sort -u |
    sed 's/\(.*\)(/HOST_FUNCTION(\1)/' >"$work/host_functions.h"

mkdir -p "$OUT"
"${CROSS}gcc" -shared -static -s -O2 -Wall -Wextra \
    -DBUILDING_NODE_EXTENSION -DNODE_GYP_MODULE_NAME=clk_sim_addon \
    -I"$NODE_INCLUDE" -I../prebuilt/include -I"$work" \
    -o "$OUT/clk_sim_addon.node" clk_sim_addon.c mingw_host.c
echo "native/$OUT/clk_sim_addon.node"

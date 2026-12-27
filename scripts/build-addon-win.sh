#!/bin/sh
# npm run build:addon:win
#
# The addon for 64-bit Windows, made on Linux with MinGW-w64 (gcc-mingw-w64-x86-64). On Windows
# itself "npm run build:addon x64" does this with Visual Studio.
set -eu
cd "$(dirname "$0")/../native"

CROSS="${CROSS:-x86_64-w64-mingw32-}"
NODE_INCLUDE="${NODE_INCLUDE:-/usr/include/node}"
OUT=build-win32-x64/Release

if ! command -v "${CROSS}gcc" >/dev/null; then
    echo "${CROSS}gcc is missing: sudo apt install gcc-mingw-w64-x86-64" >&2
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

#!/bin/sh
# 从仓库根目录调用。2 代表存在失败断言，1 代表夹具未完成。
set -eu
here=docs/plans/gravitas-2/qa-ar
lib=apps/electron/src/main/lib
test -f "$lib/config-paths.ts"
tmp=$(mktemp -d /tmp/gravitas-ar.XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
bun_bin=$(command -v bun)
node_bin=$(node -p 'process.execPath')
root=$PWD
mkdir "$tmp/profile"
cp "$here/probes.mjs" "$tmp/input"
(
  cd "$lib"
  env -i PATH="$PATH" HOME="$tmp" TMPDIR="$tmp" PROMA_TEST_CONFIG_DIR="$tmp/profile" \
    PROMA_NATIVE_NODE_BINARY="$node_bin" NODE_PATH="$root/node_modules" \
    "$bun_bin" --no-env-file - < "$tmp/input"
) > "$tmp/log" 2>&1 || { tail -25 "$tmp/log" >&2; exit 1; }
grep '^AR04 ' "$tmp/log"
grep -q '^AR04 END ' "$tmp/log" || exit 1
if grep -q '^AR04 FAIL ' "$tmp/log"; then exit 2; fi

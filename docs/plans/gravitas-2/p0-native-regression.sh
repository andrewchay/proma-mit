#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/../../.."
d=apps/electron/src/main/lib
if [[ "$(uname -s)" != Darwin ]] || ! node_modules/.bin/electron --version; then
  echo '原生 macOS Electron 不可用，六项未执行' >&2
  exit 2
fi
scratch=$(mktemp -d)
log="$scratch/run.log"
trap 'rm -rf "$scratch"' EXIT
failed=0
run_case() {
  echo "$2"
  if PROMA_TEST_CONFIG_DIR="$(mktemp -d "$scratch/case.XXXXXXXX")" bun test --preload "./$d/testing/mock-owner-host-resources.ts" --test-name-pattern "$2" "$d/project-owner-$1.test.ts" >"$log" 2>&1 &&
    grep -Eq '^[[:space:]]*1 pass$' "$log" && grep -Eq '^[[:space:]]*0 fail$' "$log"; then
    echo '通过'
  else
    cat "$log" >&2
    failed=1
  fi
}
run_case mixed-batch-journey '用户清理后重新核对'
run_case mixed-batch-journey '页面失败（有页面半成品）'
for outcome in success failed unknown; do
  run_case quality-actions "补跑=$outcome"
done
run_case quality-actions '真实Electron执行断言'
exit "$failed"

#!/bin/bash
# 仅在独立工作树运行。临时入口不进入正式构建，包与用户数据均按每次运行隔离。
set -euo pipefail
cd "$(dirname "$0")/../../apps/electron"
test "$(uname -m)" = arm64 && test "$(uname)" = Darwin || exit 2
prototype=${1:?请传入已确认原型的绝对路径}
check=check
if [ "$prototype" = '--ar' ] || [ "$prototype" = '--media' ]; then
  check=ar
  prototype=../../scripts/stable-qa/ar.mjs
elif [ "$prototype" = '--workspaces' ]; then
  check=workspaces
  prototype=../../scripts/stable-qa/workspaces.mjs
elif [ "$prototype" = '--breadcrumbs' ]; then
  check=breadcrumbs
  prototype=../../scripts/stable-qa/breadcrumbs.mjs
elif [ "$prototype" = '--materials' ]; then
  check=materials
  prototype=../../scripts/stable-qa/materials.mjs
elif [ "$prototype" = '--comparison' ]; then
  check=comparison
  prototype=../../scripts/stable-qa/comparison.mjs
elif [ "$prototype" = '--preferences' ]; then
  check=preferences
  prototype=../../scripts/stable-qa/preferences.mjs
elif [ "$prototype" = '--continuity' ]; then
  check=continuity
  prototype=../../scripts/stable-qa/continuity.mjs
elif [ "$prototype" = '--m04' ]; then
  check=native-m04
  prototype=../../scripts/stable-qa/native-m04.mjs
elif [ "$prototype" = '--roundtrip' ]; then
  check=roundtrip
  prototype=../../scripts/stable-qa/roundtrip.mjs
fi
test -f "$prototype"
qa=$(mktemp -d /tmp/gravitas-accept.XXXXXXXX)
tag=${qa##*.}
entry="src/main/qa-$tag.ts"
out="out-stable-qa/accept-$tag"
echo "$qa"
if [ "$1" = --media ]; then touch "$qa/media"; fi
if [ -f src/renderer/components/workbench/ProjectStudio.tsx ]; then touch "$qa/studio"; fi
# 仅在打包期间使用临时主进程，普通启动不得进入验收流程。
restore_main() {
  rm -f "$entry" "${entry%.ts}-profile.ts"
  if [ -f "$qa/previous-main.cjs" ]; then
    mv -f "$qa/previous-main.cjs" dist/main.cjs
  elif [ -f "$qa/no-previous-main" ]; then
    rm -f dist/main.cjs
  fi
}
trap restore_main EXIT
git rev-parse HEAD > "$qa/base"
inputs=(apps packages scripts bun.lock package.json docs/plans/gravitas-2/Gravitas-2.0-Migration.md)
if [ "$check" = ar ] && [ -n "$(git -C ../.. ls-files --others --exclude-standard -- "${inputs[@]}")" ]; then
  echo '请先暂存本次新增的构建输入，并隔离其他未跟踪文件' >&2
  exit 1
fi
git -C ../.. diff --binary HEAD -- "${inputs[@]}" | shasum -a 256 > "$qa/changes"
cp "$prototype" "$qa/reference.html"
if [ "$check" = ar ]; then
  cp ../../docs/plans/gravitas-2/Gravitas-2.0-Migration.md "$qa/migration.md"
fi
bun run build:renderer > "$qa/render" 2>&1
bun run build:preload >> "$qa/render" 2>&1
python3 - "$qa" "$entry" "$check" <<'PY'
from pathlib import Path
import sys
d,entry,check=sys.argv[1:]
s=Path('src/main/index.ts').read_text()
key='app.setName(APP_DISPLAY_NAME)'
start='  // Create main window (will be shown when ready)\n  createWindow()'
assert s.count(key)==1 and s.count(start)==1
s=s.replace(key,key+"""
if (!app.isPackaged) throw Error('仅限隔离包')
if(process.env.PROMA_TEST_CONFIG_DIR!=='__RUN__/profile/owner-config') throw Error('预绑定失败')
process.env.PROMA_ALLOW_MULTI_INSTANCE='1'
""").replace(start,start+"""
  if (packagedTestConfigDir !== '__RUN__/profile/owner-config') throw Error('隔离配置无效')
  setTimeout(async()=>{
    try {
      const {checkDesktop}=await import('../../../../scripts/stable-qa/check.mjs')
      await checkDesktop(getMainWindow(),'__RUN__')
    } catch(e) {
      require('node:fs').appendFileSync('__RUN__/status','FAIL '+String(e instanceof Error ? e.stack : e).slice(0,600)+'\\n')
    } finally { app.quit() }
  },3600)
""")
# 媒体验收使用同样的临时配置目录，但必须像正式作业一样获取单实例锁。
if Path(d,'media').exists():
  override='  allowMultipleInstancesForTest,\n)'
  assert s.count(override)==1
  s=s.replace(override,'  true,\n)').replace("process.env.PROMA_ALLOW_MULTI_INSTANCE='1'", "process.env.PROMA_ALLOW_MULTI_INSTANCE='0'")
# 在任何业务模块初始化前绑定隔离配置，避免初始化服务提前访问正式索引。
profile=Path(entry).with_name(Path(entry).stem+'-profile.ts')
profile.write_text("process.env.PROMA_TEST_CONFIG_DIR="+repr(d+'/profile/owner-config')+"\n")
s="import './"+profile.stem+"'\n"+s
Path(entry).write_text(s.replace('__RUN__',d).replace('/stable-qa/check.mjs','/stable-qa/'+check+'.mjs'))
PY
build=$(bun -e 'console.log(require("./package.json").scripts["build:main"].replace("src/main/index.ts",process.argv[1]))' "$entry")
if [ -f dist/main.cjs ]; then
  mv dist/main.cjs "$qa/previous-main.cjs"
else
  touch "$qa/no-previous-main"
fi
PATH="../../node_modules/.bin:$PATH" sh -c "$build" > "$qa/build" 2>&1
rm -f "$entry"
npm_config_user_agent="bun/$(bun -v)" CSC_IDENTITY_AUTO_DISCOVERY=false ../../node_modules/.bin/electron-builder --mac --arm64 --dir --config electron-builder.qa.yml \
  -c.electronDist="$PWD/../../node_modules/electron/dist" -c.npmRebuild=false -c.directories.output="$out" -c.appId="com.gravitas.stable-audit.a$tag" > "$qa/pack" 2>&1
app="$PWD/$out/mac-arm64/Gravitas Stable QA.app"
for marker in GRAVITAS_QA_MCP_ISOLATION_OK GRAVITAS_PACKAGED_PI_OK; do grep -q "$marker" "$qa/pack"; done
printf '%s\n' "$app" > "$qa/app"
shasum -a 256 "$app/Contents/Resources/app.asar" "$qa/reference.html" > "$qa/fingerprints"
echo "$app"

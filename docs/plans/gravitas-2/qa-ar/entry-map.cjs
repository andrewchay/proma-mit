// 从仓库根目录运行。只读构建依赖图，输出 JSON，不启动应用或执行测试。
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { preProcessFile } = require('typescript')
const esbuild = require('esbuild')
const app = 'apps/electron'
const cwd = path.resolve(app)
const inputs = {}
for (const [entry, platform] of [
  ['src/main/index.ts', 'node'],
  ['src/preload/index.ts', 'node'],
  ['src/renderer/main.tsx', 'browser'],
]) {
  const { metafile, warnings } = esbuild.buildSync({
    absWorkingDir: cwd,
    entryPoints: [entry],
    bundle: true,
    platform,
    packages: 'external',
    alias: { '@/types': path.resolve(cwd, 'src/types'), '@': path.resolve(cwd, 'src/renderer') },
    jsx: 'automatic',
    format: 'esm',
    write: false,
    outdir: 'unused-build-out',
    metafile: true,
    logLevel: 'silent',
    loader: {
      '.css': 'empty',
      '.png': 'dataurl',
      '.woff': 'dataurl',
      '.woff2': 'dataurl',
      '.ttf': 'dataurl',
      '.svg': 'dataurl',
      '.webp': 'dataurl',
      '.jpg': 'dataurl',
      '.mp3': 'dataurl',
      '.ico': 'dataurl',
      '.wasm': 'file',
    },
  })
  if (warnings.length) throw Error(warnings.map((w) => w.text).join('\n'))
  inputs[entry] = new Set(
    Object.keys(metafile.inputs).filter((f) => f.startsWith('src/') && /\.tsx?$/.test(f)),
  )
}
const read = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 8000000 }).trim()
const tests = read('bun', ['scripts/run-tests.ts', '--list-files']).split('\n')
const files = read('git', ['ls-files', '--', app + '/src'])
  .split('\n')
  .filter(
    (f) =>
      /\.tsx?$/.test(f) &&
      !/(?:\.d|\.test|\.spec)\.tsx?$|\/(?:__tests__|__fixtures__|testing|tests)\//.test(f),
  )
const direct = new Map()
for (const test of tests) {
  for (const { fileName } of preProcessFile(fs.readFileSync(test, 'utf8'), true, true).importedFiles) {
    if (!fileName.startsWith('.')) continue
    const key = path.join(path.dirname(test), fileName).replace(/\.[cm]?[jt]sx?$/, '')
    if (!direct.has(key)) direct.set(key, new Set())
    direct.get(key).add(test)
  }
}
const groups = {
  'AR05–08': [
    'config-paths',
    'workspace-config-version-service',
    'WorkspaceSnapshotSettings',
    'agent-workspace-manager',
    'skill-marketplace-service',
    'workflow-template-service',
    'domain-workflow-installer',
    'marketing-workflow-installer',
    'workflow-service',
  ],
  'AR09–16': [
    'project-service',
    'project-sqlite-store',
    'project-pilot-intent-store',
    'project-owner-execution-grant-issue',
    'project-pilot-recovery',
  ],
  'AR17–24': [
    'project-owner-runtime-binding',
    'agent-orchestrator',
    'agent-registry-service',
    'execution-contract-binder',
    'execution-contract-service',
    'workspace-room-adoption',
    'workspace-room-transfer',
    'pi-skill-loader',
    'plugin-manager',
    'new-media-commercial-gating',
    'legacy-capability-migration',
  ],
  'AR25–30': [
    'WorkbenchView',
    'ProjectStudio',
    'WorkspaceRoomPanel',
    'AgentView',
    'ProjectView',
    'NavigatorPanel',
    'AgentPlaceholder',
  ],
}
const rows = files.map((f) => {
  const name = path.basename(f).replace(/\.tsx?$/, '')
  return {
    file: f,
    group: Object.keys(groups).find((g) => groups[g].includes(name)),
    entries: Object.keys(inputs).filter((key) => inputs[key].has(path.relative(app, f))),
    tests: [...(direct.get(f.replace(/\.tsx?$/, '')) || [])],
  }
})
for (const name of Object.values(groups).flat()) {
  if (!rows.some((r) => path.basename(r.file).replace(/\.tsx?$/, '') === name))
    throw Error('模块已移动，请重新核对 ' + name)
}
const counts = {
  modules: rows.length,
  entries: Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, v.size])),
  tests: tests.length,
  browser: tests.filter((t) => t.endsWith('.browser.test.ts')).length,
  unseen: rows.filter((r) => !r.entries.length).length,
  unseenWithTest: rows.filter((r) => !r.entries.length && r.tests.length).length,
}
// 精简版固定检查入口与所有未命中模块，详细版供复核其余路径。
if (process.argv.includes('--all')) {
  console.log(JSON.stringify({ counts, rows }, null, 2))
} else {
  console.log('# ' + JSON.stringify(counts))
  console.log('group\tfile\tentries\tdirectTests')
  for (const row of rows) {
    if (!row.group && row.entries.length) continue
    console.log([row.group || '待分类', row.file, row.entries.join(',') || '—', row.tests.length].join('\t'))
  }
}

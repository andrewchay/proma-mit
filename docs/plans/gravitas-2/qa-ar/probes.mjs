// 仅由 isolate.sh 以 Bun 标准输入执行，真实服务使用临时文件，Electron 为测试桩。
import { mock } from 'bun:test'
import { buildElectronMock } from './testing/electron-mock'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const home = process.env.HOME
const root = process.env.PROMA_TEST_CONFIG_DIR
assert.match(home, /^\/tmp\/gravitas-ar\.[a-zA-Z0-9]+$/)
assert.equal(home, process.env.TMPDIR)
assert.equal(root, home + '/profile')
assert.deepEqual(fs.readdirSync(root), [])
mock.module('electron', () => buildElectronMock())
const c = await import('./config-paths')
assert.equal(c.getConfigDir(), root)
const ws = await import('./agent-workspace-manager')
const v = await import('./workspace-config-version-service')
const results = new Set()
function check(id, ok, actual) {
  assert(!results.has(id))
  results.add(id)
  console.log('AR04', ok ? 'PASS' : 'FAIL', id, JSON.stringify(actual))
}
const skillPath = (s) => c.getWorkspaceSkillsDir(s) + '/qa-same/SKILL.md'
async function seed(space, name, version = '1.0.0') {
  const file = skillPath(space)
  assert(file.startsWith(root + '/'))
  await Bun.write(
    file,
    '---\nname: ' + name + '\nversion: ' + version + '\ndescription: Example\n---\n' + name,
  )
}
const a = ws.createAgentWorkspace('QA One'),
  b = ws.createAgentWorkspace('QA Two')
assert.notEqual(a.id, b.id)
assert.notEqual(a.slug, b.slug)
await seed(a.slug, 'Source A', '2.0.0')
await seed(b.slug, 'Independent B')
ws.toggleWorkspaceSkill(b.slug, 'qa-same', false)
const mk = await import('./skill-marketplace-service')
const file = c.getAgentWorkspacePath(b.slug) + '/skills-inactive/qa-same/SKILL.md'
const orig = fs.readFileSync(file)
const state = () => ws.getAllWorkspaceSkills(b.slug).find((x) => x.slug === 'qa-same')
assert.equal(state().enabled, false)
const offer = mk.getSkillMarketplace(b.slug).find((x) => x.slug === 'qa-same')?.installStatus
try {
  mk.installMarketplaceSkill(b.slug, { source: 'workspace', sourceWorkspaceSlug: a.slug }, 'qa-same')
} catch (e) {
  if (!/冲突|已存在/.test(e.message)) throw e
}
const kept = fs.existsSync(file) && fs.readFileSync(file).equals(orig)
check('skill-origin', kept && !fs.existsSync(skillPath(b.slug)) && state().enabled === false, {
  offer,
  kept,
  name: state().name,
  enabled: state().enabled,
})

const s = ws.createAgentWorkspace('QA restore').slug
await seed(s, 'Recover')
ws.setWorkspaceTypedContextCompilerEnabled(s, true)
const enabled = () => ws.getWorkspaceTypedContextCompilerEnabled(s) ?? 'missing'
assert.equal(enabled(), true)
const backup = home + '/backup'
const dir = c.getAgentWorkspacePath(s)
assert(dir.startsWith(root + '/'))
fs.cpSync(dir, backup, { recursive: true })
const readTree = (path) =>
  fs
    .readdirSync(path)
    .sort()
    .map((name) => {
      const f = path + '/' + name
      return [name, fs.statSync(f).isDirectory() ? readTree(f) : fs.readFileSync(f).toString('base64')]
    })
const before = readTree(dir)
assert.deepEqual(readTree(backup), before)
ws.deleteWorkspaceSkill(s, 'qa-same')
const snap = v.listWorkspaceSnapshots(s).find((x) => x.description.includes('qa-same'))
assert(snap)
const restored = v.restoreWorkspaceSnapshot(s, snap.id)
check('restore-config', restored.success && enabled() === true, {
  reported: restored.success,
  enabled: enabled(),
})
check(
  'restore-skill',
  fs.existsSync(skillPath(s)) &&
    fs.readFileSync(skillPath(s)).equals(fs.readFileSync(backup + '/skills/qa-same/SKILL.md')),
  { file: fs.existsSync(skillPath(s)) },
)
// 外部副本对照，不使用被测快照执行回退。
fs.renameSync(dir, home + '/damaged')
fs.cpSync(backup, dir, { recursive: true })
assert.deepEqual(readTree(dir), before)
check('offline-copy', enabled() === true, { byteIdentical: true, enabled: enabled() })

const blocked = ws.createAgentWorkspace('QA blocked').slug
await seed(blocked, 'Protected')
const snapshots = c.getWorkspaceSnapshotsDir(blocked)
assert(snapshots.startsWith(root + '/'))
fs.renameSync(snapshots, home + '/old-snapshots')
fs.writeFileSync(snapshots, 'blocked')
assert.throws(() => v.autoSnapshotBeforeUpdate(blocked, 'verify'), { code: 'ENOTDIR' })
let refused = false
try {
  ws.deleteWorkspaceSkill(blocked, 'qa-same')
} catch {
  refused = true
}
check('backup-failure', fs.existsSync(skillPath(blocked)), {
  refused,
  file: fs.existsSync(skillPath(blocked)),
})

for (const trigger of ['auto', 'pre-update']) {
  const space = ws.createAgentWorkspace('QA ' + trigger).slug
  for (let i = 0; i < 55; i++)
    v.createWorkspaceSnapshot(space, { triggeredBy: trigger, description: String(i) })
  const count = v.listWorkspaceSnapshots(space).length
  check('retention-' + trigger, count === 50, { count })
}
const full = ws.createAgentWorkspace('QA full').slug
const target = v.createWorkspaceSnapshot(full, { triggeredBy: 'auto' })
await Bun.sleep(10)
for (let i = 1; i < 50; i++) v.createWorkspaceSnapshot(full, { triggeredBy: 'auto' })
assert(v.getWorkspaceSnapshot(full, target.id))
const res = v.restoreWorkspaceSnapshot(full, target.id)
check('full-restore', res.success, {
  reported: res.success,
  targetKept: !!v.getWorkspaceSnapshot(full, target.id),
})

const d = await import('./domain-workflow-installer'),
  m = await import('./marketing/marketing-workflow-installer'),
  w = await import('./workflow-service')
const sm = await import('./settings-service'),
  srv = await import('./workflow-template-service')
sm.updateSettings({ domainCapabilities: ['outbound-sourcing'], marketingCapabilities: [] })
for (const [pkg, id, run, all] of [
  [
    'marketing',
    'marketing-campaign',
    m.ensureMarketingWorkflowForWorkspace,
    m.ensureMarketingWorkflowForAllWorkspaces,
  ],
  [
    'outbound-sourcing',
    'outbound-sourcing-pipeline',
    (x) => d.ensureDomainWorkflowForWorkspace(d.DOMAIN_WORKFLOW_BINDINGS[0], x),
    d.ensureDomainWorkflowsForAllWorkspaces,
  ],
]) {
  const t = await Bun.file('../../../default-tools/' + pkg + '/workflows/' + id + '.json').json()
  await Bun.write(c.getWorkflowTemplatePath(id), JSON.stringify(t))
  all()
  const f = () => w.getWorkflowDefinition(id + '-workflow')
  assert(f())
  const valid = !!ws.getAgentWorkspace(f().workspaceId)
  check(pkg + '-auto-id', valid, { valid })
  const x = srv.installWorkflowTemplate(id, a.id),
    y = srv.installWorkflowTemplate(id, b.id)
  const separate =
    x.id !== y.id &&
    w.getWorkflowDefinition(x.id)?.workspaceId === a.id &&
    w.getWorkflowDefinition(y.id)?.workspaceId === b.id
  check(pkg + '-template', separate, { separate })
  run(a.id)
  assert.equal(f().workspaceId, a.id)
  w.saveWorkflowDefinition({ ...f(), name: 'custom A', status: 'draft' })
  assert.equal(f().name, 'custom A')
  run(b.id)
  check(pkg + '-draft', f().name === 'custom A' && f().workspaceId === a.id, {
    movedToB: f().workspaceId === b.id,
    keptName: f().name === 'custom A',
  })
}
assert.equal(results.size, 14)
console.log('AR04 END', results.size)

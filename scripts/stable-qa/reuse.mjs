import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync, copyFileSync, renameSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createAgentSession, updateAgentSessionMeta, getAgentSessionMeta } from '../../apps/electron/src/main/lib/agent-session-manager'
import { createAgentWorkspace } from '../../apps/electron/src/main/lib/agent-workspace-manager'
import { getProject } from '../../apps/electron/src/main/lib/project-sqlite-store'
import { getConfigDir } from '../../apps/electron/src/main/lib/config-paths'

function validate(recipe, build, dependency) {
  assert.equal(recipe.build, build, '安装包变化，须复验')
  assert(existsSync(dependency), '样例依赖缺失，须复验')
  const digest = createHash('sha256').update(readFileSync(dependency)).digest('hex')
  assert.equal(recipe.prototype, digest, '样例依赖变化，须复验')
}

// 只移走隔离目录内的样例副本，原型原件和共享依赖保持不变。
export function checkReuse(dir, log, projectId, build, prototype, restart) {
  assert.equal(getConfigDir(), dir + '/profile/owner-config')
  const file = dir + '/reuse.json'
  const dependency = dir + '/reuse.html'
  if (!restart) {
    copyFileSync(dir + '/reference.html', dependency)
    const workspaceId = createAgentWorkspace('复验方法').id
    const first = createAgentSession('记录验收步骤', undefined, workspaceId)
    updateAgentSessionMeta(first.id, { projectId })
    const recipe = { first: first.id, workspaceId, projectId, build, prototype }
    validate(recipe, build, dependency)
    writeFileSync(file, JSON.stringify(recipe))
    return
  }
  const recipe = JSON.parse(readFileSync(file, 'utf8'))
  assert.throws(() => validate(recipe, 'changed-' + build, dependency), /安装包变化，须复验/)
  renameSync(dependency, dependency + '.saved')
  try {
    assert.throws(() => validate(recipe, build, dependency), /样例依赖缺失，须复验/)
  } finally {
    renameSync(dependency + '.saved', dependency)
  }
  validate(recipe, build, dependency)
  const next = createAgentSession('复用验收步骤', undefined, recipe.workspaceId)
  assert.notEqual(next.id, recipe.first)
  updateAgentSessionMeta(next.id, { projectId: recipe.projectId })
  for (const id of [recipe.first, next.id]) {
    const session = getAgentSessionMeta(id)
    assert.equal(session.workspaceId, recipe.workspaceId)
    assert.equal(session.projectId, projectId)
    assert.equal(getProject(session.projectId)?.description, '样例0')
  }
  log({ scenario: 'Q03', sessions: 2, sameProject: true, rejected: ['package', 'dependency'], restored: true })
}

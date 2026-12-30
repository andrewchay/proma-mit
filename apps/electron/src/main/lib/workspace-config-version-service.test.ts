import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getAgentWorkspacePath, getWorkspaceSkillsDir, getWorkspaceSnapshotPath } from './config-paths'
import { deleteWorkspaceSkill } from './agent-workspace-manager'
import { createWorkspaceSnapshot, listWorkspaceSnapshots, restoreWorkspaceSnapshot } from './workspace-config-version-service'

const root = mkdtempSync(join(tmpdir(), 'ar06-'))
const prior = process.env.PROMA_TEST_CONFIG_DIR
process.env.PROMA_TEST_CONFIG_DIR = root
afterAll(() => {
  if (prior === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = prior
  rmSync(root, { recursive: true, force: true })
})

test('满额恢复保留目标和手动副本，仅更新管辖字段', () => {
  const slug = 'full'
  const config = join(getAgentWorkspacePath(slug),'config.json')
  const manual = createWorkspaceSnapshot(slug)
  const first = createWorkspaceSnapshot(slug, { triggeredBy: 'pre-update' })
  for (let i=0;i<49;i++) createWorkspaceSnapshot(slug, { triggeredBy: 'auto' })
  writeFileSync(config, JSON.stringify({ typedContextCompiler:true, future:{ key:1 } }))
  expect(restoreWorkspaceSnapshot(slug, first.id).success).toBe(true)
  expect(JSON.parse(readFileSync(config,'utf8'))).toMatchObject({ typedContextCompiler:true, future:{ key:1 } })
  const all = listWorkspaceSnapshots(slug).map(x=>x.id)
  expect(all).toHaveLength(51)
  expect(all).toContain(first.id)
  expect(all).toContain(manual.id)
})

test('拒绝篡改、跨目录及同名覆盖，备份不能写入时禁止删除', () => {
  const slug = 'guard'
  const dir = join(getWorkspaceSkillsDir(slug),'a')
  const file = join(dir,'SKILL.md')
  mkdirSync(dir)
  writeFileSync(file,'source')
  deleteWorkspaceSkill(slug,'a')
  const id = listWorkspaceSnapshots(slug)[0]!.id
  mkdirSync(dir)
  writeFileSync(file,'user')
  expect(restoreWorkspaceSnapshot(slug,id).success).toBe(false)
  expect(readFileSync(file,'utf8')).toBe('user')
  rmSync(dir,{recursive:true})
  writeFileSync(getWorkspaceSnapshotPath(slug,id)+'.skill/SKILL.md','tamper')
  expect(restoreWorkspaceSnapshot(slug,id).success).toBe(false)
  expect(restoreWorkspaceSnapshot(slug,'../outside').success).toBe(false)
  const other = getAgentWorkspacePath('blocked')
  writeFileSync(join(other,'snapshots'),'blocked')
  mkdirSync(join(other,'skills/a'), { recursive:true })
  const kept = join(other,'skills/a/SKILL.md')
  writeFileSync(kept,'kept')
  expect(()=>deleteWorkspaceSkill('blocked','a')).toThrow()
  expect(readFileSync(kept,'utf8')).toBe('kept')
})

test('同毫秒写满自动快照时按写入顺序淘汰，保留并恢复删除前原件', () => {
  const slug = 'same-time'
  const dir = join(getWorkspaceSkillsDir(slug), 'example')
  const file = join(dir, 'SKILL.md')
  mkdirSync(dir)
  writeFileSync(file, 'original')
  const now = Date.now
  const time = now()
  try {
    Date.now = () => time
    const first = createWorkspaceSnapshot(slug, { triggeredBy: 'pre-update', description: '配置' })
    deleteWorkspaceSkill(slug, 'example')
    const target = listWorkspaceSnapshots(slug).find(item => item.description.includes('example'))!
    const retained = [target.id]
    for (let i = 0; i < 49; i++) retained.push(createWorkspaceSnapshot(slug, { triggeredBy: 'auto' }).id)
    const ids = listWorkspaceSnapshots(slug).map(item => item.id)
    expect(ids).not.toContain(first.id)
    expect(ids).toEqual(retained.reverse())
    expect(restoreWorkspaceSnapshot(slug, target.id).success).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('original')
    expect(listWorkspaceSnapshots(slug).map(item => item.id)).toContain(target.id)
  } finally { Date.now = now }
})

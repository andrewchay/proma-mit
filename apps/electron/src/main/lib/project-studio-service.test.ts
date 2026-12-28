import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { StudioDomain } from '@gravitas/shared'
import { bindProject, createKnowledgeBase, createSource, unbindProject, updateSource } from './knowledge-catalog-service'
import { closeKnowledgeIndexStore, indexSource } from './knowledge-index-service'
import { closeProjectDb, createProject, createTask, createTaskStatus, deleteProject, getProjectDb, initProjectDb, listTasks, updateProject, updateTask } from './project-sqlite-store'
import { readStudioSource, studioAgenda, studioApps, studioLibrary } from './project-studio-service'

const dir = mkdtempSync(join(tmpdir(), 'studio-resources-'))
const previous = process.env.PROMA_TEST_CONFIG_DIR
beforeAll(async () => {
  process.env.PROMA_TEST_CONFIG_DIR = dir
  await initProjectDb()
})
afterAll(async () => {
  await closeKnowledgeIndexStore()
  closeProjectDb()
  if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = previous
  rmSync(dir, { recursive: true, force: true })
})
const project = () => createProject({ title: '同名项目', description: '' }).id

test('项目索引只读精确关联，查到后撤权、停用、缩小目录或原件换版均不可读', async () => {
  const projectId = project()
  const other = project()
  const root = mkdtempSync(join(dir, 'vault-'))
  const path = join(root, 'quote.md')
  writeFileSync(path, '# Quote\n\nbudget 120')
  const source = createSource({ type: 'vault', name: '报价', locator: root })
  const knowledgeBaseId = createKnowledgeBase({ name: '甲', sourceIds: [source.id] }).id
  const binding = { projectId, knowledgeBaseId }
  bindProject(binding)
  const index = () => indexSource({ sourceId: source.id, sourceType: 'vault' })
  expect((await index()).ok).toBe(true)
  const search = (id = projectId) => studioLibrary({ kind: 'search', query: 'budget', projectId: id })
  expect(await search(other)).toEqual([])
  const browse = (id = projectId) => studioLibrary({ kind: 'browse', projectId: id })
  expect(await browse(other)).toEqual([])
  const item = (await browse())[0]!
  expect(item.text).toBe('')
  expect(item.location).toContain('quote.md')
  expect((await studioLibrary({ ...item, projectId, kind: 'read' }))[0]?.text).toContain('120')
  const hit = (await search())[0]!
  const read = (id = projectId) => studioLibrary({ ...hit, kind: 'read', projectId: id })
  expect((await read())[0]?.text).toContain('120')
  await expect(read(other)).rejects.toThrow()
  const pending = read()
  unbindProject(binding)
  await expect(pending).rejects.toThrow()
  expect(await browse()).toEqual([])
  bindProject(binding)
  for (const patch of [{ enabled: false }, { enabled: true, scopePath: 'other' }, { scopePath: '', excludePatterns: ['quote.md'] }]) {
    updateSource(source.id, patch)
    await expect(read()).rejects.toThrow()
    expect(await search()).toEqual([])
    expect(await browse()).toEqual([])
  }
  updateSource(source.id, { excludePatterns: [] })
  writeFileSync(path, '# Quote\n\nbudget 150')
  await expect(read()).rejects.toThrow()
  expect(await search()).toEqual([])
  await index()
  await expect(read()).rejects.toThrow()
  expect((await search())[0]?.text).toContain('150')
  rmSync(path)
  expect(await search()).toEqual([])
})

test('固定幂等、删除项目清理，开关变化立即过滤且拒绝未发布入口', () => {
  const projectId = project()
  const pin = (domain: StudioDomain, pinned = true) => studioApps({ projectId, kind: 'pin', domain, pinned }, () => true)
  const list = (id: string) => studioApps({ projectId: id, kind: 'list' }, () => false)
  expect(pin('research')).toEqual(['research'])
  pin('new-media')
  expect(pin('new-media')).toEqual(['new-media', 'research'])
  expect(list(projectId)).toEqual(['new-media'])
  expect(list(project())).toEqual([])
  expect(() => pin('toString' as StudioDomain)).toThrow()
  expect(() => studioApps({ projectId, kind: 'open', domain: 'research' }, () => false)).toThrow()
  pin('new-media', false)
  expect(list(projectId)).toEqual([])
  deleteProject(projectId)
  expect(getProjectDb().prepare('SELECT * FROM project_app_pins WHERE project_id=?').all(projectId)).toEqual([])
  expect(() => list(projectId)).toThrow()
})

test('手动记录沿用本机待办。日程包含子任务，按时间排序，自定义终态退出', () => {
  const projectId = project()
  studioApps({ projectId, kind: 'note', domain: 'new-media', text: '核对样片', dueDate: 500 }, () => false)
  const task = listTasks(projectId)[0]!
  expect(task.assignee?.userId).toBe('local-user')
  const sub = createTask(projectId, { title: '前置', parentId: task.id, description: '', dueDate: 300 })
  createTask(project(), { title: '另一个项目', description: '', dueDate: 200 })
  expect(studioAgenda(projectId).map(d => d.id)).toEqual([sub.id, task.id])
  const final = createTaskStatus(projectId, { name: '关闭', stateGroup: 'completed' })
  updateTask(sub.id, { status: final.id })
  expect(studioAgenda(projectId).map(d => d.id)).toEqual([task.id])
  updateProject(projectId, { archivedAt: Date.now() })
  expect(() => studioAgenda(projectId)).toThrow()
  expect(() => studioApps({ projectId, kind: 'note', domain: 'new-media', text: '遗漏' }, () => false)).toThrow()
  expect(listTasks(projectId)).toHaveLength(1)
})

test('看板只按主进程当前任务构造汇总，切换版本不能沿用旧摘要', async () => {
  const projectId=project()
  const {studioBoardMetrics}=await import('@gravitas/shared')
  const request={kind:'board' as const,projectId,workspaceId:'w',expected:studioBoardMetrics([],[]).text}
  const read=()=>readStudioSource(request,()=>false)
  expect((await read()).text).toBe(request.expected)
  createTask(projectId,{title:'隐藏的任务标题',description:'个人说明'})
  await expect(read()).rejects.toThrow('看板已变化')
  request.expected=studioBoardMetrics(listTasks(projectId),[]).text
  expect((await read()).text).not.toContain('隐藏的任务标题')
  request.expected='任意正文'
  await expect(read()).rejects.toThrow()
})

test('Owner 按项目授权与原件同时核对冻结回执，跨库同源不得沿用已解绑回执',async()=>{
  const {currentKnowledgeVersion,knowledgeVersionChanges}=await import('./project-owner-knowledge-impact')
  const projectId=project()
  const root=mkdtempSync(join(dir,'sources-'))
  const path=join(root,'summary.md')
  writeFileSync(path,'# Report\n\norders 51/75')
  const source=createSource({type:'vault',name:'月报',locator:root})
  const a=createKnowledgeBase({name:'一',sourceIds:[source.id]})
  const b=createKnowledgeBase({name:'二',sourceIds:[source.id]})
  const binding={projectId,knowledgeBaseId:a.id}
  bindProject(binding)
  await indexSource({sourceId:source.id,sourceType:'vault'})
  const hit=(await studioLibrary({kind:'search',query:'orders',projectId}))[0]!
  const receipt={sourceId:source.id,documentId:hit.documentId,contentHash:hit.contentHash,stepKey:'detail'}
  const impact=()=>knowledgeVersionChanges([receipt],[{key:'total',dependencies:['detail']},{key:'other',dependencies:[]}],currentKnowledgeVersion(projectId))
  expect(impact().size).toBe(0)
  writeFileSync(path,'# Report\n\norders 51/79')
  expect([...impact().keys()].sort()).toEqual(['detail','total'])
  writeFileSync(path,'# Report\n\norders 51/75')
  expect(impact().size).toBe(0)
  bindProject({projectId,knowledgeBaseId:b.id})
  unbindProject(binding)
  expect(impact().size).toBe(2)
})

test('旧月报仍留在索引时按新表业务键复算，重扫后旧回执仍不可用',async()=>{
  const {checkIndex}=await import('../../../../../scripts/stable-qa/history.mjs')
  const root=mkdtempSync(join(dir,'joint-'))
  const id=project()
  const events:unknown[]=[]
  const record=(value:unknown)=>events.push(value)
  await checkIndex(root,id,record)
  await checkIndex(root,id,record)
  expect(events).toContainEqual(expect.objectContaining({q21:'reindexed',stale:true}))
})

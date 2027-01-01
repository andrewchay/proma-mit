import { afterAll, beforeAll, expect, test } from 'bun:test'
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { initProjectDb, closeProjectDb, createProject } from './project-sqlite-store'
import { bindWorkspaceToProject, unbindWorkspaceFromProject } from './project-workspace-bindings'
import { studioMaterials } from './project-materials'

const dir = realpathSync(mkdtempSync(join(tmpdir(),'materials-test-')))
const config = join(dir,'config')
const root = join(dir,'repo')
const base = join(config,'agent-workspaces','demo')
const workspaceId = randomUUID()
const previous = process.env.PROMA_TEST_CONFIG_DIR
const session = randomUUID(), archived = randomUUID(), foreign = randomUUID(), orphan = randomUUID()
const attached = join(dir,'attachment.md')
const file = (path: string, content = 'local') => writeFileSync(path, content)
const list = (local = false) => studioMaterials({projectId,kind:'list',local}, () => {})
const preview = (id: string, project = projectId) => studioMaterials({projectId:project,kind:'preview',id},()=>{})
let projectId: string, other: string

beforeAll(async () => {
  process.env.PROMA_TEST_CONFIG_DIR = config
  for (const folder of [root, join(root,'omit'), ...[session,archived,foreign,orphan,'workspace-files'].map(s=>join(base,s))]) mkdirSync(folder,{recursive:true})
  await initProjectDb()
  projectId = createProject({ title:'甲', description:'' }).id
  other = createProject({ title:'乙', description:'' }).id
  file(join(config,'agent-workspaces.json'),JSON.stringify({version:2,workspaces:[{id:workspaceId,name:'项目',slug:'demo',rootPath:root}]}))
  file(join(config,'agent-sessions.json'),JSON.stringify({version:1,sessions:[session,archived,foreign,orphan].map(id=>({
    id, workspaceId, archived:id===archived, projectId:id===orphan?undefined:id===foreign?other:projectId,
    attachedFiles:id===session?[attached]:[], updatedAt:1, createdAt:1,
  }))}))
  for (const id of [projectId,other]) expect(bindWorkspaceToProject(id,workspaceId)).toBeTruthy()
  file(join(base,session,'one.md'),'only in A')
  file(join(base,archived,'one.md'),'archived')
  file(join(base,foreign,'foreign.md'))
  file(join(base,orphan,'orphan.md'))
  file(join(base,'workspace-files','shared.csv'))
  file(attached)
  file(join(root,'output.md'))
  file(join(root,'untracked.md'))
  file(join(root,'.env'))
  file(join(root,'omit','private.md'))
  file(join(root,'.gravitasignore'),'omit')
  symlinkSync(join(base,foreign),join(base,session,'escape'))
  symlinkSync(attached,join(base,session,'link.md'))
  linkSync(join(base,foreign,'foreign.md'),join(base,session,'hard.md'))
  const event = { type:'settled', id:'write', sessionId:session, postHash:'a'.repeat(64), status:'ok',
    tool:'write', bootId:'qa', createdAt:new Date().toISOString() }
  file(join(config,'file-mutations.jsonl'),[join(root,'output.md'),join(root,'omit','private.md'),join(base,foreign,'foreign.md')]
    .map(path=>JSON.stringify({...event,path})).join('\n'))
})
afterAll(() => {
  closeProjectDb()
  if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = previous
  rmSync(dir,{recursive:true,force:true})
})

test('同名归档、附件、共享文件、写入记录，隔离其他项目、未归属、隐藏、忽略和链接', async () => {
  const {rows} = await list()
  expect(rows.map(r=>r.location).sort()).toEqual(['attachment.md','one.md','one.md','output.md','shared.csv'])
  expect(rows.filter(r=>r.confirmedWrite).map(r=>r.location)).toEqual(['output.md'])
  expect(JSON.stringify(rows)).not.toContain(dir)
  expect(JSON.stringify(rows)).not.toContain('only in A')
  expect((await preview(rows.find(r=>r.archived)!.id)).preview).toBe('archived')
  const active=rows.find(r=>r.location==='one.md'&&!r.archived)!
  expect((await preview(active.id)).preview).toBe('only in A')
  await expect(preview(active.id,other)).rejects.toThrow()
  await expect(preview('../../private')).rejects.toThrow()
  const all = await list(true)
  expect(all.rows.filter(r=>r.location==='output.md')).toHaveLength(1)
  expect(all.rows.filter(r=>r.kind==='local').map(r=>r.location)).toEqual(['untracked.md'])
  let revealed = ''
  await studioMaterials({projectId,kind:'reveal',id:active.id},p=>{revealed=p})
  expect(revealed).toBe(join(base,session,'one.md'))
})

test('读取前核对新忽略规则、原件替换、归属和解绑', async () => {
  const {rows}=await list()
  const byName=(name:string)=>rows.find(r=>r.location===name)!.id
  file(join(root,'.gravitasignore'),'omit\noutput.md')
  await expect(preview(byName('output.md'))).rejects.toThrow()
  file(attached,'new version')
  await expect(preview(byName('attachment.md'))).rejects.toThrow()
  const source=join(base,archived,'one.md')
  rmSync(source)
  symlinkSync(attached,source)
  await expect(preview(rows.find(r=>r.archived)!.id)).rejects.toThrow()
  const shared=byName('shared.csv')
  unbindWorkspaceFromProject(projectId,workspaceId)
  await expect(preview(shared)).rejects.toThrow()
  expect((await list()).rows).toHaveLength(0)
})

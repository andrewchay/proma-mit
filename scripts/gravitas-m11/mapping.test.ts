import { test, expect } from 'bun:test'
import { Database } from 'bun:sqlite'
import { stage, preview } from './mapping'
const mapping = [{ projectId:'p', workspaceId:'w', title:'项目' }]
const root = { id:'a', workspaceId:'w', title:'a', createdAt:1, updatedAt:2 }
const child = { ...root, id:'b', rootSessionId:'a', parentSessionId:'a', archived:true }
const inv = { sessions:[root,child,{...root,id:'c'}], readable:new Set(['a','b']), workspaces:[{id:'w'}] }
function snapshot() {
  const db = new Database()
  db.exec(`CREATE TABLE projects(id TEXT PRIMARY KEY,title,description,status,created_at,updated_at);
    CREATE TABLE task_statuses(project_id,id,name,state_group,position,is_builtin,is_default,created_at);
    CREATE TABLE project_workspace_bindings(project_id,workspace_id,created_at)`)
  const data=db.serialize()
  db.close()
  return data
}
test('新建一份项目和绑定，保留原索引、归档与父子关系，重复演练不得叠加',()=>{
  const base=snapshot()
  const result=stage(base,inv,mapping,1)
  expect(result.changed.size).toBe(2)
  expect(result.held).toEqual(['c'])
  expect(result.sessions[1]).toEqual({...child,projectId:'p',knowledgeScopeMode:'none'})
  expect(result.sessions[2]).toEqual(inv.sessions[2]!)
  expect(Database.deserialize(base).query('select * from projects').all()).toEqual([])
  const db=Database.deserialize(result.database)
  expect(db.query('select * from project_workspace_bindings').values()).toEqual([['p','w',1]])
  expect(db.query('select count(*) from task_statuses').values()).toEqual([[6]])
  db.close()
  expect(()=>stage(result.database,inv,mapping,2)).toThrow('项目已存在')
  expect(()=>stage(result.database,inv,[{...mapping[0]!,projectId:'other',title:'other'}],2)).toThrow('已有绑定')
})
test('会话树部分缺失、跨空间或受保护时整组保留',()=>{
  const readable=new Set(['a','b','c'])
  for (const item of [{...child,ownerReadOnly:true},{...child,workspaceId:'x'},{...child,goalId:'goal'},{...child,projectId:'other'}]) {
    expect([...preview({...inv,readable,sessions:[root,item,inv.sessions[2]!]},mapping).changed.keys()]).toEqual(['c'])
  }
  expect(()=>preview({...inv,readable:new Set(['a'])},mapping)).toThrow('主会话')
})
test('重复目录、项目或空选择拒绝写入',()=>{
  expect(()=>preview({...inv,workspaces:[{id:'w',rootPath:'root'},{id:'x',rootPath:'root'}]},mapping)).toThrow('歧义')
  expect(()=>preview(inv,[])).toThrow()
  expect(()=>preview(inv,[...mapping,...mapping])).toThrow()
})

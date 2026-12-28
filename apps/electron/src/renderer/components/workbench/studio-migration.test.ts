import {test,expect} from 'bun:test'
import {readFileSync} from 'node:fs'
import {directory} from '../../atoms/settings-directory'
import {coverage,filterMigration,migrationRows,routes} from './studio-migration'

const rows=migrationRows(readFileSync(new URL('../../../../../../docs/plans/gravitas-2/Gravitas-2.0-Migration.md',import.meta.url),'utf8'))
test('68 项对应唯一编号和旧名，原型覆盖不计作业务完成率',()=>{
  expect(rows.map(r=>r.id)).toEqual(Array.from({length:68},(_,i)=>i+1))
  expect(new Set(rows.map(r=>r.name)).size).toBe(68)
  expect(coverage.map(level=>filterMigration(rows,'',level).length)).toEqual([68,13,41,14])
  expect(rows.map(r=>r.id)).toEqual(Object.keys(routes).map(Number))
})
test('每项映射有效，原编辑器无重复，隐藏目标不恢复导航',()=>{
  const tabs=new Set(directory.map(row=>row[0]))
  for(const row of rows) {
    expect(row.route).toBeDefined()
    if(row.route && 'settings' in row.route) {
      const ids=row.route.settings
      expect(ids.length).toBeGreaterThan(0)
      expect(new Set(ids).size).toBe(ids.length)
      for(const id of ids)expect(tabs.has(id)).toBe(true)
    }
    if(row.route && 'hidden' in row.route)expect(row.decision).toBe('保持隐藏')
  }
  expect(routes[67]).toEqual({hidden:true})
  expect(routes[44]).toEqual({settings:['mcp']})
  expect(routes[24]).toEqual({project:'domains',domain:'new-media'})
})
test('支持全角旧名、验收条件和交叉筛选',()=>{
  expect(filterMigration(rows,'ＭＣＰ 服务器','全部').map(r=>r.id)).toContain(44)
  expect(filterMigration(rows,'不擅自发送','局部').map(r=>r.id)).toEqual([1])
  expect(filterMigration(rows,'不擅自发送','流程')).toEqual([])
})

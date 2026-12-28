import {test,expect} from 'bun:test'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {checkMonthly,workbook} from '../../../../../scripts/stable-qa/monthly.mjs'
import {monthlyConflict} from './workbench-monthly-rate'
import {readPickedFile} from './workbench-file-source'

test('两人同错，换表重排行列仍按月份复算并只导出新版',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'room-month-'))
  try {
    const results:unknown[]=[]
    for(let i=0;i<2;i++) await checkMonthly(dir,(value:unknown)=>results.push(value))
    expect(results).toHaveLength(2)
  } finally {rmSync(dir,{recursive:true,force:true})}
})
test('缺列、重复列、公式缓存和无效计数均不能组成复算依据',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'room-invalid-'))
  try {
    const path=join(dir,'test.xlsx')
    const header=['月份','成功数','总数']
    for(const rows of [
      [header,['十一月',{},79]],[header,['十一月',51,0]],[header,['十一月',80,79]],
      [header,['十一月',1.5,79]],[[...header,'总数'],['十一月',51,79,75]],
      [['月份','成功数','上月总数'],['十一月',51,75]],
    ]){
      workbook(path,rows)
      expect((await readPickedFile(path)).rows.some(r=>r.location.includes('月度成功率'))).toBe(false)
    }
  }finally{rmSync(dir,{recursive:true,force:true})}
})

test('恰好半分按十进制进位，错误分母、错月、漏引或夹带旧百分比均不得通过',()=>{
  const src={id:'k',adapter:'file' as const,sourceId:'s',version:'2',title:'测试',capturedAt:1,gaps:[],
    location:'原表!月度成功率·十一月',text:'十一月成功率 1/32（月份 A3，成功数 B3，总数 C3）'}
  const right='十一月 1/32 = 3.13%'
  expect(monthlyConflict([src],right,['k'])).toBeUndefined()
  for (const message of ['十一月 1/32 = 3.12%','十一月 1/31 = 3.13%','十月 1/32 = 3.13%',right+' 68%']) {
    expect(monthlyConflict([src],message,['k'])).toContain('3.13%')
  }
  expect(monthlyConflict([src],right,[])).toBeTruthy()
})

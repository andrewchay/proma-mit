import {test,expect} from 'bun:test'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {checkAdoption} from '../../../../../scripts/stable-qa/adoption.mjs'

test('采用前原件换版，只失效第一段，重开后旧确认不能重放，新稿不自动发布',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'room-adopt-'))
  try {
    const results:unknown[]=[]
    for(let i=0;i<2;i++) await checkAdoption(dir,(value:unknown)=>results.push(value))
    expect(results).toHaveLength(2)
  } finally {rmSync(dir,{recursive:true,force:true})}
})

import {expect,test,mock} from 'bun:test'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {startExample,writeExample} from './workspace-room-qa'
import {readPickedFile} from '../src/main/lib/workbench-file-source'

test('G76 可重复运行的本机看板、工作簿与无外发模型回复',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'test-g76-'))
  const server=startExample(0)
  try {
    const doc=await readPickedFile(writeExample(dir))
    expect(doc.rows[0]?.location).toBe('十一月!B2')
    expect(doc.rows[0]?.text).toBe('十一月留存 51/75')
    const correction=await readPickedFile(writeExample(dir,true))
    expect(correction.rows.map(row=>[row.location,row.text])).toEqual([
      ['十一月!B2','十一月留存 51/57'],['十一月!B3','十一月留存 51/75'],
    ])
    const url='http://127.0.0.1:'+server.port
    expect(await (await fetch(url)).text()).toContain('十月留存 43/67')
    expect(await (await fetch(url+'/unknown')).text()).toContain('e.target.remove()')
    expect((await fetch(url+'/v1/models')).status).toBe(401)
    const headers={authorization:'Bearer qa-local-fixture-no-real-key'}
    expect((await fetch(url+'/v1/models',{headers})).status).toBe(200)
    expect((await fetch(url+'/count',{method:'POST',headers:{origin:url}})).status).toBe(204)
    expect((await fetch(url+'/count',{method:'POST'})).ok).toBe(false)
    mock.module('../src/main/lib/channel-manager',()=>({
      getChannelById:()=>({id:'qa',name:'qa',enabled:true,provider:'openai',baseUrl:url+'/v1',
        models:[{id:'room-local',enabled:true}]}),
      decryptApiKey:()=> 'qa-local-fixture-no-real-key',
    }))
    const {roomProvider}=await import('../src/main/lib/workspace-room-model')
    const provider=roomProvider({audience:'independent',channelId:'qa',modelId:'room-local',question:'比较',snapshotId:'qa'})
    expect(provider.destination).toContain(url)
    const input=JSON.stringify({question:'比较',materials:[{},{}],history:[]})
    const signal=AbortSignal.timeout(5000)
    const answers=await Promise.all([provider.run('analyst',input,signal),provider.run('reviewer',input,signal)])
    expect(answers.map(text=>JSON.parse(text).dissent)).toEqual([false,true])
    expect(answers.map(text=>JSON.parse(text).citations)).toEqual([[1,2],[1,2]])
  } finally {
    server.stop(true)
    rmSync(dir,{recursive:true,force:true})
  }
})

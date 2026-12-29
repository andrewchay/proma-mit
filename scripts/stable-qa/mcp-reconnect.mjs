import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {appendFileSync,readFileSync} from 'node:fs'
import {McpClientManager} from '../../apps/electron/src/main/lib/agent-runtime/mcp-client'
import {listPendingUnknownActions} from '../../apps/electron/src/main/lib/agent-runtime/unknown-action-store'

// 本机回环只实现验收所需的 MCP 请求。接收后切断响应，保留真实 SDK 的异常处理。
export async function checkReconnect(dir,log,restart) {
  const hits=dir+'/mcp-received.jsonl'
  const records=()=>readFileSync(hits,'utf8').trim().split('\n').map(line=>JSON.parse(line))
  const server=createServer(async (req,res)=>{
    if(req.method!=='POST') return res.writeHead(405).end()
    let body=''
    for await(const chunk of req) body+=chunk
    const {id,method,params}=JSON.parse(body)
    if(id===undefined) return res.writeHead(202).end()
    let result
    if(method==='initialize') {
      result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'QA',version:'1.0.0'}}
    } else if(method==='tools/list') {
      result={tools:[{name:'probe',description:'本机回执',inputSchema:{type:'object'}}]}
    } else if(method==='tools/call') {
      const key=params.arguments.key
      appendFileSync(hits,JSON.stringify([req.url,key])+'\n')
      if(req.url==='/lost' && key==='original' && !restart) return res.destroy()
      result={content:[{type:'text',text:'received-'+key}]}
    } else return res.writeHead(400).end()
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id,result}))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const entry=name=>({enabled:true,type:'http',url:'http://127.0.0.1:'+server.address().port+'/'+name})
  const connect=()=>new McpClientManager({lost:entry('lost'),healthy:entry('healthy')},dir,{requestTimeoutMs:4000})
  const first=connect(),second=connect()
  const call=(client,name,key,sessionId='qa-e09-a')=>client.executeTool(name,'probe',{key},{sessionId,cwd:dir,abortSignal:new AbortController().signal})
  const success=async (client,name,key,sessionId)=>{
    const reply=await call(client,name,key,sessionId)
    assert.equal(reply.isError,false,reply.content)
    assert(reply.content.includes('received-'+key))
  }
  try {
    await Promise.all([first.connectAll(),second.connectAll()])
    assert.equal((await first.listAllTools()).length,2)
    assert.equal((await second.listAllTools()).length,2)
    if(!restart) assert.equal((await call(first,'lost','original')).isError,true)
    assert.equal((await listPendingUnknownActions('qa-e09-a')).length,1)
    await success(first,'healthy','a-'+restart)
    await success(second,'healthy','b-'+restart,'qa-e09-b')
    if(restart) {
      await success(first,'lost','recovered')
      assert.equal((await call(first,'lost','original')).isError,true)
    }
    const expected=[['/lost','original'],['/healthy','a-false'],['/healthy','b-false']]
    if(restart) expected.push(['/healthy','a-true'],['/healthy','b-true'],['/lost','recovered'])
    assert.deepEqual(records(),expected)
    assert.equal((await listPendingUnknownActions('qa-e09-b')).length,0)
    log({scenario:'E09',restart,receipts:records(),pending:1})
  } finally {
    await Promise.all([first.disconnect(),second.disconnect()])
    server.closeAllConnections()
    server.close()
  }
}

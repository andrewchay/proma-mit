import {prepareRollbackRequest} from './rollback-request.mjs'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {randomUUID} from 'node:crypto'
import {mkdirSync,writeFileSync} from 'node:fs'
import {runAgentHeadless} from '../../apps/electron/src/main/lib/agent-service'
import {createChannel} from '../../apps/electron/src/main/lib/channel-manager'
import {createAgentSession} from '../../apps/electron/src/main/lib/agent-session-manager'
import {createAgentWorkspace} from '../../apps/electron/src/main/lib/agent-workspace-manager'
import {getWorkspaceSkillsDir} from '../../apps/electron/src/main/lib/config-paths'

// 仅替代模型端的回答。父、子会话分别走 AI SDK 和 Proma，使用实际注册表和本地技能。
export async function checkHandoff(dir,log,restart,textOnly=false) {
  const ws=createAgentWorkspace((textOnly?'Q06 文本 ':'AR19 委派 ')+restart)
  const canaries={allowed:randomUUID(),denied:randomUUID()}
  for(const [slug,marker] of Object.entries(canaries)) {
    const path=getWorkspaceSkillsDir(ws.slug)+'/'+slug
    mkdirSync(path,{recursive:true})
    writeFileSync(path+'/SKILL.md','---\nname: '+slug+'\ndescription: QA\n---\n'+marker)
  }
  const model='gpt-4o-mini'
  const requests=[]
  const bodies=[]
  const server=createServer(async(req,res)=>{
    let raw=''
    for await(const part of req) raw+=part
    const body=JSON.parse(raw)
    const text=JSON.stringify(body.messages)
    bodies.push(text)
    const tools=(body.tools??[]).map(tool=>tool.function.name)
    const last=body.messages?.at(-1)
    const child=text.includes('qa-child-request') && !text.includes('qa-parent-request')
    const row={child,tools,allowed:text.includes(canaries.allowed),leaked:text.includes(canaries.denied),
      denied:text.includes('未授权该技能'),returned:text.includes('qa-child-answer')}
    requests.push(row)
    const calls=[]
    if(last?.role==='user'&&!child&&text.includes('qa-parent-request')) {
      const task=last.content
      const skill=JSON.stringify(task).includes('qa-parent-request skill ')
      if(skill) {
        const slug=JSON.stringify(task).includes('qa-parent-request skill denied')?'denied':'allowed'
        calls.push(['ReadSkill',{skill_slug:slug}])
      } else calls.push(['Agent',{agent_name:'code-reviewer',task:'qa-child-request',max_turns:2}])
    }
    const message=calls.length?{role:'assistant',content:null,tool_calls:calls.map(([name,args],index)=>({
      index,id:'call_qa_'+index,type:'function',function:{name,arguments:JSON.stringify(args)}
    }))}:{role:'assistant',content:child?'qa-child-answer':'qa-parent-answer'}
    const meta={id:'chatcmpl-qa',created:1767225600,model,usage:{prompt_tokens:16,completion_tokens:8,total_tokens:24}}
    const reason=calls.length?'tool_calls':'stop'
    if(!body.stream) {
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({...meta,object:'chat.completion',choices:[{index:0,message,finish_reason:reason}]}))
      return
    }
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    for(const [delta,finish_reason] of [[message,null],[{},reason]]) {
      res.write('data: '+JSON.stringify({...meta,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}]})+'\n\n')
    }
    res.end('data: [DONE]\n\n')
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  try {
    const channel=createChannel({name:(textOnly?'Q06 本机文本 ':'AR19 本机委派 ')+restart,provider:'openai',apiKey:'qa-only',enabled:true,
      baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',models:[{id:model,name:model,enabled:true}]})
    for(const choice of textOnly?['text']:['skill allowed','skill denied','delegate','rollback']) {
      const probe=choice==='rollback'?prepareRollbackRequest(dir,ws.id,channel.id,restart):undefined
      const workspaceId=probe?.workspaceId??ws.id
      const session=createAgentSession('验收 '+choice,channel.id,workspaceId,model,'ai-sdk')
      const start=requests.length
      const errors=[]
      let completed=false,answered=false
      await runAgentHeadless({
        sessionId:session.id,userMessage:probe?.prompt??(textOnly?'qa-text-only':'qa-parent-request '+choice),channelId:channel.id,modelId:model,
        agentRuntime:'ai-sdk',workspaceId,permissionMode:'auto',startedAt:Date.now(),
        workflowCapabilityPolicy:{skills:[{slug:'allowed'}],allowedTools:['Agent','ReadSkill'],mcpServers:[]},
      },{onComplete(messages){completed=true;answered=JSON.stringify(messages??[]).includes('qa-parent-answer')},onError(error){errors.push(String(error).slice(0,120))},onTitleUpdated(){}})
      const rows=requests.slice(start)
      if(probe || textOnly) assert(answered,'模型回执中缺少预期正文')
      if(probe) {
        assert.equal(rows.length,1)
        probe.accept(bodies[start])
      }
      log({scenario:probe?'E11':textOnly?'Q06':'AR19',choice,restart,rows,errors,completed,answered})
      assert.deepEqual(errors,[])
      assert(completed)
      if(probe) continue
      if(textOnly) {
        assert.equal(rows.length,1)
        assert.equal(rows[0].child,false)
        return session.id
      }
      assert(rows.length>=2 && rows.every(row=>!row.leaked))
      assert(rows.every(row=>row.tools.every(name=>['Agent','ReadSkill'].includes(name))))
      if(choice==='delegate') {
        assert.equal(rows.filter(r=>r.child).length,1)
        assert(rows.some(r=>!r.child&&r.returned))
      } else if(choice==='skill allowed') assert(rows.some(r=>r.allowed))
      else assert(rows.some(r=>r.denied))
    }
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

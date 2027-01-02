import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createAgentSession, updateAgentSessionMeta } from '../../apps/electron/src/main/lib/agent-session-manager'
import { createAgentWorkspace } from '../../apps/electron/src/main/lib/agent-workspace-manager'
import { createChannel } from '../../apps/electron/src/main/lib/channel-manager'
import { getConfigDir } from '../../apps/electron/src/main/lib/config-paths'
import { saveProjectOwnerGoalDraft } from '../../apps/electron/src/main/lib/project-owner-goal-service'
import { createAgentExecution, createProject, createTask, listAgentExecutionsByProject, updateTaskWithoutOwnerScheduleWake } from '../../apps/electron/src/main/lib/project-sqlite-store'
import { bindWorkspaceToProject } from '../../apps/electron/src/main/lib/project-workspace-bindings'
import { finishB2Rehearsal, reopenB2Rehearsal, startB2Rehearsal } from './b2-rehearsal.mjs'

export const fileName = 'B2 合成回款依据.csv'
const prompt = 'B2 续研样例。发票 1000，贷项 100，两次实收 600 和 300。请核对余额。'
const answer = 'B2 合成复算，余额 0。'
const modelId = 'gpt-4o-mini'

function fill(run, target, value) {
  return run('(()=>{const field='+target+';Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),"value").set.call(field,'+
    JSON.stringify(value)+');field.dispatchEvent(new Event("input",{bubbles:true}))})()')
}

function fixture(dir) {
  const folder = dir + '/b2-study'
  mkdirSync(folder)
  const root = realpathSync(folder)
  const projectId = createProject({ title:'Atlas Ledger B2 隔离试点', description:'' }).id
  const workspaceId = createAgentWorkspace('B2 隔离环境',root).id
  assert(bindWorkspaceToProject(projectId,workspaceId))
  const [primary, prior, unrelated] = ['B2 研究来源','B2 前期归档','待拒绝样本'].map(title =>
    createAgentSession(title,undefined,workspaceId,undefined,'ai-sdk').id)
  for (const sessionId of [primary,prior,unrelated]) updateAgentSessionMeta(sessionId,{ projectId })
  updateAgentSessionMeta(prior,{ archived:true })
  const task = createTask(projectId,{ title:'合成付款录入', description:'已完成的步骤', workspaceId })
  createTask(projectId,{ title:'人工核对贷项', description:'仍待核对的步骤', workspaceId })
  updateTaskWithoutOwnerScheduleWake(task.id,{ status:'completed' })
  createAgentExecution({ id:randomUUID(), projectId, entityType:'task', entityId:task.id,
    agentId:'b2-fixture', sessionId:primary, prompt:'', status:'completed' })
  const sessionFolder=getConfigDir()+'/agent-sessions'
  mkdirSync(sessionFolder,{recursive:true})
  writeFileSync(sessionFolder+'/'+prior+'.jsonl',JSON.stringify({type:'user',uuid:randomUUID(),parent_tool_use_id:null,
    message:{role:'user',content:[{type:'text',text:'B2 前期隔离记录'}]}})+'\n')
  const input = { objective:'复核 B2 分期到账与贷项冲抵', constraints:[], acceptanceCriteria:['保存可追溯的余额复算'] }
  saveProjectOwnerGoalDraft(projectId,0,input,undefined,{ recordManagementMessage:false })
  const file = root+'/'+fileName
  writeFileSync(file,'invoice,credit,payment_1,payment_2\n1000,100,600,300\n')
  appendFileSync(getConfigDir()+'/file-mutations.jsonl',JSON.stringify({ type:'settled', id:randomUUID(),sessionId:primary,
    tool:'write',status:'ok',path:file,postHash:'b'.repeat(64),createdAt:new Date().toISOString(),bootId:'B2' })+'\n')
  const result={ projectId, workspaceId, primary, prior, unrelated, input }
  writeFileSync(dir+'/b2-work.json',JSON.stringify(result))
  return result
}

async function research(payload, root, run, ready) {
  const requests = []
  const server = createServer(async (req,res) => {
    let raw=''
    for await (const chunk of req) raw += chunk
    requests.push(raw)
    const meta={id:'chatcmpl-b2',created:1767225600,model:modelId,object:'chat.completion.chunk',
      usage:{prompt_tokens:16,completion_tokens:8,total_tokens:24}}
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    for (const [delta,finish_reason] of [[{role:'assistant',content:answer},null],[{},'stop']]) {
      res.write('data: '+JSON.stringify({...meta,choices:[{index:0,delta,finish_reason}]})+'\n\n')
    }
    res.end('data: [DONE]\n\n')
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  try {
    const channel=createChannel({name:'B2 本机合成',provider:'openai',apiKey:'qa-only',enabled:true,
      baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',models:[{id:modelId,name:'B2 本机合成',enabled:true}]})
    const send={sessionId:payload.primary,workspaceId:payload.workspaceId,channelId:channel.id,modelId,agentRuntime:'ai-sdk',
      userMessage:prompt,disableTools:true,startedAt:Date.now()}
    await run('window.electronAPI.sendAgentMessage('+JSON.stringify(send)+')')
    await ready('window.electronAPI.getAgentSessionTranscript('+JSON.stringify(payload.primary)+').then(rows=>JSON.stringify(rows).includes('+JSON.stringify(answer)+'))','合成复算回执')
    assert.equal(requests.length,1)
    assert(requests[0].includes(prompt))
    writeFileSync(root+'/b2-model-requests','1')
  } finally { server.close() }
}

export async function checkB2Work(win, dir, restart, { run, ready, click }) {
  const scope=restart?JSON.parse(readFileSync(dir+'/b2-work.json','utf8')):fixture(dir)
  const web=win.webContents
  if (!restart) {
    startB2Rehearsal(dir,scope)
    const loaded = new Promise(resolve => web.once('did-finish-load',resolve))
    web.reload()
    await loaded
  } else {
    web.sendInputEvent({type:'keyDown',keyCode:'Escape'})
    web.sendInputEvent({type:'keyUp',keyCode:'Escape'})
  }
  const call = (kind, props={}) => run('window.electronAPI.paa.project.studioHistoryWork('+JSON.stringify({
    projectId:scope.projectId,workspaceId:scope.workspaceId,kind,...props,
  })+')')
  const card = 'document.querySelector('+JSON.stringify('section[data-project-id="'+scope.projectId+'"]')+')'
  const detail='document.querySelector("[data-historical-work]")'
  const preview=detail+'?.querySelector("pre")?.textContent'
  const title='B2 回款复算'
  const issue='复核第二笔回款的证明'
  let began
  let restoreMs
  await click('Gravitas 首页')
  if (!restart) {
    await click('全部项目')
    await ready(card,'B2 项目')
    assert(!await run(card+'?.innerText.includes("打开上次 Work")'))
    began=Date.now()
    await click('继续工作',card)
    await click('项目工作')
    assert.equal((await call('linked-source',{ sessionId:scope.primary })).source,undefined)
    await click('查找历史候选')
    const row=id=>'document.querySelector('+JSON.stringify('[data-history-candidate="'+id+'"] input')+')'
    await ready(row(scope.primary),'B2 主候选')
    await run(row(scope.unrelated)+'.click()')
    await click('拒绝所选候选')
    await click('查找历史候选')
    await ready(row(scope.primary),'B2 拒绝后剩余候选')
    await run(row(scope.primary)+'.click()')
    const name='[...document.querySelectorAll("label")].find(label=>label.textContent.trim()==="工作名称")?.querySelector("input")'
    await ready(name,'工作名称')
    await fill(run,name,title)
    await click('确认历史工作')
    await ready(detail+'?.innerText.includes('+JSON.stringify(title)+')','已确认 B2 Work')
    const confirmed=await call('list')
    const work=confirmed.works[0]
    assert.equal(confirmed.works.length,1)
    assert.deepEqual(work.sources.map(source=>source.sessionId),[scope.primary])
    assert.deepEqual(confirmed.rejected,[scope.unrelated])
    await click('查找历史候选')
    await ready(row(scope.prior)+' && !'+row(scope.prior)+'.disabled','可关联前期归档')
    await run(row(scope.prior)+'.click()')
    await click('关联到当前工作')
    await ready(detail+'?.innerText.includes("B2 前期归档")','已在原 B2 Work 关联归档')
    const linked=await call('list')
    assert.equal(linked.works.length,1)
    assert.equal(linked.works[0].id,work.id)
    assert.deepEqual(new Set(linked.works[0].sources.map(source=>source.sessionId)),new Set([scope.primary,scope.prior]))
    const repeat=await call('confirm',{title,sessionIds:[scope.primary,scope.prior],requestId:randomUUID()})
    assert.equal(repeat.focusedWorkId,work.id)
    const goal='[...'+detail+'.querySelectorAll("label")].find(label=>label.textContent.includes("项目目标"))?.querySelector("input")'
    await ready(goal,'B2 目标')
    await run(goal+'.click()')
    const taskList='document.querySelector('+JSON.stringify('[aria-label="关联现有任务"]')+')'
    await ready(taskList,'B2 任务关联')
    await run(taskList+'.querySelector("summary").click()')
    for (const title of ['合成付款录入','人工核对贷项']) {
      await run('[...'+taskList+'.querySelectorAll("label")].find(label=>label.textContent.trim()==='+JSON.stringify(title)+').querySelector("input").click()')
    }
    await fill(run,detail+'.querySelector("textarea")',issue)
    await click('保存目标与问题')
    await ready(detail+'?.innerText.includes("复核 B2 分期到账与贷项冲抵")','已保存 B2 目标')
    await ready(detail+'?.innerText.includes("已完成 1/2") && '+detail+'?.innerText.includes("人工记录问题")','显式任务与执行记录去重，问题保留人工来源')
    // 以过期版本提交修改：保留双方提案，等待人工在重开后选择。
    const stale=await call('review',{ workId:work.id, revision:2, issue:'过期提案：修改待解决问题', goalIds:[], requestId:randomUUID() })
    const conflicted=stale.works.find(item=>item.id===work.id)
    assert.equal(conflicted.conflicts.length,1)
    assert.equal(conflicted.issue,issue)
    assert.equal(conflicted.conflicts[0].baseRevision,2)
    assert.equal(conflicted.conflicts[0].currentRevision,3)
    assert(conflicted.conflicts[0].changedFields.includes('issue'))
    saveProjectOwnerGoalDraft(scope.projectId,1,{...scope.input,objective:'完成 B2 合成回款复算'},undefined,{recordManagementMessage:false})
    await click(fileName,detail)
    await ready(preview+'?.includes("1000,100,600,300")','B2 原件预览')
    await click('继续来源会话',detail)
    await ready('document.querySelector('+JSON.stringify('[data-studio-session="'+scope.primary+'"]')+')','继续 B2 来源')
    await research(scope,dir,run,ready)
    await click('完整对话')
    const standalone='document.querySelector(".gv-session [aria-label=返回来源工作]")'
    await ready(standalone,'完整对话返回来源')
    await run(standalone+'.click()')
    await ready(detail+'?.getAttribute("data-historical-work")==='+JSON.stringify(work.id),'返回 B2 Work')
    await ready(preview+'?.includes("1000,100,600,300")','完整对话回跳后恢复原预览')
    await click('查看归档来源',detail)
    await ready('document.querySelector("[aria-label=归档预览]")?.innerText.includes("B2 前期隔离记录")','B2 归档来源')
    await click('返回来源工作')
    await ready(detail+'?.getAttribute("data-historical-work")==='+JSON.stringify(work.id),'归档回跳到原 Work')
    writeFileSync(dir+'/b2-work-id',work.id)
  } else {
    const workId=readFileSync(dir+'/b2-work-id','utf8')
    const ensureRestored=async () => {
      await ready(detail+'?.getAttribute("data-historical-work")==='+JSON.stringify(workId),'恢复同一个 B2 Work')
      await ready(preview+'?.includes("1000,100,600,300")','恢复上次核对原件')
    }
    const homeStart=performance.now()
    const recent='document.querySelector('+JSON.stringify('[aria-label="上次打开的 Work"]')+')'
    await ready(recent+'?.innerText.includes("B2 回款复算")','首页显示上次打开的 B2 Work')
    await click('打开上次 Work',recent)
    await ensureRestored()
    await ready(detail+'?.innerText.includes("待解决冲突")','重开显示待解决冲突')
    await ready(detail+'?.innerText.includes("待解决问题提案：过期提案：修改待解决问题")','冲突保留过期提案内容')
    await ready(detail+'.querySelector("textarea").value==='+JSON.stringify(issue),'当前版本的问题内容未被覆盖')
    const homeMs=Math.round(performance.now()-homeStart)
    web.sendInputEvent({type:'keyDown',keyCode:'Escape'})
    web.sendInputEvent({type:'keyUp',keyCode:'Escape'})
    await ready('!document.querySelector("[role=dialog]")','关闭首页恢复的 Work')
    await click('Gravitas 首页')
    await click('全部项目')
    await ready(card,'B2 项目')
    began=Date.now()
    const projectStart=performance.now()
    await ready(card+'?.innerText.includes("打开上次 Work")','项目卡片显示恢复入口')
    await click('打开上次 Work',card)
    await ensureRestored()
    restoreMs={ home:homeMs, project:Math.round(performance.now()-projectStart) }
    assert(restoreMs.home<30_000 && restoreMs.project<30_000,'从首页和项目卡片恢复均在 30 秒内')
    web.sendInputEvent({type:'keyDown',keyCode:'Escape'})
    web.sendInputEvent({type:'keyUp',keyCode:'Escape'})
    await ready('!document.querySelector("[role=dialog]")','从项目卡片恢复后关闭 Work')
    await click('Gravitas 首页')
    await click('会话与工具')
    const filter='document.querySelector('+JSON.stringify('[aria-label="筛选项目与会话"]')+')'
    await ready(filter,'会话与工具的筛选入口')
    await fill(run,filter,'Atlas Ledger B2 隔离试点')
    const sessionRow='document.querySelector('+JSON.stringify('[data-resume-session="'+scope.primary+'"]')+')'
    await ready(sessionRow,'用历史来源会话进入 B2')
    const sessionStart=performance.now()
    await run(sessionRow+'.click()')
    await ready('document.querySelector('+JSON.stringify('[data-studio-session="'+scope.primary+'"]')+')','会话与工具进入项目会话')
    const projectChat='document.querySelector('+JSON.stringify('[aria-label="项目对话"]')+')'
    await click('查看关联 Work',projectChat)
    await ensureRestored()
    restoreMs.session=Math.round(performance.now()-sessionStart)
    assert(restoreMs.session<30_000,'从会话与工具恢复 Work 在 30 秒内')
    await ready(detail+'?.getAttribute("data-historical-work")==='+JSON.stringify(workId),'重开同一 B2 Work')
    assert(await run(detail+'.querySelector("textarea").value==='+JSON.stringify(issue)))
    assert(await run(detail+'.innerText.includes("完成 B2 合成回款复算")'))
    await ready(detail+'?.innerText.includes("已完成 1/2") && '+detail+'?.innerText.includes("人工记录问题")','重开后任务关系和人工来源一致')
    await ready(preview+'?.includes("1000,100,600,300")','重开自动恢复同版原件')
    await click('继续来源会话',detail)
    await ready('window.electronAPI.getAgentSessionTranscript('+JSON.stringify(scope.primary)+').then(rows=>JSON.stringify(rows).includes('+JSON.stringify(answer)+'))','重开研究回执')
    writeFileSync(dir+'/b2-study/'+fileName,'invoice,credit,payment_1,payment_2\n1000,100,600,200\n')
    await click('返回来源工作')
    await ready(detail+'?.innerText.includes("上次查看的资料已变化")','更新原件后提示核对版本')
    assert.equal(await run('Boolean('+preview+')'),false)
    await click(fileName,detail)
    await ready(preview+'?.includes("1000,100,600,200")','显式查看换版原件')
    assert.equal(readFileSync(dir+'/b2-model-requests','utf8'),'1')
  }
  assert.deepEqual(listAgentExecutionsByProject(scope.projectId).filter(row=>row.pilotCommandId || row.ownerCommandId),[])
  assert(existsSync(dir+'/b2-work-id'))
  const elapsedMs=Date.now()-began
  web.sendInputEvent({type:'keyDown',keyCode:'Escape'})
  web.sendInputEvent({type:'keyUp',keyCode:'Escape'})
  await ready('!'+detail,'关闭 Work 后从入口验证导航顺序')
  await click('Gravitas 首页')
  if (restart) await click('全部项目')
  const recent='document.querySelector(\'[aria-label="上次打开的 Work"]\')'
  const button=(name,container='document')=>'[...'+container+'.querySelectorAll("button")].find(b=>b.offsetWidth&&'+
    '(b.getAttribute("aria-label")==='+JSON.stringify(name)+'||b.textContent.trim()==='+JSON.stringify(name)+'))'
  const source=restart?card:recent
  await ready(source,'可恢复原 Work 的入口')
  await ready(button('打开上次 Work',source),'开始恢复时的定位入口')
  const destination=restart?recent:card
  // 同一渲染回合选择下一页，此时主进程的来源回执还未返回。
  await run(button('打开上次 Work',source)+'.click();'+button(restart?'Gravitas 首页':'全部项目')+'.click()')
  await ready(destination,'后选择的页面仍然可用')
  await ready(button('打开上次 Work',destination)+'?.disabled===false','来源回执完成后仍保留后选择的页面')
  assert(!await run('Boolean('+detail+')'))
  await click('打开上次 Work',destination)
  await ready(detail+'?.getAttribute("data-historical-work")==='+JSON.stringify(readFileSync(dir+'/b2-work-id','utf8')),'再次发起时仍能正常恢复原 Work')
  await ready(button('查看归档来源',detail)+'?.disabled===false','归档来源可打开')
  await run(button('查看归档来源',detail)+'.click();'+button('返回历史工作列表',detail)+'.click()')
  await ready('!'+detail,'离开详情后保留历史工作列表')
  await call('list')
  assert(!await run('Boolean(document.querySelector(\'[aria-label="归档预览"]\'))'))
  const workList='document.querySelector(\'[aria-label="历史工作候选"]\')'
  await click(title,workList)
  await ready(detail+'?.getAttribute("data-historical-work")==='+JSON.stringify(readFileSync(dir+'/b2-work-id','utf8')),'新操作可重新打开同一 Work')
  const rehearsal=restart?reopenB2Rehearsal(dir,scope):finishB2Rehearsal(dir,scope)
  return { elapsedMs, restoreMs, originalResponses:1, recovered:restart, mode:'local-synthetic', rehearsal }
}

// 重开后的回跳、对账及 Owner 观察均已结束，最后演练显式拆分。
export async function checkB2Split(dir, { run, ready, click }) {
  const { projectId, workspaceId, primary, prior, unrelated }=JSON.parse(readFileSync(dir+'/b2-work.json','utf8'))
  const originalId=readFileSync(dir+'/b2-work-id','utf8')
  const list=()=>run('window.electronAPI.paa.project.studioHistoryWork('+JSON.stringify({
    projectId,workspaceId,kind:'list',
  })+')')
  const before=await list()
  const original=before.works.find(work=>work.id===originalId)
  assert.equal(before.works.length,1)
  assert.equal(original.sources.length,2)
  const checkbox='document.querySelector('+JSON.stringify('[aria-label="拆分 B2 前期归档"]')+')'
  await ready(checkbox+' && !'+checkbox+'.disabled','可单独拆分前期归档')
  await run(checkbox+'.click()')
  const field='[...document.querySelectorAll("label")].find(label=>label.textContent.startsWith("拆分后的工作名称"))?.querySelector("input")'
  const title='B2 前期资料复核'
  await ready(field,'拆分后的工作名称')
  await fill(run,field,title)
  await ready('[...document.querySelectorAll("button")].some(button=>button.textContent.trim()==="确认拆分"&&!button.disabled)','拆分表单可提交')
  await click('确认拆分')
  const detail='document.querySelector("[data-historical-work]")'
  await ready(detail+'?.querySelector("h3")?.textContent==='+JSON.stringify(title),'拆分后的 Work 已打开')
  const after=await list()
  const retained=after.works.find(work=>work.id===originalId)
  const split=after.works.find(work=>work.id!==originalId)
  assert.equal(after.works.length,2)
  assert.deepEqual(retained.sources.map(source=>source.sessionId),[primary])
  assert.deepEqual(retained.goals,original.goals)
  assert.deepEqual(retained.tasks,original.tasks)
  assert.equal(retained.issue,original.issue)
  assert.deepEqual(split.sources.map(source=>source.sessionId),[prior])
  assert.deepEqual(split.goals,[])
  assert.deepEqual(split.tasks,[])
  assert.deepEqual(after.rejected,[unrelated])
  assert.equal(await run(detail+'.getAttribute("data-historical-work")'),split.id)
  await click('查看归档来源',detail)
  await ready('document.querySelector("[aria-label=归档预览]")?.innerText.includes("B2 前期隔离记录")','拆分后同一归档仍可打开')
  await click('返回来源工作')
  await ready(detail+'?.getAttribute("data-historical-work")==='+JSON.stringify(split.id),'归档回到拆分后的 Work')
  await click('B2 回款复算')
  await ready(detail+'?.getAttribute("data-historical-work")==='+JSON.stringify(originalId),'回到原 B2 Work 关闭问题')
  await ready(detail+'?.innerText.includes("待解决冲突")','原 B2 Work 仍保留待解决冲突')
  await click('保留当前',detail)
  await ready('!'+detail+'?.innerText.includes("待解决冲突")','保留当前后冲突关闭')
  await fill(run,detail+'.querySelector("textarea")','')
  await click('保存目标与问题')
  await ready(detail+'?.innerText.includes("人工关闭问题")','保留人工关闭事实')
  const resolved=(await list()).works.find(work=>work.id===originalId)
  assert.equal(resolved.issue,'')
  assert.equal(resolved.issueChange.kind,'resolved')
  assert.deepEqual(listAgentExecutionsByProject(projectId).filter(row=>row.pilotCommandId || row.ownerCommandId),[])
}

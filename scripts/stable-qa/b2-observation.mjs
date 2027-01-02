import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { getProjectDb } from '../../apps/electron/src/main/lib/project-sqlite-store'

// B2 主路径已打开同一 Work，只在此处验证人工记录和只读判断。
export async function checkB2Observation(restart,{ run,ready,click }) {
  const panel='document.querySelector("[aria-label=工作状态与观察]")'
  const manual='document.querySelector("[aria-label=人工核验说明]")'
  await ready(panel+'?.innerText.includes("已完成 1/2")','B2 已完成任务事实')
  if (restart) {
    await ready(panel+'?.innerText.includes("依据或目标已变化")','换版后旧依据需复核')
    assert(await run(panel+'?.innerText.includes("复核变化或未满足的验收项")'))
    assert(!await run(panel+'?.innerText.includes("合成资料复算余额为零")'))
    return
  }
  await ready(panel+'?.innerText.includes("待核验")','完成的任务没有自动核验目标')
  assert(await run(panel+'?.innerText.includes("为待核验的验收项补充当前材料")'))
  // 前一段事务演练会改变修订。通过正常刷新入口获取本轮核验依据。
  await click('更新观察',panel)
  await ready('[...'+panel+'.querySelectorAll("button")].some(button=>button.textContent.trim()==="更新观察"&&!button.disabled)','观察刷新完成')
  await run(panel+'.querySelector("summary").click()')
  for (const label of ['选择验收项','选择核验资料']) {
    const element='document.querySelector('+JSON.stringify('[aria-label="'+label+'"]')+')'
    await ready(element+'?.options.length>1',label)
    await run('(()=>{const select='+element+';select.value=select.options[1].value;select.dispatchEvent(new Event("change",{bubbles:true}))})()')
  }
  await run('(()=>{const input='+manual+';Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(input,"合成资料复算余额为零");input.dispatchEvent(new Event("input",{bubbles:true}))})()')
  await ready('[...'+panel+'.querySelectorAll("button")].some(button=>button.textContent.trim()==="保存人工核验"&&!button.disabled)','人工核验表单可提交')
  await click('保存人工核验',panel)
  await ready(panel+'?.innerText.includes("已有支持证据") || '+panel+'?.querySelector("[role=alert]")','人工核验提交结果')
  assert.equal(await run(panel+'?.querySelector("[role=alert]")?.innerText ?? ""'),'')
  assert(await run(panel+'?.innerText.includes("核对待解决问题是否已处理")'))
  assert(await run(panel+'?.innerText.includes("合成资料复算余额为零")'))
}

export async function checkOwnerObservation(win,dir,restart,{ run,ready,click }) {
  const { projectId, workspaceId }=JSON.parse(readFileSync(dir+'/b2-work.json','utf8'))
  const id=readFileSync(dir+'/b2-work-id','utf8')
  const signature=()=>[
    getProjectDb().prepare('SELECT payload FROM project_history_work WHERE project_id=? AND workspace_id=?').get(projectId,workspaceId),
    getProjectDb().prepare('SELECT id,status FROM agent_executions WHERE project_id=? ORDER BY id').all(projectId),
  ]
  const before=signature()
  const web=win.webContents
  web.sendInputEvent({type:'keyDown',keyCode:'Escape'})
  web.sendInputEvent({type:'keyUp',keyCode:'Escape'})
  await ready('!document.querySelector("[role=dialog]")','关闭工作详情')
  await click('项目 Owner')
  const panel='document.querySelector('+JSON.stringify('[aria-label="Owner 工作观察"]')+')'
  await ready(panel,'Owner 观察入口')
  await click('查看可观察的 Work',panel)
  await ready(panel+'?.querySelector("select")?.value==='+JSON.stringify(id),'Owner 定位 B2 Work')
  await click('核对所选工作',panel)
  const entry='document.querySelector('+JSON.stringify('[data-owner-observed-work="'+id+'"]')+')'
  await ready(entry+'?.innerText.includes("已完成 1/2")','Owner 任务来源')
  if (restart) {
    assert(await run(entry+'.innerText.includes("依据或目标已变化")'))
    assert(await run(entry+'.innerText.includes("复核变化或未满足的验收项")'))
  } else {
    assert(await run(entry+'.innerText.includes("已有支持证据")'))
    assert(await run(entry+'.innerText.includes("核对待解决问题是否已处理")'))
  }
  await click('查看观察来源 Work',panel)
  await ready('document.querySelector('+JSON.stringify('[data-historical-work="'+id+'"]')+')','从 Owner 返回同一 Work')
  assert.deepEqual(signature(),before)
}

export async function checkB2ProjectStatus(win,dir,restart,{ run,ready,click }) {
  const { projectId,workspaceId }=JSON.parse(readFileSync(dir+'/b2-work.json','utf8'))
  const id=readFileSync(dir+'/b2-work-id','utf8')
  const history=(kind,details={})=>run('window.electronAPI.paa.project.studioHistoryWork('+JSON.stringify({
    projectId,workspaceId,kind,...details,
  })+')')
  if (restart) {
    // 拆分用例已核对原关系。为汇总用例显式建立两个 Work 共享的任务关系。
    const { works }=await history('list')
    const original=works.find(work=>work.id===id)
    const split=works.find(work=>work.id!==id)
    await history('review',{ requestId:randomUUID(), workId:split.id, revision:split.revision,
      issue:'', goalIds:[],taskIds:[original.tasks[0].id] })
  }
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'})
  win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'})
  await ready('!document.querySelector("[role=dialog]")','关闭工作详情')
  await click('项目看板')
  const status='document.querySelector('+JSON.stringify('[aria-label="项目状态汇总"]')+')'
  await ready(status,'项目状态汇总入口')
  await click('核对项目状态',status)
  await ready(status+'?.innerText.includes("已完成 1/2")','项目汇总相关任务去重')
  assert(await run(status+'.innerText.includes('+JSON.stringify(restart?'2 个已登记 Work':'1 个已登记 Work')+')'))
  assert(await run(status+'.innerText.includes('+JSON.stringify(restart?'依据需重验':'已有支持依据')+')'))
  const row='[...'+status+'.querySelectorAll("li")].find(row=>row.querySelector("span").textContent==="B2 回款复算")'
  assert.equal(await run(row+'.textContent.includes("复核第二笔回款的证明")'),!restart)
  await click('查看来源 Work','('+row+')')
  await ready('document.querySelector('+JSON.stringify('[data-historical-work="'+id+'"]')+')','项目汇总回到原 B2 Work')
}

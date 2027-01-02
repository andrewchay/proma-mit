import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { app } from 'electron'
import { setTimeout as delay } from 'node:timers/promises'
import { createAgentExecution, getProjectDb, listTasks, updateAgentExecution, updateTaskWithoutOwnerScheduleWake } from '../../apps/electron/src/main/lib/project-sqlite-store'
import { OWNER_PENDING_SWEEP_MS } from '../../apps/electron/src/main/lib/project-owner-management-loop'
import { confirmProjectOwnerPlanDraft, getProjectOwnerPlanningContext, saveProjectOwnerPlanDraft } from '../../apps/electron/src/main/lib/project-owner-plan-service'
import { saveProjectOwnerGoalDraft } from '../../apps/electron/src/main/lib/project-owner-goal-service'
import { observeDueOwnerWork } from '../../apps/electron/src/main/lib/project-owner-work-watch'
import { bindWorkspaceToProject, unbindWorkspaceFromProject } from '../../apps/electron/src/main/lib/project-workspace-bindings'
import { fileName } from './b2-work.mjs'

// B2 主路径已打开同一 Work，只在此处验证人工记录和只读判断。
export async function checkB2Observation(restart,{ run,ready,click }) {
  const panel='document.querySelector("[aria-label=工作状态与观察]")'
  const manual='document.querySelector("[aria-label=人工核验说明]")'
  await ready(panel+'?.innerText.includes("已完成 1/2")','B2 已完成任务事实')
  if (restart) {
    await ready(panel+'?.innerText.includes("依据或目标已变化")','换版后旧依据需复核')
    assert(await run(panel+'?.innerText.includes("复核变化或未满足的验收项")'))
    assert(!await run(panel+'?.innerText.includes("合成资料复算余额为零")'))
    assert(!await run(panel+'?.innerText.includes("查看核验原件")'))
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
    const option = label==='选择核验资料'
      ? '[...select.options].find(option=>option.textContent.includes('+JSON.stringify(fileName)+'))'
      : 'select.options[1]'
    await run('(()=>{const select='+element+';select.value=('+option+').value;select.dispatchEvent(new Event("change",{bubbles:true}))})()')
  }
  await run('(()=>{const input='+manual+';Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(input,"合成资料复算余额为零");input.dispatchEvent(new Event("input",{bubbles:true}))})()')
  await ready('[...'+panel+'.querySelectorAll("button")].some(button=>button.textContent.trim()==="保存人工核验"&&!button.disabled)','人工核验表单可提交')
  await click('保存人工核验',panel)
  await ready(panel+'?.innerText.includes("已有支持证据") || '+panel+'?.querySelector("[role=alert]")','人工核验提交结果')
  assert.equal(await run(panel+'?.querySelector("[role=alert]")?.innerText ?? ""'),'')
  assert(await run(panel+'?.innerText.includes("核对待解决问题是否已处理")'))
  assert(await run(panel+'?.innerText.includes("合成资料复算余额为零")'))
  await click('查看核验原件',panel)
  await ready('document.querySelector("[aria-label=工作资料与成果] pre")?.innerText.includes("1000,100,600,300")','从核验记录打开同一版原件')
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
      issue:'', goalIds:[],taskIds:[original.tasks.find(task=>task.title==='合成付款录入').id] })
  } else {
    const task=listTasks(projectId).find(item=>item.title==='人工核对贷项')
    updateTaskWithoutOwnerScheduleWake(task.id,{ startDate:Date.now()+3600_000, dueDate:Date.now()+7200_000 })
  }
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'})
  win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'})
  await ready('!document.querySelector("[role=dialog]")','关闭工作详情')
  await click('项目看板')
  const status='document.querySelector('+JSON.stringify('[aria-label="项目状态汇总"]')+')'
  await ready(status,'项目状态汇总入口')
  await click('核对项目状态',status)
  await ready(status+'?.innerText.includes("已完成 1/2")','项目汇总相关任务去重')
  assert(!await run(status+'?.innerText.includes("当前没有可核对的执行环境")'))
  assert(await run(status+'.innerText.includes('+JSON.stringify(restart?'2 个已登记 Work':'1 个已登记 Work')+')'))
  assert(await run(status+'.innerText.includes('+JSON.stringify(restart?'依据需重验':'已有支持依据')+')'))
  const row='[...'+status+'.querySelectorAll("li")].find(row=>row.querySelector("span").textContent==="B2 回款复算")'
  assert.equal(await run(row+'.textContent.includes("复核第二笔回款的证明")'),!restart)
  if (!restart) {
    assert(await run(row+'.textContent.includes("有明确等待条件")'))
    assert(await run(row+'.textContent.includes("尚未到计划开始时间")'))
  }
  const criterion=status+'?.querySelector('+JSON.stringify('[aria-label="项目验收来源"]')+')'
  await ready(criterion,'项目验收项有来源')
  await run(criterion+'.querySelector("summary").click()')
  assert(await run(criterion+'?.innerText.includes('+JSON.stringify('B2 回款复算 · '+(restart?'依据需重验':'已有支持依据'))+')'))
  assert(!await run(criterion+'?.innerText.includes("B2 前期资料复核")'))
  await click('查看验收来源 Work',criterion)
  await ready('document.querySelector('+JSON.stringify('[data-historical-work="'+id+'"]')+')','项目汇总回到原 B2 Work')
}

export async function checkB2PeriodicWatch(win,dir,restart,{ run,ready,click }) {
  const { projectId,workspaceId,primary }=JSON.parse(readFileSync(dir+'/b2-work.json','utf8'))
  const read='window.electronAPI.paa.project.studioOwnerWatch('+JSON.stringify({ projectId,kind:'read' })+')'
  const database=getProjectDb()
  const signature=()=>[
    database.prepare('SELECT payload FROM project_history_work WHERE project_id=?').get(projectId),
    database.prepare('SELECT * FROM tasks WHERE project_id=? ORDER BY id').all(projectId),
    database.prepare('SELECT * FROM agent_executions WHERE project_id=? ORDER BY id').all(projectId),
    database.prepare('SELECT * FROM project_owner_plan_revisions WHERE project_id=? ORDER BY subject_key,revision').all(projectId),
    database.prepare('SELECT * FROM project_owner_execution_grants WHERE project_id=? ORDER BY id').all(projectId),
  ]
  let before=signature()
  const setDue=when=>database.prepare('UPDATE project_owner_work_watch SET next_at=? WHERE project_id=?').run(when,projectId)
  const task=listTasks(projectId).find(item=>item.title==='人工核对贷项')
  let ownerWatchDelayMs
  win.webContents.sendInputEvent({ type:'keyDown',keyCode:'Escape' })
  win.webContents.sendInputEvent({ type:'keyUp',keyCode:'Escape' })
  await ready('!document.querySelector("[role=dialog]")','关闭工作详情')
  const boardWatch='document.querySelector('+JSON.stringify('[aria-label="Owner 观察摘要"]')+')'
  if (!restart) await ready(boardWatch+'?.innerText.includes("尚未启用")','看板显示项目观察尚未启用')
  await click('查看 Owner 观察',boardWatch)
  const panel='document.querySelector('+JSON.stringify('[aria-label="Owner 周期只读观察"]')+')'
  const advice=panel+'?.querySelector('+JSON.stringify('[aria-label="最近检查建议"]')+')?.textContent'
  const planReview=panel+'?.querySelector('+JSON.stringify('[aria-label="计划调整核对"]')+')'
  await ready(panel,'周期观察入口')
  if (!restart) {
    assert.equal((await run(read)).status,'inactive')
    await click('启用周期只读观察',panel)
    await ready(panel+'?.innerText.includes("待解决问题 1")','首次观察记录 B2 未决问题')
    await ready(advice+'?.includes("核对仍然开放的问题")','当前依据已支持，建议先核对未决问题')
    await ready(panel+'?.innerText.includes("正常等待 1")','尚未到计划时间的 Work 属于正常等待')
    const first=await run(read)
    assert(first.enabled && first.latest.coverage==='observed')
    assert.equal(first.status,'covered')
    assert.equal(first.historyUnavailable,undefined)
    assert.equal(first.latest.planReview,undefined)
    assert(!await run('Boolean('+planReview+')'))
    assert(!await run(panel+'?.innerText.includes("核对当前计划")'))
    assert.equal(first.latest.unresolvedCriteria,0)
    assert.equal(first.latest.goalRevision,2)
    assert.equal(first.goalBasisIssue,undefined)
    assert.deepEqual(first.latest.comparison,{ kind:'baseline' })
    const binding=bindWorkspaceToProject(projectId,workspaceId)
    assert(binding && binding.createdAt===bindWorkspaceToProject(projectId,workspaceId)?.createdAt)
    assert.equal((await run(read)).sourceScopeChanged,undefined)
    await ready(panel+'?.innerText.includes("已建立完整核对基线")','首次完整检查只建立对照基线')
    await ready(panel+'?.innerText.includes("尚未标记查看")','未标记查看时不伪造上次查看基线')
    await click('标记已查看',panel)
    await ready(panel+'?.innerText.includes("自你上次查看")','标记查看后显示自上次查看的变化')
    const viewed=await run(read)
    assert.equal(viewed.sinceViewed.kind,'compared')
    assert.equal(viewed.sinceViewed.addedWork,0)
    assert.equal(viewed.sinceViewed.newIssues,0)
    await run('(()=>{const input=document.querySelector('+JSON.stringify('[aria-label="里程碑名称"]')+');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"第一批交付");input.dispatchEvent(new Event("input",{bubbles:true}))})()')
    await ready('[...'+panel+'.querySelectorAll("button")].some(button=>button.textContent.trim()==="保存里程碑基线"&&!button.disabled)','里程碑名称可填写')
    await click('保存里程碑基线',panel)
    await ready(panel+'?.innerText.includes("自里程碑「第一批交付」")','保存后显示自里程碑以来')
    assert(await run(panel+'?.innerText.includes("自「第一批交付」以来的变化")'))
    const withMilestone=await run(read)
    assert.equal(withMilestone.milestones.length,1)
    assert.equal(withMilestone.milestones[0].label,'第一批交付')
    assert.equal(withMilestone.milestones[0].comparison.kind,'compared')
    await click('删除里程碑',panel)
    await ready(panel+'?.innerText.includes("已删除里程碑")','可删除里程碑')
    assert.equal((await run(read)).milestones,undefined)
    // 查看/里程碑基线不写业务事实。
    assert.deepEqual(signature(),before)
    const interval=first.nextAt-first.latest.checkedAt
    assert.equal(interval,15*60_000)
    // 在退出时预置漏查，避免本进程的短周期扫描先结算这笔回执。
    app.prependOnceListener('before-quit',()=>setDue(Date.now()-2*interval-10))
  } else {
    await ready(panel+'?.innerText.includes("漏查 2 次")','重开显示已补查的空档')
    const recovered=await run(read)
    assert.equal(recovered.lastGap.missedChecks,2)
    assert(recovered.latest.comparison.interrupted)
    const scheduledAt=Date.now()+100
    setDue(scheduledAt)
    // 保留真实时钟，不模拟后台唤醒。旧五分钟扫描在这段窗口内无法通过。
    const timeout=OWNER_PENDING_SWEEP_MS+8_000
    const started=performance.now()
    while (performance.now()-started < timeout) {
      const { latest }=await run(read)
      if (latest?.scheduledAt === scheduledAt) {
        ownerWatchDelayMs=latest.checkedAt-scheduledAt
        break
      }
      await delay(200)
    }
    assert(ownerWatchDelayMs >= 0 && ownerWatchDelayMs < timeout,'到期后由短周期扫描自动核对')
    const current = await run(read)
    assert.equal(current.status,'covered')
    const comparisons=[recovered.latest.comparison,current.latest.comparison]
    assert(comparisons.every(item=>item.kind==='compared'))
    for (const key of ['addedWork','clearedIssues','criteriaRegressed']) {
      assert.equal(comparisons.reduce((n,item)=>n+item[key],0),1,key)
    }
    // 在刚完成短周期扫描后预置缺席，仅检查视图，确认读取不会补写观察。
    const lateAt = Date.now()-2*(current.nextAt-current.latest.checkedAt)-10
    setDue(lateAt)
    await click('更新周期观察记录',panel)
    await ready(panel+'?.innerText.includes("周期检查已逾期")','独立显示缺席，不用上次成功替代本轮')
    const late=await run(read)
    assert.equal(late.status,'overdue')
    assert.deepEqual(late.latest,current.latest)
    assert.equal(late.lastSuccessAt,current.lastSuccessAt)
    assert(!await run('Boolean('+advice+')'))
    assert.deepEqual(signature(),before)
    await click('查看项目状态来源',panel)
    await ready(boardWatch+'?.innerText.includes("周期检查已逾期")','看板区分本轮逾期与上次完整核对')
    assert(await run(boardWatch+'?.innerText.includes("最近完整核对")'))
    assert.deepEqual(await run(read),late)
    await click('查看 Owner 观察',boardWatch)
    await observeDueOwnerWork()
    await click('更新周期观察记录',panel)
    await ready(panel+'?.innerText.includes("最近检查") && !'+panel+'?.innerText.includes("周期检查已逾期")','补查后显示实际覆盖')
    await ready(panel+'?.innerText.includes("期间有观察空档，仅比较两次完整核对")','漏查后只比较可核对的两端')
    await ready(panel+'?.innerText.includes("待解决问题 0")','人工关闭后不再显示旧问题')
    await ready(advice+'?.includes("复核已换版的依据或目标")','换版后建议转为核对当前证据')
    assert(!await run(advice+'?.includes("核对仍然开放的问题")'))
    assert(await run(panel+'.innerText.includes("待复核项目验收项 1")'))
    assert(await run(panel+'.innerText.includes("漏查 2 次")'))
    assert.deepEqual(signature(),before)
    updateTaskWithoutOwnerScheduleWake(task.id,{ startDate:Date.now()-3600_000, dueDate:Date.now()-60_000 })
    const execution=createAgentExecution({ id:randomUUID(),projectId,entityType:'task',entityId:task.id,
      agentId:'b2-fixture',sessionId:primary,prompt:'',status:'running' })
    before=signature()
    setDue(Date.now()-1)
    await observeDueOwnerWork()
    await click('更新周期观察记录',panel)
    await ready(panel+'?.innerText.includes("有在途任务 1")','在途任务单独显示，暂不视为停滞')
    assert.equal((await run(read)).latest.continuity.overdue.length,0)
    assert.deepEqual(signature(),before)
    updateAgentExecution(execution.id,{ status:'stale' })
    before=signature()
    setDue(Date.now()-1)
    await observeDueOwnerWork()
    await click('更新周期观察记录',panel)
    await ready(advice+'?.includes("执行回执")','终态未核对的执行仍待核对')
    const uncertain=await run(read)
    assert.equal(uncertain.latest.coverage,'partial')
    assert.equal(uncertain.latest.continuity.unavailable,1)
    assert.equal(uncertain.latest.continuity.stalled,0)
    assert.deepEqual(signature(),before)
    updateAgentExecution(execution.id,{ status:'failed' })
    before=signature()
    setDue(Date.now()-1)
    await observeDueOwnerWork()
    let receipt=await run(read)
    assert.equal(receipt.latest.continuity.overdue.length,1)
    assert.equal(receipt.latest.continuity.stalled,0)
    assert.equal(receipt.latest.planReview,undefined)
    await observeDueOwnerWork(receipt.nextAt)
    await click('更新周期观察记录',panel)
    await ready(advice+'?.includes("连续未见进展")','同一逾期事实连续两轮无进展，给出停滞核对建议')
    receipt=await run(read)
    assert.equal(receipt.latest.continuity.stalled,1)
    assert.deepEqual(receipt.latest.planReview,{ kind:'hold',reason:'no-current-confirmed-plan' })
    await ready(planReview+'?.innerText.includes("缺少可核对的已确认计划")','没有已确认计划时先提示核对版本')
    assert.deepEqual(signature(),before)

    // 隔离夹具显式填入人工确认过的项目计划，核对观察只产出建议回执。
    const context=getProjectOwnerPlanningContext(projectId)
    const planInput={
      expectedContextFingerprint:context.fingerprint, summary:'先核对贷项，再保存复算结果', assumptions:[], risks:[],
      changeReason:'Stable QA 人工计划基线', steps:[{
        key:'credit-review', title:'复核贷项与余额', outcome:'可追溯的余额复算', acceptanceCriteria:context.goal.goal.acceptanceCriteria,
        dependencies:[], roleKey:context.sources.roles[0].key,
      }],
    }
    const draft=saveProjectOwnerPlanDraft(projectId,context.goal.revision,0,planInput)
    const confirmed=confirmProjectOwnerPlanDraft(projectId,context.goal.revision,draft.revision)
    before=signature()
    await observeDueOwnerWork(receipt.nextAt)
    await click('更新周期观察记录',panel)
    await ready(planReview+'?.innerText.includes("下游期限")','展示复核建议、替代选项和暂缓后果')
    assert(await run(planReview+'?.innerText.includes("决定前请核对当前版本")'))
    receipt=await run(read)
    assert.deepEqual(receipt.latest.planReview,{ kind:'review',trigger:'stall',planVersion:confirmed.planVersion,planRevision:confirmed.revision })
    await click('核对当前计划',planReview)
    const actualPlan=planReview+'?.querySelector('+JSON.stringify('[aria-label="当前已确认计划"]')+')'
    await ready(actualPlan+'?.innerText.includes("复核贷项与余额")','从 B2 建议原位核对已确认计划')
    assert(await run(actualPlan+'?.innerText.includes("与检查时计划一致")'))
    assert.deepEqual(signature(),before)
    saveProjectOwnerPlanDraft(projectId,context.goal.revision,confirmed.revision,{
      ...planInput, summary:'合成计划已换版', changeReason:'隔离验收的人工变更',
    })
    before=signature()
    await click('核对当前计划',planReview)
    await ready(planReview+'?.innerText.includes("当前计划或目标已变化")','计划换版后提示重新观察')
    assert(!await run('Boolean('+actualPlan+')'))
    assert(!await run(planReview+'?.innerText.includes("下游期限")'))
    assert.deepEqual(signature(),before)

    // 撤回又绑定同一来源，旧版本的观察时长不得继续累计。
    const oldBinding=bindWorkspaceToProject(projectId,workspaceId)
    const savedWatch=()=>database.prepare('SELECT * FROM project_owner_work_watch WHERE project_id=?').get(projectId)
    const savedBeforeUnbind=savedWatch()
    assert(unbindWorkspaceFromProject(projectId,workspaceId))
    await click('更新周期观察记录',panel)
    await ready(panel+'?.innerText.includes("执行环境范围已变化。待下一次核对后更新判断与建议")','撤回后未到期也隐藏旧建议')
    const withdrawn=await run(read)
    assert.equal(withdrawn.sourceScopeChanged,true)
    assert.equal(withdrawn.lastSuccessAt,receipt.lastSuccessAt)
    assert.equal(withdrawn.nextAt,receipt.nextAt)
    assert(await run(panel+'?.innerText.includes("历史范围")'))
    assert(!await run('Boolean('+advice+')'))
    assert(!await run('Boolean('+planReview+')'))
    assert(!await run(panel+'?.querySelector('+JSON.stringify('[aria-label="停滞核对"]')+')'))
    assert.deepEqual(savedWatch(),savedBeforeUnbind)
    const newBinding=bindWorkspaceToProject(projectId,workspaceId)
    assert(newBinding.createdAt>oldBinding.createdAt)
    await observeDueOwnerWork(receipt.nextAt)
    await click('更新周期观察记录',panel)
    await ready(panel+'?.innerText.includes("执行环境范围已变化，已按当前范围建立基线")','重新绑定同一执行环境时建立新基线')
    receipt=await run(read)
    assert.deepEqual(receipt.latest.comparison,{ kind:'scope-changed' })
    assert.equal(receipt.sourceScopeChanged,undefined)
    assert.equal(receipt.latest.continuity.stalled,0)
    assert.equal(receipt.latest.continuity.overdue[0].observedSince,receipt.latest.checkedAt)
    assert(!await run(advice+'?.includes("连续未见进展")'))
    assert.deepEqual(signature(),before)

    const goalBeforeChange=getProjectOwnerPlanningContext(projectId).goal
    const { acceptanceCriteria, constraints }=goalBeforeChange.goal
    saveProjectOwnerGoalDraft(projectId,goalBeforeChange.revision,{
      objective:'复核最新一期 B2 到账', acceptanceCriteria, constraints,
    },undefined,{recordManagementMessage:false})
    const savedBeforeGoalCheck=savedWatch()
    await click('更新周期观察记录',panel)
    await ready(panel+'?.innerText.includes("项目目标版本已变化")','下轮到期前收起旧目标的建议')
    const oldGoal=await run(read)
    assert.equal(oldGoal.goalBasisIssue,'changed')
    assert.equal(oldGoal.latest.goalRevision,goalBeforeChange.revision)
    assert.equal(oldGoal.lastSuccessAt,receipt.lastSuccessAt)
    assert(!await run('Boolean('+advice+')'))
    assert.deepEqual(savedWatch(),savedBeforeGoalCheck)
    await click('查看项目状态来源',panel)
    await ready(boardWatch+'?.innerText.includes("项目目标版本已变化")','看板也提示当前目标待核对')
    await click('查看 Owner 观察',boardWatch)
    await observeDueOwnerWork(receipt.nextAt)
    await click('更新周期观察记录',panel)
    await ready(panel+'?.innerText.includes("项目目标或修订已变化")','新回执标记目标换版并保留原对照')
    receipt=await run(read)
    assert.equal(receipt.goalBasisIssue,undefined)
    assert.equal(receipt.latest.goalRevision,goalBeforeChange.revision+1)
    assert(receipt.latest.comparison.goalChanged)
    assert.deepEqual(signature(),before)
    await click('暂停周期观察',panel)
    await ready(panel+'?.innerText.includes("未启用")','可暂停周期观察')
    assert.equal((await run(read)).status,'paused')
    assert(!await run('Boolean('+planReview+')'))
    await click('查看项目状态来源',panel)
    const summary='document.querySelector('+JSON.stringify('[aria-label="项目状态汇总"]')+')'
    await click('核对项目状态',summary)
    await ready(summary+'?.innerText.includes("依据需重验")','同一项目看板可查看建议依据')
    const original='[...'+summary+'.querySelectorAll("li")].find(row=>row.querySelector("span").textContent==="B2 回款复算")'
    const split='[...'+summary+'.querySelectorAll("li")].find(row=>row.querySelector("span").textContent==="B2 前期资料复核")'
    await ready(original+'?.innerText.includes("已超过任务期限")','准确定位需要核对期限的 Work')
    assert(await run(original+'?.innerText.includes("已超过任务期限 · 人工核对贷项")'))
    assert(!await run(split+'?.innerText.includes("已超过任务期限")'))
    const workId=readFileSync(dir+'/b2-work-id','utf8')
    await click('查看来源 Work','('+original+')')
    await ready('document.querySelector('+JSON.stringify('[data-historical-work="'+workId+'"]')+')','从期限依据打开原 Work')
    win.webContents.sendInputEvent({ type:'keyDown',keyCode:'Escape' })
    win.webContents.sendInputEvent({ type:'keyUp',keyCode:'Escape' })
    await ready('!document.querySelector("[role=dialog]")','回到项目页面')
    database.prepare('UPDATE project_owner_work_watch SET receipt=? WHERE project_id=?').run('[]',projectId)
    await click('项目 Owner')
    await ready(panel+'?.innerText.includes("部分历史检查记录无法核对")','兼容结构损坏的旧回执，仍可打开 Owner 页')
    const damaged=await run(read)
    assert.equal(damaged.status,'paused')
    assert.equal(damaged.latest,undefined)
    assert.equal(damaged.lastSuccessAt,receipt.lastSuccessAt)
    await click('启用周期只读观察',panel)
    await ready(panel+'?.innerText.includes("本轮已重新核对来源")','从现有来源重新建立回执')
    const rebuilt=await run(read)
    assert.equal(rebuilt.status,'covered')
    assert.equal(rebuilt.latest.previousReceiptUnavailable,true)
    assert.equal(rebuilt.latest.continuity.stalled,0)
    assert.deepEqual(signature(),before)
    await click('暂停周期观察',panel)
    await ready(panel+'?.innerText.includes("已暂停")','恢复后仍可暂停')
    await click('Gravitas 首页')
    const recent='document.querySelector('+JSON.stringify('[aria-label="上次打开的 Work"]')+')'
    await ready(recent+'?.innerText.includes("B2 回款复算")','来源撤回前首页有 B2 恢复入口')
    // 撤走执行环境后只显示来源状态，先前的停滞不是当前判断。
    assert(unbindWorkspaceFromProject(projectId,workspaceId))
    await run(recent+'?.querySelector("button")?.click()')
    await ready('!'+recent,'来源撤回后首页收起旧入口')
    assert(await run('Boolean(document.querySelector("#workbench-title"))'))
    await click('全部项目')
    const card='document.querySelector('+JSON.stringify('section[data-project-id="'+projectId+'"]')+')'
    await ready(card,'可继续打开没有执行环境的项目')
    assert(!await run(card+'?.innerText.includes("打开上次 Work")'))
    await click('继续工作',card)
    const projectStatus='document.querySelector('+JSON.stringify('[aria-label="项目状态汇总"]')+')'
    await ready(projectStatus,'撤回来源后项目看板已打开')
    await click('核对项目状态',projectStatus)
    await ready(projectStatus+'?.innerText.includes("当前没有可核对的执行环境")','撤回所有来源后显式显示无覆盖')
    assert(await run(projectStatus+'?.innerText.includes("检查执行环境")'))
    assert(!await run(projectStatus+'?.innerText.includes("已完成 0/0")'))
    assert(!await run(projectStatus+'?.innerText.includes("尚无 Work 覆盖")'))
    await click('项目 Owner')
    await click('启用周期只读观察',panel)
    await ready(advice+'?.includes("先核对不可用的执行环境")','来源不可核对时撤下原停滞建议')
    const unavailable=await run(read)
    assert.equal(unavailable.status,'limited')
    assert.equal(unavailable.latest.coverage,'unavailable')
    assert.equal(unavailable.latest.continuity.stalled,0)
    assert.deepEqual(unavailable.latest.comparison,{ kind:'incomplete' })
    await ready(panel+'?.innerText.includes("待取得完整回执后再比较")','来源撤走后停止比较')
    assert.equal(unavailable.latest.planReview,undefined)
    assert.equal(unavailable.lastSuccessAt,rebuilt.lastSuccessAt)
    assert(!await run(panel+'?.querySelector('+JSON.stringify('[aria-label="停滞核对"]')+')'))
    assert(!await run('Boolean('+planReview+')'))
  }
  assert.deepEqual(signature(),before)
  return ownerWatchDelayMs
}

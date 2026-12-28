import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {existsSync,writeFileSync,readFileSync,appendFileSync} from 'node:fs'
import {createOwnerExecutionFixture,createLimitedOwnerFixture} from '../../apps/electron/src/main/lib/testing/owner-execution-fixture'
import {getProjectDb} from '../../apps/electron/src/main/lib/project-sqlite-store'
import {previewOwnerExecutionCommandAck,reserveAndQueueOwnerCommand,reserveAndQueueAutonomousOwnerCommand} from '../../apps/electron/src/main/lib/project-owner-execution-command'
import {claimOwnerCommandStart,recordOwnerCommandHandoffIntent,recordOwnerRuntimeStarted} from '../../apps/electron/src/main/lib/project-owner-execution-start'
import {readOwnerGrantUsage} from '../../apps/electron/src/main/lib/project-owner-execution-settlement'
import {recoverInterruptedOwnerRuntimeExecutions} from '../../apps/electron/src/main/lib/project-owner-execution-stop'
import {remainingOwnerDispatchMicros} from '../../apps/electron/src/main/lib/project-owner-dispatch-window'
import {getOwnerManagementDelegation} from '../../apps/electron/src/main/lib/project-owner-management-delegation'

// 使用安装包自身的启动恢复扫描。合成接收方不走网络，故意不返回启动回执。
export function checkDispatch(dir,log) {
  const db=getProjectDb()
  const file=dir+'/dispatch.json'
  const receiver=dir+'/receiver.log'
  assert.equal(db.constructor.name,'NativeSqliteCompat')
  if (!existsSync(file)) {
    const f=createOwnerExecutionFixture()
    const input={grantId:f.grant.grantId,taskId:f.task.id,role:'executor',reworkOrdinal:0,expectedRevalidationRevision:f.record.revision}
    const preview=previewOwnerExecutionCommandAck(f.subject,input)
    const commandId=randomUUID(),executionId=randomUUID(),session=randomUUID()
    reserveAndQueueOwnerCommand(f.subject,{...input,commandId,idempotencyKey:randomUUID()},
      {input,preview,confirmedFingerprint:preview.ackFingerprint,acknowledgeModelCosts:true},{executionId})
    claimOwnerCommandStart(executionId,commandId,f.record.revision,session)
    const send=()=>{
      recordOwnerCommandHandoffIntent(executionId,commandId,session)
      appendFileSync(receiver,commandId+'\n')
    }
    assert.throws(db.transaction(send),/未提交外层事务/)
    send()
    assert.throws(send,/交接意向状态已变化/)
    const usage=readOwnerGrantUsage(input.grantId)
    assert(usage.runReservations===1&&usage.committedCostMicros>0)
    assert.equal(readFileSync(receiver,'utf8'),commandId+'\n')
    writeFileSync(file,JSON.stringify({commandId,executionId,session,projectId:f.project.id,grantId:input.grantId,usage}))
    log({q17:'sent-without-receipt',received:1,...usage})
    return
  }
  const {commandId,executionId,session,projectId,grantId,usage}=JSON.parse(readFileSync(file,'utf8'))
  const row=db.prepare(`SELECT c.state, c.actual_cost_micros AS actual, e.status, g.state AS grantState
    FROM project_owner_execution_commands c JOIN agent_executions e ON e.id=c.execution_id
    JOIN project_owner_execution_grants g ON g.id=c.grant_id WHERE c.id=? AND e.id=?`).get(commandId,executionId)
  assert.deepEqual(row,{state:'needs_reconcile',actual:null,status:'stale',grantState:'paused'})
  assert.deepEqual(recoverInterruptedOwnerRuntimeExecutions(Date.now(),executionId),[])
  assert.throws(()=>recordOwnerRuntimeStarted(executionId,commandId,projectId,session,'late',Date.now(),null),/不匹配/)
  assert.deepEqual(readOwnerGrantUsage(grantId),usage)
  assert.equal(readFileSync(receiver,'utf8'),commandId+'\n')
  log({q17:'reopened',...row,...usage,received:1,lateRejected:true})
}


export function checkDispatchWindow(dir,log) {
  const file=dir+'/window.json'
  const again=existsSync(file)
  if (!again) {
    const f=createLimitedOwnerFixture()
    const input={grantId:f.grant.grantId,taskId:f.task.id,role:'executor',reworkOrdinal:0,expectedRevalidationRevision:f.record.revision}
    const q=reserveAndQueueAutonomousOwnerCommand(f.subject,input)
    assert.equal(reserveAndQueueAutonomousOwnerCommand(f.subject,input).executionId,q.executionId)
    assert.throws(()=>reserveAndQueueAutonomousOwnerCommand(f.subject,{...input,taskId:f.tasks[1].id}),/次数已满/)
    const claimed=Date.now()
    claimOwnerCommandStart(q.executionId,q.commandId,f.record.revision,randomUUID(),claimed)
    writeFileSync(file,JSON.stringify({projectId:f.project.id,grantId:f.grant.grantId,claimed,executionId:q.executionId}))
  }
  const {projectId,grantId,claimed,executionId}=JSON.parse(readFileSync(file,'utf8'))
  const limits=getOwnerManagementDelegation(projectId).delegation.dispatchLimits
  assert.deepEqual(limits,{starts24h:1,cost24hMicros:180000,perStartMicros:180000})
  const usage=readOwnerGrantUsage(grantId)
  assert.deepEqual(usage,{runReservations:1,committedCostMicros:180000})
  assert.throws(()=>remainingOwnerDispatchMicros(projectId,limits,claimed+86400000-1),/次数已满/)
  assert.throws(()=>remainingOwnerDispatchMicros(projectId,limits,claimed+86400000),/费用额度已用尽/)
  const status=getProjectDb().prepare('SELECT status FROM agent_executions WHERE id=?').get(executionId).status
  assert.equal(status,again?'stale':'running')
  const extraAssignments=getProjectDb().prepare(`SELECT COUNT(*) AS n FROM project_owner_planning_links
    WHERE project_id=? AND json_extract(payload,'$.purpose')='owner_execution_assignment'`).get(projectId).n
  assert.equal(extraAssignments,0,'已有任务却重复请求安排')
  const executions=getProjectDb().prepare('SELECT COUNT(*) AS n FROM agent_executions WHERE project_id=?').get(projectId).n
  assert.equal(executions,1,'恢复时产生额外执行')
  log({extraAssignments,executions,q18:again?'reopened':'claimed',...usage,status,limits,blockedBefore24h:true,unresolvedHeld:true})
}

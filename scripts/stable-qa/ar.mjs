import { checkPublication } from "./security.mjs"
// 仅由 build.sh --ar 在隔离包中注入，不提供生产入口。
import assert from 'node:assert/strict'
import { checkVersionChoice } from './version-choice.mjs'
import { checkReconnect } from './mcp-reconnect.mjs'
import { checkAttachmentRace } from './attachment-race.mjs'
import { app } from 'electron'
import { checkCorrectionRestart, checkQuestionRestart } from './source-ratio.mjs'
import { checkWebEvidence } from './web-evidence.mjs'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { getConfigDir, getConfigPathForPrompt } from '../../apps/electron/src/main/lib/config-paths'
import { validateIsolatedPath } from '../../apps/electron/src/main/lib/startup-profile'
import { installResource, recoverResource } from '../../apps/electron/src/main/lib/resource-install'

export async function checkDesktop(win, dir) {
  assert(app.isPackaged)
  const meta = JSON.parse(readFileSync(app.getAppPath()+'/package.json','utf8'))
  assert(meta.gravitasTestBuild && meta.gravitasTestProfileName === 'Gravitas Stable QA')
  const hash = createHash('sha256').update(require('original-fs').readFileSync(app.getAppPath())).digest('hex')
  assert.equal(hash,readFileSync(dir+'/fingerprints','utf8').slice(0,64))
  assert.equal(app.getPath('userData'),dir+'/profile/electron')
  const root = dir+'/profile/owner-config'
  assert.equal(getConfigDir(),root)
  assert(await win.webContents.executeJavaScript("!!window.electronAPI && document.readyState==='complete' && document.body.innerText.length>0"))
  const restart = existsSync(dir+'/events.jsonl')
  const checks = []
  process.env.PROMA_TEST_CONFIG_DIR = dir+'/wrong'
  try {
    assert.equal(getConfigDir(),root)
    assert.equal(getConfigPathForPrompt('test'),root+'/test')
    assert(!existsSync(dir+'/wrong'))
  } finally { process.env.PROMA_TEST_CONFIG_DIR = root }
  for (const bad of [' ','.','/',app.getPath('home')+'/.gravitas']) assert.throws(()=>validateIsolatedPath(bad))
  const target=dir+'/installed'
  if (!restart) {
    mkdirSync(dir+'/bundle')
    writeFileSync(dir+'/bundle/version','one')
    installResource(dir+'/bundle',target,()=>true)
    assert.throws(()=>installResource(dir+'/bundle',target,()=>false))
    assert.equal(readFileSync(target+'/version','utf8'),'one')
    renameSync(target,dir+'/.gravitas-previous-installed')
  } else {
    recoverResource(target)
    assert.equal(readFileSync(target+'/version','utf8'),'one')
    writeFileSync(dir+'/bundle/version','two')
    installResource(dir+'/bundle',target,()=>true)
    assert.equal(readFileSync(target+'/version','utf8'),'two')
  }
  checks.push('profile','resource')
  checkRestore(dir,restart)
  checks.push('same-tick-backup-retention')
  checks.push(restart?'restore-full-config-skill':'backup-refusal-retention')
  await checkAcademicNode(dir,restart)
  checks.push('academic-packaged-node-minimal-env')
  checkSkill(dir,restart)
  checks.push(restart?'inactive-upgrade-local-protected':'origin-conflict')
  checkWorkflow(dir,restart)
  checks.push(restart?'draft-reopen':'workspace-workflows')
  await checkNote(win,restart)
  checks.push(restart?'note-reopen-switch':'note-unedited-reload-edit-switch')
  await checkWork(win,dir,restart)
  checks.push(restart?'work-resume':'work-idempotency-association-task-guard')
  await checkAttempts(dir,restart)
  checks.push(restart?'retry-history-unknown-blocked':'action-attempt-session')
  await checkEvents(dir,restart)
  checks.push(restart?'event-replay':'revoke-late-rebind-once')
  await checkReconnect(dir,()=>{},restart)
  checks.push('mcp-alias-blocked-text-read')
  checkVersionChoice(dir,()=>{},restart)
  checks.push('owner-critical-coverage-revision-facts')
  checks.push('returned-delivery-replay-blocked','returned-local-revision-not-reused')
  checkLocalFailure()
  checks.push('owner-local-failure-evidence')
  checkJournal(dir,restart)
  checks.push(restart?'reconciled-once-blocked':'interrupted-event-write')
  await checkGrant(dir,restart)
  checks.push(restart?'stale-grants-still-blocked':'live-grant-before-http')
  await checkBudget(dir,restart)
  checks.push(restart?'overage-held-reopen':'concurrent-limit-overage')
  await checkOutbound(dir,restart)
  checks.push(restart?'manual-receipt-no-replay':'independent-actions-one-dispatch')
  checkClaim(dir,restart)
  checks.push(restart?'one-start-after-reopen':'rival-claim-blocked')
  await checkReadModels(dir,restart)
  checks.push(restart?'reopen-summary-no-dispatch':'approval-parser-command-query')
  await checkEngines()
  checks.push('pi-ai-cancel-responses-route')
  checkEntryVerdicts(dir,restart)
  checks.push('4-entry-verdict')
  await checkRoomHandoff(dir,restart)
  checks.push('room-private-blind-handoff')
  await checkRoomVerdicts(dir,restart)
  checks.push('room-qualified-verdict-no-operation','room-legacy-veto-no-transfer')
  await checkCapabilityLease(dir,restart)
  checks.push('plugin-disable-mcp-revoke')
  await checkMemoryAccess(dir,restart)
  checks.push('memory-archive-unbind')
  await checkReviewBinding(restart)
  checks.push('video-evidence-stale')
  checkCapabilityRollback(dir,restart)
  checks.push('restore-scoped-capability-request')
  await checkWindowBridge(win)
  checks.push('ipc-invalid-dispose')
  await checkProjectRefresh(dir,restart)
  checks.push('project-refresh-isolation')
  await checkQuickDelivery(dir,restart,win)
  checks.push('quick-drafts-ack-once')
  checkLegacyTabs(dir,restart)
  checks.push('typed-tab-restore')
  await checkRetainedTasks(win, restart)
  checks.push('legacy-assignment-ipc')
  const label = '工作台回跳 ' + (restart ? '重开' : '首启')
  const workspaceId = ws.createAgentWorkspace(label).id
  const projectId = project.createProject({ title: label, description: '' }).id
  bindWorkspaceToProject(projectId, workspaceId)
  if (restart) {
    await checkCorrectionRestart(win,dir)
    await checkQuestionRestart(win, dir)
  }
  await checkPublication(win)
  checks.push("publication-native-consent")
  const firstQuestion = await checkWebEvidence(win, workspaceId, projectId, dir)
  checks.push('workbench-library-window-session')
  checks.push('workbench-first-selection-citation')
  checks.push('workbench-correction-recompute')
  checks.push('workbench-file-questions')
  checks.push('browser-protocol-secret-refusal-frame-guard')
  checks.push('workbench-answer-citation-loopback')
  checks.push('workbench-answer-web-locate')
  checks.push('workbench-page-csv-ratio')
  checks.push('workbench-file-revision')
  checks.push('workbench-period-watch')
  checks.push('workbench-watch-takeover-login')
  checks.push('workbench-login-evidence')
  checks.push('workbench-nested-login')
  checks.push('workbench-cookie-renewal-otp')
  await checkResourceLease(dir, restart)
  checks.push('workbench-resource-lease')
  let mediaChecks
  if (existsSync(dir+'/media')) {
    const { checkMedia } = await import('./media-delivery.mjs')
    mediaChecks = await checkMedia(dir,restart)
  }
  const { checkNavigation } = await import('./global-navigation.mjs')
  const {seedReviewDelivery}=await import('./review-delivery.mjs')
  const readReview=seedReviewDelivery(root,{projectId,workspaceId},restart)
  const navigation = await checkNavigation(win, dir, restart, label, readReview)
  checks.push(restart?'room-ui-conflict-blocked':'room-ui-adopt-html-owner-storyboard')
  checks.push('prototype-four-views-18-regions')
  checks.push('studio-talk-shell','studio-project-draft-not-sent','studio-session-tools-narrow')
  checks.push('studio-session-switch','studio-session-narrow','studio-title-cancel','studio-file-panel-fit-restore')
  checks.push(restart ? 'studio-history-reopen' : 'studio-return-personal-draft')
  checks.push('studio-module-colors','studio-project-create-cancel')
  checks.push('studio-project-index','studio-project-owner-board-tasks-settings','studio-project-management-return')
  const { checkHistoryRelations, checkHistoryCandidates } = await import('./history-relations.mjs')
  const history = await checkHistoryRelations(win, dir, restart)
  checks.push('history-relations-source-versions-task-attachment')
  await checkHistoryCandidates(history)
  checks.push('history-candidates-review-no-automatic-work')
  const { checkB2Work, checkB2Split } = await import('./b2-work.mjs')
  const b2 = await checkB2Work(win, dir, restart, history)
  checks.push('b2-independent-work-identity-continuation-reopen')
  checks.push(restart ? 'b2-reopen-version-bound-material' : 'b2-return-from-full-and-archived-session')
  checks.push(restart ? 'b2-direct-work-restore-home-and-project' : 'b2-project-without-recent-work-keeps-normal-entry')
  checks.push(restart ? 'b2-session-tools-follows-current-work-link' : 'b2-unregistered-session-has-no-work-source')
  checks.push(restart ? 'b2-work-restore-keeps-newer-home-navigation' : 'b2-work-restore-keeps-newer-project-index')
  checks.push('b2-work-dismissed-detail-ignores-late-source')
  checks.push(restart ? 'b2-isolated-rollback-and-restart-replay' : 'b2-atomic-failure-retry-and-checkpoint-reconciliation')
  const { checkB2Observation, checkOwnerObservation, checkB2ProjectStatus, checkB2PeriodicWatch } = await import('./b2-observation.mjs')
  await checkB2Observation(restart,history)
  checks.push(restart ? 'b2-observation-stale-evidence-after-file-change' : 'b2-observation-task-done-and-human-evidence')
  await checkOwnerObservation(win,dir,restart,history)
  checks.push(restart ? 'b2-owner-observation-recheck-on-reopen' : 'b2-owner-observation-read-only-return')
  if (restart) await checkB2Split(dir,history)
  checks.push(restart ? 'b2-history-explicit-split-keeps-both-origins' : 'b2-history-explicit-link-keeps-work-id')
  checks.push(restart ? 'b2-task-links-reopen-and-human-issue-resolution' : 'b2-explicit-task-links-deduplicate-execution-facts')
  await checkB2ProjectStatus(win,dir,restart,history)
  checks.push(restart ? 'b2-project-summary-shared-task-and-stale-evidence' : 'b2-project-summary-current-evidence-and-work-return')
  checks.push(restart ? 'b2-project-summary-does-not-treat-missing-coverage-as-zero' : 'b2-project-summary-counts-come-from-checked-scope')
  checks.push(restart ? 'b2-project-criterion-traces-stale-evidence-without-preview' : 'b2-project-criterion-traces-supporting-work-and-exact-file')
  const ownerWatchDelayMs=await checkB2PeriodicWatch(win,dir,restart,history)
  checks.push(restart ? 'b2-owner-periodic-recovery-resolved-issue-and-pause' : 'b2-owner-periodic-opt-in-and-observation-only')
  checks.push(restart ? 'b2-owner-next-step-follows-current-evidence' : 'b2-owner-next-step-is-bound-to-review')
  checks.push(restart ? 'b2-stall-repeated-overdue-and-source-loss' : 'b2-planned-wait-is-not-a-stall')
  checks.push(restart ? 'b2-overdue-reason-links-to-original-work' : 'b2-waiting-reason-visible-in-project-review')
  checks.push(restart ? 'b2-owner-watch-runs-on-short-sweep' : 'b2-owner-watch-keeps-check-interval')
  checks.push(restart ? 'b2-owner-plan-review-versioned-and-read-only' : 'b2-owner-plan-review-quiet-while-waiting')
  checks.push(restart ? 'b2-owner-watch-overdue-recovery-and-pause' : 'b2-owner-watch-never-activated-and-covered')
  checks.push(restart ? 'b2-board-watches-overdue-with-last-success' : 'b2-board-watches-inactive-without-opt-in')
  checks.push(restart ? 'b2-owner-plan-review-rechecks-the-current-plan' : 'b2-owner-plan-evidence-requires-a-review')
  checks.push(restart ? 'b2-owner-watch-rebuilds-unreadable-receipt' : 'b2-owner-watch-valid-receipt-is-readable')
  checks.push(restart ? 'b2-owner-watch-compares-full-checks-with-source-limits' : 'b2-owner-watch-first-cover-sets-comparison-baseline')
  checks.push(restart ? 'b2-inflight-and-overdue-task-basis' : 'b2-wait-shows-planned-start')
  checks.push(restart ? 'b2-owner-watch-rebound-source-resets-stall' : 'b2-owner-watch-duplicate-binding-keeps-baseline')
  checks.push(restart ? 'b2-owner-watch-withdrawal-hides-old-advice-before-due' : 'b2-owner-watch-unchanged-scope-keeps-complete-receipt')
  checks.push(restart ? 'b2-owner-watch-goal-revised-before-next-check' : 'b2-owner-watch-current-goal-receipt-is-present')
  checkOfficialDomains(dir)
  checks.push('official-role-scope-migration-68')
  appendFileSync(dir+'/events.jsonl',JSON.stringify({version:app.getVersion(),electron:process.versions.electron,hash,restart,checks,mediaChecks,firstQuestion,navigation,b2,ownerWatchDelayMs})+'\n')
  appendFileSync(dir+'/status','PASS\n')
  // 仅同一隔离包重开一次。events.jsonl 已落盘，第二次或失败时不再重启。
  if (!restart) app.relaunch()
}

import { checkResourceLease } from './resource-lease.mjs'
import * as ws from '../../apps/electron/src/main/lib/agent-workspace-manager'
import * as paths from '../../apps/electron/src/main/lib/config-paths'
import * as versions from '../../apps/electron/src/main/lib/workspace-config-version-service'

function checkRestore(dir,restart) {
  const record=dir+'/restore.json'
  if (!restart) {
    const slug=ws.createAgentWorkspace('AR06 restore').slug
    const folder=paths.getWorkspaceSkillsDir(slug)+'/example'
    mkdirSync(folder)
    writeFileSync(folder+'/SKILL.md','AR06 original')
    const now = Date.now
    const timestamp = now()
    try {
      Date.now = () => timestamp
      ws.setWorkspaceTypedContextCompilerEnabled(slug,true)
      ws.deleteWorkspaceSkill(slug,'example')
    } finally { Date.now = now }
    assert(!existsSync(folder))
    const id=versions.listWorkspaceSnapshots(slug).find(x=>x.description.includes('example')).id
    for (let i=0;i<49;i++) versions.autoSnapshotBeforeUpdate(slug,'fill')
    assert.equal(versions.listWorkspaceSnapshots(slug).length,50)
    assert(versions.getWorkspaceSnapshot(slug,id))
    writeFileSync(record,JSON.stringify({slug,id}))
    const blocked=ws.createAgentWorkspace('AR06 blocked').slug
    const snapshots=paths.getWorkspaceSnapshotsDir(blocked)
    const skill=paths.getWorkspaceSkillsDir(blocked)+'/kept'
    mkdirSync(skill)
    writeFileSync(skill+'/SKILL.md','kept')
    renameSync(snapshots,snapshots+'.saved')
    writeFileSync(snapshots,'blocked')
    assert.throws(()=>ws.deleteWorkspaceSkill(blocked,'kept'))
    assert.equal(readFileSync(skill+'/SKILL.md','utf8'),'kept')
    renameSync(snapshots,snapshots+'.blocked')
    renameSync(snapshots+'.saved',snapshots)
  } else {
    const {slug,id}=JSON.parse(readFileSync(record,'utf8'))
    assert(versions.getWorkspaceSnapshot(slug,id))
    assert.equal(versions.restoreWorkspaceSnapshot(slug,id).success,true)
    assert.equal(ws.getWorkspaceTypedContextCompilerEnabled(slug),true)
    assert.equal(readFileSync(paths.getWorkspaceSkillsDir(slug)+'/example/SKILL.md','utf8'),'AR06 original')
    assert(versions.getWorkspaceSnapshot(slug,id))
    assert.equal(versions.listWorkspaceSnapshots(slug).length,50)
  }
}

import { installMarketplaceSkill } from '../../apps/electron/src/main/lib/skill-marketplace-service'

import { capabilityHash } from '../../apps/electron/src/main/lib/project-owner-execution-source'

function checkSkill(dir,restart) {
  const state=dir+'/skill.json'
  const seed=(slug,name,version)=>{
    const folder=paths.getWorkspaceSkillsDir(slug)+'/test-origin'
    mkdirSync(folder,{recursive:true})
    writeFileSync(folder+'/SKILL.md',`---\nname: ${name}\nversion: ${version}.0.0\n---\n${name}`)
  }
  const install=(from,to)=>installMarketplaceSkill(to,{source:'workspace',sourceWorkspaceSlug:from},'test-origin')
  if (!restart) {
    const a=ws.createAgentWorkspace('AR07 source').slug
    const b=ws.createAgentWorkspace('AR07 independent').slug
    const c=ws.createAgentWorkspace('AR07 target').slug
    seed(a,'New',2)
    seed(b,'Independent',1)
    ws.toggleWorkspaceSkill(b,'test-origin',false)
    assert.throws(()=>install(a,b),/已存在|冲突/)
    assert.match(readFileSync(paths.getInactiveSkillsDir(b)+'/test-origin/SKILL.md','utf8'),/Independent/)
    writeFileSync(dir+'/ar07-freeze',capabilityHash(a))
    install(a,c)
    ws.toggleWorkspaceSkill(c,'test-origin',false)
    writeFileSync(state,JSON.stringify({a,b,c}))
  } else {
    const {a,b,c}=JSON.parse(readFileSync(state,'utf8'))
    assert.equal(capabilityHash(a),readFileSync(dir+'/ar07-freeze','utf8'))
    seed(a,'New',3)
    const updated=install(a,c)
    assert.equal(updated.enabled,false)
    assert.equal(updated.version,'3.0.0')
    assert.throws(()=>install(b,c),/冲突/)
    const local=paths.getInactiveSkillsDir(c)+'/test-origin/custom.txt'
    writeFileSync(local,'preserve')
    seed(a,'New',4)
    assert.throws(()=>install(a,c),/已修改/)
    assert.equal(readFileSync(local,'utf8'),'preserve')
    assert(!existsSync(paths.getWorkspaceSkillsDir(c)+'/test-origin'))
  }
}

import { ensureDomainWorkflowForWorkspace, DOMAIN_WORKFLOW_BINDINGS } from '../../apps/electron/src/main/lib/domain-workflow-installer'
import { ensureMarketingWorkflowForWorkspace } from '../../apps/electron/src/main/lib/marketing/marketing-workflow-installer'
import { getWorkflowDefinition, saveWorkflowDefinition } from '../../apps/electron/src/main/lib/workflow-service'
import { updateSettings } from '../../apps/electron/src/main/lib/settings-service'

function checkWorkflow(dir,restart) {
  const state = dir+'/workflows.json'
  const record = restart ? JSON.parse(readFileSync(state,'utf8')) : {
    a:ws.createAgentWorkspace('AR08 Alpha').id, b:ws.createAgentWorkspace('AR08 Beta').id,
  }
  const {a,b} = record
  for (const [pkg,install] of [
    ['marketing',ensureMarketingWorkflowForWorkspace],
    ['outbound',id=>ensureDomainWorkflowForWorkspace(DOMAIN_WORKFLOW_BINDINGS[0],id)],
  ]) {
    if (!restart) {
      const first=install(a)
      assert(first.installed,pkg+first.message)
      const draft=saveWorkflowDefinition({...getWorkflowDefinition(first.workflowId),status:'draft',name:'custom '+pkg})
      const second=install(b)
      assert(second.installed,pkg+second.message)
      assert.notEqual(draft.id,second.workflowId)
      record[pkg]=[draft.id,second.workflowId,draft.updatedAt]
    }
    const [one,two,time]=record[pkg]
    assert.equal(install(b).workflowId,two)
    assert.equal(install(a).workflowId,one)
    const kept=getWorkflowDefinition(one)
    assert.equal(kept.workspaceId,a)
    assert.equal(kept.updatedAt,time)
    assert.equal(kept.name,'custom '+pkg)
    assert.equal(kept.status,'draft')
    assert.equal(getWorkflowDefinition(two).workspaceId,b)
    for (const [id,owner] of [[one,a],[two,b]]) {
      assert(ws.getAgentWorkspace(owner))
      assert.equal(JSON.parse(readFileSync(paths.getWorkflowTemplateInstallationPath(id),'utf8')).workspaceId,owner)
    }
  }
  if (!restart) writeFileSync(state,JSON.stringify(record))
}

async function checkNote(win,restart) {
  const web=win.webContents
  const file=paths.getScratchPadPath()
  if (!restart) {
    updateSettings({onboardingCompleted:true, tutorialBannerDismissed:true, themeMode:"light"})
    // 另一窗口留下内容，未编辑的原窗口卸载时不能空写覆盖。
    writeFileSync(file,'AR08-existing')
    const loaded=new Promise(resolve=>web.once('did-finish-load',resolve))
    web.reload()
    await loaded
  }
  const expected=restart?'AR08-edited':'AR08-existing'
  assert.equal(readFileSync(file,'utf8').trim(),expected)
  await web.executeJavaScript(`(async()=>{
    const wait=async read=>{
      for(let i=0;i<70;i++) {
        const result=read()
        if(result) return result
        await new Promise(resolve=>setTimeout(resolve,80))
      }
      throw Error('未找到 '+read+' '+document.body.innerText.slice(0,120))
    }
    const button=name=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===name)
    await wait(()=>button('便签') || document.querySelector('[aria-label="展开侧边栏"]'))
    document.querySelector('[aria-label="展开侧边栏"]')?.click()
    ;(await wait(()=>button('便签'))).click()
    const editor=await wait(()=>[...document.querySelectorAll('.ProseMirror')].find(e=>e.innerText.trim()===${JSON.stringify(expected)}))
    if (!${restart}) {
      editor.focus()
      const range=document.createRange()
      range.selectNodeContents(editor)
      const sel=getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
      document.execCommand('insertText',false,'AR08-edited')
      await wait(()=>editor.innerText.trim()==='AR08-edited')
    }
    ;(await wait(()=>button('首页'))).click()
    await wait(()=>!editor.isConnected)
    ;(await wait(()=>button('便签'))).click()
    await wait(()=>[...document.querySelectorAll('.ProseMirror')].some(e=>e.innerText.trim()==='AR08-edited'))
    window.dispatchEvent(new Event('beforeunload'))
  })()`,true)
  assert.equal(readFileSync(file,'utf8').trim(),'AR08-edited')
}

import * as chat from '../../apps/electron/src/main/lib/conversation-manager'
import * as project from '../../apps/electron/src/main/lib/project-sqlite-store'
import * as goals from '../../apps/electron/src/main/lib/goal-service'

async function checkWork(win,dir,restart) {
  const state=dir+'/work.json'
  const invoke=command=>win.webContents.executeJavaScript('window.electronAPI.applyWorkCommand('+JSON.stringify(command)+')')
  if (!restart) {
    const c=chat.createConversation('AR09')
    const m={id:'ar09-message',content:'整理变更后请我审核',role:'user',createdAt:Date.now()}
    chat.appendMessage(c.id,m)
    const command={kind:'delegate',conversationId:c.id,messageId:m.id,expectedText:m.content}
    const before=project.listProjects().length
    assert(!goals.listGoals().some(g=>g.work?.source.conversationId===c.id))
    const first=await invoke(command)
    assert(!first.work.projectId)
    assert.equal((await invoke(command)).id,first.id)
    assert.equal(project.listProjects().length,before)
    const a=project.createProject({title:'AR09 Alpha',description:''})
    const b=project.createProject({title:'AR09 Beta',description:''})
    const link={kind:'associate',workId:first.id,revision:1,projectId:a.id}
    assert.equal((await invoke(link)).work.projectId,a.id)
    await assert.rejects(invoke(link))
    assert(!(await invoke({...link,revision:2,projectId:null})).work.projectId)
    const t=project.createTaskDraft(a.id,{title:'AR09',description:'',tokenBudget:23,permissionRequests:['read'],assigneeMemberId:'member'})
    const kept=project.confirmTaskDraft(t.id)
    assert.equal(kept.tokenBudget,23)
    assert.deepEqual(kept.permissionRequests,['read'])
    assert.equal(kept.assigneeMemberId,'member')
    const sub=project.createSubTask(t.id,{title:'sub',description:''})
    assert.throws(()=>project.updateTask(t.id,{parentId:sub.id}))
    assert.throws(()=>project.createTask(b.id,{title:'cross',description:'',parentId:t.id}))
    writeFileSync(state,JSON.stringify({command,id:first.id}))
  } else {
    const {command,id}=JSON.parse(readFileSync(state,'utf8'))
    const resumed=await invoke(command)
    assert.equal(resumed.id,id)
    assert.equal(resumed.work.revision,3)
    assert(!resumed.work.projectId)
    assert.equal(resumed.todos.length,1)
    assert.equal(chat.getConversationMessages(command.conversationId)[0].content,command.expectedText)
    const next=goals.updateGoalTodoStatus(id,resumed.todos[0].id,'in_progress')
    assert.equal(next.todos[0].status,'in_progress')
  }
}

import * as flow from '../../apps/electron/src/main/lib/workflow-service'

import { executeWorkflowAgentNode } from '../../apps/electron/src/main/lib/workflow-agent-executor'
async function checkAttempts(dir,restart) {
  const state=dir+'/attempt.json'
  const id='qa-identity'
  const node='check'
  if (!restart) {
    const workspaceId=ws.createAgentWorkspace('AR10 workspace').id
    flow.saveWorkflowDefinition({
      format:'paa.workflow',formatVersion:'1.0',id,workspaceId,name:'attempts',status:'draft',version:'0.1.0',trigger:{kind:'manual'},
      nodes:[{id:'start',kind:'start',title:'开始'},
        {id:node,kind:'agent',title:'审阅',config:{prompt:'核对'},retry:{maxAttempts:2,backoff:'fixed'}},
        {id:'end',kind:'end',title:'结束'}],
      edges:[{id:'a',from:'start',to:node},{id:'b',from:node,to:'end'}],
      layout:{nodes:{start:{x:0,y:0},check:{x:100,y:0},end:{x:200,y:0}}},createdAt:Date.now(),updatedAt:Date.now(),
    })
    flow.publishWorkflowDefinition(id,{version:'1.0.0'})
    const run=flow.createWorkflowRun(id,{})
    const first=flow.startWorkflowNode(id,run.id,node).nodeRuns[node]
    flow.bindWorkflowAttemptSession(id,run.id,node,first.attemptId,'qa-first')
    flow.failWorkflowNode(id,run.id,node,{code:'offline',message:'离线',retryable:true})
    flow.retryWorkflowNode(id,run.id,node)
    const second=flow.startWorkflowNode(id,run.id,node).nodeRuns[node]
    assert.equal(second.actionId,first.actionId)
    assert.notEqual(second.attemptId,first.attemptId)
    assert.throws(()=>flow.currentWorkflowAttempt(id,run.id,node,first.attemptId))
    flow.completeWorkflowNode(id,run.id,node,{ok:true})
    const def=flow.getWorkflowDefinition(id)
    flow.saveWorkflowDefinition({...def,nodes:def.nodes.map(n=>n.id===node ?
      {...n,kind:'tool',config:{toolName:'Read'},capabilityPolicy:{allowedTools:['Read']}}:n)})
    const external=flow.createWorkflowRun(id,{})
    const lease=flow.acquireWorkflowSideEffectLease(id,external.id,node).nodeRuns[node]
    assert.equal(lease.actionId,lease.sideEffect.idempotencyKey)
    const cancelled=flow.createWorkflowRun(id,{})
    flow.acquireWorkflowSideEffectLease(id,cancelled.id,node)
    flow.cancelWorkflowRun(id,cancelled.id)
    const empty=flow.createWorkflowRun(id,{})
    const outcome=await executeWorkflowAgentNode(id,empty.id,node,'local',undefined,{
      sessionFactory:{create:()=>({id:'empty'})},runner:{async run(_,cb){cb.onComplete([])}}
    })
    assert.equal(outcome.status,'blocked')
    const lost=flow.createWorkflowRun(id,{})
    let delivered=0
    await executeWorkflowAgentNode(id,lost.id,node,'local',undefined,{
      sessionFactory:{create:()=>({id:'lost'})},runner:{async run(input){
        const [tool]=workflowTools([{name:'Read',async execute(){delivered++;throw Error('lost')}}],input.workflowCapabilityPolicy)
        await tool.execute({})
      }}
    })
    assert.equal(delivered,1)
    assert.throws(()=>flow.resolveWorkflowSideEffect(id,lost.id,node,'retry'),/幂等键/)
    writeFileSync(dir+'/lost-run',lost.id)
    const ok=flow.createWorkflowRun(id,{})
    const confirmed=await executeWorkflowAgentNode(id,ok.id,node,'local',undefined,{
      sessionFactory:{create:()=>({id:'native'})},runner:{async run(input,cb){
        let hits=0
        const tools=()=>workflowTools([{name:'Read',async execute(){hits++}}],input.workflowCapabilityPolicy)
        await assert.rejects(tools()[0].execute({wrong:true}),/参数/)
        await tools()[0].execute({})
        await assert.rejects(tools()[0].execute({other:true}),/派发/)
        assert.equal(hits,1)
        cb.onComplete([
        {type:'assistant',message:{content:[{type:'tool_use',id:'use',name:'Read'}]}},
        {type:'user',message:{content:[{type:'tool_result',tool_use_id:'use',is_error:false,content:'ok'}]}}
      ])}}
    })
    assert.equal(confirmed.nodeRuns[node].sideEffect.status,'confirmed')
    writeFileSync(state,JSON.stringify({cancelled:cancelled.id,rid:run.id,external:external.id,attempt:second.attemptId,key:lease.actionId}))
  } else {
    const {rid,external,attempt,key,cancelled}=JSON.parse(readFileSync(state,'utf8'))
    const lostId=readFileSync(dir+'/lost-run','utf8')
    assert.throws(()=>flow.resolveWorkflowSideEffect(id,lostId,node,'retry'),/幂等键/)
    assert.equal(flow.getWorkflowRun(id,lostId).nodeRuns[node].sideEffect.dispatch,'unkeyed')
    assert(flow.listRecoverableWorkflowRuns().some(r=>r.id===cancelled))
    assert.throws(()=>flow.resolveWorkflowSideEffect(id,cancelled,node,'retry'))
    assert.equal(flow.resolveWorkflowSideEffect(id,cancelled,node,'confirm').status,'cancelled')
    assert(!flow.listRecoverableWorkflowRuns().some(r=>r.id===cancelled))
    const final=flow.getWorkflowRun(id,rid).nodeRuns[node]
    assert.equal(final.attemptId,attempt)
    assert.equal(final.previousAttempts[0].agentSessionId,'qa-first')
    assert.equal(final.previousAttempts[0].error.code,'offline')
    const pending=flow.getWorkflowRun(id,external).nodeRuns[node]
    assert.equal(pending.status,'blocked')
    assert.equal(pending.sideEffect.idempotencyKey,key)
    assert.throws(()=>flow.retryWorkflowNode(id,external,node))
    assert.throws(()=>flow.acquireWorkflowSideEffectLease(id,external,node))
  }
}

import { withAgentRun, nextAgentAttempt } from '../../apps/electron/src/main/lib/agent-run-context'
import { getAppEventBus } from '../../apps/electron/src/main/lib/app-event-bus'
import { getRunStore } from '../../apps/electron/src/main/lib/run-store'
import { createAgentSession } from '../../apps/electron/src/main/lib/agent-session-manager'

async function checkEvents(dir,restart) {
  const state=dir+'/events-state.json'
  const store=getRunStore()
  const events=getAppEventBus()
  if (!restart) {
    const {id}=createAgentSession('AR11')
    const old=goals.createGoal({title:'旧目标',objective:'A'})
    const fresh=goals.createGoal({title:'新目标',objective:'B'})
    goals.bindSessionToGoal(id,old.id)
    const complete=()=>events.dispatch(id,{kind:'agent_event',event:{type:'complete'}})
    await withAgentRun(id,()=>true,old.id,async()=>{
      goals.bindSessionToGoal(id,fresh.id)
      const before=goals.getGoal(fresh.id).evidence.length
      events.dispatch(id,{kind:'agent_event',event:{type:'error',message:'重试'}})
      nextAgentAttempt(id)
      complete()
      complete()
      assert.equal(goals.getGoal(fresh.id).evidence.length,before)
    })
    await withAgentRun(id,()=>false,fresh.id,async()=>complete())
    const records=store.query().filter(r=>r.sessionId===id)
    assert.equal(records.length,2)
    assert.equal(records[0].runId,records[1].runId)
    assert.notEqual(records[0].attemptId,records[1].attemptId)
    writeFileSync(state,JSON.stringify({id,run:records[0].runId}))
  } else {
    const {id,run}=JSON.parse(readFileSync(state,'utf8'))
    const records=store.query().filter(r=>r.sessionId===id && r.runId===run)
    assert.deepEqual(records.map(r=>r.status).sort(),['completed','failed'])
    assert.equal(new Set(records.map(r=>r.id)).size,2)
  }
}

function checkJournal(dir,restart) {
  const id='qa-identity'
  if (!restart) {
    const run=flow.createWorkflowRun(id,{})
    const path=paths.getWorkflowRunEventsPath(id,run.id)
    flow.acquireWorkflowSideEffectLease(id,run.id,'check')
    renameSync(path,path+'.kept')
    mkdirSync(path)
    assert.throws(()=>flow.requireWorkflowSideEffectIntervention(id,run.id,'check','待核账'))
    assert(existsSync(paths.getWorkflowRunPath(id,run.id)+'.pending'))
    renameSync(path,path+'.fault')
    renameSync(path+'.kept',path)
    appendFileSync(path,'{"broken":')
    writeFileSync(dir+'/journal-id',run.id)
  } else {
    const rid=readFileSync(dir+'/journal-id','utf8')
    assert(!existsSync(paths.getWorkflowRunPath(id,rid)+'.pending'))
    assert.equal(flow.getWorkflowRun(id,rid).nodeRuns.check.status,'blocked')
    const events=flow.listWorkflowRunEvents(id,rid)
    assert.equal(events.filter(e=>e.type==='side_effect_intervention_required').length,1)
    assert.equal(new Set(events.map(e=>e.id)).size,events.length)
    assert.throws(()=>flow.retryWorkflowNode(id,rid,'check'))
    assert.throws(()=>flow.acquireWorkflowSideEffectLease(id,rid,'check'))
  }
}

import { insertPilotGrantFixture } from '../../apps/electron/src/main/lib/project-pilot-test-helpers'
import * as budget from '../../apps/electron/src/main/lib/project-pilot-budget-ledger'
import { createPilotRequestFetch } from '../../apps/electron/src/main/lib/project-pilot-request-exit'

function qaPilot(maxCostMicros=1000,queueOnly=false) {
  const p=project.createProject({title:'隔离授权',description:''})
  const task=project.createTask(p.id,{title:'测试',description:'',workspaceId:'workspace-a',assignee:{userId:'agent-executor',displayName:'执行员工'}})
  const grantId='grant-'+p.id
  const sessionId='session-'+p.id
  const commandId='cmd-'+p.id
  const executionId='exec-'+p.id
  insertPilotGrantFixture({grantId,projectId:p.id,workspaceId:'workspace-a',channelId:'channel-a',modelId:'glm-5.3-flash',
    maxCostMicros,maxRuns:2,maxRework:0,expiresAt:Date.now()+3600000,createdAt:Date.now()})
  budget.reserveAndQueuePilotCommand({commandId,projectId:p.id,grantId,idempotencyKey:'run',
    taskId:task.id,sourceVersion:task.updatedAt,sourceHash:budget.hashPilotTaskSource(task),
    employeeId:'executor',role:'executor',reworkOrdinal:0},{executionId,prompt:'执行'})
  if (!queueOnly) budget.claimPilotCommandStart(executionId,commandId,1,sessionId)
  return {grantId,commandId,executionId,sessionId}
}

function qaBody(content) {
  return JSON.stringify({model:'glm-5.3-flash',max_tokens:100,messages:[{role:'user',content}]})
}

async function checkGrant(dir,restart) {
  const db=project.getProjectDb()
  const bad=["state='paused'",'expires_at=1','policy_revision=policy_revision+1',"approval_fingerprint='old'"]
  const path=dir+'/grants.json'
  const list=restart?JSON.parse(readFileSync(path,'utf8')):bad.map(()=>qaPilot())
  let hits=0
  for (const [i,ctx] of list.entries()) {
    const send=createPilotRequestFetch({...ctx,baseFetch:async()=>{hits++;throw Error('unexpected')}})
    if (!restart) db.prepare('UPDATE pilot_runtime_grants SET '+bad[i]+' WHERE id=?').run(ctx.grantId)
    await assert.rejects(send('https://example.invalid',{method:'POST',body:qaBody('grant')}),/Pilot/)
    assert(db.prepare('SELECT id FROM pilot_commands WHERE id=?').get(ctx.commandId))
    assert(!db.prepare('SELECT request_id FROM pilot_request_reservations WHERE command_id=?').get(ctx.commandId))
  }
  assert.equal(hits,0)
  if (!restart) writeFileSync(path,JSON.stringify(list))
}

async function checkBudget(dir,restart) {
  const lostFile=dir+'/ar14-lost.json'
  const lost=restart?JSON.parse(readFileSync(lostFile,'utf8')):qaPilot()
  let sent=0
  const dispatch=createPilotRequestFetch({...lost,baseFetch:()=>{sent++;throw Error('offline')}})
  const post=body=>dispatch('https://example.invalid',{method:'POST',body})
  if (!restart) {
    writeFileSync(lostFile,JSON.stringify(lost))
    await assert.rejects(post(qaBody('lost')),/offline/)
  }
  await assert.rejects(post(qaBody('lost')+' '),/Pilot/)
  assert.equal(sent,restart?0:1)
  const file=dir+'/budget.json'
  const ctx=restart?JSON.parse(readFileSync(file,'utf8')):qaPilot(200)
  const db=project.getProjectDb()
  const rows=()=>db.prepare('SELECT * FROM pilot_request_reservations WHERE command_id=?').all(ctx.commandId)
  let hits=0
  const send=createPilotRequestFetch({...ctx,baseFetch:async()=>{
    hits++
    return new Response(JSON.stringify({usage:{prompt_tokens:1000,completion_tokens:1000}}),{headers:{'content-type':'application/json'}})
  }})
  const request=content=>send('https://example.invalid',{method:'POST',body:qaBody(content)})
  if (!restart) {
    const results=await Promise.allSettled([request('A'),request('B')])
    assert.equal(results[0].status,'fulfilled')
    assert.equal(results[1].status,'rejected')
    assert.match(results[1].reason.message,/超过可用额度/)
    for (let i=0;i<80&&rows()[0]?.state==='reserved';i++) await new Promise(resolve=>setTimeout(resolve,20))
    writeFileSync(file,JSON.stringify(ctx))
  }
  await assert.rejects(request('C'),/Pilot/)
  assert.equal(hits,restart?0:1)
  assert.equal(rows().length,1)
  assert.equal(rows()[0].state,'needs_reconcile')
  assert.equal(rows()[0].observed_cost_micros,'650')
  assert.equal(rows()[0].settled_cost_micros,null)
  assert.equal(budget.getPilotGrantBudgetUsage(ctx.grantId).committedCostMicros,650)
}

import * as outbound from '../../apps/electron/src/main/lib/new-media/controlled-actions'
import { registerControlledActionExecutor } from '../../apps/electron/src/main/lib/new-media/new-media-controlled-executor'

async function checkOutbound(dir,restart) {
  const file=dir+'/outbound.json'
  let entered
  const started=new Promise(resolve=>{entered=resolve})
  let hits=0
  registerControlledActionExecutor({
    kind:'publish', platform:'douyin', describe:()=> '离线验收',
    execute:async input=>{
      input.beforeSend()
      hits++
      entered(input)
      return new Promise(()=>{})
    }
  })
  const submit=async actor=>{
    const action=await outbound.requestControlledAction({kind:'publish',platform:'douyin',targetId:'qa-version-1',summary:'合成稿'},actor)
    return outbound.approveControlledAction(action.id)
  }
  if (!restart) {
    const a=await submit('qa-user')
    const b=await submit('qa-scheduler')
    void outbound.executeControlledAction(a.id).catch(entered)
    const first=await started
    assert.equal(first.actionId,a.id)
    await assert.rejects(outbound.executeControlledAction(b.id,'scheduler'),/待对账/)
    assert.equal(hits,1)
    writeFileSync(file,JSON.stringify({a:a.id,b:b.id,attempt:first.attemptId}))
  } else {
    const {a,b,attempt}=JSON.parse(readFileSync(file,'utf8'))
    const interrupted=(await outbound.listControlledActions()).find(x=>x.id===a)
    assert(interrupted.retryRequiresReconciliation)
    assert.equal(interrupted.executionAttemptId,attempt)
    await assert.rejects(outbound.executeControlledAction(b),/待对账/)
    const done=await outbound.reconcileControlledExecution(a,{platformAccepted:true,note:'合成回执'})
    assert.equal(done.status,'executed')
    await assert.rejects(outbound.executeControlledAction(b),/已经外发/)
    assert.equal(hits,0)
  }
}

function checkClaim(dir,restart) {
  const file=dir+'/claim.json'
  const ctx=restart?JSON.parse(readFileSync(file,'utf8')):qaPilot(1000,true)
  const {executionId,commandId,sessionId}=ctx
  const db=project.getProjectDb()
  const count=()=>db.prepare('SELECT count(*) AS n FROM pilot_runtime_start_attempts WHERE execution_id=?').get(executionId).n
  const claim=()=>budget.claimPilotCommandStart(executionId,commandId,1,sessionId)
  if (!restart) {
    const e=project.getAgentExecution(executionId)
    const other=project.createAgentExecution({id:'rival-'+e.id,projectId:e.projectId,entityType:'task',entityId:e.entityId,
      sessionId:'rival-'+sessionId,agentId:e.agentId,status:'running',prompt:'已有领取'})
    db.prepare("UPDATE agent_executions SET owner_command_id='other' WHERE id=?").run(other.id)
    assert.throws(claim,/其他领取记录/)
    assert.equal(count(),0)
    assert.equal(project.getAgentExecution(executionId).status,'queued')
    db.prepare("UPDATE agent_executions SET status='completed' WHERE id=?").run(other.id)
    claim()
    writeFileSync(file,JSON.stringify(ctx))
  }
  assert.throws(claim)
  assert.equal(count(),1)
}

import { generateProjectSummary } from '../../apps/electron/src/main/lib/project-summary-service'
import { parsePilotHumanRequest } from '../../apps/electron/src/main/lib/project-pilot-human-request'
import { listOwnerExecutionCommands } from '../../apps/electron/src/main/lib/project-owner-command-view'
import { listOwnerTaskMaterializationHistory } from '../../apps/electron/src/main/lib/project-owner-materialization-history'

async function checkReadModels(dir,restart) {
  const file=dir+'/summary-id'
  const projectId=restart?readFileSync(file,'utf8'):project.createProject({title:'只读摘要',description:''}).id
  if (!restart) writeFileSync(file,projectId)
  const summary=await generateProjectSummary(projectId)
  assert.equal(summary.projectId,projectId)
  assert.equal(summary.title,'只读摘要')
  assert.equal(parsePilotHumanRequest('【需要人工：权限】等待批准').category,'权限')
  assert.equal(parsePilotHumanRequest('【需要人工：权限】等待批准【人工拒绝】'),null)
  assert.deepEqual(listOwnerExecutionCommands({projectId}),[])
  assert.deepEqual(listOwnerTaskMaterializationHistory({projectId}),[])
  assert.equal(project.listAgentExecutionsByProject(projectId).length,0)
}

import { AISDKAgentAdapter } from '../../apps/electron/src/main/lib/adapters/ai-sdk-agent-adapter'
import { PiAgentAdapter } from '../../apps/electron/src/main/lib/adapters/pi-agent-adapter'
import { resolvePiApi } from '../../apps/electron/src/main/lib/adapters/pi-model-registry'
import { createAgentAISDKModel } from '@gravitas/core/providers/ai-sdk-bridge'

async function checkEngines() {
  for (const adapter of [new PiAgentAdapter(),new AISDKAgentAdapter()]) {
    const input={sessionId:'qa-runtime',prompt:'offline',abortSignal:AbortSignal.abort()}
    for (let pass=0;pass<2;pass++) {
      await assert.rejects(adapter.query(input)[Symbol.asyncIterator]().next(),err=>err.name==='AbortError')
    }
    adapter.dispose()
  }
  assert.equal(resolvePiApi('openai-responses'),'openai-responses')
  const urls=[]
  const options={provider:'openai-responses',protocol:'openai-chat',modelId:'offline',
    apiKey:'test',baseUrl:'https://example.invalid/v1',
    fetch:async url=>{urls.push(String(url));throw new Error('offline')}}
  assert.throws(()=>createAgentAISDKModel({...options,protocol:'anthropic-messages'}),/协议/)
  const model=createAgentAISDKModel(options)
  await assert.rejects(model.doGenerate({prompt:[{role:'user',content:[{type:'text',text:'合成'}]}]}))
  assert.deepEqual(urls,['https://example.invalid/v1/responses'])
}

import { admitAgentRun } from '../../apps/electron/src/main/lib/agent-run-admission'
import { bindWorkflowDispatch, claimWorkflowDispatch, scopeWorkflowInput, workflowTools, workflowSkillPaths } from '../../apps/electron/src/main/lib/workflow-runtime-scope'
import { runtimeReceipt, runFailureSubtype } from '../../apps/electron/src/main/lib/agent-run-verdict'

function checkEntryVerdicts(dir,restart) {
  const file=dir+'/admission.json'
  const ctx=restart?JSON.parse(readFileSync(file,'utf8')):qaPilot(1000,true)
  const sessionId='private-'+ctx.sessionId
  if (!restart) {
    const e=project.getAgentExecution(ctx.executionId)
    project.createAgentExecution({id:sessionId,projectId:e.projectId,entityType:'task',entityId:e.entityId,
      sessionId,agentId:e.agentId,status:'running',prompt:'隔离执行'})
    project.getProjectDb().prepare("UPDATE agent_executions SET owner_command_id=? WHERE id=?").run(ctx.commandId,sessionId)
    writeFileSync(file,JSON.stringify(ctx))
  }
  const input={sessionId,userMessage:'只读',agentRuntime:'pi'}
  for (const source of ['owner','agent','employee','workflow']) {
    const binding=source==='owner'?{commandId:ctx.commandId,executionId:'stale'}:undefined
    assert.throws(()=>admitAgentRun({...input,source},binding),/dispatcher/)
  }
  const tail={type:'result',subtype:'success',total_cost_usd:0.01}
  const replay={allowedTools:['Write']}
  bindWorkflowDispatch(replay,'Write',{},'original',()=>true,true)
  assert.throws(()=>claimWorkflowDispatch(replay,'Write',{}),/幂等键/)
  claimWorkflowDispatch(replay,'Write',{idempotency_key:'original'})
  const scope=scopeWorkflowInput({workflowCapabilityPolicy:{allowedTools:[]},mcpServers:{a:{enabled:true}}})
  assert.equal(scope.disableTools,true)
  assert.deepEqual(workflowSkillPaths('/skills',{allowedTools:['Agent']}),[])
  assert.deepEqual(workflowTools([{name:'Read'}],{allowedTools:['Agent']}),[])
  assert.deepEqual(scope.mcpServers,{})
  assert.deepEqual(workflowTools([{name:'Read'},{name:'Write'}],{allowedTools:['Read']}),[{name:'Read'}])
  const r=runtimeReceipt([{type:'user',message:{content:[{type:'tool_result',is_error:false}]}},
    {type:'assistant',error:'rate_limit'},tail])
  assert.equal(runFailureSubtype(r),'error_during_execution')
  assert.equal(r.runtimeResult,tail)
  assert.equal(runFailureSubtype({...r,stoppedByUser:true}),undefined)
}

import { WorkspaceRoomStore, roomKey, sealed } from '../../apps/electron/src/main/lib/workspace-room'
import { RoomService } from '../../apps/electron/src/main/lib/workspace-room-service'

async function checkRoomHandoff(dir,restart) {
  const root=dir+'/room'
  mkdirSync(root,{recursive:true})
  const service=new RoomService(new WorkspaceRoomStore(root))
  const access={id:roomKey({workspaceId:'ar20'}),sessionId:'qa',
    sources:()=>[{id:'x',sourceId:'doc',version:'1',text:'QA',location:'A1',title:'QA',gaps:[],capturedAt:10}],
    provider:()=>({fingerprint:'shared',destination:'qa',run:async()=>JSON.stringify({message:'定向答卷',citations:[1]})})}
  const read=()=>service.request(access,{kind:'read'}).room
  const ask={audience:'reviewer',question:'审核',channelId:'a',modelId:'m',snapshotId:'s'}
  const preview=change=>service.request(access,{kind:'preview',revision:read().revision,ask:{...ask,...change}}).preview
  if (!restart) {
    const {token}=preview({})
    service.request(access,{kind:'submit',revision:0,token})
    await new Promise(resolve=>setImmediate(resolve))
  }
  assert.equal(read().rounds.length,1)
  assert.match(preview({}).prompt,/定向答卷/)
  for (const changed of [{channelId:'b'},{modelId:'m2'},{audience:'analyst'},{audience:'independent'}]) {
    assert.doesNotMatch(preview(changed).prompt,/定向答卷/)
  }
  const round=read().rounds[0]
  assert.equal(sealed({...round,audience:'independent',replies:[...round.replies,...round.replies]}),true)
}

import * as extensions from '../../apps/electron/src/main/lib/plugin-manager'
import { McpClientManager } from '../../apps/electron/src/main/lib/agent-runtime/mcp-client'

async function checkCapabilityLease(dir,restart) {
  const id='qa.persisted'
  const state=()=>extensions.listPluginStates().find(item=>item.id===id)
  if (!restart) {
    assert.equal(extensions.importPluginFromManifest({id,name:'隔离清单',version:'1'}),true)
    assert.equal((await extensions.setPluginEnabled(id,false)).enabled,false)
  }
  assert.equal(state().enabled,false)
  let calls=0
  const key='qa.temporary'
  extensions.registerPlugin({id:key,name:'受控测试'}, {contributeTools:()=>[{
    name:'qa_permission_test',description:'qa',parameters:{type:'object',properties:{}},
    execute:async()=>{ calls++; return {content:'ok',isError:false,toolCallId:''} },
  }]})
  const tool=extensions.collectContributingTools().find(t=>t.name==='qa_permission_test')
  const ctx={sessionId:'qa',cwd:dir}
  assert.equal((await tool.execute({},ctx)).isError,false)
  await extensions.setPluginEnabled(key,false)
  assert.equal((await tool.execute({},ctx)).isError,true)
  extensions.removePlugin(key)
  const file=dir+'/ar21-workspace'
  const slug=restart?readFileSync(file,'utf8'):ws.createAgentWorkspace('AR21').slug
  if (restart) assert.equal(ws.getWorkspaceMcpConfig(slug).servers.qa.enabled,false)
  else writeFileSync(file,slug)
  const entry={type:'http',url:'https://example.invalid',enabled:true}
  ws.saveWorkspaceMcpConfig(slug,{servers:{qa:entry}})
  const group=new McpClientManager({qa:entry,b:entry},dir,{workspaceSlug:slug})
  group.servers=['qa','b'].map(name=>({name,client:{listResources:async()=>{
    if(name==='b') ws.saveWorkspaceMcpConfig(slug,{servers:{}})
    return {resources:[{name}]}
  }}}))
  assert.deepEqual((await group.listAllResources()).map(row=>row.server),['b'])
  ws.saveWorkspaceMcpConfig(slug,{servers:{qa:entry}})
  const snapshot=ws.getWorkspaceMcpConfig(slug).servers
  const manager=new McpClientManager(snapshot,dir,{workspaceSlug:slug})
  manager.servers=[{name:'qa',client:{listTools:async()=>({tools:[{name:'read'}]}),callTool:async()=>{calls++}}}]
  const [read]=await manager.listAllTools()
  manager.servers[0].client.callTool=async()=>{
    ws.saveWorkspaceMcpConfig(slug,{servers:{qa:{...entry,enabled:false}}})
    return {content:[{type:'text',text:'late-secret'}]}
  }
  const late=await read.execute({},{...ctx,sessionId:'late-'+restart})
  assert.equal(late.isError,true)
  assert(!late.content.includes('late-secret'))
  const stale=new McpClientManager(snapshot,dir,{workspaceSlug:slug})
  stale.servers=manager.servers
  assert.deepEqual(await stale.listAllTools(),[])
  assert.equal((await read.execute({},ctx)).isError,true)
  assert.equal(calls,1)
}

import { bindRuntimeSessionIdentity } from '../../apps/electron/src/main/lib/agent-runtime/runtime-session-identity'
import { updateAgentSessionMeta } from '../../apps/electron/src/main/lib/agent-session-manager'
import { bindWorkspaceToProject, unbindWorkspaceFromProject } from '../../apps/electron/src/main/lib/project-workspace-bindings'
import { createMemoryItem, updateMemoryItem, searchScopedMemoryItems } from '../../apps/electron/src/main/lib/memory-plugin-service'
import { executeReadProjectMemoryTool } from '../../apps/electron/src/main/lib/agent-runtime/tool-impls/project-memory-tool'

async function checkMemoryAccess(dir,restart) {
  const file=dir+'/ar22.json'
  let data
  if (!restart) {
    const workspace=ws.createAgentWorkspace('AR22')
    const p=project.createProject({title:'AR22',description:''})
    bindWorkspaceToProject(p.id,workspace.id)
    const session=createAgentSession('AR22',undefined,workspace.id)
    updateAgentSessionMeta(session.id,{projectId:p.id})
    const input={title:'QA22',content:'仅授权工作可读',kind:'fact',tags:[],confidence:1,sourceRunId:null,sourceSessionId:session.id}
    createMemoryItem({...input,content:'个人私有'})
    const write=()=>createMemoryItem({...input,scope:{kind:'project',projectIds:[p.id]}}).id
    data={sessionId:session.id,archived:write(),current:write(),projectId:p.id,workspaceId:workspace.id}
    writeFileSync(file,JSON.stringify(data))
  } else data=JSON.parse(readFileSync(file,'utf8'))
  const ctx={sessionId:data.sessionId,cwd:dir,runtime:'pi',boundSession:{}}
  bindRuntimeSessionIdentity(ctx.boundSession,ctx)
  const read=memoryId=>executeReadProjectMemoryTool({memoryId},ctx)
  if (!restart) {
    assert.match((await read(data.archived)).content,/仅授权工作可读/)
    updateMemoryItem(data.archived,{archivedAt:Date.now()})
    assert.match((await read(data.archived)).content,/已归档/)
    assert.match((await read(data.current)).content,/仅授权工作可读/)
    unbindWorkspaceFromProject(data.projectId,data.workspaceId)
  }
  assert.deepEqual(searchScopedMemoryItems({sessionId:data.sessionId,query:'QA22'}),[])
  assert.match((await read(data.current)).content,/不在当前会话授权范围/)
}

import * as videoVersions from '../../apps/electron/src/main/lib/new-media/editorial-video-versions'
import { putNewMediaRecord as writeMediaRecord } from '../../apps/electron/src/main/lib/new-media/new-media-sqlite-store'
import { dirname as assetDirectory } from 'node:path'

async function checkReviewBinding(restart) {
  const topicId='ar23', assetId='00000000-0000-4000-8000-000000000023'
  const path=videoVersions.editorialVideoPath(assetId)
  const id=videoVersions.videoVersionId(topicId,assetId)
  if (!restart) {
    mkdirSync(assetDirectory(path),{recursive:true})
    writeFileSync(path,'QA synthetic bytes')
    for (const index of [0,1]) writeFileSync(videoVersions.shotPath(assetId,index),'shot-'+index)
  }
  const sha256=await videoVersions.fileDigest(path)
  const shotHashes=await Promise.all([0,1].map(index=>videoVersions.fileDigest(videoVersions.shotPath(assetId,index))))
  const video={assetId,sha256,sourceHash:'story',shotHashes}
  const version={...video,id,draftId:'draft',revisedShotIndex:0}
  const current={video,fingerprint:'frozen'}
  const check=()=>videoVersions.getEditorialVideoOwnerAcceptance(topicId,assetId,sha256,current)
  if (!restart) {
    const reviewDigest=videoVersions.videoReviewDigest(current.fingerprint,video,version)
    await writeMediaRecord(videoVersions.VIDEO_VERSION_KIND,version)
    await writeMediaRecord(videoVersions.VIDEO_OWNER_ACCEPTANCE_KIND,{id,reviewDigest,acceptance:{topicId,assetId,sha256,verdict:'approved'}})
    assert.equal((await check()).verdict,'approved')
    await writeMediaRecord(videoVersions.VIDEO_VERSION_KIND,{...version,revisedShotIndex:1})
  }
  assert.equal(await check(),undefined)
  assert.equal((await videoVersions.getEditorialVideoOwnerAcceptance(topicId,assetId,sha256)).verdict,'approved')
}

import { capabilityDigest, capabilityRequest } from '../../apps/electron/src/main/lib/employee-capability-request'

function checkCapabilityRollback(dir,restart) {
  const file=dir+'/capability-history.json'
  let data
  const request=(agentId,w='a')=>capabilityRequest(agentId,w,project.getActiveAgentEmployeeCapabilityVersions(agentId,w))
  if (!restart) {
    const {id:agentId}=project.createAgentEmployee({name:'QA24',role:'测试',description:'',channelId:'qa'})
    const adopt=(versionNumber,content,parentVersionId)=>project.adoptAgentEmployeeCapabilityVersion({
      agentId,workspaceId:'a',scope:'workspace',source:'manual',versionNumber,content,contentHash:capabilityDigest(content),parentVersionId,
    })
    const base=adopt(1,'原始能力')
    const candidate=adopt(2,'复盘候选',base.id)
    const frozen=request(agentId)
    assert.match(frozen.prompt,/复盘候选/)
    assert.equal(request(agentId,'b').prompt,'')
    assert.equal(project.previewAgentEmployeeCapabilityRollback(agentId,candidate.id).targetVersionId,base.id)
    project.rollbackAgentEmployeeCapabilityVersion(agentId,candidate.id,'隔离验收')
    data={agentId,base:base.id,frozen}
    writeFileSync(file,JSON.stringify(data))
  } else data=JSON.parse(readFileSync(file,'utf8'))
  const current=request(data.agentId)
  assert.deepEqual(current.versionIds,[data.base])
  assert.match(current.prompt,/原始能力/)
  assert.doesNotMatch(current.prompt,/复盘候选/)
  assert.notEqual(current.hash,data.frozen.hash)
  assert.equal(project.listAgentEmployeeCapabilityRollbackAudits(data.agentId).length,1)
}

import { QUICK_TASK_IPC_CHANNELS as quickChannels } from '../../apps/electron/src/types/settings'

async function checkWindowBridge(win) {
  const js=code=>win.webContents.executeJavaScript(code)
  assert.equal(await js(`(async()=>{
    const api=window.electronAPI
    try { await api.submitQuickTask({mode:'bad',text:'invalid'}); return false }
    catch(e) { if (!String(e).includes('快速任务参数无效')) return false }
    window.__qaFocus=0
    window.__qaStop=api.onQuickTaskFocus(()=>{window.__qaFocus++})
    return true
  })()`),true)
  win.webContents.send(quickChannels.FOCUS,{invalid:true})
  win.webContents.send(quickChannels.FOCUS)
  assert.equal(await js('window.__qaFocus'),1)
  await js('window.__qaStop();window.__qaStop();true')
  win.webContents.send(quickChannels.FOCUS)
  assert.equal(await js('window.__qaFocus'),1)
  await js('delete window.__qaStop; delete window.__qaFocus')
}

import { ProjectRefresh, tasksForProject } from '../../apps/electron/src/renderer/components/projects/project-task-view-sync'

async function checkProjectRefresh(dir,restart) {
  const path=dir+'/ar26.json'
  if (!restart) {
    const a=project.createProject({title:'A26',description:''})
    const b=project.createProject({title:'B26',description:''})
    const task=project.createTask(b.id,{title:'新版',description:''})
    writeFileSync(path,JSON.stringify([a.id,b.id,task.id]))
  }
  const [a,b,id]=JSON.parse(readFileSync(path,'utf8'))
  const refresh=new ProjectRefresh()
  const errors=[],rows=[]
  let finish
  const slow=new Promise(resolve=>{finish=resolve})
  const status=(name,failed)=>{if(failed) errors.push(name)}
  const old=refresh.read('任务',()=>slow,()=>rows.push('旧值'),status)
  const data=project.listTasks(b,{includeSubTasks:true,includeDrafts:true})
  await refresh.read('任务',async()=>data,all=>rows.push(...tasksForProject(b,all).map(t=>t.id)),status)
  await refresh.read('纪要',async()=>{throw Error('offline')},()=>rows.push('错误'),status)
  finish([])
  await old
  assert.throws(()=>tasksForProject(a,data))
  assert.deepEqual(rows,[id])
  assert.deepEqual(errors,['纪要'])
}

import { QuickTaskDelivery } from '../../apps/electron/src/main/lib/quick-task-delivery'
import { createQuickTaskWindow, getQuickTaskWindow } from '../../apps/electron/src/main/lib/quick-task-window'

async function checkQuickDelivery(dir,restart,win) {
  const service=new QuickTaskDelivery(dir+'/ar27',(data,id)=>chat.getConversationMessages(id).some(m=>m.role==='user'&&m.content===data.text))
  const interrupted=new QuickTaskDelivery(dir+'/ar27-interrupted',()=>false,35)
  const missed={commandId:'00000000-0000-4000-8000-000000000127',mode:'agent',text:'keep-me'}
  if (!restart) await assert.rejects(interrupted.send(missed,7,()=>interrupted.acknowledge(7,missed.commandId,missed.commandId)),/未确认/)
  assert.deepEqual(interrupted.restore(),[missed])
  await assert.rejects(interrupted.send(missed,7,()=>{}),/待核对/)
  const data={commandId:'00000000-0000-4000-8000-000000000027',mode:'chat',text:'QA27'}
  let sent=0
  const send=()=>service.send(data,win.webContents.id,()=>{
    sent++
    const target=chat.createConversation('AR27')
    service.acknowledge(win.webContents.id,data.commandId,target.id)
    chat.appendMessage(target.id,{id:'ar27',role:'user',content:data.text,createdAt:Date.now()})
  })
  if (!restart) {
    await assert.rejects(service.send(data,undefined,()=>{sent++}),/未就绪/)
    await send()
  }
  await send()
  assert.equal(sent,restart?0:1)
  createQuickTaskWindow()
  const panel=getQuickTaskWindow().webContents
  if (panel.isLoadingMainFrame()) await new Promise(resolve=>panel.once('did-finish-load',resolve))
  const js=code=>panel.executeJavaScript(code)
  if (!restart) await js('window.electronAPI.saveQuickTask('+JSON.stringify({...data,mode:'agent'})+')')
  const drafts=await js('window.electronAPI.restoreQuickTasks()')
  assert.equal(drafts.find(item=>item.mode==='agent').text,'QA27')
  if (restart) {
    for (let i=0;i<40 && !await js("document.querySelector('textarea')?.value==='QA27'");i++) await new Promise(resolve=>setTimeout(resolve,100))
    panel.send(quickChannels.FOCUS)
    assert.equal(await js("document.querySelector('textarea')?.value"),'QA27')
    const result=await js(`(async()=>{
      const original=FileReader.prototype.readAsDataURL
      let resume
      try {
        FileReader.prototype.readAsDataURL=function(file){resume=()=>original.call(this,file)}
        const dt=new DataTransfer()
        dt.items.add(new File(['qa'],'pending-ar27.txt',{type:'text/plain'}))
        const input=document.querySelector('input[type=file]')
        input.files=dt.files
        input.dispatchEvent(new Event('change',{bubbles:true}))
        const send=[...document.querySelectorAll('button')].find(b=>b.innerText.includes('发送'))
        await new Promise(r=>setTimeout(r,100))
        const blocked=send.disabled
        resume()
        for(let i=0;i<40 && send.disabled;i++) await new Promise(r=>setTimeout(r,50))
        return [blocked,!send.disabled,document.body.innerText.includes('pending-ar27.txt')]
      } finally { FileReader.prototype.readAsDataURL=original }
    })()`)
    assert.deepEqual(result,[true,true,true])
    await checkAttachmentRace(win,false,['pending-ar27.txt'])
  }
  await assert.rejects(win.webContents.executeJavaScript('window.electronAPI.restoreQuickTasks()'),/来源窗口无效/)
}

import { delegationPolicy } from '../../apps/electron/src/main/lib/plugins/official-delegation'
import { coverage, migrationRows, filterMigration, routes } from '../../apps/electron/src/renderer/components/workbench/studio-migration'
import { directoryAllowed } from '../../apps/electron/src/main/lib/plugins/official-registry'

function checkOfficialDomains(dir) {
  const rows=migrationRows(readFileSync(dir+'/migration.md','utf8'))
  assert.deepEqual(rows.map(row=>row.id),Array.from({length:68},(_,i)=>i+1))
  assert.deepEqual(Object.keys(routes).map(Number),rows.map(row=>row.id))
  assert.equal(new Set(rows.map(row=>row.name)).size,68)
  assert.deepEqual(coverage.map(level=>filterMigration(rows,'',level).length),[68,13,41,14])
  for (const row of rows) {
    assert(row.route && row.check && row.path)
    if ('hidden' in row.route) assert.equal(row.decision,'保持隐藏')
  }
  const policy=name=>delegationPolicy(name,'bypassPermissions','zhipu','glm-5.3-flash',()=>undefined)
  assert.equal(policy('new-media-designer').permissionMode,'safe')
  assert.equal(policy('new-media-designer').disableTools,true)
  assert.equal(policy('new-media-designer').thinkingLevel,'low')
  assert.equal(policy('review').thinkingLevel,undefined)
  assert.equal(policy('review').permissionMode,'bypassPermissions')
  assert.equal(directoryAllowed('unregistered'),false)
}

// 旧面板退出后，已有指派仍通过正式的项目接口读取。
async function checkRetainedTasks(win, restart) {
  const member = project.ensureMemberByName('AR29 Reviewer')
  if (!restart) {
    const scope = project.createProject({title:'AR29',description:''})
    for (const name of ['Reviewer','Other']) {
      project.createTask(scope.id,{title:'AR29 '+name,description:'',
        assignee:{userId:'paa-AR29 '+name,displayName:'AR29 '+name}})
    }
  }
  const items = await win.webContents.executeJavaScript(
    'window.electronAPI.paa.project.listMyWork('+JSON.stringify(member.memberId)+')')
  assert.deepEqual(items.map(item => item.title),['AR29 Reviewer'])
  assert.deepEqual(items,project.listMyWork(member.memberId))
}

import { migrateLegacyTabState } from '../../apps/electron/src/renderer/lib/session-state'

function checkLegacyTabs(dir,restart) {
  const path = dir+'/tabs.json'
  const {command:{conversationId:id}} = JSON.parse(readFileSync(dir+'/work.json','utf8'))
  if (!restart) writeFileSync(path,JSON.stringify({tabs:[{type:'agent',sessionId:id},{type:'chat',sessionId:id}],activeTabId:id}))
  const tabs = JSON.parse(readFileSync(path,'utf8'))
  const valid = new Set(chat.getConversationMessages(id).length ? [id] : [])
  assert.deepEqual(migrateLegacyTabState(tabs,valid,new Set()),{mode:'chat',conversationId:id,agentSessionId:null})
  assert.equal(migrateLegacyTabState(tabs,new Set(),new Set()),null)
}


import { ownerPlanningLocalFailure } from '../../apps/electron/src/main/lib/project-owner-planning-run-service'

function checkLocalFailure() {
  const reason='真实冒烟请求次数边界无效'
  const result={type:'result',session_id:'owner-local',subtype:'error_during_execution',finish_reason:'error',
    result:'',errors:[reason],usage:{input_tokens:0,output_tokens:0},
    owner_planning_usage:{inputTokens:null,outputTokens:null,cacheReadTokens:null,cacheWriteTokens:null}}
  assert.equal(ownerPlanningLocalFailure(result,'owner-local'),reason)
  for(const changed of [{session_id:'other'},{usage:{input_tokens:1,output_tokens:0}},{total_cost_usd:0.1},
    {errors:[reason,'network']},{result:'partial'}]) {
    assert.equal(ownerPlanningLocalFailure({...result,...changed},'owner-local'),undefined)
  }
}


// 真实盲测中出现过“先肯定，再要求核实交集”却声明无异议。只重放合成样例。
import { beginRound as startRoomRound } from '../../apps/electron/src/main/lib/workspace-room'
import { transferRoomReport } from '../../apps/electron/src/main/lib/workspace-room-transfer'
async function checkRoomVerdicts(dir,restart) {
  const scope={workspaceId:'qa-verdict',projectId:'synthetic-verdict'}
  const store=new WorkspaceRoomStore(dir+'/room')
  const id=roomKey(scope)
  const service=new RoomService(store)
  const source={id:'src',sourceId:'sales',title:'合成明细',version:'1',text:'独立访客数待确认',location:'第一行',
    allowArchive:true,gaps:[],filters:['地区：北区'],capturedAt:1}
  const access={id,sessionId:'verdict',sources:()=>[source],target:()=> 'tab',provider:()=>({
    fingerprint:'local',destination:'QA',run:async agent=>{
      assert(!restart)
      return JSON.stringify({message:agent==='analyst'?'结论与数字正确。但需确认两渠道客户集合是否重叠。':'证据不足，交集未知。',
        citations:[1],dissent:agent==='reviewer',filter:{label:'地区',value:'南区'}})
    }})}
  const read=()=>store.read(id)
  const ask={channelId:'local',modelId:'qa',snapshotId:'s',question:'核对原文',audience:'independent'}
  const preview=audience=>service.request(access,{kind:'preview',ask:{...ask,audience},revision:read().revision}).preview
  if(!restart) {
    service.request(access,{kind:'permission',revision:0,agent:'analyst',allow:true,channelId:'local',modelId:'qa'})
    const {token}=preview('independent')
    service.request(access,{kind:'submit',token,revision:read().revision})
    await new Promise(resolve=>setImmediate(resolve))
    store.change(id,read().revision,r=>{
      const draftId=startRoomRound(r,'草稿','analyst','qa',[source])
      Object.assign(r.rounds.at(-1).replies[0],{state:'done',message:'原稿',citations:['src']})
      const reviewId=startRoomRound(r,'审核','reviewer','qa',[source])
      const review=r.rounds.at(-1)
      review.edit={draftId,version:1,paragraphId:'p'}
      Object.assign(review.replies[0],{state:'done',message:'审核结论：不通过（引用错误）',citations:['src'],approvesEdit:true,dissent:false})
      r.reports.push({artifactId:'artifact',baseVersion:1,version:2,at:1,paragraphs:[{id:'p',agent:'analyst',roundId:draftId,reviewId}]})
    })
  }
  assert.equal(read().operations.length,0)
  assert.equal(read().rounds[0].replies[0].verdictConflict,true)
  for(const audience of ['discussion','reviewer']) {
    const {history}=JSON.parse(preview(audience).prompt)
    assert.equal(history[0].answers[0].verdictConflict,true)
    assert.equal(history[0].answers[0].dissent,true)
  }
  assert.deepEqual(JSON.parse(preview('independent').prompt).history,[])
  for(const destination of ['owner','storyboard']) {
    await assert.rejects(transferRoomReport(store,scope,'verdict',{
      kind:'transfer',destination,artifactId:'artifact',version:2,revision:read().revision,
    },()=>{}),/未决问题/)
  }
  assert.equal(read().transfers?.length??0,0)
}


// 由安装包的真实执行器运行；无终端 PATH、无用户项目、无外部请求。
async function checkAcademicNode(dir,restart) {
  const {LocalRunExecutor}=await import('../../apps/electron/src/main/lib/academic/run-executor')
  const root=dir+'/academic-node-'+(restart?'reopen':'first')
  mkdirSync(root,{recursive:true})
  writeFileSync(root+'/check.cjs',`
    if (process.env.PROMA_TEST_CONFIG_DIR || process.env.NODE_OPTIONS) process.exit(41)
    if (process.argv[2] !== 'a b;echo') process.exit(42)
    console.log(JSON.stringify([process.versions.node,6*7]))
  `)
  const logPath=root+'/run.log'
  const previous=process.env.PATH
  try {
    process.env.PATH='/usr/bin:/bin'
    const result=await new LocalRunExecutor().execute({
      projectRoot:root,runId:'fixture',logPath,
      input:{interpreter:'node',scriptPath:'check.cjs',args:['a b;echo']},
      budget:{maxOutputBytes:4096,timeoutMs:15000},
    },new AbortController().signal)
    assert.equal(result.exitCode,0)
    assert.deepEqual(JSON.parse(readFileSync(logPath,'utf8')),[process.versions.node,42])
  } finally {
    if(previous===undefined) delete process.env.PATH
    else process.env.PATH=previous
  }
}

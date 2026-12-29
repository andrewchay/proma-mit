// E12 仅在隔离包使用。每次退出后复制合成 profile 到下一版本，保留上轮快照。
import assert from 'node:assert/strict'
import { app } from 'electron'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { getConfigDir } from '../../apps/electron/src/main/lib/config-paths'
import * as chat from '../../apps/electron/src/main/lib/conversation-manager'
import * as project from '../../apps/electron/src/main/lib/project-sqlite-store'
import { getGoal, listGoals } from '../../apps/electron/src/main/lib/goal-service'
import * as actions from '../../apps/electron/src/main/lib/new-media/controlled-actions'
import { registerControlledActionExecutor } from '../../apps/electron/src/main/lib/new-media/new-media-controlled-executor'

export async function checkDesktop(win, dir) {
  const root = dir + '/profile/owner-config'
  const meta = JSON.parse(readFileSync(app.getAppPath()+'/package.json','utf8'))
  assert(app.isPackaged && meta.gravitasTestBuild && meta.gravitasTestProfileName === 'Gravitas Stable QA')
  assert.equal(getConfigDir(), root)
  assert.equal(app.getPath('userData'), dir + '/profile/electron')
  const hash = createHash('sha256').update(require('original-fs').readFileSync(app.getAppPath())).digest('hex')
  assert.equal(hash, readFileSync(dir+'/fingerprints','utf8').slice(0,64))
  const file = root + '/e12.json'
  const hits = root + '/e12-dispatch.jsonl'
  const state = existsSync(file) ? JSON.parse(readFileSync(file,'utf8')) : { boots: [] }
  const phase = state.boots.length
  assert(phase < 4)
  const version = app.getVersion()
  if (phase === 1) assert(version.localeCompare(state.boots[0].version, 'en', {numeric:true}) > 0)
  if (phase >= 2) assert.deepEqual({ version, hash }, state.boots[phase-2])
  let release
  const started = new Promise(resolve => { release = resolve })
  registerControlledActionExecutor({
    kind:'publish', platform:'douyin', describe:()=> 'E12 离线测试',
    execute: async input => {
      input.beforeSend()
      appendFileSync(hits, JSON.stringify({ action:input.actionId, attempt:input.attemptId })+'\n')
      if (phase) throw Error('重复派发')
      release(input.attemptId)
      return new Promise(()=>{})
    },
  })
  const delegate = () => win.webContents.executeJavaScript('window.electronAPI.applyWorkCommand('+JSON.stringify(state.command)+')')
  if (!phase) {
    const c = chat.createConversation('E12')
    const message = { id:'e12-first', role:'user', content:'合成资料，请整理后交我审核', createdAt:Date.now() }
    chat.appendMessage(c.id, message)
    state.command = { kind:'delegate', conversationId:c.id, messageId:message.id, expectedText:message.content }
    state.work = (await delegate()).id
    state.project = project.createProject({title:'E12', description:''}).id
    state.task = project.createTask(state.project,{title:'旧版待办',description:'合成记录'}).id
    const submit = async actor => {
      const a = await actions.requestControlledAction({kind:'publish',platform:'douyin',targetId:'e12-synthetic',summary:'合成稿'}, actor)
      return (await actions.approveControlledAction(a.id)).id
    }
    state.action = await submit('e12-first')
    state.other = await submit('e12-retry')
    void actions.executeControlledAction(state.action).catch(release)
    state.attempt = await started
    assert.equal(typeof state.attempt,'string')
  }
  if (phase === 1) {
    chat.appendMessage(state.command.conversationId,{id:'e12-second',role:'user',content:'新版补充',createdAt:Date.now()})
    state.extra = project.createTask(state.project,{title:'新版待办',description:''}).id
  }
  const messages = chat.getConversationMessages(state.command.conversationId)
  assert.deepEqual(messages.map(m=>[m.id,m.content]),[
    ['e12-first',state.command.expectedText], ...(phase ? [['e12-second','新版补充']] : []),
  ])
  assert.deepEqual(project.listTasks(state.project).map(t=>t.id).sort(),[state.task,...(phase?[state.extra]:[])].sort())
  assert.equal(project.getTask(state.task).description,'合成记录')
  if (phase) assert.equal(project.getTask(state.extra).title,'新版待办')
  assert.equal(getGoal(state.work).work.source.conversationId,state.command.conversationId)
  if (phase !== 2) assert.equal((await delegate()).id,state.work)
  assert.deepEqual(listGoals().filter(g=>g.work?.source.conversationId===state.command.conversationId).map(g=>g.id),[state.work])
  const action = (await actions.listControlledActions()).find(a=>a.id===state.action)
  assert.equal(action.executionAttemptId,state.attempt)
  if (phase) assert.equal(action.retryRequiresReconciliation,true)
  if (phase !== 2) await assert.rejects(actions.executeControlledAction(state.other),/待对账/)
  assert.deepEqual(readFileSync(hits,'utf8').trim().split('\n').map(s=>JSON.parse(s)),[{action:state.action,attempt:state.attempt}])
  state.boots.push({version,hash})
  writeFileSync(file, JSON.stringify(state))
  appendFileSync(dir+'/events.jsonl',JSON.stringify({
    phase, version, hash, electron:process.versions.electron, messages:messages.length, tasks:project.listTasks(state.project).length,
    work:1, dispatches:1, reconciliation:!!action.retryRequiresReconciliation,
    identity:createHash('sha256').update(JSON.stringify([state.work,state.task,state.action,state.attempt])).digest('hex'),
  })+'\n')
  appendFileSync(dir+'/status','PASS\n')
}

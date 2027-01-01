// 仅随 Stable QA 打包。保存、换回和对账都限定在本轮隔离运行目录。
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { getConfigDir, getAgentSessionMessagesPath } from '../../apps/electron/src/main/lib/config-paths'
import { getProjectDb } from '../../apps/electron/src/main/lib/project-sqlite-store'
import { studioHistoryWork } from '../../apps/electron/src/main/lib/project-history-work'

const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex')
const readJson = path => JSON.parse(readFileSync(path,'utf8'))
const studyFile = 'B2 合成回款依据.csv'
const receiptText = 'B2 合成复算，余额 0。'
const checkpointPath = (dir,name) => dir+'/b2-rehearsal/'+name

function checkpoint(dir, name, scope) {
  assert.equal(getConfigDir(),dir+'/profile/owner-config')
  const dest = checkpointPath(dir,name)
  mkdirSync(dest,{recursive:true,mode:0o700})
  const databasePath=dest+'/paa.db'
  getProjectDb().exec("VACUUM INTO '"+databasePath.replaceAll("'","''")+"'")
  const candidates = {
    'workspaces.json': getConfigDir()+'/agent-workspaces.json',
    'sessions.json': getConfigDir()+'/agent-sessions.json',
    'file-journal.jsonl': getConfigDir()+'/file-mutations.jsonl',
    'prior.jsonl': getAgentSessionMessagesPath(scope.prior),
    'primary.jsonl': getAgentSessionMessagesPath(scope.primary),
    'artifact.csv': dir+'/b2-study/'+studyFile,
  }
  const files={'paa.db':digest(databasePath)}
  for (const [filename,source] of Object.entries(candidates)) {
    if (!existsSync(source)) {
      assert.equal(filename,'primary.jsonl')
      continue
    }
    copyFileSync(source,dest+'/'+filename)
    files[filename]=digest(dest+'/'+filename)
  }
  writeFileSync(dest+'/manifest.json',JSON.stringify(files))
}

function payload(db,scope) {
  return db.prepare('SELECT payload FROM project_history_work WHERE project_id=? AND workspace_id=?')
    .get(scope.projectId,scope.workspaceId)?.payload ?? null
}

function reconcile(dir, scope, accepted, workId) {
  for (const [name,sha] of Object.entries(readJson(dir+'/manifest.json'))) assert.equal(digest(dir+'/'+name),sha)
  const db=new DatabaseSync(dir+'/paa.db',{readOnly:true})
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    assert(db.prepare('SELECT project_id FROM project_workspace_bindings WHERE project_id=? AND workspace_id=?')
      .get(scope.projectId,scope.workspaceId))
    const revisions=db.prepare("SELECT revision FROM project_owner_revisions WHERE project_id=? AND subject_key='project' ORDER BY revision")
      .all(scope.projectId).map(row=>row.revision)
    assert.deepEqual(revisions,accepted?[1,2]:[1])
    const scopeExecutions=db.prepare('SELECT count(*) AS total FROM agent_executions WHERE project_id=? AND (owner_command_id IS NOT NULL OR pilot_command_id IS NOT NULL)').get(scope.projectId)
    assert.equal(scopeExecutions.total,0)
    const registry=payload(db,scope)
    if (accepted) {
      const {works,rejected}=JSON.parse(registry)
      assert.equal(works.length,1)
      assert.equal(works[0].id,workId)
      assert.deepEqual([...works[0].sessionIds].sort(),[scope.primary,scope.prior].sort())
      assert.deepEqual(works[0].goalIds,['project-goal:'+scope.projectId])
      assert.equal(works[0].issue,'复核第二笔回款的证明')
      assert.deepEqual(rejected,[scope.unrelated])
      assert(readFileSync(dir+'/primary.jsonl','utf8').includes(receiptText))
    } else {
      assert.equal(registry,null)
      if (existsSync(dir+'/primary.jsonl')) assert(!readFileSync(dir+'/primary.jsonl','utf8').includes(receiptText))
    }
    const workspace=readJson(dir+'/workspaces.json').workspaces.find(row=>row.id===scope.workspaceId)
    assert(workspace?.rootPath.endsWith('/b2-study'))
    const rows=readJson(dir+'/sessions.json').sessions
    for (const id of [scope.primary,scope.prior,scope.unrelated]) {
      const source=rows.find(row=>row.id===id)
      assert.equal(source?.workspaceId,scope.workspaceId)
      assert.equal(source?.projectId,scope.projectId)
      assert.equal(!!source?.archived,id===scope.prior)
    }
    assert(readFileSync(dir+'/prior.jsonl','utf8').includes('B2 前期隔离记录'))
    assert(readFileSync(dir+'/artifact.csv','utf8').includes('1000,100,600,300'))
    assert(readFileSync(dir+'/file-journal.jsonl','utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line))
      .some(event=>event.sessionId===scope.primary && event.status==='ok' && event.path.endsWith('/'+studyFile)))
    return {workCount:registry?1:0,sourceSessionsVerified:3,goalRevision:revisions.at(-1),ownerExecutionRecords:scopeExecutions.total}
  } finally { db.close() }
}

export function startB2Rehearsal(dir, scope) {
  checkpoint(dir,'before-confirmation',scope)
}

export function finishB2Rehearsal(dir, scope) {
  const database=getProjectDb()
  const before=payload(database,scope)
  const {works:[work]}=JSON.parse(before)
  const request={kind:'review',projectId:scope.projectId,workspaceId:scope.workspaceId,
    workId:work.id,revision:work.revision,issue:work.issue,goalIds:work.goalIds,requestId:randomUUID()}
  const injected=new Error('隔离事务提交前中断')
  assert.throws(database.transaction(()=>{
    const reply=studioHistoryWork(request)
    assert.equal(reply.works[0].revision,work.revision+1)
    throw injected
  },'immediate'),error=>error===injected)
  assert.equal(payload(database,scope),before)
  const committed=studioHistoryWork(request)
  const after=payload(database,scope)
  assert.equal(committed.works[0].id,work.id)
  assert.equal(committed.works[0].revision,work.revision+1)
  assert.deepEqual(studioHistoryWork(request),committed)
  assert.equal(payload(database,scope),after)
  writeFileSync(checkpointPath(dir,'retry.json'),JSON.stringify(request))
  checkpoint(dir,'committed',scope)
  const rolledBack=reconcile(checkpointPath(dir,'before-confirmation'),scope,false)
  const persisted=reconcile(checkpointPath(dir,'committed'),scope,true,work.id)
  return { failedTransactionRolledBack:true, sameReceiptReplayed:true, rolledBack, persisted }
}

export function reopenB2Rehearsal(dir, scope) {
  const request=readJson(checkpointPath(dir,'retry.json'))
  const database=getProjectDb()
  const before=payload(database,scope)
  const reply=studioHistoryWork(request)
  assert.equal(reply.works[0].revision,request.revision+1)
  assert.equal(payload(database,scope),before)
  const accepted=checkpointPath(dir,'committed')
  const baseline=checkpointPath(dir,'before-confirmation')
  const copy=checkpointPath(dir,'restore-target')
  cpSync(accepted,copy,{recursive:true,errorOnExist:true,force:false})
  reconcile(copy,scope,true,request.workId)
  const staging=checkpointPath(dir,'restore-staging')
  cpSync(baseline,staging,{recursive:true,errorOnExist:true,force:false})
  const displaced=checkpointPath(dir,'restore-displaced')
  renameSync(copy,displaced)
  renameSync(staging,copy)
  const rolledBack=reconcile(copy,scope,false)
  reconcile(displaced,scope,true,request.workId)
  renameSync(copy,checkpointPath(dir,'restore-baseline'))
  renameSync(displaced,copy)
  const restored=reconcile(copy,scope,true,request.workId)
  assert.equal(payload(database,scope),before)
  return { restartReplayUnchanged:true, isolatedCheckpointReplaced:true, rolledBack, restored }
}

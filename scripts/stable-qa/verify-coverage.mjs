// 核对同一隔离包的两次启动。不得跨构建拼接各自通过的项目。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const prefix = process.argv[2]
const rows = readFileSync(prefix+'.jsonl','utf8').trim().split('\n').map(line=>JSON.parse(line))
const summary = readFileSync(prefix+'.txt','utf8').trim().split('\n')
assert.deepEqual(summary.slice(0,2),['PASS first','PASS restart'])
const boots = rows.filter(r=>r.fingerprint)
assert.equal(boots.length,2)
const first = rows.slice(0,rows.indexOf(boots[1]))
const second = rows.slice(first.length)
for (const r of boots) {
  assert.equal(r.fingerprint,boots[0].fingerprint)
  assert.equal(r.version,boots[0].version)
  assert.equal(r.prototype,boots[0].prototype)
  assert(r.info.bridge && r.info.ready==='complete')
}
for(const [i,screen] of ['home','work'].entries()){
  const actual = JSON.parse(summary.at(i-2))
  assert.equal(actual.name,screen)
  assert.equal(actual.actual.length,4+i)
  assert.deepEqual(actual.actual,actual.expected)
}
const need=(group,test,label)=>assert(group.some(test),label)
need(first,r=>r.distinctFrames,'截图')
for (const idx of [0,1]) {
  need(first,r=>r.idx===idx && r.draftAcrossPages,'草稿')
  need(first,r=>r.session===idx && r.scope && r.retained===r.view.up,'逐项目会话')
}
need(second,r=>r.restart && r.scope && r.retained===r.view.up,'会话恢复')
need(first,r=>r.located && r.incidents===1,'异常定位')
need(first,r=>r.restored && r.sameRevision===5,'原地恢复')
need(first,r=>r.watches && ['other-progress','late-ignored','expired','paused','recovered'].every(k=>r.watches.includes(k)),'等待隔离')
for(const [i,group] of [first,second].entries()){
  need(group,r=>r.q02===['first','restart'][i] && r.exit===0 && r.passed.includes('counter.increment-reset') && new Set(r.rejected).size===4,'研发必需项')
  need(group,r=>r.q16 && String(r.first)==='100' && String(r.later)==='101,102' && r.executions===0,'分轮')
  need(group,r=>r.q17 && r.received===1 && r.runReservations===1,'交接')
  need(group,r=>r.q18 && r.extraAssignments===0 && r.executions===1 && r.blockedBefore24h && r.unresolvedHeld,'派发')
  need(group,r=>r.q20 && r.ranges===18 && r.summary.includes('15/20'),'覆盖')
  need(group,r=>r.q21 && r.stale && r.oldReceiptStillBlocked && String(r.affected)==='month,summary','引用失效')
  need(group,r=>r.q08 && r.crossProjectDenied && r.unchanged,'跨项目')
  for(const mode of ['limited','resolved']) need(group,r=>(i ? r.q09==="reopened" && r.mode===mode : r.q09===mode && r.independent===1) && r.actions===0,'盲审')
  need(group,r=>r.q10 && r.sameMessage && new Set(r.statuses).size===4,'验收通知')
}
need(second,r=>r.q17 && r.state==='needs_reconcile' && r.lateRejected,'迟到')
need(first,r=>r.q07 && r.absentRejected && r.duplicateRejected,'复算')
need(second,r=>r.q19 && r.oldPromptBlocked,'撤回')
need(second,r=>r.q08 && r.oldApprovalRejected,'版本')
need(second,r=>r.q10==='visible' && r.mixed,'定位')
console.log('A–C 同包回执核对通过',boots[0].version,boots[0].fingerprint)

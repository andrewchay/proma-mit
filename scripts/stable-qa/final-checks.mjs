import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { executeBrowserVerificationCommand } from '../../apps/electron/src/main/lib/owner-runtime-verification-command'
import { evaluateDevelopmentValidationEvidence } from '../../apps/electron/src/main/lib/development-validation-acceptance'
import { ownerCheckAttention, ownerFinalChecks, ownerFinalCheckIssue } from '../../apps/electron/src/main/lib/project-owner-final-checks'
import { appendOwnerManagementMessage, getOwnerManagementMessage } from '../../apps/electron/src/main/lib/project-owner-management-store'

// 两个真实内置断言。只在验收入口对运行结果的副本注入缺项等反例。
export async function checkOwnerAcceptance(dir, log, projectId, again) {
  const path = dir + '/counter.html'
  if (!again) writeFileSync(path, '<!doctype html><span id="count">0</span><button id="increment">加一</button><button id="reset">重置</button><script>increment.onclick=()=>count.textContent=1;reset.onclick=()=>count.textContent=0</script>')
  const command = 'browser:html.loads+counter.increment-reset'
  const expectedSnapshotHash = createHash('sha256').update(readFileSync(path)).digest('hex')
  const run = await executeBrowserVerificationCommand({ workspaceRoot: dir, targetPaths: ['counter.html'], command, timeoutMs: 20000 })
  assert.equal(run.exitCode, 0, JSON.stringify(run.checks))
  assert.equal(run.checks.length, 2)
  const now = Date.now()
  const result = { ...run, command, method: 'browser_assertions', finishedAt: now, status: 'passed', snapshotContentHash: expectedSnapshotHash }
  const verdict = patch => evaluateDevelopmentValidationEvidence({ result: { ...result, ...patch }, freshness: 'fresh' }, { expectedSnapshotHash, now })
  const gaps = [
    { checks: run.checks.slice(0, 1) }, { finishedAt: now-31*60000 }, { outputTruncated: true }, { snapshotContentHash: '0'.repeat(64) },
  ].map(patch => verdict(patch))
  assert(gaps.every(entry => !entry.accepted))
  assert.match(gaps[0].reason, /counter.increment-reset/)
  assert(verdict({}).accepted)
  log({ q02: again ? 'restart' : 'first', exit: run.exitCode, passed: run.checks.map(c=>c.id), rejected: gaps.map(g=>g.reason), output: run.rawOutputSha256 })

  const criteria = ['可打开项目', '恢复原会话', '引文定位', '对外发布']
  const ok = criteria.map(criterion=>({criterion, status:'met'}))
  const trace = [{ sourceText:criteria[3], verification:'user_decision', criticality:'critical' }]
  const rows = ownerFinalChecks(criteria, [ok[0], {...ok[1], status:'not_met'}], ok, trace)
  assert.deepEqual(rows.map(row=>row.status), ['通过','不符合','未检查','待人工裁定'])
  assert(ownerFinalCheckIssue(ownerFinalChecks(criteria,ok,ok,trace)))
  assert(!ownerFinalCheckIssue(ownerFinalChecks(criteria,ok,ok)))
  const content = ownerCheckAttention('交付核对',ownerFinalCheckIssue(rows))
  const file = dir+'/attention-id'
  if (!again) {
    const message = appendOwnerManagementMessage({projectId, eventId:'qa-final-checks-'+projectId, role:'assistant', kind:'attention',content})
    writeFileSync(file, message.id)
  }
  const id = readFileSync(file, 'utf8')
  assert.equal(getOwnerManagementMessage(projectId,id)?.content,content)
  log({ q10: again ? 'attention-reopened' : 'attention', simulated:true, statuses:rows.map(row=>row.status), sameMessage:true })
  return id
}

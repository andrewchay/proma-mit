import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OwnerReworkReplay, OwnerReworkReplayMetrics } from '@gravitas/shared'
import { getProject, getProjectDb } from './project-sqlite-store'
import { compareShadowRuns } from './agent-runtime/eval/shadow-comparison'
import { hashBenchmarkDefinition } from './agent-runtime/eval/benchmark-versioning'
import { ownerBrowserCaseTemplate, parseOwnerBrowserCase } from './owner-runtime-browser-case'
import { OWNER_RUNTIME_ASSERTION_TEMPLATES } from './owner-runtime-assertion-templates'
import { runOwnerRuntimeBrowserAssertions } from './owner-runtime-browser-verifier'

const cases = [
  { id: 'usd-to-cny', amount: '10', currency: 'CNY', expected: '70.00', broken: false, holdout: false },
  { id: 'homepage-only', amount: '8', currency: 'CNY', expected: '56.00', broken: true, holdout: false },
  { id: 'usd-to-hkd', amount: '15.5', currency: 'HKD', expected: '120.90', broken: false, holdout: true },
  { id: 'wrong-exchange-rate', amount: '0.5', currency: 'HKD', expected: '3.90', broken: true, holdout: true },
] as const

type ReplayCase = typeof cases[number]

function fixture(test: ReplayCase, repair: boolean): string {
  const homepageOnly = test.id === 'homepage-only' && !repair
  const wrongRate = test.id === 'wrong-exchange-rate' && !repair
  return `<!doctype html><html lang="zh"><meta charset="utf-8"><title>汇率兑换器</title>
    <main><h1>汇率兑换器</h1>${homepageOnly ? '' : `
    <input id="amount" aria-label="美元" type="number"><select id="currency" aria-label="货币"><option>CNY</option><option>HKD</option></select>
    <button id="convert">换算</button><output id="result"></output>
    <script>
      document.getElementById('convert').addEventListener('click', () => {
        const amount = Number(document.getElementById('amount').value);
        const rate = document.getElementById('currency').value === 'CNY' ? 7 : ${wrongRate ? 7.5 : 7.8};
        document.getElementById('result').textContent = (amount * rate).toFixed(2);
      });
    </script>`}</main></html>`
}

const preflight = '\n交付前按已冻结的交互验收用例逐项核对关键操作和可观察结果。页面成功加载只证明能打开。对未执行的操作标注待验，不把页面结构或文字自述作为功能通过证据。'
const assertLoad = OWNER_RUNTIME_ASSERTION_TEMPLATES.find(item => item.id === 'html.loads')!
const benchmarkHash = createHash('sha256').update(JSON.stringify({
  definition: hashBenchmarkDefinition({ cases: cases.map(test => test.id), rubricVersion: 1, targetAgentId: 'owner-browser-delivery' }),
  baseline: assertLoad,
  candidate: preflight,
  cases: cases.map(test => ({ ...test, artifact: fixture(test, false), repair: fixture(test, true) })),
})).digest('hex')

type ReplayOutcome = { id: string; valid: boolean; firstPass: boolean; falseAcceptance: boolean; rework: number; durationMs: number }
type BrowserAssertions = typeof runOwnerRuntimeBrowserAssertions

async function replay(root: string, test: ReplayCase, candidate: boolean, run: BrowserAssertions): Promise<ReplayOutcome> {
  const browserCase = ownerBrowserCaseTemplate(parseOwnerBrowserCase('browser:case:' + JSON.stringify({
    id: test.id, steps: [['set', 'amount', test.amount], ['set', 'currency', test.currency], ['click', 'convert'], ['eq', 'result', test.expected]],
  })))
  const templates = candidate ? [assertLoad, browserCase] : [assertLoad]
  const execute = async (repair: boolean) => {
    const relativePath = `${test.id}-${repair ? 'repair' : 'first'}.html`
    await writeFile(join(root, relativePath), fixture(test, repair))
    return run({ workspaceRoot: root, relativePath, intents: [], templates, timeoutMs: 8_000 })
  }
  const first = await execute(false)
  if (first.timedOut || first.notStarted || first.checks.length !== templates.length || first.checks[0]?.status !== 'passed') throw new Error('本地回放的浏览器或测试素材未能加载')
  const passed = first.checks.every(check => check.status === 'passed')
  if (passed || !test.broken) return { id: test.id, valid: passed && !test.broken,
    firstPass: passed && !test.broken, falseAcceptance: passed && test.broken, rework: 0, durationMs: first.durationMs }
  const retry = await execute(true)
  if (retry.timedOut || retry.notStarted || retry.checks.length !== templates.length) throw new Error('修复样例未生成完整验证证据')
  return { id: test.id, valid: retry.checks.every(check => check.status === 'passed'), firstPass: false, falseAcceptance: false,
    rework: 1, durationMs: first.durationMs + retry.durationMs }
}

function metrics(outcomes: ReplayOutcome[]): OwnerReworkReplayMetrics {
  const verifiedDelivered = outcomes.filter(outcome => outcome.valid).length
  return { cases: outcomes.length, firstPass: outcomes.filter(outcome => outcome.firstPass).length,
    reworkRounds: outcomes.reduce((sum, outcome) => sum + outcome.rework, 0),
    falseAcceptances: outcomes.filter(outcome => outcome.falseAcceptance).length, verifiedDelivered,
    msPerVerifiedDelivery: verifiedDelivered ? Math.round(outcomes.reduce((sum, outcome) => sum + outcome.durationMs, 0) / verifiedDelivered) : null,
    costUsdPerVerifiedDelivery: verifiedDelivered ? 0 : null }
}

function compare(baseline: ReplayOutcome[], candidate: ReplayOutcome[]) {
  const side = (label: string, rows: ReplayOutcome[]) => ({
    label, benchmarkVersion: 1, rubricVersion: 1, cases: rows.map(row => ({ caseId: row.id, score: Number(row.valid) })),
  })
  return compareShadowRuns(side('baseline', baseline), side('candidate', candidate), { expectedCaseIds: baseline.map(row => row.id) })
}

export async function runOwnerReworkReplay(projectId: string, run: BrowserAssertions = runOwnerRuntimeBrowserAssertions): Promise<OwnerReworkReplay> {
  const project = getProject(projectId)
  if (!project || project.archivedAt != null) throw new Error('项目不存在或已归档')
  const database = getProjectDb()
  const row: OwnerReworkReplay = { id: randomUUID(), createdAt: Date.now(), benchmarkHash, status: 'running' }
  const { readOwnerReviewHistory } = await import('./project-owner-review-history')
  const repeated = readOwnerReviewHistory(projectId, 'rework').reworkReports.flatMap(report => report.patterns)
    .find(pattern => pattern.failures.length >= 2 && /功能|换算|交互|浏览器|结果/u.test(pattern.criterion))
  if (repeated) row.suggestion = { criterion: repeated.criterion, failures: repeated.failures.length }
  const result = database.prepare(`INSERT OR IGNORE INTO project_owner_rework_evaluations(id,project_id,state,created_at,payload)
    VALUES (?,?,'running',?,?)`).run(row.id, projectId, row.createdAt, JSON.stringify(row))
  if (result.changes !== 1) throw new Error('该项目已有一组复跑正在进行')
  let root: string | undefined
  try {
    root = await mkdtemp(join(tmpdir(), 'gravitas-owner-replay-'))
    const baseline: ReplayOutcome[] = [], candidate: ReplayOutcome[] = []
    for (const [index, test] of cases.entries()) {
      // 轮换顺序，减少首次浏览器启动对耗时比较的影响。
      if (index % 2 === 0) {
        baseline.push(await replay(root, test, false, run))
        candidate.push(await replay(root, test, true, run))
      } else {
        candidate.push(await replay(root, test, true, run))
        baseline.push(await replay(root, test, false, run))
      }
    }
    const inSample = compare(baseline.slice(0, 2), candidate.slice(0, 2))
    const heldOut = compare(baseline.slice(2), candidate.slice(2))
    row.outcomes = { baseline: metrics(baseline.slice(0, 2)), candidate: metrics(candidate.slice(0, 2)),
      heldOutBaseline: metrics(baseline.slice(2)), heldOutCandidate: metrics(candidate.slice(2)) }
    row.eligible = inSample.comparable && inSample.verdict === 'candidate_better' && inSample.regressed === 0
      && heldOut.comparable && heldOut.regressed === 0 && row.outcomes.candidate.falseAcceptances === 0 && row.outcomes.heldOutCandidate.falseAcceptances === 0
    row.status = 'completed'
    database.prepare("UPDATE project_owner_rework_evaluations SET state='completed',payload=? WHERE id=? AND state='running'").run(JSON.stringify(row), row.id)
    return row
  } catch (cause) {
    row.status = 'interrupted'
    database.prepare("UPDATE project_owner_rework_evaluations SET state='interrupted',payload=? WHERE id=? AND state='running'").run(JSON.stringify(row), row.id)
    throw cause
  } finally {
    if (root) await rm(root, { recursive: true, force: true })
  }
}

export function recoverOwnerReworkReplays(): void {
  getProjectDb().prepare("UPDATE project_owner_rework_evaluations SET state='interrupted',payload=json_set(payload,'$.status','interrupted') WHERE state='running'").run()
}

function currentReplayDecision(projectId: string) {
  return getProjectDb().prepare('SELECT evaluation_id,decision FROM project_owner_rework_evaluation_decisions WHERE project_id=? ORDER BY rowid DESC LIMIT 1')
    .get(projectId) as { evaluation_id: string; decision: OwnerReworkReplay['decision'] } | undefined
}

export function listOwnerReworkReplays(projectId: string): OwnerReworkReplay[] {
  const active = currentReplayDecision(projectId)
  return (getProjectDb().prepare(`SELECT e.payload, (SELECT d.decision FROM project_owner_rework_evaluation_decisions d
    WHERE d.evaluation_id=e.id ORDER BY d.rowid DESC LIMIT 1) AS decision
    FROM project_owner_rework_evaluations e WHERE project_id=? ORDER BY created_at DESC LIMIT 12`).all(projectId) as { payload: string; decision?: OwnerReworkReplay['decision'] }[])
    .map(row => {
      const report = JSON.parse(row.payload) as OwnerReworkReplay
      return { ...report, ...(row.decision ? { decision: row.decision } : {}),
        ...(active?.evaluation_id === report.id && active.decision === 'adopted' && report.benchmarkHash === benchmarkHash ? { active: true } : {}) }
    })
}

export function decideOwnerReworkReplay(projectId: string, id: string, decision: 'adopted' | 'rolled_back'): void {
  const project = getProject(projectId)
  if (!project || project.archivedAt != null) throw new Error('项目已归档或不存在')
  const db = getProjectDb()
  const current = currentReplayDecision(projectId)
  if (current?.evaluation_id === id && current.decision === decision) return
  if (decision === 'rolled_back' && (current?.decision !== 'adopted' || current.evaluation_id !== id)) throw new Error('只能回滚当前生效的候选')
  const row = db.prepare("SELECT payload FROM project_owner_rework_evaluations WHERE project_id=? AND id=? AND state='completed'").get(projectId, id) as { payload: string } | undefined
  if (!row) throw new Error('复跑记录不可用')
  const replay = JSON.parse(row.payload) as OwnerReworkReplay
  if (decision === 'adopted' && (!replay.eligible || replay.benchmarkHash !== benchmarkHash)) throw new Error('候选尚未通过当前基准和留出复核')
  db.prepare('INSERT INTO project_owner_rework_evaluation_decisions(evaluation_id,project_id,decision,created_at) VALUES (?,?,?,?)')
    .run(id, projectId, decision, Date.now())
}

/** 仅加强已有交互验收的执行提示，不改变验收合同、预算或工具权限。 */
export function ownerAdoptedBrowserPreflight(projectId: string): string {
  const row = getProjectDb().prepare(`SELECT d.decision, e.payload FROM project_owner_rework_evaluation_decisions d
    JOIN project_owner_rework_evaluations e ON e.id=d.evaluation_id AND e.project_id=d.project_id
    WHERE d.project_id=? ORDER BY d.rowid DESC LIMIT 1`).get(projectId) as { decision: string; payload: string } | undefined
  if (row?.decision !== 'adopted' || (JSON.parse(row.payload) as OwnerReworkReplay).benchmarkHash !== benchmarkHash) return ''
  return preflight
}

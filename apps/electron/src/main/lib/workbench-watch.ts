import { workbenchNumbers } from '@gravitas/shared'
import { randomUUID } from 'node:crypto'
import { readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { WorkbenchReading, WorkbenchScope, WorkbenchWatch, WorkbenchWatchAction } from '@gravitas/shared'
import { writeFileAtomic } from '@gravitas/shared/utils/node'
import { getConfigDir } from './config-paths'
import { digest } from './workbench-file-source'

interface StoredWatch extends WorkbenchWatch {
  filter: string
  target: string
  value: string
}
interface Monitor {
  scope: WorkbenchScope
  valid: () => boolean
  capture: () => Promise<WorkbenchReading>
  notify: (body: string) => void
  impacts: (reading: WorkbenchReading) => Promise<WorkbenchWatch['impacts']>
}

const checking = new Set<string>()

function pathFor(scope: WorkbenchScope) {
  const key = digest(JSON.stringify([scope.workspaceId, scope.projectId, scope.accountRef]))
  return join(getConfigDir(), 'workbench-watches', key + '.json')
}

function read(path: string): StoredWatch | null {
  try {
    const plan = JSON.parse(readFileSync(path, 'utf8')) as StoredWatch
    if (!plan.revision || !plan.filter || !plan.target || !Number.isFinite(plan.until)
      || !Number.isInteger(plan.minutes) || plan.minutes < 1 || !Number.isFinite(plan.next)) throw new Error()
    if (Date.now() >= plan.until) plan.state = 'expired'
    return plan
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error('跟进记录损坏，已停止检查并保留原记录')
  }
}

function view(plan: StoredWatch | null): WorkbenchWatch | null {
  if (!plan) return null
  const { filter: _filter, target: _target, value: _value, ...visible } = plan
  return visible
}

function save(path: string, plan: StoredWatch) {
  const next = { ...plan, revision: randomUUID() }
  writeFileAtomic(path, JSON.stringify(next))
  return view(next)
}

// 始终要求标签、单位、所在行与筛选条件一致。无法区分多个同名指标时不猜测。
function anchor(text: string) {
  const numbers = workbenchNumbers(text)
  if (numbers.length !== 1) throw new Error('请选取只含一项数值或分数的指标行')
  const label = text.replace(numbers[0]!.raw, numbers[0]!.raw.replace(/[+-]?[\d.,]+/g, '#'))
  if (!/[\p{L}]/u.test(label)) throw new Error('请选择带有名称的指标行')
  return digest(label)
}

// 仅去掉展示格式，保留分子、分母和高精度数字，避免转成浮点数后漏报。
function valueDigest(text: string) {
  return digest(text.replace(/\+?\d[\d,]*(?:\.\d+)?/g, value =>
    value.replace(/^\+|,/g, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')))
}

function unique(page: WorkbenchReading, target: string) {
  const matches = page.rows.filter(row => {
    try { return anchor(row.text) === target } catch { return false }
  })
  return matches.length === 1 ? matches[0] : undefined
}

export function changeWatch(scope: WorkbenchScope, action: WorkbenchWatchAction, page?: WorkbenchReading) {
  const path = pathFor(scope)
  const current = read(path)
  if (action.kind === 'status') return view(current)
  if (!scope.projectId) throw new Error('请先绑定项目，再交给 Owner 跟进')
  const now = Date.now()
  if (action.kind === 'start' || action.kind === 'edit') {
    if (!Number.isInteger(action.minutes) || action.minutes < 1 || action.minutes > 1440
      || !Number.isSafeInteger(action.until) || action.until <= now + action.minutes * 60000 || action.until > now + 90 * 86400000) {
      throw new Error('频率为 1 到 1440 分钟，截止须晚于下次检查且不超过 90 天')
    }
  }
  if (action.kind === 'start') {
    if (current) throw new Error('当前已有跟进，请先取消旧计划')
    if (!page || page.kind !== 'webpage' || !page.snapshot.filterDigest || page.snapshot.coverage !== 'complete'
      || page.snapshot.snapshotId !== action.snapshotId || now - page.snapshot.capturedAt >= 600000
      || !Number.isSafeInteger(action.row)) throw new Error('请重新读取完整网页并选择指标')
    const row = page.rows[action.row]
    if (!row || row.text.length > 500) throw new Error('请选择不超过 500 字的指标行')
    const target = anchor(row.text)
    if (!unique(page, target)) throw new Error('指标名称不唯一，请缩小范围')
    return save(path, {
      revision: '', state: 'active', minutes: action.minutes, until: action.until, next: now + action.minutes * 60000,
      location: row.location, lastSuccess: page.snapshot.capturedAt, changes: 0, impacts: [],
      filter: page.snapshot.filterDigest, target, value: valueDigest(row.text),
    })
  }
  if (!current || current.revision !== action.revision) throw new Error('计划已变化，请刷新后重试')
  if (action.kind === 'cancel') {
    unlinkSync(path)
    return null
  }
  if (current.state === 'expired') throw new Error('计划已到期，请取消后重新选择')
  if (action.kind === 'edit') return save(path, { ...current, minutes: action.minutes, until: action.until, next: now + action.minutes * 60000 })
  if (action.kind === 'pause') return save(path, { ...current, state: 'paused' })
  if (action.kind === 'resume') return save(path, { ...current, state: 'active', next: now })
  throw new Error('未知跟进指令')
}

/** 唤醒只合并补查一次。仅看当前标签，不导航、不调用模型、不自动制作。 */
export async function checkWatch(monitor: Monitor, revision?: string) {
  const path = pathFor(monitor.scope)
  const plan = read(path)
  if (revision !== undefined && (!revision || plan?.revision !== revision)) throw new Error('跟进已变化')
  if (!plan || plan.state !== 'active' || checking.has(path) || (!revision && plan.next > Date.now())) return view(plan)
  const valid = () => monitor.valid() && read(path)?.revision === plan.revision && Date.now() < plan.until
  if (!valid()) throw new Error('跟进范围已失效')
  checking.add(path)
  try {
    let problem: string | undefined
    let changed = false
    const previousProblem = plan.problem
    try {
      const page = await monitor.capture()
      if (!valid()) return null
      const row = unique(page, plan.target)
      if (page.snapshot.filterDigest !== plan.filter) problem = '页面、筛选或登录状态变化，请恢复原条件'
      else if (page.snapshot.coverage !== 'complete' || !row || row.location !== plan.location) problem = '指标缺失、重复、位置或口径变化，请重新核对'
      else {
        const value = valueDigest(row.text)
        // 兼容旧计划保存的原文摘要，成功检查时换成格式归一后的摘要。
        changed = value !== plan.value && digest(row.text) !== plan.value
        if (changed) {
          const impacts = await monitor.impacts(page)
          plan.impacts = impacts.slice(0, 30)
          plan.lastChange = Date.now()
          plan.changes++
        }
        plan.value = value
        plan.lastSuccess = Date.now()
      }
    } catch {
      problem = changed ? '成片引用核对失败，请稍后重试' : '页面不可读或登录已失效，请检查原页面'
      changed = false
    }
    if (!valid()) return null
    const now = Date.now()
    const saved = save(path, { ...plan, problem, lastAttempt: now, next: now + plan.minutes * 60000 })
    if (changed || (problem && previousProblem !== problem)) monitor.notify(problem ?? '指标已变化，请核对引用和成片后决定是否返工')
    return saved
  } finally { checking.delete(path) }
}

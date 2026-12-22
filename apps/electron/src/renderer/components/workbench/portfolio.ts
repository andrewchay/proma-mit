import type { ProjectViewModel } from '../projects/project-owner-workbench-model'

interface HintGroup {
  title: string
  minute?: number
  sources: Map<string, { row: ProjectViewModel; basis: Set<string>; followUpAt?: number; taskId?: string }>
}

/** 仅汇总主窗口已经加载且授权可见的项目。名称相同只是核对线索。 */
export function portfolioHints(rows: readonly ProjectViewModel[], now: number) {
  const groups = new Map<string, HintGroup>()
  const occupied = new Set<number>()
  function add(title: string, row: ProjectViewModel, detail: string, options: {
    minute?: number; identity?: string; followUpAt?: number; taskId?: string
  } = {}) {
    const { minute, identity, followUpAt, taskId } = options
    const key = identity ? 'person-' + identity : minute === undefined ? title : 'time-' + minute
    const group: HintGroup = groups.get(key) ?? { title, minute, sources: new Map() }
    const source = group.sources.get(row.project.id) ?? { row, basis: new Set<string>(), taskId }
    source.basis.add(detail)
    if (followUpAt !== undefined) {
      source.followUpAt = followUpAt
      source.taskId = taskId
    } else if (minute === undefined && source.taskId !== taskId) source.taskId = undefined
    group.sources.set(row.project.id, source)
    groups.set(key, group)
  }
  function addTimedCheck(row: ProjectViewModel, dueAt: number | undefined, detail: string, followUp?: { taskId?: string }) {
    if (dueAt === undefined || !Number.isSafeInteger(dueAt) || dueAt <= now || dueAt > 8.64e15) return
    const minute = Math.floor(dueAt / 60000)
    occupied.add(minute)
    const time = new Date(dueAt).toLocaleString(undefined, { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' })
    add('同一分钟安排检查 · ' + time, row, detail, {
      minute, ...(followUp ? { followUpAt: dueAt, taskId: followUp.taskId } : {}),
    })
  }
  for (const row of rows) {
    const { project, snapshot } = row
    if (!snapshot || snapshot.projectId !== project.id || snapshot.paused || project.archivedAt != null
      || project.status !== 'active' || row.errors.length || snapshot.errors.length) continue
    for (const task of snapshot.tasks ?? []) {
      if (task.state !== 'open' || !task.assignee?.trim()) continue
      const rawId = task.assigneeId?.trim()
      // PAA 手填负责人会用姓名生成临时 ID，不能用来确认跨项目身份。
      const id = rawId?.startsWith('paa-') ? undefined : rawId
      const label = id ? '同一负责人有并行任务 · ' : '同名负责人待核对 · '
      add(label + task.assignee.trim(), row, task.title, { identity: id, taskId: task.executionSubTask ? task.parentId : task.id })
    }
    const follow = snapshot.followUp?.state === 'scheduled' ? snapshot.followUp : undefined
    const file = snapshot.waitingForFile?.path ?? follow?.filePath
    if (file) add('可能等待同一资料 · ' + file, row, snapshot.waitingForFile ? '等待文件' : follow!.check,
      { taskId: snapshot.waitingForFile ? undefined : follow?.taskId })
    addTimedCheck(row, snapshot.retryAt, '系统自动重试')
    if (follow && !follow.waitsForExecution) addTimedCheck(row, follow.dueAt, follow.check, follow)
  }
  return [...groups].filter(([, group]) => group.sources.size > 1).map(([key, { title, sources, minute }]) => {
    // 每个项目单独估算，仅供选择其中一项；不改变任何计划或预算。
    let next = minute
    if (next !== undefined) while (occupied.has(next)) next++
    return { key, title, sources: [...sources.values()].map(({ row, basis, followUpAt, taskId }) => {
      const snapshot = row.snapshot!
      const mayDefer = followUpAt !== undefined && row.status === 'waiting' && !row.blocker && !row.decisions.length
        && !snapshot.decisions.length && !snapshot.followUp?.filePath && !snapshot.waitingForFile && !snapshot.retryAt
        && !snapshot.followUp?.wake && !snapshot.runs?.some(run => run.state === 'running' || run.state === 'queued')
        && !snapshot.tasks?.some(task => task.state === 'open' && (task.blocker || task.hasDependencies || task.parentId))
      const delayMinutes = mayDefer && next !== undefined && minute !== undefined ? next - minute : undefined
      const suggestedAt = followUpAt !== undefined && delayMinutes !== undefined ? followUpAt + delayMinutes * 60000 : undefined
      const reschedule = suggestedAt !== undefined && suggestedAt <= now + 7 * 24 * 60 * 60_000 && snapshot.followUp?.revision !== undefined
        ? { projectId: row.project.id, followUp: snapshot.followUp, suggestedAt } : undefined
      return { id: row.project.id, taskId, title: row.project.title, basis: [...basis].join('、'), mayDefer, delayMinutes, suggestedAt, reschedule }
    }) }
  })
}

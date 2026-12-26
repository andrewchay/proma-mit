import type { ProjectOwnerPlanStep, ProjectOwnerCodeSearchResult, ProjectOwnerPlanSources } from '@gravitas/shared'

interface SourceSnapshot extends Pick<ProjectOwnerCodeSearchResult, 'workspaceId' | 'rootFingerprint'> {
  files: Array<{ path: string; sha256: string }>
}

type ImpactStep = Pick<ProjectOwnerPlanStep, 'key' | 'title' | 'dependencies' | 'sourceReferences' | 'goalFileReferences'>
type GoalFiles = ProjectOwnerPlanSources['goalFiles']
const goalFilePrefix = '\0goal-file:'

function includeDownstream(steps: ImpactStep[], keys: Set<string>) {
  let before = -1
  while (before !== keys.size) {
    before = keys.size
    for (const step of steps) if (step.dependencies.some(key => keys.has(key))) keys.add(step.key)
  }
}

/** 仅提示可能漏登的路径，不把文字匹配当成读取回执或失效依据。 */
export function untrackedSources(steps: ProjectOwnerPlanStep[], sources: Pick<ProjectOwnerPlanSources, 'code' | 'goalFiles'>) {
  const paths = new Set([...(sources.code?.files ?? []).map(file => file.path),
    ...(sources.goalFiles ?? []).map(file => file.filename)])
  const unknown = new Set<string>()
  const warnings = []
  for (const step of steps) {
    const declared = new Set([...(step.sourceReferences ?? []).map(ref => ref.path),
      ...(step.goalFileReferences ?? []).map(ref => ref.filename)])
    const content = [step.title, step.outcome, ...step.acceptanceCriteria].join(' ')
    const mentions = [...paths].filter(path => path && !declared.has(path) && content.includes(path))
    if (mentions.length || (!declared.size && !step.dependencies.length)) {
      unknown.add(step.key)
      warnings.push({ key: step.key, title: step.title, mentions })
    }
  }
  const direct = new Set(unknown)
  includeDownstream(steps, unknown)
  return { warnings, unknown, downstream: steps.filter(step => unknown.has(step.key) && !direct.has(step.key)).map(step => step.title) }
}

/** 只沿已登记的依赖传播；多个步骤引用同一文件时不增加独立来源数。 */
function impactsWithKeys(steps: ImpactStep[], frozen?: SourceSnapshot, current?: SourceSnapshot, currentGoalFiles?: GoalFiles) {
  const groups = new Map<string, { keys: Set<string>; hashes: Set<string> }>()
  for (const step of steps) {
    const refs = [...(step.sourceReferences ?? []), ...(step.goalFileReferences ?? [])
      .map(ref => ({ path: goalFilePrefix + ref.filename, sha256: ref.sha256 }))]
    for (const ref of refs) {
      const group = groups.get(ref.path) ?? { keys: new Set<string>(), hashes: new Set<string>() }
      group.keys.add(step.key)
      group.hashes.add(ref.sha256)
      groups.set(ref.path, group)
    }
  }
  const comparable = frozen && current && frozen.workspaceId === current.workspaceId && frozen.rootFingerprint === current.rootFingerprint
  const hashes = new Map(comparable ? current.files.map(file => [file.path, file.sha256]) : [])
  for (const file of currentGoalFiles ?? []) {
    if (file.excerpts.some(excerpt => excerpt.text.trim())) hashes.set(goalFilePrefix + file.filename, file.sha256)
  }
  return [...groups].map(([path, group]) => {
    const hash = hashes.get(path)
    const status = !hash ? '待核对' : group.hashes.size === 1 && group.hashes.has(hash) ? '版本一致' : '已换版'
    const affected = new Set(group.keys)
    // 版本按路径分别显示；判断独立性时同摘要副本也须一起复核。
    const aliases: string[] = []
    for (const [other, refs] of groups) {
      if (other === path || ![...refs.hashes].some(value => value && group.hashes.has(value))) continue
      aliases.push(other)
      for (const key of refs.keys) affected.add(key)
    }
    const referenced = new Set(affected)
    includeDownstream(steps, affected)
    return { path, status, aliases, affected, original: [...group.hashes].sort(), current: hash,
      shared: steps.filter(step => referenced.has(step.key) && !group.keys.has(step.key)).map(step => step.title),
      unrelated: steps.filter(step => !affected.has(step.key) && (step.sourceReferences?.length || step.goalFileReferences?.length)).map(step => step.title),
      direct: steps.filter(step => group.keys.has(step.key)).map(step => step.title),
      downstream: steps.filter(step => affected.has(step.key) && !referenced.has(step.key)).map(step => step.title) }
  })
}

export function sourceImpact(...args: Parameters<typeof impactsWithKeys>) {
  const displayPath = (path: string) => path.startsWith(goalFilePrefix) ? '目标附件 · ' + path.slice(goalFilePrefix.length) : path
  return impactsWithKeys(...args).map(({ affected: _keys, original: _original, current: _current, path, aliases, ...display }) => ({
    ...display, path: displayPath(path), aliases: aliases.map(displayPath),
  }))
}

// 保留同一成果依赖的每条版本变化。无权再读取的文件不把路径暴露给界面。
export function sourceVersionChanges(...args: Parameters<typeof impactsWithKeys>) {
  const result = new Map<string, Array<{ path: string; original: string[]; current?: string }>>()
  for (const row of impactsWithKeys(...args)) {
    if (row.status === '版本一致') continue
    for (const key of row.affected) {
      const list = result.get(key) ?? []
      list.push({ path: row.path, original: row.original, current: row.current })
      result.set(key, list)
    }
  }
  return result
}

/** 标题可能重名，只按冻结的步骤键判断是否必须暂停。 */
export function invalidatedSteps(...args: Parameters<typeof impactsWithKeys>) {
  return new Set(sourceVersionChanges(...args).keys())
}

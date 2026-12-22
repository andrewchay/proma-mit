import type { ProjectOwnerPlanStep, ProjectOwnerCodeSearchResult, ProjectOwnerPlanSources } from '@gravitas/shared'

interface SourceSnapshot extends Pick<ProjectOwnerCodeSearchResult, 'workspaceId' | 'rootFingerprint'> {
  files: Array<{ path: string; sha256: string }>
}

type ImpactStep = Pick<ProjectOwnerPlanStep, 'key' | 'title' | 'dependencies' | 'sourceReferences' | 'goalFileReferences'>
type GoalFiles = ProjectOwnerPlanSources['goalFiles']
const goalFilePrefix = '\0goal-file:'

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
    while (true) {
      const before = affected.size
      for (const step of steps) if (step.dependencies.some(key => affected.has(key))) affected.add(step.key)
      if (before === affected.size) break
    }
    return { path, status, aliases, affected, original: [...group.hashes].sort(), current: hash,
      shared: steps.filter(step => referenced.has(step.key) && !group.keys.has(step.key)).map(step => step.title),
      unrelated: steps.filter(step => !affected.has(step.key)).map(step => step.title),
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

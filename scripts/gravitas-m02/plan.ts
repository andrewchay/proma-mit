// 只投影 M01 的关系列。不要导入 Electron 服务，读取服务可能自动创建或升级正式配置。
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

export function digest(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}
export interface Target {
  project: string
  workspace: string
  legacy: string
  conflict?: string
}
export interface Spec {
  sourceHash: string
  targets: Target[]
}
export interface Session {
  id: string
  workspaceId?: string
  projectId?: string
  parentSessionId?: string
  rootSessionId?: string
  archived: boolean
  knowledgeScopeMode?: string
}
interface Source extends Session {
  issue: string
  file: boolean
}
export interface Inventory {
  projects: Map<string, string>
  spaces: Map<string, string>
  legacySpaces: Map<string, string>
  candidates: Map<string, { space: string; level: string }>
  bindings: [string, string][]
  current: Map<string, Source>
  legacy: Map<string, Source>
}
export interface Entry {
  id: string
  root: string
  state: '保留' | '待核' | '候选'
  reason: string
}
export interface Batch {
  source: string
  name: string
  legacy: boolean
  target: string
  title: string
  workspace: string
  environment: string
  bindings: string[]
  needsBinding: boolean
  basis: string
  excluded: boolean
  entries: Entry[]
}
export interface Plan {
  sourceHash: string
  batches: Batch[]
  fingerprint: string
}

type Row = (string | number)[]
function str(value: unknown): string {
  assert(typeof value === 'string' && value.length > 0, 'M01 字段缺失')
  return value
}
function opt(v: unknown) {
  return str(v) === '—' ? undefined : str(v)
}
function unique<T>(items: Array<[string, T]>): Map<string, T> {
  const result = new Map(items)
  assert.equal(items.length, result.size, '索引内 ID 重复')
  return result
}
export function readReport(html: string, hash: string): Inventory {
  assert.equal(digest(html), hash, 'M01 指纹变化，请重新盘点和核对试点范围')
  const blob = html.match(
    /<script id="records" type="application\/json">([^<]*)<\/script>/,
  )?.[1]
  assert(blob, '找不到 M01 数据区')
  const tables: unknown = JSON.parse(blob)
  assert(Array.isArray(tables))
  function rows(key: string, column: number, name: string): Row[] {
    assert(Array.isArray(tables))
    const found = tables.filter((t) => Array.isArray(t) && t[0] === key)
    assert.equal(found.length, 1)
    const [, headers, records] = found[0]
    assert(
      headers[column] === name &&
        Array.isArray(records) &&
        records.every((r) => Array.isArray(r) && r.length === headers.length),
      'M01 列不匹配',
    )
    return records
  }
  function sessions(old: boolean): Map<string, Source> {
    const col = old ? 6 : 5
    return unique<Source>(
      rows(old ? '旧版会话' : '现版会话', col, '会话 ID').map((r) => {
        const id = str(r[col])
        const bytes = str(r[8])
        return [
          id,
          {
            id,
            workspaceId: opt(r[col + 1]),
            projectId: old ? undefined : opt(r[7]),
            archived: r[col - 1] === '归档',
            issue: opt(r[col - 2]) ?? '',
            parentSessionId: opt(r[old ? 10 : 11]),
            rootSessionId: opt(r[old ? 11 : 12]),
            knowledgeScopeMode:
              old || r[10] === '未设' ? undefined : str(r[10]),
            file: /^[1-9][0-9,]*$/.test(bytes),
          },
        ]
      }),
    )
  }
  const legacy = rows('旧版映射', 11, '旧空间 ID')
  return {
    spaces: unique(
      rows('在用空间', 11, '空间 ID').map((r) => [str(r[11]), str(r[1])]),
    ),
    projects: unique(
      rows('项目', 8, '项目 ID').map((r) => [str(r[8]), str(r[1])]),
    ),
    legacySpaces: unique(legacy.map((r) => [str(r[11]), str(r[1])])),
    candidates: unique(
      legacy.map((r) => [str(r[11]), { space: str(r[12]), level: str(r[0]) }]),
    ),
    bindings: rows('正式绑定', 5, '空间 ID').map((r) => [str(r[5]), str(r[6])]),
    current: sessions(false),
    legacy: sessions(true),
  }
}

// 同一父子链不可拆分。跨空间、引用缺失、环、跨版本重号均封存整个相关分组。
function chains(rows: Map<string, Source>, other: Map<string, Source>) {
  const parent = new Map<string, string>()
  function find(id: string): string {
    let top = id
    while (parent.has(top)) top = parent.get(top)!
    if (id !== top) parent.set(id, top)
    return top
  }
  const problems = new Map<string, Set<string>>()
  for (const row of rows.values()) {
    const errors = new Set<string>()
    problems.set(row.id, errors)
    if (row.issue) errors.add(row.issue)
    if (!row.archived) errors.add('未归档')
    if (!row.file) errors.add('未见主文件')
    if (other.has(row.id)) errors.add('跨版同 ID')
    for (const id of [row.parentSessionId, row.rootSessionId]) {
      if (!id) continue
      const ref = rows.get(id)
      if (!ref) {
        errors.add('父或根缺失')
        continue
      }
      if (ref.workspaceId !== row.workspaceId) errors.add('父子跨空间')
      const a = find(row.id),
        b = find(id)
      if (a !== b) parent.set(a, b)
    }
    const seen = new Set<string>()
    let node = row
    while (node.parentSessionId && rows.has(node.parentSessionId)) {
      if (seen.has(node.id)) {
        errors.add('循环引用')
        break
      }
      seen.add(node.id)
      node = rows.get(node.parentSessionId)!
    }
    if (row.rootSessionId && node.id !== row.rootSessionId)
      errors.add('根引用不一致')
  }
  const unions = new Map<string, Set<string>>()
  for (const [id, errors] of problems) {
    const group = find(id)
    const shared = unions.get(group) ?? new Set<string>()
    for (const reason of errors) shared.add(reason)
    unions.set(group, shared)
  }
  return (id: string) => ({ root: find(id), errors: unions.get(find(id))! })
}

export function planPilot(inv: Inventory, spec: Spec): Plan {
  assert(spec.targets.length > 0 && spec.targets.length <= 2)
  const liveGroup = chains(inv.current, inv.legacy)
  const oldGroup = chains(inv.legacy, inv.current)
  const batches: Batch[] = []
  const used = new Set<string>()
  for (const t of spec.targets) {
    const title = str(inv.projects.get(t.project))
    const environment = str(inv.spaces.get(t.workspace))
    const bound = inv.bindings
      .filter(([w]) => w === t.workspace)
      .map(([, p]) => p)
      .sort()
    const needsBinding = !bound.includes(t.project)
    assert(
      !needsBinding || title === environment,
      '未绑定的非同名项目必须另行核对',
    )
    for (const source of [
      t.workspace,
      t.legacy,
      ...(t.conflict ? [t.conflict] : []),
    ]) {
      assert(!used.has(source), '同一空间不能重复映射')
      used.add(source)
      const legacy = source !== t.workspace
      const excluded = source === t.conflict
      const name = str((legacy ? inv.legacySpaces : inv.spaces).get(source))
      const match = inv.candidates.get(source)
      if (legacy) {
        assert.equal(match?.space, t.workspace, '旧空间候选不一致')
        assert(
          excluded
            ? match?.level === '路径冲突'
            : ['高一致', '路径候选'].includes(match?.level ?? ''),
          '禁止采用不确定路径',
        )
      }
      const basis = excluded
        ? '同名但根路径不同'
        : legacy
          ? match?.level === '高一致'
            ? '根路径、名称和 slug 一致'
            : '根路径一致，名称不同'
          : needsBinding
            ? '同名项目，尚未授权'
            : '已有正式绑定'
      const entries: Entry[] = []
      for (const r of (legacy ? inv.legacy : inv.current).values()) {
        if (r.workspaceId !== source) continue
        const { root, errors } = (legacy ? oldGroup : liveGroup)(r.id)
        const reasons = new Set(errors)
        if (excluded) reasons.add('根路径冲突')
        if (r.projectId && r.projectId !== t.project)
          reasons.add('已属其他项目')
        if (
          r.knowledgeScopeMode &&
          r.knowledgeScopeMode !== 'none' &&
          !r.projectId
        )
          reasons.add('已有知识范围')
        const keep = !legacy && r.projectId === t.project
        const state = keep ? '保留' : reasons.size ? '待核' : '候选'
        if (keep) reasons.add('保留原归属')
        entries.push({
          id: r.id,
          root,
          state,
          reason: [...reasons].join('、') || basis,
        })
      }
      assert(entries.length, '试点来源没有会话')
      const blocked = new Set(
        entries.filter((e) => e.state !== '候选').map((e) => e.root),
      )
      for (const e of entries)
        if (blocked.has(e.root) && e.state === '候选') {
          e.state = '待核'
          e.reason = '同一会话链须共同核对'
        }
      entries.sort((a, b) => a.id.localeCompare(b.id))
      batches.push({
        source,
        name,
        legacy,
        target: t.project,
        title,
        workspace: t.workspace,
        environment,
        bindings: bound.map((k) => str(inv.projects.get(k))),
        needsBinding,
        basis,
        excluded,
        entries,
      })
    }
  }
  assert.equal(
    new Set(batches.map((b) => b.title)).size,
    spec.targets.length,
    '项目标题有歧义',
  )
  const snapshot = { sourceHash: spec.sourceHash, batches }
  return { ...snapshot, fingerprint: digest(JSON.stringify(snapshot)) }
}
export function selectBatches(plan: Plan, ids: string[]): Batch[] {
  assert.equal(ids.length, new Set(ids).size, '重复来源')
  const selected = plan.batches.filter(
    (b) => !b.excluded && ids.includes(b.source),
  )
  assert.equal(selected.length, ids.length, '未登记或已隔离的映射')
  return selected
}

// M06 只改变隔离候选中的选中行，不重定向已有工作空间或其余会话。
import assert from 'node:assert/strict'
import type { Target } from '../gravitas-m02/plan'
import type { Pilot } from '../gravitas-m03/profile'

export interface Workspace {
  id: string
  slug: string
  name: string
  rootPath?: string
}

export function redirect(
  plan: Pick<Pilot, 'changes' | 'additions' | 'bindings'>,
  target: Target,
  current: Workspace[],
  fresh: Workspace,
  rootPath: string,
) {
  assert(fresh.rootPath === rootPath && fresh.name.trim())
  assert(/^[a-z0-9_-]+$/i.test(fresh.slug) && /^[a-z0-9_-]+$/i.test(fresh.id))
  assert(current.some((w) => w.id === target.workspace))
  assert(
    !current.some(
      (w) =>
        w.id === fresh.id ||
        w.slug.toLowerCase() === fresh.slug.toLowerCase() ||
        w.rootPath === rootPath,
    ),
  )
  assert(
    plan.bindings.some(
      ([p, w]) => p === target.project && w === target.workspace,
    ),
  )
  assert(![...plan.bindings, ...plan.additions].some(([, w]) => w === fresh.id))
  const rows = [...plan.changes.values()].filter(
    (c) => c.project === target.project,
  )
  assert(rows.length && rows.every((c) => c.workspace === target.workspace))
  for (const c of rows) c.workspace = fresh.id
  plan.additions.push([
    target.project,
    fresh.id,
    plan.bindings.length + plan.additions.length + 1,
  ])
}

export function clearOldExecutionPaths(row: {
  activeWorktree?: unknown
  forkSourceDir?: unknown
}) {
  delete row.activeWorktree
  delete row.forkSourceDir
}

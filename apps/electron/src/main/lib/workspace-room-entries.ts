import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { RoomEntry } from '@gravitas/shared'
import { listAgentWorkspaces } from './agent-workspace-manager'
import { getProjectDb } from './project-sqlite-store'
import { roomKey } from './workspace-room'

/** 首页只取有效绑定和最后写入时间，不反序列化会话，不触发恢复、外部导航或模型调用。 */
export function roomEntries(directory:string):RoomEntry[] {
  const workspaces = new Map(listAgentWorkspaces().map(item=>[item.id,item.name]))
  const rows = getProjectDb().prepare(`
    SELECT p.id AS projectId, p.title AS project, b.workspace_id AS workspaceId
    FROM projects p JOIN project_workspace_bindings b ON b.project_id=p.id
    WHERE p.archived_at IS NULL ORDER BY p.sort_order ASC, b.created_at ASC`).all() as
    {projectId:string; project:string; workspaceId:string}[]
  let files:Set<string>
  try { files = new Set(readdirSync(directory)) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw error
    files = new Set()
  }
  const entries:RoomEntry[]=[]
  for (const row of rows) {
    const workspace=workspaces.get(row.workspaceId)
    if (!workspace) continue
    for (const accountRef of [undefined,'secondary'] as const) {
      const item = {...row, workspace, accountRef}
      const name = roomKey(item) + '.json'
      const updatedAt = files.has(name) ? statSync(join(directory,name),{throwIfNoEntry:false})?.mtimeMs : undefined
      if (updatedAt || !accountRef) entries.push({...item,updatedAt})
    }
  }
  return entries.sort((a,b)=>(b.updatedAt ?? 0)-(a.updatedAt ?? 0))
}

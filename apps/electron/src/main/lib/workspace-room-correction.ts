import type { RoomEvidence, WorkspaceSession } from '@gravitas/shared'
import { logRoom, sealed, selectedEvidence } from './workspace-room'

/** 纠错保留原引用，沿用户确认的替换链找到后续返工应使用的位置。 */
export function correctedEvidence(room: WorkspaceSession, id: string) {
  let current = id
  for (const change of room.corrections ?? []) {
    if (change.from === current) current = change.to
  }
  return room.evidence.find(e => e.id === current)
}

export function planCorrection(room: WorkspaceSession, evidenceId: string, selected: RoomEvidence[]) {
  if (room.paused || room.rounds.some(r => r.replies.some(m => m.state === 'working'))) throw new Error('请先结束本轮核对')
  const from = room.evidence.find(item => item.id === evidenceId)
  if (!from?.allowArchive || room.outdated.includes(evidenceId)) throw new Error('只能纠正当前可用的本地证据')
  const candidates = selected.filter(s => s.sourceId === from.sourceId)
  if (candidates.length !== 1) throw new Error('请在资料对照中选择同一来源的正确位置')
  const to = selectedEvidence(room, candidates[0]!)
  if (!to.allowArchive || to.id === from.id || to.version !== from.version || to.location === from.location) {
    throw new Error('请选择同一版本的另一处原文，资料换版请使用新版改写')
  }
  // 连续纠错时，首次引用旧位置的段落仍需指向最后一次确认的位置。
  const impacted = new Set([evidenceId])
  for (const link of [...(room.corrections ?? [])].reverse()) if (impacted.has(link.to)) impacted.add(link.from)
  const affected = (refs: string[]) => refs.some(id => impacted.has(id))
  const affectedReplies = room.rounds.flatMap((r,index) => sealed(r) ? [] : r.replies
    .filter(m => m.state === 'done' && affected(m.citations))
    .map(m => ({round:index+1,agent:m.agent})))
  const conclusions = affectedReplies.length
  if (!conclusions) throw new Error('没有可纠正的公开引用')
  const affectedTasks = room.taskLinks.filter(t => affected(t.evidenceRefs)).map(t=>t.title)
  const tasks = affectedTasks.length
  const paragraphs = room.reports.at(-1)?.paragraphs.flatMap((p,i) => {
    const answer = room.rounds.find(r => r.id === p.roundId)?.replies.find(m => m.agent === p.agent)
    const review = room.rounds.find(r => r.id === p.reviewId)?.replies[0]
    return affected([...(answer?.citations ?? []), ...(review?.citations ?? [])]) ? [i+1] : []
  }) ?? []
  const operations = room.operations.filter(o => (o.state === 'pending' || o.state === 'dispatched') &&
    affected(room.rounds.find(r => r.id === o.roundId)?.evidence ?? [])).map(o => o.id)
  return {from, to, conclusions, tasks, paragraphs, operations, affectedReplies, affectedTasks}
}

export function applyCorrection(room: WorkspaceSession, plan: ReturnType<typeof planCorrection>, reason: string) {
  const {from,to,operations} = plan
  if (!room.evidence.some(e => e.id === to.id)) room.evidence.push(to)
  room.outdated.push(from.id)
  ;(room.corrections ??= []).push({from:from.id,to:to.id,reason,at:Date.now()})
  for (const op of room.operations) if (operations.includes(op.id)) {
    op.state = op.state === 'pending' ? 'cancelled' : 'unknown'
  }
  logRoom(room,'user',from.title+' · 纠正引用 '+from.location+' → '+to.location+' · '+reason,from.id)
}

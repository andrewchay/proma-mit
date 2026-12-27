import { randomUUID } from 'node:crypto'
import type { RoomAgent, RoomAsk, RoomCommand, RoomEdit, RoomEvidence, RoomParagraph, WorkspaceSession } from '@gravitas/shared'
import { unresolvedReview } from './workspace-room-policy'
import { sealed, logRoom, roomDigest } from './workspace-room'

function paragraph(room: WorkspaceSession, edit: RoomEdit) {
  const report = room.reports.at(-1)
  const part = report?.paragraphs.find(p => p.id === edit.paragraphId)
  if (!part || report?.version !== edit.version) throw new Error('报告版本已变化，请重新选择段落')
  return part
}

function answer(room: WorkspaceSession, roundId: string, agent: RoomAgent, allowStale = false) {
  const round = room.rounds.find(r => r.id === roundId)
  const reply = round?.replies.find(m => m.agent === agent)
  if (!round || sealed(round) || !reply?.message || reply.state !== 'done' || !reply.citations.length ||
      (!allowStale && reply.citations.some(id => room.outdated.includes(id)))) throw new Error('结论未完成或引用已换版')
  return { round, reply }
}

function openChange(room: WorkspaceSession, draftId?: string) {
  const change = room.changes.find(c => c.draftId === draftId)
  if (!change || change.reviewDecisions.some(d => d.actor === 'user')) throw new Error('改稿已处理或失效')
  return change
}

export function priorDissent(room: WorkspaceSession, draftId: string) {
  return room.rounds.some(r => r.edit?.draftId === draftId && r.replies[0]?.state === 'done' && r.replies[0]?.dissent)
}

export function recordEdit(room: WorkspaceSession) {
  const round = room.rounds.at(-1)!
  const edit = round.edit
  const reply = round.replies[0]!
  if (!edit || reply.state !== 'done') return
  if (!edit.draftId) {
    room.changes.push({artifactId:room.reports.at(-1)!.artifactId, baseVersion:edit.version, draftId:round.id,
      changeSet:{paragraphId:edit.paragraphId,replacementRoundId:round.id}, evidenceRefs:[...reply.citations],reviewDecisions:[]})
  } else {
    const change = openChange(room, edit.draftId)
    // 同一份稿件重新询问可能得到相反结果。历史异议须经新稿处理，不能被一次通过覆盖。
    if (reply.approvesEdit && !reply.dissent && priorDissent(room, edit.draftId)) {
      reply.verdictConflict = true
      reply.dissent = true
    }
    reply.approvesEdit = !!reply.approvesEdit && !reply.dissent && change.evidenceRefs.every(id => reply.citations.includes(id))
    change.reviewDecisions.push({actor:reply.agent,at:Date.now(),reviewId:round.id,decision:reply.approvesEdit ? 'approved' : 'rejected'})
  }
}

function draft(room: WorkspaceSession, edit: RoomEdit) {
  openChange(room,edit.draftId)
  const round = room.rounds.find(r => r.id === edit.draftId)
  if (!round?.edit || round.edit.draftId || round.edit.version !== edit.version ||
      round.edit.paragraphId !== edit.paragraphId || round.replies.length !== 1) throw new Error('改稿与原段落不匹配')
  return answer(room, round.id, round.replies[0]!.agent)
}

/** 仅原作者可在预览后复用所选驳回意见，复核下一稿时不可带入。 */
function retryFeedback(room: WorkspaceSession, ask: RoomAsk, sources: RoomEvidence[], fingerprint?: string) {
  const edit = ask.edit
  if (!edit?.retryReviewId) return
  const review = room.rounds.find(r => r.id === edit.retryReviewId)
  const draftId = review?.edit?.draftId
  const verdict = review?.replies[0]
  if (!review || !draftId || edit.draftId || !verdict?.message || verdict.state !== 'done' ||
      verdict.approvesEdit || !verdict.dissent || room.rounds.findLast(r => r.edit?.draftId === draftId) !== review) {
    throw new Error('请选择最新的未通过复核意见')
  }
  const previous = draft(room, {...edit, draftId})
  const author = previous.round.contexts?.[0]
  if (previous.reply.agent !== ask.audience || !author || !fingerprint || author.providerFingerprint !== fingerprint ||
      roomDigest([author.employee]) !== roomDigest([room.bindings[previous.reply.agent]])) {
    throw new Error('原作者或模型已变化，请重新改写')
  }
  if ([review,previous.round].some(r => r.evidence.length !== sources.length ||
      r.evidence.some((id,i) => sources[i]?.id !== id || room.outdated.includes(id)))) {
    throw new Error('请使用上次改稿及复核时的同版资料和顺序')
  }
  return {
    draft: previous.reply.message,
    feedback: verdict.message,
    references: [...new Set([...previous.reply.citations,...verdict.citations])].map(id => {
      const index = sources.findIndex(s => s.id === id)
      if (index < 0) throw new Error('上次复核引用不全')
      return index + 1
    }),
  }
}

export function reportTask(room: WorkspaceSession, ask: RoomAsk, sources: RoomEvidence[], fingerprint?: string) {
  if (ask.edit === undefined) return undefined
  if (!ask.edit || (ask.audience !== 'analyst' && ask.audience !== 'reviewer')) throw new Error('请指定一位成员')
  const part = paragraph(room, ask.edit)
  const {round, reply:original} = answer(room, part.roundId, part.agent, true)
  const proposal = ask.edit.draftId ? draft(room, ask.edit) : undefined
  const proposed = proposal?.reply
  const authorId = proposal?.round.contexts?.[0]?.employee?.id
  if (proposed?.agent === ask.audience || (authorId && authorId === room.bindings[ask.audience]?.id)) throw new Error('请另一位成员复核')
  function cite(ids: string[]) {
    return ids.map(id => {
      const old = room.evidence.find(s=>s.id===id)
      const index = sources.findIndex(s => (s.id === id && !room.outdated.includes(id)) || (room.outdated.includes(id) &&
        s.sourceId === old?.sourceId && s.location === old.location && !room.outdated.includes(s.id)))
      if (index < 0) throw new Error('请重新引用该段落的同版资料')
      return index + 1
    })
  }
  // 只有原段所在的公开双人轮次可提供异议。改稿复核不继承讨论、私聊或他人的评判。
  const peer = !proposed && round.audience === 'independent' && !round.edit
    ? round.replies.find(m => m.agent !== part.agent && m.state === 'done' && m.message && (m.dissent || original.dissent) && m.citations.length)
    : undefined
  // 禁止缩小选区后绕开已公开的反证。换版时仅要求重新绑定资料，不复述旧意见。
  const peerRefs = peer && cite(peer.citations)
  const peerFeedback = peer && peerRefs && round.evidence.every(id => !room.outdated.includes(id) && sources.some(s => s.id === id))
    ? {message:peer.message, references:peerRefs} : undefined
  return {
    originalOutdated: original.citations.some(id => room.outdated.includes(id)),
    instruction: ask.edit.retryReviewId ? '根据原始材料核实 retry.feedback，重写 retry.draft，修正所有错误和遗漏。只给最终正文。' : proposed ? '按原始材料独立复核 draft，明确是否同意采用' : '仅改写指定段落，核实异议并保留原段与更正所需的引用',
    // 本地版本和段落 ID 由 ask 绑定，不把随机标识符交给模型。
    original: proposed ? undefined : original.message, references: cite(original.citations),
    peerFeedback,
    retry: retryFeedback(room, ask, sources, fingerprint),
    // 不共享已失效意见的文字，但必须用同一位置的最新证据复核原异议。
    revisitReferences: peerFeedback ? undefined : peerRefs,
    draft: proposed?.message, draftReferences: proposed && cite(proposed.citations),
  }
}

export function updateReport(room: WorkspaceSession, cmd: Extract<RoomCommand, {kind:'append' | 'adopt' | 'discard'}>) {
  const current = room.reports.at(-1)
  let parts: RoomParagraph[] = [...(current?.paragraphs ?? [])]
  if (room.paused || room.rounds.some(r => r.replies.some(m => m.state === 'working'))) throw new Error('请先完成本轮协同')
  if (cmd.kind === 'discard') {
    const change = openChange(room,cmd.draftId)
    change.reviewDecisions.push({actor:'user',decision:'rejected',at:Date.now()})
    logRoom(room,'user','已拒绝改稿，原文不变',cmd.draftId)
    return
  }
  if (cmd.kind === 'append') {
    const { round } = answer(room, cmd.roundId, cmd.agent)
    if (round.edit || parts.some(p => p.roundId === cmd.roundId && p.agent === cmd.agent)) throw new Error('该结论已引用或需复核')
    parts.push({ id:randomUUID(), roundId:cmd.roundId, agent:cmd.agent })
  } else {
    const review = room.rounds.find(r => r.id === cmd.reviewId)
    const edit = review?.edit
    if (!review || !edit?.draftId || room.rounds.findLast(r => r.edit?.draftId === edit.draftId) !== review) throw new Error('缺少最新复核意见')
    const old = paragraph(room, edit)
    const original = answer(room, old.roundId, old.agent, true)
    const proposed = draft(room, edit)
    for (const id of original.reply.citations) {
      if (!room.outdated.includes(id)) {
        if (!proposed.reply.citations.includes(id)) throw new Error('改稿未保留原段引用')
        continue
      }
      const previous = room.evidence.find(s=>s.id===id)
      if (!previous || !room.evidence.some(s=>proposed.reply.citations.includes(s.id) &&
          s.sourceId === previous.sourceId && s.location === previous.location && !room.outdated.includes(s.id))) {
        throw new Error('改稿未引用已换版位置的最新证据')
      }
    }
    const check = answer(room, review.id, review.replies[0]!.agent).reply
    // 旧版本可能已将有保留的答复保存为通过，采用时也要检查。
    if (!check.approvesEdit || priorDissent(room, edit.draftId) || !check.message || unresolvedReview(check.message) || check.agent === proposed.reply.agent ||
        proposed.reply.citations.some(id => !check.citations.includes(id))) throw new Error('尚未通过独立复核或引用不全')
    openChange(room, edit.draftId).reviewDecisions.push({actor:'user',decision:'accepted',at:Date.now(),reviewId:review.id})
    parts = parts.map(p => p.id === old.id ? {
      id:p.id, agent:proposed.reply.agent, roundId:proposed.round.id, reviewId:review.id,
    } : p)
  }
  const version = (current?.version ?? 0) + 1
  room.reports.push({artifactId:current?.artifactId ?? randomUUID(), baseVersion:version - 1, version, paragraphs:parts, at:Date.now()})
  logRoom(room, 'user', (cmd.kind === 'append' ? '加入报告' : '采用已复核修订') + ' · 第 ' + version + ' 版',
    cmd.kind === 'adopt' ? cmd.reviewId : cmd.roundId)
}

import type { RoomReply, RoomRound, WorkspaceSession } from './types/workspace-room'

/** 仅在判断时归一化，历史意见和引用原样保留。 */
function normalized(message: string) {
  return message.normalize('NFKC').replace(/[\t *_`#~>\u200B-\u200D\uFEFF]/gu, '').replace(/\r\n?/g, '\n')
}

export function explicitRejection(message: string) {
  const text = normalized(message)
  return /(?:^|[。！!,;\n:])(?:(?:判断|结论|复核意见|审核意见|审核结论|复核结论|核对结果|评审结论):)?(?:复核|审核|评审|候选稿|草稿)?(?:不通过|未通过|不予通过|否决|拒绝|(?:不能|不应|不宜|不可|不建议|不同意|拒绝|反对)(?:直接)?(?:使用|写入|采纳|采用|通过|批准|发布|接受))(?=[。!,:;\n(【\[]|$)/u.test(text)
}

export function conditionalAcceptance(message: string) {
  return /(?:正确|无误|一致|达标|合格|可通过|可采纳|同意采用)[。,;!](?:但|但是|然而|不过|仍|尚)(?:仍|还|尚)?(?:需|须|需要|有待|必须)(?:进一步|重新)?(?:确认|核实|核对|澄清|修正|更正|纠正|复算)/u.test(normalized(message).replace(/\s/g,''))
}

/** 仅略过明确说明原文局限的引文，不删除任意引号内的否决意见。 */
export function unresolvedReview(message: string) {
  const text = normalized(message).replace(/\s/g,'')
    .replace(/(?:正确|准确|如实)保留(?:“[^”]{1,180}”|"[^"]{1,180}")(?:的)?(?:限制|局限|说明)/gu,'保留限制')
  const defect = /(?:草稿|候选稿?|本稿|该稿|此稿|稿件)[^。!?]{0,180}(?<!无|没有|不存在|已修正|已纠正)(?:表述错误|结论错误|引用错误|计算有误|计算错误|仍有遗漏|无法通过|应予拒绝)/u
  if (defect.test(text)) return true
  if (/(?:补证|补充|补齐|核实|修正|更正|修改|修订|核对)[^。!?;]{0,60}(?:后|方)(?:才|方)?(?:能|可|允许)(?:予以)?(?:通过|使用|采用|采纳|接受|批准)/u.test(text)) return true
  return /(?:但|但是|然而|不过|依据|草稿|候选稿|本稿|该稿|此稿|稿件|[,。;:]|^)(?:仍|还|尚)?(?:需|须|需要|有待|必须|待)(?:进一步|重新)?(?:确认|核实|核对|澄清|修正|更正|纠正|复算|补证|补充|补齐)/u.test(text)
}

/** 结论标签、格式、重复表态和标点都不算核对依据。 */
export function unsupportedReview(message: string) {
  const words = normalized(message).replace(/[\s\p{P}\p{S}]/gu,'')
  return !words || /^(?:复核|核对|审核|检查|评审|结论|结果|意见|判断|通过|同意|批准|可以|可用|采用|采纳|草稿|候选稿|改稿|一致|无误|正确|无异议|没问题|全部|确认|已|修订|内容|完全|建议|符合|要求|无问题)+$/u.test(words)
}

export type RoomReviewStatus = 'approved' | 'rejected' | 'needs-evidence' | 'needs-human'

/** 依据现有结构化字段计算，不把第二套批准标志写回档案。 */
export function roomReviewStatus(reply?: RoomReply): RoomReviewStatus {
  if (!reply || reply.state !== 'done') return 'needs-evidence'
  if (reply.verificationGap) return reply.verificationGap.need === 'human' ? 'needs-human' : 'needs-evidence'
  if (reply.dissent || reply.verdictConflict) return 'rejected'
  const text = reply.message
  if (!text || !reply.citations.length || unsupportedReview(text)) return 'needs-evidence'
  if (explicitRejection(text) || conditionalAcceptance(text) || unresolvedReview(text)) return 'rejected'
  return reply.approvesEdit === true ? 'approved' : 'needs-evidence'
}

export function priorDissent(room: WorkspaceSession, draftId: string) {
  return room.rounds.some(r => r.edit?.draftId === draftId && r.replies[0]?.state === 'done' && r.replies[0]?.dissent)
}

/** 当前和历史版本共用同一段落绑定、独立性、证据覆盖及先前异议检查。 */
export function approvedRoomReview(room: WorkspaceSession, review: RoomRound | undefined, draftId: string, paragraphId: string) {
  if (review?.edit?.draftId !== draftId || review.edit.paragraphId !== paragraphId) return false
  const check = review.replies[0]
  const draft = room.rounds.find(r => r.id === draftId)?.replies[0]
  return !!draft && !!check && draft.state === 'done' && draft.agent !== check.agent &&
    roomReviewStatus(check) === 'approved' && draft.citations.length > 0 &&
    draft.citations.every(id => check.citations.includes(id)) &&
    !priorDissent(room, draftId)
}

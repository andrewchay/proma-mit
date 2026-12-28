import type {RoomEvidence,RoomVerificationGap,WorkspaceSession} from '@gravitas/shared'

/** 只接收缺口说明。权限、路径及工具调用都不能由模型下发。 */
export function parseVerificationGap(input:unknown):RoomVerificationGap|undefined {
  if (input===undefined || input===null) return
  if (typeof input!=='object'||Array.isArray(input)) throw Error('补验说明无效')
  const {need,reason}=input as Record<string,unknown>
  if ((need!=='read'&&need!=='write'&&need!=='external'&&need!=='human') ||
    typeof reason!=='string'||!reason.trim()||reason.length>300) throw Error('请明确缺少的依据和必要权限')
  return {need,reason:reason.trim()}
}

function content(text:string) {
  return text.normalize('NFKC').replace(/\s/g,'')
}

/** 限制同一候选稿的补验。重排、复制、改模型和重新打开都不能刷新次数。 */
export function supplementRefs(room:WorkspaceSession,draftId:string|undefined,sources:RoomEvidence[]) {
  if (!draftId) return
  const reviews=room.rounds.filter(r=>r.edit?.draftId===draftId)
  const start=reviews.findIndex(r=>r.replies[0]?.verificationGap)
  if (start<0) return
  if (reviews.length-start>2) throw Error('该稿两次补验已达上限，请人工核实后另存新稿')
  if (reviews.some(r=>r.replies[0]?.dissent)) throw Error('已有明确异议，请先改写')
  const used=new Set(reviews.flatMap(r=>r.evidence))
  const seen=new Set(room.evidence.filter(e=>used.has(e.id)&&e.text).map(e=>content(e.text)))
  const fresh=sources.filter(e=>!used.has(e.id)&&!room.outdated.includes(e.id)&&e.allowArchive===true&&
    !!content(e.text)&&!seen.has(content(e.text)))
  if (!fresh.length) throw Error('请保留原稿引用并新增可核对的只读证据，未发送重复请求')
  return fresh.map(e=>e.id)
}

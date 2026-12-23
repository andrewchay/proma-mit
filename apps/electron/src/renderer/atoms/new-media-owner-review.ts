import { atom } from 'jotai'
import type { OwnerMessageFileInput } from '@gravitas/shared'
import { activeViewAtom } from './active-view'
import {
  editOwnerMessageAtom, editOwnerMessageFilesAtom, getOwnerMessageComposer,
  ownerConversationNavigationAtom, ownerMessageComposersAtom,
} from './project-owner-management-atoms'

export const stageVideoOwnerReviewAtom = atom(null, (get, set, input: { projectId: string; file: OwnerMessageFileInput }) => {
  const subject = { projectId: input.projectId }
  const old = getOwnerMessageComposer(get(ownerMessageComposersAtom), subject)
  if (old.sending || old.pending || old.deliveryReference || old.deliveryReviewDecision) {
    throw new Error('请先处理该项目中正在发送或绑定交付决定的 Owner 草稿')
  }
  const matching = old.fileInputs?.find(file => file.filename === input.file.filename)
  if (matching && matching.data !== input.file.data) throw new Error('Owner 草稿已有同名审阅附件，请先移除旧附件')
  const request = '请按附件「' + input.file.filename + '」审阅该版抖音成片。请列出文件可核对的指标及需人工预览的项目。'
  const text = old.text.includes(request) ? old.text : [old.text.trimEnd(), request].filter(Boolean).join('\n\n')
  if (text.length > 4000) throw new Error('Owner 对话草稿已接近 4000 字，请先整理文本')

  if (!matching) {
    set(editOwnerMessageFilesAtom, { subject, add: [input.file] })
    const updated = getOwnerMessageComposer(get(ownerMessageComposersAtom), subject)
    if (!updated.fileInputs?.some(file => file.filename === input.file.filename && file.data === input.file.data)) {
      throw new Error(updated.error || '无法加入 Owner 审阅附件')
    }
  }
  if (text !== old.text) set(editOwnerMessageAtom, { subject, text })
  set(ownerConversationNavigationAtom, { projectId: input.projectId, focus: 'discussion', at: Date.now() })
  set(activeViewAtom, 'projects')
})

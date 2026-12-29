import { registeredHandler } from '../capability-lease'
import type { RuntimeToolDefinition } from '../agent-runtime/types'

/** 只有官方交互函数可先交互、再调度写入。不能仅凭名称豁免调度。 */
export async function isInteractiveContribution(tool: RuntimeToolDefinition): Promise<boolean> {
  const execute = registeredHandler(tool.execute)
  if (tool.name === 'nm_director_confirm_plan' || tool.name === 'nm_director_delegate') {
    const { executeDirectorConfirm, executeDirectorDelegate } = await import('../new-media/director-interaction-tools')
    if ((tool.name === 'nm_director_confirm_plan' && execute === executeDirectorConfirm)
      || (tool.name === 'nm_director_delegate' && execute === executeDirectorDelegate)) return true
  }
  if (tool.name === 'nm_director_xhs_draft_takeover') {
    const { executeXiaohongshuDraftTakeover } = await import('../new-media/xiaohongshu-draft-takeover')
    if (execute === executeXiaohongshuDraftTakeover) return true
  }
  return false
}

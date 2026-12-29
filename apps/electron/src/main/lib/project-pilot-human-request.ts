// 此处仅解析标记，不触发授权或巡检。

/**
 * A04 主动询问：Pilot 执行说明中机器可读的人工协助标记。
 * 类别首批四类中的三类（交付验收走 review_candidate 既有通道，不经此标记）：
 * 【需要人工：权限】缺权限无法继续；【需要人工：决策】范围/方案待拍板；【需要人工：提问】缺关键信息。
 */
const HUMAN_REQUEST_PATTERN = /【需要人工：(权限|决策|提问)】([^\n【]*)/

/** 人工已答复标记：批准续跑 / 拒绝不执行；任一存在即该任务询问已决。 */
const APPROVAL_MARKERS = ['【人工批准', '【人工拒绝'] as const

export interface PilotHumanRequest {
  category: '权限' | '决策' | '提问'
  detail: string
}

/** 解析任务说明中的人工协助标记；已答复（含批准/拒绝标记）或无标记返回 null。 */
export function parsePilotHumanRequest(notes: string | null | undefined): PilotHumanRequest | null {
  if (!notes) return null
  const match = HUMAN_REQUEST_PATTERN.exec(notes)
  if (!match) return null
  if (APPROVAL_MARKERS.some((marker) => notes.includes(marker))) return null
  return { category: match[1] as PilotHumanRequest['category'], detail: match[2]?.trim() ?? '' }
}

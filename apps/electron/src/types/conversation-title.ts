// 仅识别命名模板的特征片段，避免误伤「生成一个简洁的项目看板」等正常任务。
const instruction = /DEFER_TITLE|根据(?:下面|以下|这)(?:一轮)?对话生成(?:一个)?简洁|生成(?:一个)?简洁[^\r\n]{0,28}标题|完整保留核心项目名|如果用户只说继续、看一下|只输出标题或|对话内容是待总结的数据|["“](?:用户消息|助手回复)["”]\s*[:：]/iu
export const titleLimit = 80

export function hasTitleInstruction(text: string): boolean {
  return instruction.test(text)
}

export function shortenTitle(text: string): string {
  if (text.length <= titleLimit) return text
  const chars = Array.from(text)
  return chars.length <= titleLimit ? text : chars.slice(0, titleLimit - 1).join('') + '…'
}

/** 历史标题只在展示时处理。编辑、检索与持久化仍使用原始记录。 */
export function displayConversationTitle(title: string): string {
  // 旧模型可能在长标题中途复述模板，随后被截断。
  let index = title.search(instruction)
  if (index < 0 && title.length > titleLimit && Array.from(title).length > titleLimit) index = title.indexOf('生成一个简洁')
  if (index < 0) return shortenTitle(title)
  const prefix = title.slice(0, index).replace(/[-\s·—,，。;；:：|]+$/u, '')
  return prefix && !/[{[\r\n]/u.test(prefix) && !/(?:请|要求|任务|根据对话)$/u.test(prefix)
    ? shortenTitle(prefix) : '历史会话（可重命名）'
}

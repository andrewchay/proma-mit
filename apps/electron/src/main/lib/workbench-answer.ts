import MarkdownIt from 'markdown-it'
import type { SDKAssistantMessage, SDKMessage } from '@gravitas/shared'

const markdown = new MarkdownIt({ html: true })

/** 只返回所选轮次明确标注该编号的正文行，不猜测模型实际依据。 */
export function answerExcerpts(messages: SDKMessage[], turn: string, citation: number): string[] {
  const starts = messages.flatMap((m, index) =>
    m.type === 'user' && !m.parent_tool_use_id && m.workbenchSnapshotId === turn ? [index] : [])
  if (!turn || starts.length !== 1) return []
  const excerpts: string[] = []
  let remaining = 64_000
  const marker = new RegExp('(?<![a-zA-Z0-9_])\\[' + citation + '\\]')
  for (const message of messages.slice(starts[0]! + 1)) {
    if ('parent_tool_use_id' in message && message.parent_tool_use_id) continue
    // 快照轮禁用工具，遇到用户消息或结果即止。
    if (message.type === 'user' || message.type === 'result') break
    if (message.type !== 'assistant') continue
    const content = (message as SDKAssistantMessage).message?.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (block?.type !== 'text' || typeof block.text !== 'string') continue
      remaining -= block.text.length
      if (remaining < 0) return excerpts
      for (const token of markdown.parse(block.text.replaceAll('\\[', '［'), {})) {
        if (token.type !== 'inline') continue
        let link = false
        let line = ''
        let hit = false
        for (const part of token.children ?? []) {
          if (part.type === 'link_open') link = true
          if (part.type === 'link_close') link = false
          if (part.type === 'softbreak' || part.type === 'hardbreak') {
            if (hit && line.length <= 800) excerpts.push(line.trim())
            line = ''
            hit = false
          } else if (part.type === 'text') {
            line += part.content
            if (!link && marker.test(part.content)) hit = true
          } else if (part.type === 'code_inline' || part.type === 'image') line += '…'
          if (excerpts.length >= 20) return excerpts
        }
        if (hit && line.length <= 800) excerpts.push(line.trim())
        if (excerpts.length >= 20) return excerpts
      }
    }
  }
  return excerpts
}

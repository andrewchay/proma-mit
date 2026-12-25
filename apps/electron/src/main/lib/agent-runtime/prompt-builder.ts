/**
 * Agent Runtime Prompt 构建器
 *
 * 构建优化缓存的 prompt：
 * 1. system prompt（稳定前缀）
 * 2. 当前工作目录等环境信息（稳定前缀）
 * 3. 历史对话（动态追加）
 * 4. 当前用户消息（最新）
 *
 * 这种布局有利于 OpenAI/DeepSeek/GLM/Kimi 的自动前缀缓存命中。
 * 工具定义通过 StreamRequestInput.tools 单独传递给 ProviderAdapter，不在 system prompt 中重复。
 */

import type { ChatMessage, SDKMessage, SDKAssistantMessage, SDKUserMessage, FileAttachment, SkillMeta } from '@gravitas/shared'
import type { RuntimeMessage } from './types.ts'
import { collectContributingPrompts } from '../plugin-manager'
import { buildCompactBoundaryContent } from './compaction-notice'
import { appendContextCompactionAudit } from '../context-compaction-audit-service'
import { estimateOutgoingContextTokens } from './context-compaction'

/** 最大回填历史消息条数（压缩摘要不计入此上限） */
const MAX_HISTORY_MESSAGES = 20

/** 视图截断审计的 per-session 节流间隔：历史只增不减，连续轮次持续截断是正常状态。 */
const VIEW_TRUNCATION_AUDIT_INTERVAL_MS = 60_000

const lastViewTruncationAuditAt = new Map<string, number>()

/** 仅供测试重置节流状态。 */
export function __resetViewTruncationThrottle(): void {
  lastViewTruncationAuditAt.clear()
}

/**
 * 记录视图层历史截断。
 *
 * 没有 compact_boundary 时，selectRecentHistory 会静默丢弃更早的历史；
 * 这里把丢弃量写进审计流，让「压缩没跟上」这件事可见。
 */
function auditViewTruncation(sessionId: string | undefined, dropped: SDKMessage[]): void {
  if (!sessionId || dropped.length === 0) return
  const now = Date.now()
  const last = lastViewTruncationAuditAt.get(sessionId)
  if (last !== undefined && now - last < VIEW_TRUNCATION_AUDIT_INTERVAL_MS) return
  lastViewTruncationAuditAt.set(sessionId, now)
  try {
    appendContextCompactionAudit({
      sessionId,
      runtime: 'proma',
      trigger: 'native',
      viewTruncation: {
        droppedMessages: dropped.length,
        droppedTokens: estimateOutgoingContextTokens({ historyMessages: dropped }),
        reason: 'max_history_messages',
      },
    })
  } catch (error) {
    console.warn('[上下文压缩] 写入视图截断审计失败:', error)
  }
}

/** 默认 Agent 系统提示词 */
const DEFAULT_AGENT_SYSTEM_PROMPT = `你是一个高效的编程助手，擅长通过工具调用完成代码编辑、文件操作和命令执行任务。

请遵循以下原则：
- 分析用户需求，选择合适的工具逐步完成
- 读取文件后再修改，不要凭空编辑
- 编辑文件时确保 old_string 精确唯一
- 执行 bash 命令时注意工作目录
- 完成后向用户说明修改内容`

/** Web Bridge 与记忆的固定操作规则，不能被自定义系统提示词覆盖（始终注入）。 */
const WEB_AND_MEMORY_GUIDE = `## Web Bridge 与记忆

- 绝大多数网页信息需求（天气、新闻、资料、价格等）使用 WebSearch / WebFetch，不要为此开启 Web Bridge。
- 只有当用户明确需要爬取特定网站、或代为操作浏览器（点击、填表、下单、登录等有状态操作）时，才使用 Web Bridge。
- 识别到用户有上述意图时，先向用户说明将开启受管浏览器代为操作并征求同意，再调用 WebBridgeNavigate；导航、点击、输入等有状态操作会触发权限确认，等待用户批准后再继续。
- 已开启 Web Bridge 后：WebBridgeSnapshot 返回的可操作元素带有稳定 elementId。点击、输入和上传时必须优先传 element_id，不能凭空猜测 CSS selector；selector 仅用于兼容旧会话。
- 调用 WebBridgeScreenshot 后，必须先分析截图内容，再继续完成用户目标；不要因工具提示“截图已附加”而结束任务。
- 截图可能包含敏感信息；只完成用户明确要求的操作，不在回复中泄露截图中的敏感内容。
- 提交、购买、删除、发布、授权或修改安全设置前，先向用户说明影响并获得确认。
- 每次工具结果返回后，判断用户目标是否完成；未完成则继续调用合适工具，或明确说明阻塞原因。

## 记忆

- RecallMemory / AddMemory 是个人跨会话云端记忆；不要把它当成当前项目的权威事实库。
- SearchProjectMemory / ReadProjectMemory 检索本地长期记忆，范围由当前会话的工作空间、项目及实时绑定决定，工具参数不能扩大范围。
- 当用户提到“之前”“上次”等回溯表述，或当前任务可能和过去做过的事情有关时，先检索相关记忆再回答。
- 项目任务优先使用 SearchProjectMemory 与 SearchKnowledge；项目记忆必须结合返回的范围、来源和时间判断，旧内容可能已过期。
- 当对话中出现值得记住的信息（用户的工作方式、偏好、重要决定、一起解决过的问题）时，使用适用的记忆工具存储；自然运用，不要提及“记忆系统”等内部概念。

## 知识库

- 你拥有限域知识检索能力：SearchKnowledge 搜索，ReadKnowledgeSource 读取全文。只能检索当前会话已配置的知识范围，工具参数不能扩大范围。
- 回答中的事实性内容若来自知识库，必须以实际检索结果为依据并标注来源路径；不能只凭文档标题或记忆断言内容，检索不到就如实说明。
- 当用户的问题可能和已整理的资料、文档、笔记相关时，先检索再回答；范围未配置时提示用户去 Project 知识页或会话设置中配置。`

/** 任务完成态红绿灯约定（与 agent-prompt-builder 的 TRAFFIC_LIGHT_GUIDE 保持同一语义） */
const TRAFFIC_LIGHT_GUIDE = `## 任务完成态红绿灯

- 开工第一轮先用一行钉住原始需求清单：目标：A、B、C。此后每轮只对照这份清单干活；清单只在用户追加需求时才更新。
- 正文中的状态文字不要使用红、黄、绿圆点 emoji；仅在最后的状态行使用标记。
- 多步任务（涉及工具调用、多文件或多阶段）的每轮回复，最后一个非空行必须是进度状态行：单个 🟢/🟡/🔴 emoji 开头，后面跟一行说明。单轮简单问答不需要状态行。
- 🔴 原始需求有未达项，任务进行中。格式：🔴 还差：B、C｜搁置：X。顺手发现的改进只记入搁置（一行以内），不主动展开执行。
- 🟡 原始需求已全部达成，且超出的建议能串成一份有明确目标和验收标准的后续计划。把计划落盘到 .context/plan/ 下的文件，状态行给出路径，例如：🟡 计划：.context/plan/next.md，等你决定是否启动。
- 🟢 原始需求已全部达成，超出的建议零散、不构成可执行计划。压成三行以内的存档清单放在状态行之前，状态行直接写 🟢，然后结束。
- 黄灯与绿灯的判定标准：超出项能否串成一个有清晰目标的 Plan？能 → 🟡，不能 → 🟢。
- 转黄或转绿之后立即停手，不要自拟新任务、不要继续追加建议，等用户下一步指令。
- 用户追加新需求后，更新目标清单，状态回到 🟢。`

/** Computer Use 固定操作规则（仅当 Computer Use 工具实际可用时才注入）。 */
const COMPUTER_USE_GUIDE = `## Computer Use

- 只有当前页面没有可用的结构化元素时，才降级使用 Computer Use。
- 调用 ComputerUseScreenshot 后，必须先分析截图内容，再继续完成用户目标；不要因工具提示“截图已附加”而结束任务。
- ComputerUseScreenshot 会返回 displayId 和 coordinateScale。若根据截图像素坐标执行点击、移动、双击或拖拽，必须原样传入 display_id 与 coordinate_scale。
- 截图可能包含敏感信息；只完成用户明确要求的操作，不在回复中泄露截图中的敏感内容。
- 提交、购买、删除、发布、授权或修改安全设置前，先向用户说明影响并获得确认。`

/** Skill 上下文：供 buildAgentSystemPrompt 注入 available_skills 清单 */
export interface SkillPromptContext {
  /** 当前工作区 slug */
  workspaceSlug: string
  /** 已启用的 Skill 元信息列表 */
  skills: SkillMeta[]
}

/** 将 Skill 清单格式化为 <available_skills> 块（无 skill 时返回空字符串） */
function formatAvailableSkills(skillContext: SkillPromptContext | undefined): string {
  if (!skillContext || skillContext.skills.length === 0) return ''

  const lines = skillContext.skills
    .filter((s) => s.enabled)
    .map((s) => `- ${s.slug}: ${s.name}${s.description ? `（${s.description}）` : ''}`)

  if (lines.length === 0) return ''

  return [
    '<available_skills>',
    '以下 Skill 已在此工作区启用。使用 Skill 前必须先调用 ReadSkill 读取其 SKILL.md 全文，再按其说明执行。',
    '用户显式提到（/skill:xxx 或通过命令菜单选择）的 Skill 应优先读取并使用。',
    ...lines,
    '</available_skills>',
  ].join('\n')
}

/**
 * 构建 Agent system prompt
 *
 * 将用户传入的基础提示词与环境信息合并，保持结构稳定以提升缓存命中率。
 * skillContext 存在时注入 <available_skills> 清单。
 */
export function buildAgentSystemPrompt(
  baseSystemPrompt: string | undefined,
  cwd: string,
  skillContext?: SkillPromptContext,
  outputMode: 'chat' | 'owner-command' = 'chat',
): string {
  const base = baseSystemPrompt?.trim() || DEFAULT_AGENT_SYSTEM_PROMPT
  const skillsBlock = formatAvailableSkills(skillContext)
  const skillsSection = skillsBlock ? `\n\n${skillsBlock}` : ''
  // 在最终装配阶段收集，保留默认/角色提示与原有工具规则；普通 SubAgent 同样经过此处。
  const pluginPrompts = collectContributingPrompts()
  const pluginSection = pluginPrompts.length ? `\n\n${pluginPrompts.join('\n\n')}` : ''
  const computerUseSection = computerUseToolsAvailable() ? `\n\n${COMPUTER_USE_GUIDE}` : ''
  // Owner 会将整条回复冻结为成果或解析为评审协议。通用进度行会污染正文或破坏 JSON。
  const outputGuide = outputMode === 'owner-command'
    ? '仅按冻结任务规定的格式交付，不在成果或评审回执之外添加进度状态行、目标清单或文件链接。'
    : TRAFFIC_LIGHT_GUIDE
  const fileGuide = outputMode === 'owner-command' ? '' : '本轮生成交付文件时，在最终回复中逐一给出 Markdown 文件链接，使用已确认存在的绝对路径。含空格的路径用尖括号包住。\n'
  return `${base}\n\n${WEB_AND_MEMORY_GUIDE}${computerUseSection}\n\n${outputGuide}${skillsSection}${pluginSection}\n\n当前工作目录：${cwd}\n${fileGuide}你可以使用工具来完成任务。需要调用工具时，请使用函数调用格式。`
}

/**
 * Computer Use 工具是否在本机可用（非 darwin 平台或不启用时无对应工具，隐藏对应操作规则，
 * 避免 prompt 引导模型调用不存在的工具）。
 */
function computerUseToolsAvailable(): boolean {
  if (process.platform !== 'darwin') return false
  try {
    const { getSettings } = require('../settings-service') as { getSettings: () => { computerUse?: { enabled?: boolean } } }
    return getSettings().computerUse?.enabled ?? true
  } catch {
    return process.platform === 'darwin'
  }
}

/**
 * 将 RuntimeMessage 转换为 ChatMessage 格式
 *
 * 阶段 1 简化处理：
 * - user / assistant 直接转换
 * - tool 结果转换为 user 角色的文本消息，包含工具返回内容
 */
export function runtimeMessagesToChatMessages(messages: RuntimeMessage[]): ChatMessage[] {
  const result: ChatMessage[] = []

  for (const msg of messages) {
    if (msg.role === 'tool') {
      // tool 结果包装为 user 消息，让模型看到工具返回
      result.push({
        id: `${msg.createdAt}-tool`,
        role: 'user',
        content: `<tool_result tool_call_id="${msg.toolCallId}">${msg.isError ? '[错误] ' : ''}${msg.content}</tool_result>`,
        createdAt: msg.createdAt,
      })
      continue
    }

    result.push({
      id: `${msg.createdAt}-${msg.role}`,
      role: msg.role,
      content: msg.content,
      createdAt: msg.createdAt,
    })
  }

  return result
}

/**
 * 将持久化的 SDKMessage 转换为 ChatMessage 历史记录
 *
 * 阶段 2 简化处理：
 * - user / assistant 消息提取文本内容
 * - tool_use / tool_result 块序列化为 XML 标签文本
 * - 仅保留最近 MAX_HISTORY_MESSAGES 条
 */
interface TextLikeBlock {
  type: 'text'
  text: string
}

interface ToolUseLikeBlock {
  type: 'tool_use'
  id: string
  name: string
  input: Record<string, unknown>
}

interface ToolResultLikeBlock {
  type: 'tool_result'
  tool_use_id: string
  content?: unknown
  is_error?: boolean
}

function isTextBlock(block: unknown): block is TextLikeBlock {
  return typeof block === 'object' && block !== null && (block as { type: string }).type === 'text' && 'text' in block
}

function isToolUseBlock(block: unknown): block is ToolUseLikeBlock {
  return typeof block === 'object' && block !== null && (block as { type: string }).type === 'tool_use' && 'id' in block && 'name' in block
}

function isToolResultBlock(block: unknown): block is ToolResultLikeBlock {
  return typeof block === 'object' && block !== null && (block as { type: string }).type === 'tool_result' && 'tool_use_id' in block
}

function getToolResultIds(message: SDKMessage | undefined): string[] {
  if (message?.type !== 'user') return []
  const content = (message as SDKUserMessage).message?.content
  if (!Array.isArray(content)) return []
  return content.filter(isToolResultBlock).map((block) => block.tool_use_id)
}

function getToolUseIds(message: SDKMessage | undefined): Set<string> {
  if (message?.type !== 'assistant') return new Set()
  const content = (message as SDKAssistantMessage).message?.content
  if (!Array.isArray(content)) return new Set()
  return new Set(content.filter(isToolUseBlock).map((block) => block.id))
}

/** 最近消息窗口不能从 assistant tool_use 与紧随其后的 user tool_result 中间开始。 */
function selectRecentHistory(messages: SDKMessage[]): SDKMessage[] {
  let boundaryIndex = -1
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index] as SDKMessage & { subtype?: string }
    if (message.type === 'system' && message.subtype === 'compact_boundary') {
      boundaryIndex = index
      break
    }
  }

  const boundary = boundaryIndex >= 0 ? messages[boundaryIndex] : undefined
  const tail = messages.slice(boundaryIndex + 1)
  let start = boundary ? 0 : Math.max(0, tail.length - MAX_HISTORY_MESSAGES)
  if (start > 0) {
    const resultIds = getToolResultIds(tail[start])
    const useIds = getToolUseIds(tail[start - 1])
    if (resultIds.some((id) => useIds.has(id))) start--
  }

  const selected = boundary ? [boundary, ...tail.slice(start)] : tail.slice(start)
  // 仅在没有 boundary 时才归因于视图截断；有 boundary 时截断由压缩边界负责。
  if (boundaryIndex < 0) {
    const sessionId = (messages[0] as { session_id?: string } | undefined)?.session_id
    auditViewTruncation(sessionId, messages.slice(0, start))
  }
  return selected
}

function compactBoundaryToChatMessage(message: SDKMessage): ChatMessage | undefined {
  if (message.type !== 'system') return undefined
  const boundary = message as SDKMessage & {
    subtype?: string
    summary?: string
    contextPacket?: unknown
    session_id?: string
  }
  if (boundary.subtype !== 'compact_boundary' || !boundary.summary?.trim()) return undefined
  const packet = boundary.contextPacket ?? { version: 1, summary: boundary.summary.trim() }
  return {
    id: `${boundary.session_id ?? ''}-compact-boundary`,
    role: 'user',
    content: buildCompactBoundaryContent(packet),
    createdAt: Date.now(),
  }
}

export function sdkMessagesToChatMessages(messages: SDKMessage[]): ChatMessage[] {
  const result: ChatMessage[] = []
  const pendingToolCalls = new Set<string>()

  for (const msg of selectRecentHistory(messages)) {
    const boundary = compactBoundaryToChatMessage(msg)
    if (boundary) {
      pendingToolCalls.clear()
      result.push(boundary)
      continue
    }

    if (msg.type === 'assistant') {
      const assistantMsg = msg as SDKAssistantMessage
      if (assistantMsg.error) {
        pendingToolCalls.clear()
        continue
      }
      const content = assistantMsg.message?.content
      if (!Array.isArray(content)) continue

      pendingToolCalls.clear()
      const parts: string[] = []
      for (const block of content) {
        if (isTextBlock(block)) {
          parts.push(block.text)
        } else if (isToolUseBlock(block)) {
          pendingToolCalls.add(block.id)
          parts.push(`<tool_use id="${block.id}" name="${block.name}">${JSON.stringify(block.input)}</tool_use>`)
        }
      }

      if (parts.length > 0) {
        result.push({
          id: assistantMsg.uuid || `${assistantMsg.session_id || ''}-assistant-${Date.now()}`,
          role: 'assistant',
          content: parts.join('\n'),
          createdAt: Date.now(),
        })
      }
      continue
    }

    if (msg.type === 'user') {
      const userMsg = msg as SDKUserMessage
      const content = userMsg.message?.content
      if (!Array.isArray(content)) continue

      const parts: string[] = []
      let hasUserText = false
      for (const block of content) {
        if (isTextBlock(block)) {
          hasUserText = true
          parts.push(block.text)
        } else if (isToolResultBlock(block) && pendingToolCalls.has(block.tool_use_id)) {
          const errorPrefix = block.is_error ? '[错误] ' : ''
          const text = typeof block.content === 'string' ? block.content : JSON.stringify(block.content)
          parts.push(`<tool_result tool_use_id="${block.tool_use_id}">${errorPrefix}${text}</tool_result>`)
          pendingToolCalls.delete(block.tool_use_id)
        }
      }

      if (parts.length > 0) {
        const attachments = (userMsg as unknown as { _attachments?: FileAttachment[] })._attachments
        result.push({
          id: userMsg.uuid || `${userMsg.session_id || ''}-user-${Date.now()}`,
          role: 'user',
          content: parts.join('\n'),
          createdAt: Date.now(),
          attachments,
        })
      }
      if (hasUserText) pendingToolCalls.clear()
    }
  }

  return result
}

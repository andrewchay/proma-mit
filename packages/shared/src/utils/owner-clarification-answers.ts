import type { ProjectOwnerClarificationQuestion } from '../types/project-owner-management'

export interface OwnerClarificationQuestionInput {
  key: string
  question: string
  reasonType?: ProjectOwnerClarificationQuestion['reasonType']
  options?: readonly string[]
}
export type OwnerClarificationAnswerResult =
  | { ok: true; constraints: string[] }
  | { ok: false; reason: 'invalid' | 'incomplete' | 'source_required' | 'too_long' | 'too_many' | 'goal_unavailable' | 'source_stale' }
const MAX_CONSTRAINTS = 32
const MAX_CONSTRAINT_LENGTH = 2000
const ANSWER_PREFIX = 'Owner澄清答复'
const SOURCE_INPUT_OPTION = /^(?:我(?:会|将|可以)?(?:在下一条消息|稍后|之后)?\s*)?(?:粘贴|上传|提供|发送|贴上|附上|补充|描述)[^：:\n。]{0,40}(?:标题|摘要|原文|正文|段落|笔记|资料|内容|编号|链接|研究方向|文件|附件|截图)[^：:\n。]{0,24}。?$/u
const WAITING_FOR_SOURCE = /^(?:我?\s*(?:会|将|将在|打算|可以|准备|直接|稍后|等下|等会儿|待会儿|到时|下一条|之后|明天)|(?:in (?:the |my )?next|i (?:will|can|plan to|am going to))).{0,50}(?:粘贴|上传|附上|补齐|提供|发给|发送|贴上|补材料|upload|paste|attach|send|provide)/iu
const ATTACHMENT_POINTER = /^(?:请)?(?:见|看|参见|请查阅|已上传|已附上|见随附|已在.{0,16}上传)(?:本条|当前|该|这份|所附)?\s*(?:附件|文件|原文|资料)[。！!.]?$/u
const DEFERRED_SOURCE_ANSWER = /^(?:我(?:会|将)?(?:在)?(?:下一条消息|稍后|之后|等会儿)|稍后|下一条消息)\s*(?:再)?(?:粘贴|上传|提供|发送|贴上|附上|补充|描述)[^：:\n。]{0,90}。?$/u

/** 旧模型有时用选项罗列提交资料的方式；这些选项只提示用户如何填写。 */
export function ownerClarificationHasSourceInputOptions(question: OwnerClarificationQuestionInput): boolean {
  return question.reasonType === 'missing_information' && !!question.options?.length
    && question.options.every(option => SOURCE_INPUT_OPTION.test(option))
}

/** 纯转换：只返回可由用户审阅的Goal约束草案，不写IPC或数据库。 */
export function applyOwnerClarificationAnswers(
  currentConstraints: readonly string[],
  questions: readonly OwnerClarificationQuestionInput[],
  answers: Readonly<Record<string, string>>,
): OwnerClarificationAnswerResult {
  if (!Array.isArray(currentConstraints) || !Array.isArray(questions) || questions.length === 0
    || currentConstraints.some(item => typeof item !== 'string') || !answers || typeof answers !== 'object' || Array.isArray(answers)) {
    return { ok: false, reason: 'invalid' }
  }
  if (new Set(questions.map(item => item.key)).size !== questions.length
    || new Set(questions.map(item => item.question?.trim())).size !== questions.length
    || questions.some(item => typeof item.key !== 'string' || !item.key.trim() || typeof item.question !== 'string' || !item.question.trim())) {
    return { ok: false, reason: 'invalid' }
  }
  const next = [...currentConstraints]
  for (const item of questions) {
    const rawAnswer = answers[item.key]
    if (typeof rawAnswer !== 'string' || !rawAnswer.trim()) return { ok: false, reason: 'incomplete' }
    const answer = rawAnswer.trim().replace(/\s+/g, ' ')
    const suppliesInlineEvidence = /[：:]\s*\S|https?:\/\/|\d+\s*[/,，、]\s*\d+/iu.test(answer)
    if (item.reasonType === 'missing_information' && (ATTACHMENT_POINTER.test(answer)
      || !suppliesInlineEvidence && (WAITING_FOR_SOURCE.test(answer) || DEFERRED_SOURCE_ANSWER.test(answer)
        || ((item.options?.includes(answer) || ownerClarificationHasSourceInputOptions(item)) && SOURCE_INPUT_OPTION.test(answer))))) return { ok: false, reason: 'source_required' }
    const prefix = `${ANSWER_PREFIX}（${item.question.trim()}）：`
    const constraint = `${prefix}${answer}`
    if (constraint.length > MAX_CONSTRAINT_LENGTH) return { ok: false, reason: 'too_long' }
    const remaining = next.filter(existing => !existing.startsWith(prefix))
    if (remaining.length >= MAX_CONSTRAINTS) return { ok: false, reason: 'too_many' }
    remaining.push(constraint)
    next.splice(0, next.length, ...remaining)
  }
  if (next.length > MAX_CONSTRAINTS) return { ok: false, reason: 'too_many' }
  return { ok: true, constraints: next }
}

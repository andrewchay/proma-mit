/**
 * Goal 服务 —— 长生命周期目标状态层（P0）
 *
 * 借鉴 LoopX 思路：Goal 是持久的统一工作对象，跨会话/定时任务/工作流
 * 追踪目标、todos、gates、evidence、quota。状态权威在本地 JSON 文件。
 */

import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type {
  Goal,
  GoalCreateInput,
  WorkCommand,
  GoalGate,
  GoalIndex,
  GoalQuery,
  GoalTodo,
  GoalUpdateInput,
  UpsertTodoInput,
} from '@gravitas/shared'
import { isProjectConversation } from '../../types/project-archive'
import { getGoalPath, getGoalIndexPath, getGoalsDir } from './config-paths'

/** 索引内最多保留的 Goal 摘要数 */
const MAX_INDEX_GOALS = 500
/** 单个 Goal 最多保留的证据条数 */
const MAX_EVIDENCE_PER_GOAL = 200

/** 生成合法 id（带前缀，避免与随机 uuid 混淆） */
function genId(): string {
  return `goal-${randomUUID().slice(0, 8)}`
}

function now(): number {
  return Date.now()
}

/** 规范化 Goal 阶段（防止非法值） */
function normalizePhase(phase: string): Goal['phase'] {
  const allowed: Goal['phase'][] = ['draft', 'active', 'waiting_user', 'blocked', 'completed', 'archived']
  return allowed.includes(phase as Goal['phase']) ? (phase as Goal['phase']) : 'draft'
}

function normalizeTodoClass(cls: string): GoalTodo['class'] {
  const allowed: GoalTodo['class'][] = ['user_gate', 'agent_work', 'monitor', 'checkpoint']
  return allowed.includes(cls as GoalTodo['class']) ? (cls as GoalTodo['class']) : 'agent_work'
}

function normalizeTodoStatus(status: string): GoalTodo['status'] {
  const allowed: GoalTodo['status'][] = ['open', 'claimed', 'in_progress', 'blocked', 'done', 'deferred']
  return allowed.includes(status as GoalTodo['status']) ? (status as GoalTodo['status']) : 'open'
}

/** 只允许普通文件；不存在可用于首次写入，链接和目录必须保留并报错。 */
function regularFileExists(path: string): boolean {
  try {
    if (!lstatSync(path).isFile()) throw new Error('Goal 文件不是普通文件')
    return true
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
}

/** 在同一目录创建独占临时文件后替换，避免中断时截断原文件。 */
function writeJsonAtomically(path: string, value: unknown): void {
  regularFileExists(path)
  const temp = `${path}.${randomUUID()}.tmp`
  let created = false
  try {
    const fd = openSync(temp, 'wx', 0o600)
    created = true
    try { writeFileSync(fd, JSON.stringify(value, null, 2), 'utf-8') } finally { closeSync(fd) }
    renameSync(temp, path)
    created = false
  } finally {
    if (created) unlinkSync(temp)
  }
}

/** 读取单个 Goal 文件 */
function readGoal(id: string): Goal | undefined {
  const path = getGoalPath(id)
  if (!regularFileExists(path)) return undefined
  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as Goal
  } catch {
    return undefined
  }
}

/** 写单个 Goal 文件 */
function writeGoal(goal: Goal): void {
  const path = getGoalPath(goal.id)
  mkdirSync(join(path, '..'), { recursive: true })
  writeJsonAtomically(path, goal)
}

/** 根据 Goal 内容推导 phase（内部一致性维护） */
function derivePhase(goal: Goal): void {
  if (goal.phase === 'completed' || goal.phase === 'archived') return
  const hasOpenGate = goal.gates.some((g) => g.status === 'open')
  const hasActiveTodo = goal.todos.some((t) => !['done', 'deferred'].includes(t.status))
  if (hasOpenGate) {
    goal.phase = 'waiting_user'
  } else if (hasActiveTodo) {
    goal.phase = 'active'
  } else if (goal.phase === 'draft') {
    // 草稿阶段无任何 todo 属正常（尚未启动），不要误标为 blocked
    goal.phase = 'draft'
  } else {
    goal.phase = 'blocked'
  }
}

/** 重建 Goal 索引 */
function rebuildIndex(): void {
  try {
    const dir = getGoalsDir()
    const files = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'index.json')
    const goals: GoalIndex['goals'] = []
    for (const file of files) {
      const id = file.slice(0, -'.json'.length)
      const goal = readGoal(id)
      if (!goal) continue
      goals.push({
        id: goal.id,
        title: goal.title,
        phase: goal.phase,
        workspaceId: goal.workspaceId,
        updatedAt: goal.updatedAt,
        openTodos: goal.todos.filter((t) => !['done', 'deferred'].includes(t.status)).length,
        openGates: goal.gates.filter((g) => g.status === 'open').length,
      })
    }
    goals.sort((a, b) => b.updatedAt - a.updatedAt)
    const index: GoalIndex = { version: 1, goals: goals.slice(0, MAX_INDEX_GOALS), lastUpdatedAt: now() }
    writeJsonAtomically(getGoalIndexPath(), index)
  } catch (error) {
    console.error('[Goal] 重建索引失败:', error)
  }
}

// ===== CRUD =====

export function createGoal(input: GoalCreateInput): Goal {
  const goal: Goal = {
    id: genId(),
    title: input.title.trim(),
    objective: input.objective.trim(),
    scope: input.scope ?? [],
    phase: 'draft',
    workspaceId: input.workspaceId,
    authoritySource: input.authoritySource,
    createdAt: now(),
    updatedAt: now(),
    todos: [],
    gates: [],
    evidence: [],
    quota: undefined,
  }
  writeGoal(goal)
  rebuildIndex()
  return goal
}

type WorkSource = NonNullable<Goal['work']>['source']

/** 唯一权威是 Goal 文件。登记工作不触发执行，也不改来源会话的权限。 */
function registerWork(id: string, objective: string, source: WorkSource): Goal {
  const created = now()
  const scope = 'projectId' in source ? source : undefined
  const goal: Goal = {
    id, title: objective.slice(0, 64), objective, scope: [], phase: 'active',
    workspaceId: scope?.workspaceId, createdAt: created, updatedAt: created, gates: [], evidence: [],
    work: { workId: id, source, projectId: scope?.projectId, revision: 1, goalRevision: 1,
      criteriaVersion: 1, owner: 'owner', stopRule: 'user-review' },
    todos: [{ id: randomUUID(), text: objective, class: 'agent_work', status: 'open', createdAt: created, updatedAt: created }],
  }
  writeGoal(goal)
  rebuildIndex()
  return goal
}

function projectWork(input: Extract<WorkCommand, { kind: 'project-work' }>): Goal {
  const { projectId, workspaceId, sessionId } = input
  const objective = typeof input.objective === 'string' && input.objective.trim()
  if (!objective || objective.length > 500) throw new Error('请填写 1–500 字的工作目标')
  const store = require('./project-sqlite-store') as typeof import('./project-sqlite-store')
  const spaces = require('./agent-workspace-manager') as typeof import('./agent-workspace-manager')
  const bindings = require('./project-workspace-bindings') as typeof import('./project-workspace-bindings')
  const project = typeof projectId === 'string' && store.getProject(projectId)
  if (!project || project.archivedAt || typeof workspaceId !== 'string' || !spaces.getAgentWorkspace(workspaceId)
      || !bindings.hasProjectWorkspaceBinding(projectId, workspaceId)) throw new Error('项目或工作空间绑定已变化')
  if (sessionId !== undefined) {
    const sessions = require('./agent-session-manager') as typeof import('./agent-session-manager')
    const row = typeof sessionId === 'string' && sessionId && sessions.getAgentSessionMeta(sessionId)
    if (!row || row.archived || row.goalId || !isProjectConversation(row, input)) throw new Error('来源会话已关联工作或不可用')
  }
  // 转换同一会话时重用原工作，独立新建按范围和目标去重。
  const key = ['project-work', projectId, workspaceId, sessionId ?? null, sessionId ? null : objective]
  const id = 'work-' + createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0, 32)
  if (!regularFileExists(getGoalPath(id))) return registerWork(id, objective, { projectId, workspaceId, sessionId })
  const goal = readGoal(id)
  const source = goal?.work?.source
  if (!goal || goal.id !== id || goal.work?.workId !== id || goal.work.projectId !== projectId ||
      !source || !('projectId' in source) || source.projectId !== projectId || source.workspaceId !== workspaceId ||
      source.sessionId !== sessionId || goal.objective !== objective) throw new Error('该来源已有其他工作，请查看原工作')
  return goal
}

export function applyWorkCommand(input: WorkCommand): Goal {
  if (input.kind === 'project-work') return projectWork(input)
  if (input.kind === 'delegate') {
    const { conversationId, messageId, expectedText } = input
    const chat = require('./conversation-manager') as typeof import('./conversation-manager')
    if (!conversationId || !messageId || !chat.listConversations().some(c => c.id === conversationId)) {
      throw new Error('原对话不存在')
    }
    const matches = chat.getConversationMessages(conversationId).filter(m => m.id === messageId)
    const message = matches[0]
    if (matches.length !== 1 || !message || message.role !== 'user' || !message.content?.trim() || message.content !== expectedText) {
      throw new Error('原消息已变化或无法唯一识别，请重新选择')
    }
    const id = 'work-' + createHash('sha256').update(JSON.stringify([conversationId, messageId])).digest('hex')
    if (regularFileExists(getGoalPath(id))) {
      const existing = readGoal(id)
      const work = existing?.work
      if (!existing || existing.id !== id || work?.workId !== id || !('conversationId' in work.source) || work.source.conversationId !== conversationId ||
          work.source.messageId !== messageId) throw new Error('委托记录冲突，请核对原件')
      return existing
    }
    return registerWork(id, message.content.trim(), { conversationId, messageId })
  }
  if (input.kind !== 'associate') throw new Error('未知委托命令')
  const goal = readGoal(input.workId)
  if (!goal?.work || goal.id !== input.workId || goal.work.workId !== input.workId) throw new Error('没有可核对的委托')
  if (goal.work.revision !== input.revision) throw new Error('委托版本已变化，请重新打开')
  if (input.projectId !== null) {
    const store = require('./project-sqlite-store') as typeof import('./project-sqlite-store')
    const project = typeof input.projectId === 'string' && store.getProject(input.projectId)
    if (!project || project.archivedAt) throw new Error('项目不存在或已归档')
  }
  if ((goal.work.projectId ?? null) === input.projectId) return goal
  if ('projectId' in goal.work.source) throw new Error('来源工作须保留原项目')
  goal.work.projectId = input.projectId ?? undefined
  goal.work.revision++
  goal.updatedAt = now()
  writeGoal(goal)
  rebuildIndex()
  return goal
}

export function getGoal(id: string): Goal | undefined {
  return readGoal(id)
}

export function listGoals(query: GoalQuery = {}): Goal[] {
  const dir = getGoalsDir()
  const files = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'index.json')
  const goals: Goal[] = []
  for (const file of files) {
    const id = file.slice(0, -'.json'.length)
    const goal = readGoal(id)
    if (!goal) continue
    if (query.phase && goal.phase !== query.phase) continue
    if (query.workspaceId && goal.workspaceId !== query.workspaceId) continue
    goals.push(goal)
  }
  goals.sort((a, b) => b.updatedAt - a.updatedAt)
  return goals
}

export function updateGoal(id: string, input: GoalUpdateInput): Goal {
  const goal = readGoal(id)
  if (!goal) throw new Error(`Goal 不存在: ${id}`)
  if (goal.work && ((input.objective !== undefined && input.objective.trim() !== goal.objective) ||
      (input.scope !== undefined && JSON.stringify(input.scope) !== JSON.stringify(goal.scope)))) {
    if (input.objective !== undefined && !input.objective.trim()) throw new Error('委托目标不能为空')
    goal.work.goalRevision++
    goal.work.revision++
  }
  if (input.title !== undefined) goal.title = input.title.trim()
  if (input.objective !== undefined) goal.objective = input.objective.trim()
  if (input.scope !== undefined) goal.scope = input.scope
  if (input.phase !== undefined) goal.phase = normalizePhase(input.phase)
  if (input.quota !== undefined) goal.quota = input.quota
  goal.updatedAt = now()
  derivePhase(goal)
  writeGoal(goal)
  rebuildIndex()
  return goal
}

export function deleteGoal(id: string): void {
  const path = getGoalPath(id)
  if (regularFileExists(path)) rmSync(path)
  rebuildIndex()
}

// ===== Todo 操作 =====

export function upsertGoalTodo(goalId: string, input: UpsertTodoInput): Goal {
  const goal = readGoal(goalId)
  if (!goal) throw new Error(`Goal 不存在: ${goalId}`)

  if (input.id) {
    // 更新已存在 todo
    const todo = goal.todos.find((t) => t.id === input.id)
    if (todo) {
      todo.text = input.text.trim() || todo.text
      if (input.class !== undefined) todo.class = normalizeTodoClass(input.class)
      if (input.claimedBy !== undefined) todo.claimedBy = input.claimedBy
      if (input.unblocksTodoId !== undefined) todo.unblocksTodoId = input.unblocksTodoId
      todo.updatedAt = now()
    } else {
      const newTodo = buildTodo(input, goalId)
      goal.todos.push(newTodo)
    }
  } else {
    goal.todos.push(buildTodo(input, goalId))
  }

  goal.updatedAt = now()
  derivePhase(goal)
  writeGoal(goal)
  rebuildIndex()
  return goal
}

function buildTodo(input: UpsertTodoInput, _goalId: string): GoalTodo {
  return {
    id: `todo-${randomUUID().slice(0, 8)}`,
    text: input.text.trim(),
    class: input.class ? normalizeTodoClass(input.class) : 'agent_work',
    status: 'open',
    claimedBy: input.claimedBy,
    unblocksTodoId: input.unblocksTodoId,
    createdAt: now(),
    updatedAt: now(),
  }
}

export function updateGoalTodoStatus(goalId: string, todoId: string, status: GoalTodo['status']): Goal {
  const goal = readGoal(goalId)
  if (!goal) throw new Error(`Goal 不存在: ${goalId}`)
  const todo = goal.todos.find((t) => t.id === todoId)
  if (!todo) throw new Error(`Todo 不存在: ${todoId}`)
  todo.status = normalizeTodoStatus(status)
  todo.updatedAt = now()
  if (status === 'done' || status === 'deferred') {
    todo.claimedBy = undefined
  }
  goal.updatedAt = now()
  derivePhase(goal)
  writeGoal(goal)
  rebuildIndex()
  return goal
}

// ===== Gate 操作 =====

export function addGoalGate(goalId: string, question: string): Goal {
  const goal = readGoal(goalId)
  if (!goal) throw new Error(`Goal 不存在: ${goalId}`)
  const gate: GoalGate = {
    id: `gate-${randomUUID().slice(0, 8)}`,
    question: question.trim(),
    status: 'open',
    createdAt: now(),
  }
  goal.gates.push(gate)
  goal.updatedAt = now()
  derivePhase(goal)
  writeGoal(goal)
  rebuildIndex()
  return goal
}

export function resolveGoalGate(goalId: string, gateId: string, resolution: string): Goal {
  const goal = readGoal(goalId)
  if (!goal) throw new Error(`Goal 不存在: ${goalId}`)
  const gate = goal.gates.find((g) => g.id === gateId)
  if (!gate) throw new Error(`Gate 不存在: ${gateId}`)
  gate.status = 'resolved'
  gate.resolution = resolution.trim()
  gate.resolvedAt = now()
  goal.updatedAt = now()
  derivePhase(goal)
  writeGoal(goal)
  rebuildIndex()
  return goal
}

// ===== Evidence 操作 =====

export function appendGoalEvidence(goalId: string, evidence: string): Goal {
  const goal = readGoal(goalId)
  if (!goal) throw new Error(`Goal 不存在: ${goalId}`)
  goal.evidence.push(`[${new Date().toISOString()}] ${evidence.trim()}`)
  if (goal.evidence.length > MAX_EVIDENCE_PER_GOAL) {
    goal.evidence = goal.evidence.slice(-MAX_EVIDENCE_PER_GOAL)
  }
  goal.updatedAt = now()
  writeGoal(goal)
  rebuildIndex()
  return goal
}

/** 全局单例入口标识（非真实单例，提供导入便利） */
export const goalService = {
  create: createGoal,
  get: getGoal,
  list: listGoals,
  update: updateGoal,
  delete: deleteGoal,
  upsertTodo: upsertGoalTodo,
  updateTodoStatus: updateGoalTodoStatus,
  addGate: addGoalGate,
  resolveGate: resolveGoalGate,
  appendEvidence: appendGoalEvidence,
  shouldRun: shouldGoalRun,
  spendBudget: spendGoalBudget,
  canSpend: canGoalSpend,
  bindSession: bindSessionToGoal,
  unbindSession: unbindSessionGoal,
  getSessionGoal: getSessionGoal,
}

// ===== 配额（P1） =====

/**
 * 判断某个 Goal 当前是否应推进（should-run）
 *
 * 返回 false 的场景：
 * - 未设置配额时默认可得；
 * - 有未解决的用户门控（等待用户，不自动执行）；
 * - 没有需要执行的 open todo（无工作可推进）；
 * - 配额已耗尽。
 */
/**
 * 判断一个 todo 是否可执行：除了 status 在 open/claimed/in_progress，
 * 还需其解锁依赖（unblocksTodoId 指向的前置 todo）已完成。递归处理链式依赖，带循环防护。
 */
function isTodoUnblocked(goal: Goal, todo: GoalTodo, visiting: Set<string> = new Set()): boolean {
  // 无依赖 → 可执行
  if (!todo.unblocksTodoId) return true
  // 循环依赖防护
  if (visiting.has(todo.id)) return true
  const dep = goal.todos.find((t) => t.id === todo.unblocksTodoId)
  // 前置 todo 不存在 → 视作无阻塞，正常执行
  if (!dep) return true
  // 前置 todo 已完成 → 本 todo 解锁，可执行
  if (dep.status === 'done') return true
  // 前置未完成 → 递归看前置是否被更早的依赖阻塞；前置自身也不是 done 则本 todo 不可执行
  visiting.add(todo.id)
  return isTodoUnblocked(goal, dep, visiting)
}

/** 列出可执行的 todo（状态为 open/claimed/in_progress，且其解锁依赖链已完成）。 */
export function listActionableTodos(goal: Goal): GoalTodo[] {
  return goal.todos.filter((t) =>
    ['open', 'claimed', 'in_progress'].includes(t.status) && isTodoUnblocked(goal, t)
  )
}

export function shouldGoalRun(goalId: string): { shouldRun: boolean; reason?: string } {
  const goal = readGoal(goalId)
  if (!goal) return { shouldRun: false, reason: 'goal_not_found' }

  // 已完成/已归档不再推进
  if (goal.phase === 'completed' || goal.phase === 'archived') {
    return { shouldRun: false, reason: 'goal_terminated' }
  }

  // 有未解决的用户门控 → 等待用户，不自动执行
  const openGate = goal.gates.some((g) => g.status === 'open')
  if (openGate) {
    return { shouldRun: false, reason: 'waiting_user' }
  }

  // 没有需要执行的 todo（考虑解锁依赖）
  const hasActionableTodo = listActionableTodos(goal).length > 0
  if (!hasActionableTodo) {
    return { shouldRun: false, reason: 'no_actionable_todo' }
  }

  // 配额检查
  const quota = goal.quota
  if (quota?.maxBudgetUsd && (quota.spentUsd ?? 0) >= quota.maxBudgetUsd) {
    return { shouldRun: false, reason: 'quota_exhausted' }
  }

  return { shouldRun: true }
}

/**
 * 检查 Goal 是否允许花费（配额足够）
 */
export function canGoalSpend(goalId: string, usd: number): { allowed: boolean; reason?: string } {
  const goal = readGoal(goalId)
  if (!goal) return { allowed: false, reason: 'goal_not_found' }
  const quota = goal.quota
  if (!quota?.maxBudgetUsd) return { allowed: true } // 未设置配额 → 不限制
  const spent = quota.spentUsd ?? 0
  if (spent + usd > quota.maxBudgetUsd) {
    return { allowed: false, reason: 'quota_exhausted' }
  }
  return { allowed: true, reason: 'quota_available' }
}

/**
 * 记录 Goal 已花费（spend-budget）
 */
export function spendGoalBudget(goalId: string, usd: number): Goal {
  const goal = readGoal(goalId)
  if (!goal) throw new Error(`Goal 不存在: ${goalId}`)
  if (usd <= 0) return goal
  goal.quota = {
    maxBudgetUsd: goal.quota?.maxBudgetUsd,
    spentUsd: (goal.quota?.spentUsd ?? 0) + usd,
  }
  goal.updatedAt = now()
  writeGoal(goal)
  rebuildIndex()
  return goal
}

// ===== 会话绑定（A2） =====

/** 会话依赖（可注入，避免测试时加载 electron；运行默认惰性 require 真实实现） */
export interface SessionDeps {
  getAgentSessionMeta: (id: string) => import('@gravitas/shared').AgentSessionMeta | undefined
  updateAgentSessionMeta: (id: string, updates: Record<string, string | undefined>) => import('@gravitas/shared').AgentSessionMeta
  listAgentSessions: () => import('@gravitas/shared').AgentSessionMeta[]
}

/** 惰性加载 session-manager，避免 goal-service 编译期依赖 electron */
function sessionManager(): SessionDeps {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('./agent-session-manager') as SessionDeps
}

/**
 * 把某个 Agent 会话绑定到 Goal（A2）
 *
 * 会话绑定后，会话运行结束会自动把证据沉淀到该 Goal，并在运行时进行 turn 决策。
 *
 * @param sessionId 会话 ID
 * @param goalId 目标 Goal ID
 * @param deps 可注入会话依赖（测试用）
 */
export function bindSessionToGoal(
  sessionId: string,
  goalId: string,
  deps: SessionDeps = sessionManager(),
): { sessionId: string; goalId: string } {
  const goal = readGoal(goalId)
  if (!goal) throw new Error(`Goal 不存在: ${goalId}`)
  const sm = deps
  const meta = sm.getAgentSessionMeta(sessionId)
  if (!meta) throw new Error(`Agent 会话不存在: ${sessionId}`)

  sm.updateAgentSessionMeta(sessionId, { goalId })
  // 记录绑定事件到证据
  appendGoalEvidence(goalId, `绑定会话 ${sessionId.slice(0, 8)}`)
  return { sessionId, goalId }
}

/**
 * 解除某个 Agent 会话与 Goal 的绑定（A2）
 */
export function unbindSessionGoal(sessionId: string, deps: SessionDeps = sessionManager()): { sessionId: string } {
  const sm = deps
  const meta = sm.getAgentSessionMeta(sessionId)
  if (!meta) throw new Error(`Agent 会话不存在: ${sessionId}`)
  sm.updateAgentSessionMeta(sessionId, { goalId: undefined })
  return { sessionId }
}

/**
 * 查询某会话当前绑定的 Goal（A2）
 */
export function getSessionGoal(sessionId: string, deps: SessionDeps = sessionManager()): Goal | undefined {
  const sm = deps
  const goalId = sm.getAgentSessionMeta(sessionId)?.goalId
  if (!goalId) return undefined
  return readGoal(goalId)
}

/**
 * 查询绑定到某 Goal 的会话列表（A2）
 */
export function listGoalSessions(goalId: string, deps: SessionDeps = sessionManager()): Array<{ sessionId: string; title: string }> {
  return deps
    .listAgentSessions()
    .filter((s) => s.goalId === goalId)
    .map((s) => ({ sessionId: s.id, title: s.title }))
}

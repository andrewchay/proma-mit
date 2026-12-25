/**
 * ApprovalService - 审批流管理
 *
 * 管理所有需要用户确认的主动变更：
 * - memory write（记忆写入）
 * - skill（技能创建/修改）
 * - file（文件写入）
 * - command（命令执行）
 * - schedule（定时任务创建）
 * - monitor（监听任务创建）
 *
 * 状态：pending → approved / rejected / edited
 * 支持 diff 展示、来源追溯、审计记录
 */

import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { getProactiveConfigPath } from './config-paths'
import type { ProactiveApproval, ApprovalStatus, ApprovalSourceType } from '@gravitas/shared'

const APPROVALS_FILE = 'approvals.json'

/** 内存缓存（按配置文件路径键控，避免跨配置目录/测试环境返回陈旧审批） */
let approvalsCache: { path: string; approvals: ProactiveApproval[] } | null = null

/**
 * 主进程在启动时注册实际变更执行器。ApprovalService 不自行执行文件、
 * 命令或 Agent 操作，避免审批数据绕过既有权限与工作区边界。
 */
export type ApprovedChangeExecutor = (approval: ProactiveApproval) => Promise<void>
let approvedChangeExecutor: ApprovedChangeExecutor | undefined

export function setApprovedChangeExecutor(executor: ApprovedChangeExecutor): void {
  approvedChangeExecutor = executor
}

function getApprovalsFilePath(): string {
  return join(getProactiveConfigPath(), APPROVALS_FILE)
}

function ensureDir(): void {
  const dir = getProactiveConfigPath()
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
}

function loadApprovals(): ProactiveApproval[] {
  const path = getApprovalsFilePath()
  if (approvalsCache?.path === path) return approvalsCache.approvals
  if (!existsSync(path)) return []
  try {
    const data = JSON.parse(readFileSync(path, 'utf-8'))
    const approvals = Array.isArray(data) ? data : []
    approvalsCache = { path, approvals }
    return approvals
  } catch {
    return []
  }
}

function saveApprovals(approvals: ProactiveApproval[]): void {
  ensureDir()
  const path = getApprovalsFilePath()
  writeFileSync(path, JSON.stringify(approvals, null, 2))
  approvalsCache = { path, approvals }
}

// ===== CRUD =====

export function listApprovals(): ProactiveApproval[] {
  return loadApprovals()
}

export function getPendingApprovals(): ProactiveApproval[] {
  // 编辑后的提案必须再次回到待确认队列，不能因为已编辑而绕过审批。
  return loadApprovals().filter((a) => a.status === 'pending' || a.status === 'edited')
}

export function getApproval(id: string): ProactiveApproval | undefined {
  return loadApprovals().find((a) => a.id === id)
}

export interface CreateApprovalInput {
  runId?: string
  sourceType: ApprovalSourceType
  title: string
  summary: string
  proposedChange: unknown
}

export function createApproval(input: CreateApprovalInput): ProactiveApproval {
  const approval: ProactiveApproval = {
    id: randomUUID(),
    runId: input.runId,
    sourceType: input.sourceType,
    title: input.title,
    summary: input.summary,
    proposedChange: input.proposedChange,
    status: 'pending',
    createdAt: Date.now(),
  }
  const approvals = loadApprovals()
  approvals.push(approval)
  saveApprovals(approvals)
  return approval
}

function isCapabilityAdoption(change: unknown): boolean {
  return typeof change === 'object' && change !== null && 'type' in change && change.type === 'employee_capability_adopt'
}

/** 稳定渠道只通过员工专用入口读取和决定已冻结的能力候选。 */
export function listPendingEmployeeCapabilityApprovals(): ProactiveApproval[] {
  return getPendingApprovals().filter(approval =>
    approval.sourceType === 'employee_capability' && isCapabilityAdoption(approval.proposedChange))
}

export function resolveEmployeeCapabilityApproval(id: string, decision: unknown, reason?: string) {
  if (decision !== 'approve' && decision !== 'reject') throw new Error('无效的员工能力审批决定')
  const approval = getApproval(id)
  if (!approval || approval.sourceType !== 'employee_capability' || !isCapabilityAdoption(approval.proposedChange)) {
    throw new Error('找不到员工能力审批')
  }
  if (approval.status !== 'pending' && approval.status !== 'edited') return approval
  return decision === 'approve' ? approveApproval(id, reason) : rejectApproval(id)
}

export async function approveApproval(id: string, decisionReason?: string): Promise<ProactiveApproval | null> {
  const approvals = loadApprovals()
  const idx = approvals.findIndex((a) => a.id === id)
  if (idx === -1) return null
  const current = approvals[idx]!
  if (current.status !== 'pending' && current.status !== 'edited') return current
  const capabilityAdoption = current.sourceType === 'employee_capability' && isCapabilityAdoption(current.proposedChange)
  const normalizedReason = typeof decisionReason === 'string' ? decisionReason.trim() : ''
  if (capabilityAdoption && (!normalizedReason || normalizedReason.length > 1000)) {
    throw new Error('员工能力推广必须填写审批理由，且不能超过 1000 字')
  }

  const updated: ProactiveApproval = {
    ...current,
    status: 'approved',
    resolvedAt: Date.now(),
    ...(capabilityAdoption ? { decisionReason: normalizedReason } : {}),
    executionStatus: 'pending',
    executionError: undefined,
    executedAt: undefined,
  }
  approvals[idx] = updated as ProactiveApproval
  saveApprovals(approvals)

  try {
    if (!approvedChangeExecutor) throw new Error('审批执行器未就绪')
    await approvedChangeExecutor(updated)
    return updateApprovalExecution(updated.id, 'succeeded')
  } catch (error) {
    const message = error instanceof Error ? error.message : '批准的变更执行失败'
    return updateApprovalExecution(updated.id, 'failed', message)
  }
}

export function rejectApproval(id: string): ProactiveApproval | null {
  const approvals = loadApprovals()
  const idx = approvals.findIndex((a) => a.id === id)
  if (idx === -1) return null
  const updated = { ...approvals[idx], status: 'rejected' as const, resolvedAt: Date.now() }
  approvals[idx] = updated as ProactiveApproval
  saveApprovals(approvals)
  return approvals[idx]
}

export function editApproval(id: string, editedChange: unknown): ProactiveApproval | null {
  const approvals = loadApprovals()
  const idx = approvals.findIndex((a) => a.id === id)
  if (idx === -1) return null
  if (approvals[idx]!.sourceType === 'employee_capability' || isCapabilityAdoption(approvals[idx]!.proposedChange) || isCapabilityAdoption(editedChange)) {
    throw new Error('员工能力审批的候选和评测证据必须保持冻结，请重新运行评测')
  }
  const updated = {
    ...approvals[idx],
    proposedChange: editedChange,
    status: 'edited' as const,
    resolvedAt: undefined,
    decisionReason: undefined,
    executionStatus: undefined,
    executionError: undefined,
    executedAt: undefined,
  }
  approvals[idx] = updated as ProactiveApproval
  saveApprovals(approvals)

  return approvals[idx]
}

function updateApprovalExecution(
  id: string,
  executionStatus: 'succeeded' | 'failed',
  executionError?: string,
): ProactiveApproval | null {
  const approvals = loadApprovals()
  const idx = approvals.findIndex((approval) => approval.id === id)
  if (idx === -1) return null
  const updated: ProactiveApproval = {
    ...approvals[idx]!,
    executionStatus,
    executionError,
    executedAt: Date.now(),
  }
  approvals[idx] = updated
  saveApprovals(approvals)
  emitApprovalExecutionEvent(updated)
  return updated
}

function emitApprovalExecutionEvent(approval: ProactiveApproval): void {
  try {
    const { getRunStore } = require('./run-store') as { getRunStore: () => { record: (event: import('@gravitas/shared').AppEventEnvelope) => void } }
    getRunStore().record({
      id: `approval-${approval.id}-${approval.executionStatus}`,
      source: 'automation',
      taskId: approval.runId ?? approval.id,
      title: approval.title,
      timestamp: Date.now(),
      ...(approval.executionStatus === 'succeeded'
        ? { type: 'completed' as const, detail: '已批准并执行' }
        : { type: 'failed' as const, detail: approval.executionError ?? '批准后执行失败' }),
    })
  } catch {
    // 运行中心不可用时保留本地审批事实，不阻塞决策结果落盘。
  }
}

export function deleteApproval(id: string): boolean {
  const approvals = loadApprovals()
  const filtered = approvals.filter((a) => a.id !== id)
  if (filtered.length === approvals.length) return false
  saveApprovals(filtered)
  return true
}

// ===== 批量操作 =====

export async function approveAllPending(): Promise<number> {
  const approvals = getPendingApprovals()
  if (approvals.some((approval) => approval.sourceType === 'employee_capability')) {
    throw new Error('能力推广审批必须逐条填写理由，不能批量批准')
  }
  const pendingIds = approvals.map((approval) => approval.id)
  for (const id of pendingIds) await approveApproval(id)
  return pendingIds.length
}

export function rejectAllPending(): number {
  const approvals = loadApprovals()
  let count = 0
  for (const approval of approvals) {
    if (approval.status === 'pending') {
      approval.status = 'rejected'
      approval.resolvedAt = Date.now()
      count++
    }
  }
  if (count > 0) saveApprovals(approvals)
  return count
}

// ===== 统计 =====

export function getApprovalStats(): {
  total: number
  pending: number
  approved: number
  rejected: number
  edited: number
} {
  const approvals = loadApprovals()
  return {
    total: approvals.length,
    pending: approvals.filter((a) => a.status === 'pending').length,
    approved: approvals.filter((a) => a.status === 'approved').length,
    rejected: approvals.filter((a) => a.status === 'rejected').length,
    edited: approvals.filter((a) => a.status === 'edited').length,
  }
}

// ===== 自动创建审批（供其他服务调用） =====

/**
 * 为记忆写入创建审批
 */
export function createMemoryApproval(
  runId: string | undefined,
  memoryTitle: string,
  proposedContent: string,
  metadata?: { kind?: string; tags?: string[]; confidence?: number; sourceSessionId?: string | null },
): ProactiveApproval {
  return createApproval({
    runId,
    sourceType: 'memory',
    title: `记忆写入: ${memoryTitle}`,
    summary: `建议将以下内容写入长期记忆`,
    proposedChange: { type: 'memory_write', title: memoryTitle, content: proposedContent, ...metadata },
  })
}

/**
 * 创建仅用于验证审批链路的记忆候选。用户仍需显式批准，且批准前不会写入记忆。
 */
export function createTestMemoryApproval(): ProactiveApproval {
  return createMemoryApproval(
    undefined,
    'Proactive 测试记忆候选',
    '用于验证 Proactive 审批流程；只有在你点击“同意”后才会写入本地记忆。',
    { kind: 'diary', tags: ['proactive', 'test'], confidence: 1 },
  )
}

/**
 * 为 Skill 创建审批
 */
export function createSkillApproval(runId: string | undefined, workspaceId: string, skillName: string, skillContent: string): ProactiveApproval {
  return createApproval({
    runId,
    sourceType: 'skill',
    title: `创建 Skill: ${skillName}`,
    summary: `建议创建新 Skill`,
    proposedChange: { type: 'skill_create', workspaceId, name: skillName, content: skillContent },
  })
}

/**
 * 为文件写入创建审批
 */
export function createFileApproval(runId: string | undefined, filePath: string, proposedContent: string): ProactiveApproval {
  return createApproval({
    runId,
    sourceType: 'file',
    title: `文件写入: ${filePath}`,
    summary: `建议写入文件`,
    proposedChange: { type: 'file_write', path: filePath, content: proposedContent },
  })
}

/**
 * 为命令执行创建审批
 */
export function createCommandApproval(runId: string | undefined, command: string, reason: string): ProactiveApproval {
  return createApproval({
    runId,
    sourceType: 'command',
    title: `执行命令: ${command.slice(0, 50)}`,
    summary: reason,
    proposedChange: { type: 'command_execute', command },
  })
}

// ===== IPC 处理器注册 =====

export function registerApprovalIPCHandlers(): void {
  const { ipcMain } = require('electron')

  ipcMain.handle('proactive:listApprovals', () => listApprovals())
  ipcMain.handle('proactive:getPendingApprovals', () => getPendingApprovals())
  ipcMain.handle('proactive:getApproval', (_event: unknown, id: string) => getApproval(id))
  ipcMain.handle('proactive:createApproval', (_event: unknown, input: CreateApprovalInput) => {
    if (input.sourceType === 'employee_capability' || isCapabilityAdoption(input.proposedChange)) {
      throw new Error('员工能力审批必须由评测服务创建')
    }
    return createApproval(input)
  })
  ipcMain.handle('proactive:createTestMemoryApproval', () => createTestMemoryApproval())
  ipcMain.handle('proactive:approveApproval', (_event: unknown, id: string, decisionReason?: string) => approveApproval(id, decisionReason))
  ipcMain.handle('proactive:rejectApproval', (_event: unknown, id: string) => rejectApproval(id))
  ipcMain.handle('proactive:editApproval', (_event: unknown, id: string, editedChange: unknown) => editApproval(id, editedChange))
  ipcMain.handle('proactive:deleteApproval', (_event: unknown, id: string) => deleteApproval(id))
  ipcMain.handle('proactive:approveAllPending', () => approveAllPending())
  ipcMain.handle('proactive:rejectAllPending', () => rejectAllPending())
  ipcMain.handle('proactive:getApprovalStats', () => getApprovalStats())
}

/**
 * 分析引擎服务 — Analysis Service（基础版）
 *
 * 免费版可用的分析引擎基础能力：
 * - 排定日程时长及分类分布
 * - 生产力趋势分析（日程任务与项目主任务）
 * - 月度报告生成
 * - 基础图表数据生成
 *
 * 纯算法逻辑在 @gravitas/core/services/analysis，此处负责 Electron 层数据聚合和持久化。
 */

import { existsSync } from 'node:fs'
import { getAnalysisReportsPath } from './config-paths'
import { listScheduleEventsExpanded, listScheduleTasks } from './schedule-service'
import { listProjects, listTasks, listTaskStatuses } from './project-sqlite-store'
import { resolveStateGroup } from './task-status-logic'
import { readJsonFileSafe, writeJsonFileAtomic } from './safe-file'
import {
  analysisDateBounds,
  generateTimeAnalysisReport,
  generateProductivityReport,
  generateComprehensiveReport,
  type AnalysisReport,
  type TimeAnalysisInput,
  type ProductivityInput,
} from '@gravitas/core/services/analysis'
import { todayKey } from '@gravitas/core/services/telemetry'

// ===== 类型定义 =====

export type AnalysisType = 'time' | 'productivity' | 'comprehensive'

export interface DateRange {
  startDate: string
  endDate: string
}

// ===== 数据文件路径 =====

function ensureReports(): AnalysisReport[] {
  const path = getAnalysisReportsPath()
  const reports = readJsonFileSafe<AnalysisReport[]>(path)
  if (Array.isArray(reports)) return reports
  if ([path, path + '.bak', path + '.tmp'].some(existsSync)) throw new Error('无法读取分析报告归档')
  return []
}

function saveReports(reports: AnalysisReport[]): void {
  writeJsonFileAtomic(getAnalysisReportsPath(), reports)
}

// ===== 报告管理 =====

export function listAnalysisReports(type?: AnalysisType): AnalysisReport[] {
  const reports = ensureReports()
  const sorted = reports.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  )
  return type ? sorted.filter((r) => r.type === type) : sorted
}

export function getAnalysisReport(id: string): AnalysisReport | null {
  return ensureReports().find((r) => r.id === id) ?? null
}

export function deleteAnalysisReport(id: string): boolean {
  const reports = ensureReports()
  const filtered = reports.filter((r) => r.id !== id)
  if (filtered.length === reports.length) return false
  saveReports(filtered)
  return true
}

// ===== 数据聚合 =====

function collectTimeAnalysisInput(range: DateRange): TimeAnalysisInput {
  const { start, end } = analysisDateBounds(range?.startDate, range?.endDate)
  const events = listScheduleEventsExpanded({
    startDate: new Date(start).toISOString(),
    endDate: new Date(end - 1).toISOString(),
  }, Infinity)
  return { ...range, events }
}

function collectProductivityInput(range: DateRange): ProductivityInput {
  analysisDateBounds(range?.startDate, range?.endDate)
  const tasks: ProductivityInput['tasks'] = listScheduleTasks()
  for (const project of listProjects()) {
    const statuses = listTaskStatuses(project.id)
    for (const task of listTasks(project.id, { includeSubTasks: false })) {
      const group = resolveStateGroup(task.status, statuses)
      if (group === 'cancelled') continue
      tasks.push({
        id: task.id,
        status: group === 'completed' ? 'done' : group === 'started' ? 'in-progress' : 'todo',
        priority: task.priority === 'critical' ? 'urgent' : task.priority,
        createdAt: task.createdAt,
        completedAt: task.completedAt,
        dueDate: task.dueDate,
      })
    }
  }
  return { ...range, tasks }
}

// ===== 分析报告生成 =====

export async function generateTimeReport(range: DateRange): Promise<AnalysisReport> {
  const input = collectTimeAnalysisInput(range)
  const report = generateTimeAnalysisReport(input)
  saveReports([...ensureReports(), report])
  return report
}

export async function generateProductivityReportService(
  range: DateRange,
): Promise<AnalysisReport> {
  const input = collectProductivityInput(range)
  const report = generateProductivityReport(input)
  saveReports([...ensureReports(), report])
  return report
}

export async function generateComprehensiveReportService(
  range: DateRange,
): Promise<AnalysisReport> {
  const timeInput = collectTimeAnalysisInput(range)
  const prodInput = collectProductivityInput(range)
  const report = generateComprehensiveReport(timeInput, prodInput)
  saveReports([...ensureReports(), report])
  return report
}

// ===== 快捷查询 =====

export async function generateMonthlyReport(month: string): Promise<AnalysisReport> {
  const startDate = `${month}-01`
  const { start } = analysisDateBounds(startDate, startDate)
  const last = new Date(start)
  last.setMonth(last.getMonth() + 1, 0)
  return generateComprehensiveReportService({ startDate, endDate: todayKey(last) })
}

export async function generateWeeklyReport(weekStart?: string): Promise<AnalysisReport> {
  const now = new Date()
  const start = weekStart
    ? new Date(analysisDateBounds(weekStart, weekStart).start)
    : new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getDay() + 6) % 7)
  const end = new Date(start)
  end.setDate(end.getDate() + 6)

  return generateComprehensiveReportService({
    startDate: todayKey(start),
    endDate: todayKey(end),
  })
}

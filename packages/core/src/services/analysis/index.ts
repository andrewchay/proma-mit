/**
 * 分析引擎纯算法模块
 *
 * 从 PAA analysis-service.ts 提取的纯函数，无 Electron/Node 依赖。
 * 包含时间分析、生产力分析、报告生成等核心算法。
 */

import type { AnalysisReport, AnalysisSection } from '@gravitas/shared'
import { todayKey } from '../telemetry/index.ts'

export type { AnalysisReport, AnalysisSection } from '@gravitas/shared'

// ===== 类型定义 =====

export interface TimeAnalysisInput {
  events: Array<{
    id: string
    title: string
    startTime: string
    endTime: string
    category?: string
    allDay?: boolean
  }>
  startDate: string
  endDate: string
}

export interface TimeAnalysisResult {
  categories: Array<{
    name: string
    minutes: number
    percentage: number
    color?: string
  }>
  dailyBreakdown: Array<{
    date: string
    totalMinutes: number
    categories: Record<string, number>
  }>
  trends: Array<{ date: string; value: number }>
  totalHours: number
  totalMinutes: number
  avgDailyHours: number
  allDayEvents: number
  busiestDay?: { date: string; minutes: number }
}

export interface ProductivityInput {
  tasks: Array<{
    id: string
    status: 'todo' | 'in-progress' | 'review' | 'done'
    priority: 'low' | 'medium' | 'high' | 'urgent'
    createdAt: string | number
    completedAt?: string | number
    dueDate?: string | number
    dueTime?: string
  }>
  startDate: string
  endDate: string
  now?: number
}

export interface ProductivityResult {
  completionRate: number | null
  tasksCompleted: number
  completedFromNew: number
  unknownCompletionDates: number
  tasksTotal: number
  tasksByStatus: Record<string, number>
  tasksByPriority: Record<ProductivityInput['tasks'][number]['priority'], number>
  dailyRates: Array<{
    date: string
    completed: number
  }>
  overdueTasks: number
  highPriorityCompletionRate: number | null
  highPriorityCompleted: number
}

// ===== 工具函数 =====

function localMidnight(key: string): number {
  if (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return NaN
  const date = new Date(`${key}T00:00:00`)
  return todayKey(date) === key ? date.getTime() : NaN
}

function nextMidnight(timestamp: number): number {
  const date = new Date(timestamp)
  return date.setHours(24, 0, 0, 0)
}

/** 按当前本地时区，把起止日转换为半开区间。 */
export function analysisDateBounds(startDate: string, endDate: string): { start: number; end: number } {
  const start = localMidnight(startDate)
  const lastDay = localMidnight(endDate)
  if (!Number.isFinite(start) || !Number.isFinite(lastDay) || start > lastDay) {
    throw new Error('请选择有效的分析日期，开始日期不能晚于结束日期')
  }
  return { start, end: nextMidnight(lastDay) }
}

function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`
}

// ===== 时间分析 =====

const CATEGORY_COLORS: Record<string, string> = {
  work: '#f59e0b',
  personal: '#10b981',
  family: '#ec4899',
  health: '#22c55e',
  learning: '#3b82f6',
  social: '#8b5cf6',
  finance: '#14b8a6',
  other: '#9ca3af',
}

/**
 * 生成时间使用分析
 */
export function generateTimeAnalysis(input: TimeAnalysisInput): TimeAnalysisResult {
  const { events, startDate, endDate } = input
  const { start, end } = analysisDateBounds(startDate, endDate)

  const categoryMinutes = new Map<string, number>()
  const dailyData = new Map<string, Map<string, number>>()
  let allDayEvents = 0

  for (const event of events) {
    const from = Math.max(start, Date.parse(event.startTime))
    const to = Math.min(end, Date.parse(event.endTime))
    if (!(from < to)) continue
    if (event.allDay) {
      allDayEvents++
      continue
    }
    const cat = event.category || 'other'
    for (let cursor = from; cursor < to;) {
      const next = Math.min(to, nextMidnight(cursor))
      const duration = Math.round((next - cursor) / 60000)
      if (duration > 0) {
        const day = todayKey(new Date(cursor))
        const categories = dailyData.get(day) ?? new Map<string, number>()
        categories.set(cat, (categories.get(cat) ?? 0) + duration)
        dailyData.set(day, categories)
        categoryMinutes.set(cat, (categoryMinutes.get(cat) ?? 0) + duration)
      }
      cursor = next
    }
  }

  const totalMinutes = [...categoryMinutes.values()].reduce((a, b) => a + b, 0)

  const categories = [...categoryMinutes]
    .map(([name, minutes]) => ({
      name,
      minutes,
      percentage: totalMinutes > 0 ? Math.round((minutes / totalMinutes) * 1000) / 10 : 0,
      color: CATEGORY_COLORS[name] || '#9ca3af',
    }))
    .sort((a, b) => b.minutes - a.minutes)

  const dailyBreakdown: TimeAnalysisResult['dailyBreakdown'] = []
  for (let day = start; day < end; day = nextMidnight(day)) {
    const date = todayKey(new Date(day))
    const categories = dailyData.get(date) ?? new Map<string, number>()
    dailyBreakdown.push({
      date,
      totalMinutes: [...categories.values()].reduce((sum, minutes) => sum + minutes, 0),
      categories: Object.fromEntries(categories),
    })
  }

  const trends = dailyBreakdown.map((d) => ({
    date: d.date,
    value: Math.round((d.totalMinutes / 60) * 10) / 10,
  }))

  const busiestDay = dailyBreakdown.length > 0
    ? dailyBreakdown.reduce((max, d) => (d.totalMinutes > max.totalMinutes ? d : max), dailyBreakdown[0]!)
    : undefined

  return {
    categories,
    dailyBreakdown,
    trends,
    totalHours: Math.round((totalMinutes / 60) * 10) / 10,
    totalMinutes,
    avgDailyHours: Math.round((totalMinutes / dailyBreakdown.length / 60) * 10) / 10,
    allDayEvents,
    busiestDay: busiestDay && busiestDay.totalMinutes > 0
      ? { date: busiestDay.date, minutes: busiestDay.totalMinutes }
      : undefined,
  }
}

/**
 * 生成时间分析报告
 */
export function generateTimeAnalysisReport(
  input: TimeAnalysisInput,
): AnalysisReport {
  const result = generateTimeAnalysis(input)
  const { startDate, endDate } = input

  const summary = (result.totalMinutes > 0
    ? `统计期间共记录 ${result.totalMinutes < 6 ? `${result.totalMinutes} 分钟` : `${result.totalHours} 小时`}排定日程，日均 ${result.avgDailyHours} 小时。并行日程分别计时。`
    : '统计期间暂无可计时的日程记录。')
    + (result.allDayEvents ? `已排除 ${result.allDayEvents} 条全天日程。` : '')

  return {
    id: generateId(),
    type: 'time',
    metricVersion: 2,
    title: `时间使用分析 (${startDate} ~ ${endDate})`,
    period: { start: startDate, end: endDate },
    summary,
    sections: [
      {
        id: generateId(),
        title: '时间分配概览',
        type: 'chart',
        chartType: 'pie',
        data: { categories: result.categories },
        insight:
          result.categories.length > 0 && result.categories[0]
            ? `${result.categories[0].name} 占用了最多时间（${result.categories[0].percentage}%）`
            : '暂无数据',
      },
      {
        id: generateId(),
        title: '每日时间趋势',
        type: 'chart',
        chartType: 'bar',
        data: { daily: result.dailyBreakdown },
        insight: result.busiestDay
          ? `${result.busiestDay.date} 的排定日程最多，共 ${
              Math.round((result.busiestDay.minutes / 60) * 10) / 10
            } 小时`
          : '暂无数据',
      },
      {
        id: generateId(),
        title: '分类详情',
        type: 'table',
        data: { categories: result.categories },
      },
    ],
    recommendations: [],
    createdAt: new Date().toISOString(),
  }
}

// ===== 生产力分析 =====

type AnalysisTask = ProductivityInput['tasks'][number]

function taskDeadline(task: AnalysisTask): { day: number; deadline: number } | undefined {
  if (task.dueDate === undefined) return
  const date = task.dueDate
  const day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
    ? localMidnight(date) : localMidnight(todayKey(new Date(date)))
  if (!Number.isFinite(day)) return
  const time = task.dueTime
  const deadline = time && /^\d{2}:\d{2}(:\d{2})?$/.test(time)
    ? Date.parse(`${todayKey(new Date(day))}T${time}`)
    : nextMidnight(day)
  return Number.isFinite(deadline) ? { day, deadline } : undefined
}

function ratio(completed: number, total: number): number | null {
  return total > 0 ? Math.round((completed / total) * 1000) / 1000 : null
}

/** 完成趋势按记录的完成日统计；完成率只使用本期新建且完成日期可判定的任务。 */
export function generateProductivityAnalysis(input: ProductivityInput): ProductivityResult {
  const { start, end } = analysisDateBounds(input.startDate, input.endDate)
  const now = input.now ?? Date.now()
  const cutoff = Math.min(end, now + 1)
  const deadlineCutoff = Math.min(end, now)
  const inPeriod = (timestamp: number): boolean => timestamp >= start && timestamp < cutoff
  const byDay = new Map<string, number>()
  const tasksByStatus = { '有期内完成记录': 0, '未记录期内完成': 0, '完成日期未知': 0 }
  const tasksByPriority = { low: 0, medium: 0, high: 0, urgent: 0 }
  let tasksTotal = 0
  let tasksCompleted = 0
  let overdueTasks = 0
  let highPriorityKnown = 0
  let highPriorityCompleted = 0

  for (const task of input.tasks) {
    const created = new Date(task.createdAt).getTime()
    if (!Number.isFinite(created) || created >= cutoff) continue
    const completed = task.status === 'done' && task.completedAt !== undefined
      ? new Date(task.completedAt).getTime() : NaN
    const hasCompletionDate = Number.isFinite(completed) && completed >= created
    const unknownCompletionDate = task.status === 'done' && !hasCompletionDate
    const completedInPeriod = hasCompletionDate && inPeriod(completed)
    if (completedInPeriod) {
      const day = todayKey(new Date(completed))
      byDay.set(day, (byDay.get(day) ?? 0) + 1)
      tasksCompleted++
    }

    if (inPeriod(created)) {
      tasksTotal++
      tasksByPriority[task.priority]++
      if (unknownCompletionDate) tasksByStatus['完成日期未知']++
      else if (completedInPeriod) tasksByStatus['有期内完成记录']++
      else tasksByStatus['未记录期内完成']++

      if (!unknownCompletionDate && (task.priority === 'high' || task.priority === 'urgent')) {
        highPriorityKnown++
        if (completedInPeriod) highPriorityCompleted++
      }
    }

    const due = taskDeadline(task)
    if (due && due.day >= start && due.day < end && due.deadline <= deadlineCutoff
      && !unknownCompletionDate && (!hasCompletionDate || completed >= cutoff)) overdueTasks++
  }

  const completedFromNew = tasksByStatus['有期内完成记录']
  const unknownCompletionDates = tasksByStatus['完成日期未知']
  const dailyRates: ProductivityResult['dailyRates'] = []
  if (byDay.size) {
    for (let day = start; day < cutoff; day = nextMidnight(day)) {
      const date = todayKey(new Date(day))
      dailyRates.push({ date, completed: byDay.get(date) ?? 0 })
    }
  }

  return {
    completionRate: ratio(completedFromNew, tasksTotal - unknownCompletionDates),
    tasksCompleted,
    completedFromNew,
    unknownCompletionDates,
    tasksTotal,
    tasksByStatus,
    tasksByPriority,
    dailyRates,
    overdueTasks,
    highPriorityCompletionRate: ratio(highPriorityCompleted, highPriorityKnown),
    highPriorityCompleted,
  }
}

export function generateProductivityReport(input: ProductivityInput): AnalysisReport {
  const result = generateProductivityAnalysis(input)
  const { startDate, endDate } = input
  const rate = result.completionRate === null ? '暂无数据' : Math.round(result.completionRate * 100)
  const highPriorityRate = result.highPriorityCompletionRate === null
    ? '暂无数据' : Math.round(result.highPriorityCompletionRate * 100)
  const hasData = result.tasksTotal > 0 || result.tasksCompleted > 0 || result.overdueTasks > 0
  const summary = hasData
    ? `本期新建 ${result.tasksTotal} 项，记录完成 ${result.tasksCompleted} 项（含此前新建）。完成率基于本期新建任务；缺少完成日期的已完成任务排除在完成率之外。`
    : '统计期间暂无新建、已记录完成或到期未结的任务。'
  const recommendations = result.overdueTasks
    ? [`本期有 ${result.overdueTasks} 项任务到期且截至统计时点未结，可核对任务状态与截止日。`]
    : []

  return {
    id: generateId(),
    type: 'productivity',
    metricVersion: 2,
    title: `生产力分析 (${startDate} ~ ${endDate})`,
    period: { start: startDate, end: endDate },
    summary,
    sections: [
      {
        id: generateId(),
        title: '本期新建任务完成情况',
        type: 'chart',
        chartType: 'pie',
        data: {
          statusDistribution: Object.entries(result.tasksByStatus).map(([name, value]) => ({ name, value })),
        },
      },
      {
        id: generateId(),
        title: '本期新建任务优先级',
        type: 'chart',
        chartType: 'bar',
        data: {
          priorityDistribution: Object.entries(result.tasksByPriority).map(([name, value]) => ({ name, value })),
        },
      },
      {
        id: generateId(),
        title: '每日记录完成数',
        type: 'chart',
        chartType: 'line',
        data: { dailyRates: result.dailyRates },
      },
      {
        id: generateId(),
        title: '任务统计',
        type: 'table',
        data: hasData ? {
          newTasks: result.tasksTotal,
          recordedCompletions: result.tasksCompleted,
          newTaskCompletionRate: rate,
          unknownCompletionDates: result.unknownCompletionDates,
          dueUnfinished: result.overdueTasks,
          highPriorityTotal: result.tasksByPriority.high + result.tasksByPriority.urgent,
          highPriorityCompleted: result.highPriorityCompleted,
          highPriorityRate,
        } : {},
      },
    ],
    recommendations,
    createdAt: new Date().toISOString(),
  }
}

// ===== 综合报告 =====

/**
 * 生成综合分析报告（时间 + 生产力）
 */
export function generateComprehensiveReport(
  timeInput: TimeAnalysisInput,
  productivityInput: ProductivityInput,
): AnalysisReport {
  const timeReport = generateTimeAnalysisReport(timeInput)
  const prodReport = generateProductivityReport(productivityInput)

  const sections: AnalysisSection[] = [
    ...timeReport.sections.map((s) => ({ ...s, title: `[时间] ${s.title}` })),
    ...prodReport.sections.map((s) => ({ ...s, title: `[生产力] ${s.title}` })),
  ]

  const recommendations = [...timeReport.recommendations, ...prodReport.recommendations]

  const summary = `${timeReport.summary}\n${prodReport.summary}`

  return {
    id: generateId(),
    type: 'comprehensive',
    metricVersion: 2,
    title: `综合分析报告 (${timeInput.startDate} ~ ${timeInput.endDate})`,
    period: { start: timeInput.startDate, end: timeInput.endDate },
    summary,
    sections,
    recommendations,
    createdAt: new Date().toISOString(),
  }
}

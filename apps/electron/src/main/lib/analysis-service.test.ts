import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateProductivityAnalysis } from '@gravitas/core/services/analysis'
import { todayKey } from '@gravitas/core/services/telemetry'
import { getAnalysisReportsPath, getTasksPath } from './config-paths'
import {
  generateComprehensiveReportService, generateProductivityReportService, generateTimeReport, generateWeeklyReport,
  listAnalysisReports,
} from './analysis-service'
import { closeProjectDb, createProject, createTask, initProjectDb, updateTask } from './project-sqlite-store'
import { createScheduleEvent, createScheduleTask, updateScheduleTask, updateTaskStatus } from './schedule-service'

let directory: string
const previousConfig = process.env.PROMA_TEST_CONFIG_DIR
const day = (date: string) => ({ startDate: date, endDate: date })

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'gravitas-analysis-'))
  process.env.PROMA_TEST_CONFIG_DIR = directory
  await initProjectDb()
})

afterEach(() => {
  closeProjectDb()
  rmSync(directory, { recursive: true, force: true })
  if (previousConfig === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = previousConfig
})

test('有重复、全天和跨午夜日程时，只统计本地日期内的定时日程', async () => {
  createScheduleEvent({
    title: '每周日程', category: 'work',
    startTime: '2025-01-07T01:00:00', endTime: '2025-01-07T02:00:00',
    recurrence: { frequency: 'weekly', count: 4 },
  })
  createScheduleEvent({
    title: '跨午夜', category: 'work',
    startTime: '2025-01-13T23:00:00', endTime: '2025-01-14T02:00:00',
  })
  createScheduleEvent({
    title: '全天事件', allDay: true,
    startTime: '2025-01-14T00:00:00', endTime: '2025-01-15T00:00:00',
  })
  const first = await generateTimeReport(day('2025-01-07'))
  const second = await generateTimeReport(day('2025-01-14'))
  expect(first.summary).toContain('1 小时')
  expect(first.sections[1]?.data).toEqual({
    daily: [{ date: '2025-01-07', totalMinutes: 60, categories: { work: 60 } }],
  })
  expect(second.summary).toContain('3 小时')
  expect(second.summary).toContain('已排除 1 条全天日程')
  expect(second.sections[1]?.data).toEqual({
    daily: [{ date: '2025-01-14', totalMinutes: 180, categories: { work: 180 } }],
  })
})

test('超过 365 次的长期日程和一周内多个重复日仍可按目标日期统计', async () => {
  createScheduleEvent({
    title: '长期日程', startTime: '2022-01-01T10:00:00', endTime: '2022-01-01T11:00:00',
    recurrence: { frequency: 'daily' },
  })
  createScheduleEvent({
    title: '每周两个重复日', startTime: '2025-01-06T11:00:00', endTime: '2025-01-06T12:00:00',
    recurrence: { frequency: 'weekly', byDay: ['MO', 'WE'], count: 3 },
  })
  const report = await generateTimeReport(day('2025-01-08'))
  expect(report.sections[1]?.data).toEqual({
    daily: [{ date: '2025-01-08', totalMinutes: 120, categories: { other: 120 } }],
  })
  const expired = await generateTimeReport(day('2025-01-15'))
  expect(expired.sections[1]?.data).toEqual({
    daily: [{ date: '2025-01-15', totalMinutes: 60, categories: { other: 60 } }],
  })
})

test('生产力读取项目与日程的完成时间，历史区间不会统计今天新建的任务', async () => {
  const today = todayKey()
  const project = createProject({ title: '测试项目', description: '' })
  const completed = createTask(project.id, { title: '已完成项目任务', description: '', priority: 'critical' })
  updateTask(completed.id, { status: 'completed' })
  createTask(project.id, { title: '待办项目任务', description: '', priority: 'high' })
  const personal = createScheduleTask({ title: '日程任务', status: 'todo', priority: 'medium' })
  const done = updateTaskStatus(personal.id, 'done')
  expect(done?.completedAt).toBeDefined()
  expect(updateScheduleTask(personal.id, { title: '改任务名' })?.completedAt).toBe(done?.completedAt)

  const current = await generateProductivityReportService(day(today))
  expect(current.sections[2]?.data).toEqual({ dailyRates: [{ date: today, completed: 2 }] })
  expect(current.sections[3]?.data).toMatchObject({
    newTasks: 3, recordedCompletions: 2, newTaskCompletionRate: 67,
    highPriorityTotal: 2, highPriorityCompleted: 1, highPriorityRate: 50,
  })
  expect(updateTaskStatus(personal.id, 'todo')?.completedAt).toBeUndefined()

  const old = await generateComprehensiveReportService(day('2025-01-08'))
  expect(old.summary).toContain('暂无')
  expect(old.recommendations).toEqual([])
})

test('旧任务缺少完成日期时显示未知，归档继续保留旧口径且新结果标注版本', async () => {
  const today = todayKey()
  const task = createScheduleTask({ title: '旧任务', status: 'done', priority: 'urgent' })
  writeFileSync(getTasksPath(), JSON.stringify({ ...task, completedAt: undefined }) + '\n')
  const archive = { id: 'previous', createdAt: '2025-01-01T00:00:00Z', type: 'time' }
  writeFileSync(getAnalysisReportsPath(), JSON.stringify([archive]))

  const report = await generateProductivityReportService(day(today))
  expect(report.sections[3]?.data).toMatchObject({
    recordedCompletions: 0, unknownCompletionDates: 1, newTaskCompletionRate: '暂无数据',
    highPriorityRate: '暂无数据',
  })
  expect(report.recommendations).toEqual([])
  expect(listAnalysisReports()).toEqual([expect.objectContaining({ metricVersion: 2 }), archive])
})

test('期初存量按完成日纳入趋势，到期和完成时间按期末截断', () => {
  const result = generateProductivityAnalysis({
    startDate: '2025-03-08', endDate: '2025-03-10',
    now: new Date('2025-03-12T08:00:00').getTime(),
    tasks: [
      { id: 'older', status: 'done', priority: 'high', createdAt: '2025-03-01T10:00:00', completedAt: '2025-03-09T01:00:00' },
      { id: 'later', status: 'done', priority: 'urgent', createdAt: '2025-03-08T10:00:00', completedAt: '2025-03-11T01:00:00', dueDate: '2025-03-09' },
      { id: 'due-last-day', status: 'todo', priority: 'low', createdAt: '2025-03-10T10:00:00', dueDate: '2025-03-10' },
      { id: 'new', status: 'done', priority: 'low', createdAt: '2025-03-09T10:00:00', completedAt: '2025-03-10T02:00:00' },
    ],
  })
  expect(result).toMatchObject({
    tasksTotal: 3, tasksCompleted: 2, completedFromNew: 1, completionRate: 0.333,
    highPriorityCompletionRate: 0, overdueTasks: 2,
    dailyRates: [
      { date: '2025-03-08', completed: 0 },
      { date: '2025-03-09', completed: 1 },
      { date: '2025-03-10', completed: 1 },
    ],
  })
  expect(generateProductivityAnalysis({
    startDate: '2025-03-10', endDate: '2025-03-10',
    now: new Date('2025-03-10T22:00:00').getTime(),
    tasks: [{ id: 'today', status: 'todo', priority: 'low', createdAt: '2025-03-10T10:00:00', dueDate: '2025-03-10' }],
  }).overdueTasks).toBe(0)
})

test('拒绝无效报告日期，周报使用本地日历日', async () => {
  await expect(generateTimeReport(day('2025-02-30'))).rejects.toThrow('有效的分析日期')
  await expect(generateTimeReport({ startDate: '2025-02-02', endDate: '2025-02-01' })).rejects.toThrow('有效的分析日期')
  expect((await generateWeeklyReport('2025-03-03')).period).toEqual({ start: '2025-03-03', end: '2025-03-09' })
})

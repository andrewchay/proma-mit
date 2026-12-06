import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { costAuditToText, type CostAuditReport } from '../../../../main/lib/cost-audit-service'
import { parseCostAuditResult } from './cost-audit-result'
import { createCostAuditSurface } from './cost-audit-surface'
import { ToolResultRenderer } from './index'

const audit: CostAuditReport = {
  windowStart: Date.UTC(2026, 10, 29),
  windowEnd: Date.UTC(2026, 11, 6),
  totalCost: 12.345,
  totalTokens: 3212,
  previousTotalCost: 5,
  costChangeRatio: 2.469,
  byModel: [{ modelId: 'example-model', costTotal: 12.345 }],
  byWorkspace: [{ workspaceId: 'example-workspace', costTotal: 12.345 }],
  topSessions: [{ sessionId: 'session-fixture', costTotal: 12.345 }],
  alerts: ['费用高于上一窗口'],
  hasAlerts: true,
}

test('Given 既有 RunCostAudit 回执 When 打开聊天工具结果 Then 保留原文并可选择交互视图', () => {
  const result = costAuditToText(audit)
  const original = renderToStaticMarkup(createElement(ToolResultRenderer, { toolName: 'RunCostAudit', input: {}, result, isError: false }))
  expect(original).toContain('试用交互视图')
  expect(original).toContain('本次总费用: $12.345')
  expect(original).not.toContain('费用审计交互视图')

  for (const fixture of [
    { toolName: 'RunCostAudit', result, isError: true },
    { toolName: 'RunCostAudit', result: '费用审计失败: 无法读取', isError: false },
    { toolName: 'Read', result, isError: false },
  ]) {
    const fallback = renderToStaticMarkup(createElement(ToolResultRenderer, { input: {}, ...fixture }))
    expect(fallback).not.toContain('试用交互视图')
  }
  const empty = costAuditToText({ ...audit, byModel: [], byWorkspace: [], topSessions: [], alerts: [], hasAlerts: false })
  expect(parseCostAuditResult(empty)?.sections).toMatchObject([{ id: 'alerts' }])
  expect(parseCostAuditResult(result + '\n未知字段')).toBeNull()
  expect(parseCostAuditResult(result + 'x'.repeat(32_768))).toBeNull()
})

test('Given 审计视图已挂载 When 选择其他分组 Then A2UI 更新局部数据且不修改原账本摘要', async () => {
  const report = parseCostAuditResult(costAuditToText(audit))!
  const { surface, dispose } = createCostAuditSurface(report)
  try {
    expect(surface.dataModel.get<string>('/selection/text')).toEqual('example-model $12.345')
    await surface.dispatchAction({ name: 'select_breakdown', context: { sectionId: 'workspaces' } }, 'choice_models')
    expect(surface.dataModel.get<string>('/selection/text')).toEqual('example-model $12.345')

    await surface.dispatchAction({ name: 'select_breakdown', context: { sectionId: 'workspaces' } }, 'choice_workspaces')
    expect(surface.dataModel.get<string>('/selection/text')).toEqual('example-workspace $12.345')
    expect(surface.dataModel.get<boolean>('/selection/active/workspaces')).toBe(true)
    expect(surface.dataModel.get<string>('/summary')).toEqual(report.summary)

    await surface.dispatchAction({ name: 'select_breakdown', context: { sectionId: 'alerts' } }, 'choice_alerts')
    expect(surface.dataModel.get<string>('/selection/text')).toContain('费用高于上一窗口')
  } finally {
    dispose()
  }
})

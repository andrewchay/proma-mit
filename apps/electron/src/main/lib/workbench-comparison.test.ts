import { expect, mock, test } from 'bun:test'
mock.module('./agent-workspace-manager', () => ({ getAgentWorkspace: (id: string) => id === 'compare' ? { id } : undefined }))
const { buildWorkbenchComparison } = await import('./workbench-comparison')

function compare(...texts: string[]) {
  const ids = texts.map((_, index) => 'doc-' + index)
  const readings = new Map(ids.map((id, index) => [id, { reading: {
    label: id, kind: 'file' as const, rows: [{ location: '表格 B2', text: texts[index]! }],
    snapshot: { sourceId: id, snapshotId: id, version: 'one', capturedAt: Date.now(),
      contentDigest: 'a'.repeat(64), coverage: 'complete' as const, missingReasons: [] },
  } }]))
  return buildWorkbenchComparison({ workspaceId: 'compare' }, readings,
    ids.map(snapshotId => ({ snapshotId, row: 0, numberIndex: 0 })))
}

test('同一指标两份分数按选择顺序列出分子分母变化，保留原始证据和百分点', () => {
  const forward = compare('完成率 43/67', '完成率 51/75')
  expect(forward.text).toContain('43/67')
  expect(forward.text).toContain('51/75')
  expect(forward.text).toContain('复算比例 64.179104%')
  expect(forward.text).toContain('复算比例 68%')
  expect(forward.difference).toContain('3.820896 个百分点')
  expect(forward.text).toContain('分子增加 8，分母增加 8')
  expect(compare('51/75', '43/67').text).toContain('分子减少 8，分母减少 8')
  expect(compare('0/3', '1/3').text).toContain('分子增加 1，分母不变')
  expect(compare('1/2', '2/4').text).toContain('分子增加 1，分母增加 2')
})

test('只选百分比时按来源提示缺少分子分母，不推算样本数', () => {
  const mixed = compare('43/67', '68%')
  expect(mixed.warnings).toContain('[2] 选定的百分比缺少分子和分母，无法复算')
  expect(mixed.warnings.join(' ')).not.toContain('[1]')
  expect(mixed.text).not.toContain('分子增加')
  expect(compare('12％').warnings).toHaveLength(1)
  expect(compare('43/67', '51/75', '50/75').text).not.toContain('分子增加')
  expect(compare('43人', '51人').text).not.toContain('分母')
  expect(compare('0.5/2', '1.5/4').text).not.toContain('分子增加')
  expect(compare('1/3', '20000000000000000/6').text).not.toContain('分子增加')
})

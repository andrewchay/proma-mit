import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { buildWorkbenchComparison } from '../../apps/electron/src/main/lib/workbench-comparison'
import { readPickedFile } from '../../apps/electron/src/main/lib/workbench-file-source'
import { captureWorkbenchBrowserSnapshot, readWorkbenchSource } from '../../apps/electron/src/main/lib/workbench-browser-service'

export async function checkSourceRatio(event, sessionId, evaluate, scope, dir) {
  await evaluate("document.querySelector('p').textContent = '完成率 43/67'")
  const { snapshot } = await captureWorkbenchBrowserSnapshot(event, sessionId)
  const page = await readWorkbenchSource(event, sessionId, { kind: 'webpage', snapshotId: snapshot.snapshotId })
  const row = page.rows.findIndex(r => r.text === '完成率 43/67')
  assert(row >= 0)
  const file = dir + '/rates.csv'
  writeFileSync(file, '指标,结果\n完成率,51/75\n完成率,68%\n未选内容,99%')
  const table = await readPickedFile(file)
  const readings = new Map([page, table].map(reading => [reading.snapshot.snapshotId, { reading }]))
  const compare = csvRow => buildWorkbenchComparison(scope, readings, [
    { snapshotId: page.snapshot.snapshotId, row, numberIndex: 0 },
    { snapshotId: table.snapshot.snapshotId, row: csvRow, numberIndex: 0 },
  ])
  const counts = compare(1)
  assert.match(counts.text, /分子增加 8，分母增加 8/)
  assert.match(counts.text, /3\.820896 个百分点/)
  assert.match(counts.text, /rates\.csv · 第 2 行/)
  assert(!counts.text.includes('未选内容'))
  const rate = compare(2)
  assert(rate.warnings.some(warning => warning.includes('[2] 选定的百分比缺少分子和分母')))
  assert(!rate.text.includes('分子增加'))
}

import assert from 'node:assert/strict'
import { dialog } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { buildWorkbenchComparison } from '../../apps/electron/src/main/lib/workbench-comparison'
import { readPickedFile } from '../../apps/electron/src/main/lib/workbench-file-source'
import { captureWorkbenchBrowserSnapshot, readWorkbenchSource, compareWorkbenchSources, saveWorkbenchStoryboard, workbenchLibrary } from '../../apps/electron/src/main/lib/workbench-browser-service'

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

  // 仅在隔离包内代选合成文件。文件解析、版本核验、引用与交接走实际工作台服务。
  const original = dialog.showOpenDialog
  try {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    const read = verifySnapshotId => readWorkbenchSource(event, sessionId, { kind: 'file', verifySnapshotId })
    const first = await read()
    const web = { snapshotId: page.snapshot.snapshotId, row, numberIndex: 0 }
    const pick = doc => ({ snapshotId: doc.snapshot.snapshotId, row: 1, numberIndex: 0 })
    const compareWith = doc => compareWorkbenchSources(event, sessionId, [web, pick(doc)])
    const wrong = compareWorkbenchSources(event, sessionId, [web, { ...pick(first), row: 2 }])
    const revised = compareWorkbenchSources(event, sessionId, [web, pick(first)], wrong.snapshot.snapshotId)
    assert.match(revised.text, /分子增加 8，分母增加 8/)
    assert.doesNotMatch(revised.text, /第 3 行/)
    assert.throws(() => compareWorkbenchSources(event, sessionId, [web, pick(first)], wrong.snapshot.snapshotId), /原对照/)
    const changes = workbenchLibrary(scope).corrections
    assert.equal(changes.length, 1)
    assert.equal(changes[0].from, wrong.snapshot.version)
    assert.equal(changes[0].to, revised.snapshot.version)
    assert.deepEqual(changes[0].changes, [{ citation: 2, before: { row: 2, numberIndex: 0 }, after: { row: 1, numberIndex: 0 } }])
    assert.doesNotMatch(JSON.stringify(changes), /rates|完成率|51\/75|http:/)
    writeFileSync(dir + '/correction.json', JSON.stringify({ scope, changes }))
    const before = compareWith(first)
    assert.match(before.text, /分子增加 8，分母增加 8/)
    writeFileSync(file, '指标,结果\n完成率,50/75')
    await assert.rejects(read(first.snapshot.snapshotId), /文件已换版/)
    const save = result => saveWorkbenchStoryboard(event, sessionId, { comparisonId: result.snapshot.snapshotId, title: '复核', shots: [] })
    await assert.rejects(save(before), /请先核对当前窗口/)
    const history = compareWith(first)
    assert.match(history.text, /\[2\] 文件已换版/)
    await assert.rejects(save(history), /文件已换版/)
    const updated = compareWith(await read())
    assert.match(updated.text, /分子增加 7，分母增加 8/)
    assert.doesNotMatch(updated.text, /文件已换版|51\/75/)
  } finally {
    dialog.showOpenDialog = original
  }
}

export function checkCorrectionRestart(dir) {
  const { scope, changes } = JSON.parse(readFileSync(dir + '/correction.json', 'utf8'))
  assert.deepEqual(workbenchLibrary(scope).corrections, changes)
  assert.equal(workbenchLibrary(scope, { kind: 'clear-corrections' }).corrections.length, 0)
  assert.equal(workbenchLibrary(scope).corrections.length, 0)
}

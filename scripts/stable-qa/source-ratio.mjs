import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { runAgentHeadless } from '../../apps/electron/src/main/lib/agent-service'
import { dialog } from 'electron'
import { createAgentSession, updateAgentSessionMeta } from '../../apps/electron/src/main/lib/agent-session-manager'
import { createChannel } from '../../apps/electron/src/main/lib/channel-manager'
import { openWorkbenchBrowser, closeWorkbenchBrowser, previewWorkbenchSnapshot,
  resolveWorkbenchSnapshotForAgent, workbenchFileQuestions, locateAnswerQuote } from '../../apps/electron/src/main/lib/workbench-browser-service'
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
    const correctedAgentId = confirmFixture(event, sessionId, scope, wrong.snapshot.snapshotId, /68%/).sessionId
    const revised = compareWorkbenchSources(event, sessionId, [web, pick(first)], wrong.snapshot.snapshotId)
    assert.match(revised.text, /分子增加 8，分母增加 8/)
    assert.doesNotMatch(revised.text, /第 3 行/)
    assert.throws(() => compareWorkbenchSources(event, sessionId, [web, pick(first)], wrong.snapshot.snapshotId), /原对照/)
    const changes = workbenchLibrary(event, sessionId).corrections
    assert.equal(changes.length, 1)
    assert.equal(changes[0].from, wrong.snapshot.version)
    assert.equal(changes[0].to, revised.snapshot.version)
    assert.deepEqual(changes[0].changes, [{ citation: 2, before: { row: 2, numberIndex: 0 }, after: { row: 1, numberIndex: 0 } }])
    assert.doesNotMatch(JSON.stringify(changes), /rates|完成率|51\/75|http:/)
    writeFileSync(dir + '/correction.json', JSON.stringify({ scope, changes }))
    const turn = revised.snapshot.snapshotId
    const agentId = await answerFixture(event, sessionId, scope, turn)
    const answers = workbenchFileQuestions(event, sessionId, first.snapshot.snapshotId, turn)
    assert.deepEqual(answers[0].excerpts, ['完成率变化 [1][2]。'])
    assert.equal(answers[1].excerpts, undefined)
    const webpage = page.snapshot.snapshotId
    const locate = () => locateAnswerQuote(event, sessionId, webpage, turn, 1)
    assert.deepEqual(workbenchFileQuestions(event, sessionId, webpage, turn, 1)[0].excerpts,
      ['两期 [1]。', '完成率变化 [1][2]。'])
    await assert.rejects(locateAnswerQuote(event, sessionId, webpage, turn, 2), /失效/)
    assert.equal(await locate(), 'located')
    assert.equal(await evaluate('getSelection().toString()'), '完成率 43/67')
    await evaluate("getSelection().removeAllRanges(); document.querySelector('p').textContent = '完成率 44/67'")
    assert.equal(await locate(), 'changed')
    await evaluate("document.querySelector('p').textContent = '完成率 43/67'; document.body.appendChild(document.querySelector('p').cloneNode(true))")
    assert.equal(await locate(), 'changed')
    await evaluate("document.body.lastElementChild.remove(); document.body.appendChild(document.createElement('input')).type = 'password'")
    assert.equal(await locate(), 'changed')
    assert.equal(await evaluate('getSelection().toString()'), '')
    await evaluate('document.body.lastElementChild.remove()')
    assert.equal(await locate(), 'located')
    const questions = key => workbenchFileQuestions(event, sessionId, key)
    assert.equal(questions(first.snapshot.snapshotId)[0].state, 'same')
    assert.deepEqual(questions(first.snapshot.snapshotId).map(q => [q.sessionId, q.corrected]), [[agentId, false], [correctedAgentId, true]])
    writeFileSync(dir + '/question.json', JSON.stringify({ scope, agentId, correctedAgentId, turn }))
    const before = compareWith(first)
    assert.match(before.text, /分子增加 8，分母增加 8/)
    writeFileSync(file, '指标,结果\n完成率,50/75')
    await assert.rejects(read(first.snapshot.snapshotId), /文件已换版/)
    const save = result => saveWorkbenchStoryboard(event, sessionId, { comparisonId: result.snapshot.snapshotId, title: '复核', shots: [] })
    await assert.rejects(save(before), /请先核对当前窗口/)
    const history = compareWith(first)
    assert.match(history.text, /\[2\] 文件已换版/)
    await assert.rejects(save(history), /文件已换版/)
    const newFile = await read()
    assert.throws(() => questions(first.snapshot.snapshotId), /重新读取/)
    const used = questions(newFile.snapshot.snapshotId)
    assert.equal(used.length, 2)
    assert.equal(used[1].state, 'unresolved')
    assert.equal(used[0].citation, 2)
    assert.equal(used[0].state, 'changed')
    assert.equal(used[0].sessionId, agentId)
    const updated = compareWith(newFile)
    assert.match(updated.text, /分子增加 7，分母增加 8/)
    assert.doesNotMatch(updated.text, /文件已换版|51\/75/)
  } finally {
    dialog.showOpenDialog = original
  }
}

export async function checkCorrectionRestart(win,dir) {
  const { scope, changes } = JSON.parse(readFileSync(dir + '/correction.json', 'utf8'))
  const event = { sender: win.webContents }
  const { sessionId } = await openWorkbenchBrowser(event, { ...scope, bounds: {x:0,y:0,width:640,height:460} })
  try {
    assert.deepEqual(workbenchLibrary(event,sessionId).corrections, changes)
    assert.equal(workbenchLibrary(event,sessionId,{kind:'clear-corrections'}).corrections.length, 0)
    assert.equal(workbenchLibrary(event,sessionId).corrections.length, 0)
  } finally { closeWorkbenchBrowser(event,sessionId) }
}

// 只走回环服务，使用真实预览、编排和会话落盘。选区用独立问题和固定回复。
export async function answerFixture(event, sessionId, scope, turn, selection = false) {
  const expected = selection ? /合计 100 元/ : /51\/75/
  const requests = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push(body)
    const meta = { id: 'chatcmpl-qa', created: 1767225600, model: 'local-qa', object: 'chat.completion.chunk',
      usage: { prompt_tokens: 16, completion_tokens: 8, total_tokens: 24 } }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const message = { role: 'assistant', content: selection ? '合计 100 元 [1]。' : '两期 [1]。\n完成率变化 [1][2]。\n不存在 [22]。' }
    for (const [delta, finish_reason] of [[message, null], [{}, 'stop']]) {
      res.write('data: ' + JSON.stringify({ ...meta, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
    }
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const input = confirmFixture(event, sessionId, scope, turn, expected, server.address().port, selection)
    const errors = []
    await runAgentHeadless({ ...input, agentRuntime: 'ai-sdk', permissionMode: 'auto', startedAt: Date.now() },
      { onError: error => errors.push(error), onComplete() {}, onTitleUpdated() {} })
    assert.deepEqual(errors, [])
    assert.equal(requests.length, 1)
    assert.match(requests[0], expected)
    if (selection) {
      assert.doesNotMatch(requests[0], /未选段落|qa_session/)
      assert.match(requests[0], /选区编号为 \[1\]/)
    }
    return input.sessionId
  } finally {
    server.close()
  }
}

function confirmFixture(event, sessionId, scope, snapshotId, expected, port = 1, selection = false) {
  const modelId = 'local-qa'
  const { id: channelId } = createChannel({ name: '文件核对 ' + snapshotId, provider: 'openai',
    baseUrl: 'http://127.0.0.1:' + port + '/v1', apiKey: 'qa-only', enabled: true, models: [{ id: modelId, name: 'QA', enabled: true }] })
  const { id } = createAgentSession('合成文件核对', channelId, scope.workspaceId, modelId, 'ai-sdk')
  updateAgentSessionMeta(id, { projectId: scope.projectId })
  const target = { channelId, modelId, userMessage: selection ? '合计多少元？用数字回答，标注选区编号。' : '核对两项比例' }
  const { clientQueueId } = previewWorkbenchSnapshot(event, { ...target, sessionId, snapshotId })
  const input = resolveWorkbenchSnapshotForAgent(event, { ...target, sessionId: id, workspaceId: scope.workspaceId,
    clientQueueId, sourceSnapshot: { sessionId, snapshotId } })
  assert.equal(input.disableTools, true)
  assert.match(input.runtimeInstruction, expected)
  return input
}

export async function checkQuestionRestart(win, dir) {
  const { scope, agentId, correctedAgentId, turn } = JSON.parse(readFileSync(dir + '/question.json', 'utf8'))
  const event = { sender: win.webContents }
  const { sessionId } = await openWorkbenchBrowser(event, { ...scope, bounds: { x: 0, y: 0, width: 640, height: 460 } })
  const original = dialog.showOpenDialog
  try {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir + '/rates.csv'] })
    const file = await readWorkbenchSource(event, sessionId, { kind: 'file' })
    const trace = () => workbenchFileQuestions(event, sessionId, file.snapshot.snapshotId)
    assert.deepEqual(trace().map(row => [row.sessionId, row.state]), [[agentId, 'changed'], [correctedAgentId, 'unresolved']])
    assert.doesNotMatch(JSON.stringify(trace()), /rates|完成率|51\/75|http:/)
    const answer = () => workbenchFileQuestions(event, sessionId, file.snapshot.snapshotId, turn)[0]
    assert.deepEqual(answer().excerpts, ['完成率变化 [1][2]。'])
    assert.equal(answer().currentRow, 1)
    workbenchLibrary(event, sessionId, { kind: 'clear-file-questions' })
    assert.throws(answer, /已失效/)
    assert.deepEqual(trace(), [])
  } finally {
    dialog.showOpenDialog = original
    closeWorkbenchBrowser(event, sessionId)
  }
}

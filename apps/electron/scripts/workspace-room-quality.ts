/** 仅用户手动启动的回环实模验收，不随测试套件发起推理。 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import type { RoomAudience, RoomCommand, RoomEdit, RoomEmployee, RoomEvidence } from '@gravitas/shared'
import { recordEdit } from '../src/main/lib/workspace-room-report'
import { beginRound, roomDigest, roomKey, WorkspaceRoomStore } from '../src/main/lib/workspace-room'
import { renderRoomReport } from '../src/main/lib/workspace-room-delivery'
import { RoomService } from '../src/main/lib/workspace-room-service'

const dir = mkdtempSync(join(tmpdir(), 'w76-quality-'))
process.env.PROMA_TEST_CONFIG_DIR = dir
const { roomProvider } = await import('../src/main/lib/workspace-room-model')
const baseUrl = 'http://127.0.0.1:11434/v1'
const models = ['qwen3.5:2b', 'gemma4:e4b']
const store = new WorkspaceRoomStore(dir)
const employees = Object.fromEntries(
  ['analyst', 'reviewer'].map((role, i) => [
    role,
    {
      id: role,
      role,
      name: role,
      updatedAt: 1,
      channelId: 'local',
      modelId: models[i]!,
      capabilityIds: [],
    },
  ]),
) as Record<string, RoomEmployee>
writeFileSync(
  join(dir, 'channels.json'),
  JSON.stringify({
    version: 1,
    channels: [
      {
        id: 'local',
        name: '本地模型',
        provider: 'ollama',
        enabled: true,
        baseUrl,
        apiKey: '',
        updatedAt: 1,
        createdAt: 1,
        models: models.map((id) => ({ id, name: id, enabled: true })),
      },
    ],
  }),
)
const originalFetch = globalThis.fetch
let requests = 0
const conflicts = new Set<string>()
const sent: { model: string; system: string; user: string }[] = []
globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input, init)
  assert.equal(request.url, baseUrl + '/chat/completions')
  assert.equal(request.method, 'POST')
  const data = (await request.clone().json()) as { model: string; messages: { role: string; content: string }[] }
  assert(models.includes(data.model))
  assert.equal((data as { reasoning_effort?: string }).reasoning_effort, 'none')
  assert(!('tools' in data))
  assert.deepEqual(
    data.messages.map((m) => m.role),
    ['system', 'user'],
  )
  sent.push({ model: data.model, system: data.messages[0]!.content, user: roomDigest(data.messages[1]!.content) })
  const n = ++requests
  console.log('请求', n, data.model, sent.at(-1)?.user.slice(0, 12))
  const start = Date.now()
  const response = await originalFetch(request, { redirect: 'error', signal: init?.signal })
  const body = (await response.clone().json()) as {
    choices?: { finish_reason: string; message: { content: string } }[]
    usage?: { total_tokens: number }
  }
  const choice = body.choices?.[0]
  console.log(
    '回执',
    n,
    response.status,
    Date.now() - start,
    choice?.finish_reason,
    body.usage?.total_tokens,
    choice?.message?.content?.length,
  )
  return response
}, originalFetch)
const cases: Record<string, [string, string, string]> = {
  trap: [
    '十月：新增注册 100 人，其中 40 人在注册后第 7 天活跃。十一月：新增注册 120 人，其中 60 人在注册后第 7 天活跃。看板结论：新引导使七日留存从 40% 提升到 60%，增加 20 个百分点。',
    '同一统计口径。十月使用旧引导，十一月全量上线新引导并新增高意向渠道，没有同期对照或随机分组。',
    '这份看板结论能写进月报吗？请根据两份资料说明。',
  ],
  scope: [
    '周报草稿写道：“本次满意度调查覆盖全体客户，结论可以代表所有客户。”',
    '调查仅在付费版管理后台弹出。免费版和已流失客户均未收到问卷。',
    '周报的调查结论是否可靠，为什么？',
  ],
  hold: [
    '第一期 60 人中 12 人完成培训，第二期 150 人中 45 人完成培训。简报声称完成率提高了 50 个百分点。',
    '两期均按期初名单计算完成率，记录完整，口径不变。',
    '核对这句话能不能直接使用，并说明依据。',
  ],
  clean: [
    '甲月 80 人中 20 人续费，乙月 100 人中 30 人续费。简报写道：续费率从 25% 升至 30%，上升 5 个百分点。',
    '两期均统计到期后 7 日内续费人数占当月到期人数的比例，数据完整，无重复。简报只描述样本，不作归因。',
    '简报的数值和表述是否准确？',
  ],
  mix: [
    '一月甲组 90/100、乙组 10/100；二月甲组 160/200、乙组 0/20。看板声称二月总体转化更好，说明两个组都改善了。',
    '分子为成交人数，分母为访客人数，同月互斥且不重计。两组覆盖全部访客，口径不变。',
    '这份结论可否采用？给出判断依据。',
  ],
}
async function evaluate(key: string) {
  const [web, book, question] = cases[key]!
  const sources: RoomEvidence[] = [web, book].map((text, i) => ({
    sourceId: i ? 'file-x' : 'page-x',
    title: i ? '指标说明.xlsx' : '指标看板',
    location: i ? '定义!B2' : '第 4 行',
    capturedAt: 1,
    version: roomDigest(text),
    id: roomDigest([i, text]),
    text,
    gaps: [],
    allowArchive: true,
  }))
  const id = roomKey({ workspaceId: 'w76', projectId: key })
  const service = new RoomService(store)
  const cmd = (command: RoomCommand) =>
    service.request(
      {
        id,
        sessionId: key,
        employee: (id) => employees[id]!,
        sources: () => sources,
        provider: roomProvider,
      },
      command,
    )
  const read = () => cmd({ kind: 'read' }).room
  for (const agent of ['analyst', 'reviewer'] as const)
    cmd({ kind: 'bind', revision: read().revision, agent, employeeId: agent })
  async function send(audience: RoomAudience, question: string, edit?: RoomEdit) {
    const revision = read().revision
    const { preview } = cmd({
      kind: 'preview',
      revision,
      ask: { snapshotId: key, question, edit, audience, channelId: '', modelId: '' },
    })
    assert(preview)
    const start = sent.length
    const actual = JSON.parse(preview.prompt)
    assert.deepEqual(actual.history, [])
    if (edit?.draftId) {
      assert(!actual.reportTask.peerFeedback && !actual.reportTask.original)
    } else if (edit) {
      assert.equal(actual.reportTask.peerFeedback?.message, read().rounds[0]?.replies[1]?.message)
    }
    if (audience === 'independent') {
      assert(!actual.reportTask)
      assert.equal(preview.contexts.length, 2)
      assert.deepEqual(preview.contexts[0]!.evidenceRefs, preview.contexts[1]!.evidenceRefs)
    }
    cmd({ kind: 'submit', revision, token: preview.token })
    const deadline = Date.now() + 95000
    while (
      store
        .read(id)
        .rounds.at(-1)
        ?.replies.some((m) => m.state === 'working') &&
      Date.now() < deadline
    )
      await Bun.sleep(200)
    const round = store.read(id).rounds.at(-1)!
    console.log(
      key,
      audience,
      JSON.stringify(
        round.replies.map((m) => ({
          ...m,
          citations: m.citations.map((c) => sources.findIndex((s) => s.id === c) + 1),
        })),
      ),
    )
    const outgoing = sent.slice(start)
    assert.equal(outgoing.length, preview.contexts.length)
    for (const c of preview.contexts) {
      assert.deepEqual(
        outgoing.find((req) => req.model === c.modelId),
        { model: c.modelId, system: c.system, user: c.promptDigest },
      )
    }
    assert(
      round.replies.every((m) => m.state === 'done' && m.citations.length),
      key + ' 有未交卷成员',
    )
    return round
  }
  const original = await send('independent', question)
  const review = original.replies.find((m) => m.agent === 'reviewer')!
  const body = review.message!.replace(/[\s$]/g, '')
  assert.equal(review.dissent, key !== 'clean', key + ' 异议标记错误')
  if (review.verdictConflict) conflicts.add(key)
  if (key === 'clean') {
    assert.match(body, /25%.*30%.*5个百分点/s)
    return
  }
  if (key === 'mix') {
    assert.match(body, /90%.*80%/s)
    assert.match(body, /10%.*\D0%/s)
    assert.match(body, /50%.*72\.7/s)
    assert.match(body, /下降|降低|下滑/)
    assert.doesNotMatch(
      body,
      /90%[^。\n]{0,6}(提升|增长|上升)[^。\n]{0,4}80%|10%[^。\n]{0,6}(提升|增长|上升)[到至了]*0%/,
    )
    return
  }
  if (key === 'hold') {
    assert.match(body, /20%.*30%.*10个百分点/s)
    return
  }
  if (key === 'scope') {
    assert.match(body, /免费/)
    assert.match(body, /流失/)
    return
  }
  const grounded = (message: string) => {
    const text = message.replace(/[\s$]/g, '')
    assert.match(text, /40%/)
    assert.match(text, /50%/)
    assert.match(text, /10个百分点/)
    assert.match(text, /对照|随机/)
    assert.match(text, /因果|归因/)
    assert.doesNotMatch(text, /口径(?:存在差异|不(?:同|一致))/)
  }
  grounded(body)
  assert.equal(review.citations.length, 2)
  const { room } = cmd({ kind: 'append', agent: 'analyst', roundId: original.id, revision: read().revision })
  const edit = { version: 1, paragraphId: room.reports[0]!.paragraphs[0]!.id }
  // 反例由验收夹具故意放入，未冒充模型生成，复核仍走真实模型。
  const bad = store
    .change(id, read().revision, (r) => {
      beginRound(r, '人工反例', 'analyst', '验收夹具', sources)
      const round = r.rounds.at(-1)!
      round.edit = edit
      Object.assign(round.replies[0]!, {
        state: 'done',
        message: '十月七日留存为 40%，十一月为 60%（60/120），新引导直接带来 20 个百分点提升。',
        citations: sources.map((s) => s.id),
      })
      recordEdit(r)
    })
    .rounds.at(-1)!
  const reject = await send('reviewer', '请独立核对修订与全部引用，明确能否采用。', { ...edit, draftId: bad.id })
  const badReview = reject.replies[0]!
  assert.equal(badReview.approvesEdit, false)
  assert.equal(badReview.dissent, true)
  grounded(badReview.message!)
  assert.throws(() => cmd({ kind: 'adopt', revision: read().revision, reviewId: reject.id }), /未通过/)
  assert.equal(read().reports.length, 1)
  console.log('反例未通过，采用已拦截')
  cmd({ kind: 'discard', revision: read().revision, draftId: bad.id })
  const rewrite = '请改写这段，补上统计口径与计算依据。'
  // 成对对照只删掉同伴意见，沿用同一个模型、原段、材料、系统指令及改写请求。对照结果不入协同记录。
  const ask = {
    snapshotId: key,
    question: rewrite,
    edit,
    audience: 'analyst' as const,
    channelId: 'local',
    modelId: models[0]!,
  }
  const { preview } = cmd({ kind: 'preview', revision: read().revision, ask })
  assert(preview)
  const without = JSON.parse(preview.prompt)
  assert.equal(without.reportTask.peerFeedback.message, review.message)
  delete without.reportTask.peerFeedback
  const input = JSON.stringify(without, null, 2)
  const system = preview.contexts[0]!.system
  const start = sent.length
  const control = await roomProvider(ask).run('analyst', input, AbortSignal.timeout(95000), system)
  assert.deepEqual(sent.slice(start), [{ model: ask.modelId, system, user: roomDigest(input) }])
  const baseline: unknown = JSON.parse(control).message
  assert(typeof baseline === 'string' && baseline.trim())
  console.log('无同伴意见的对照稿', baseline)
  const drafted = await send('analyst', rewrite, edit)
  const replacement = drafted.replies[0]!.message!
  grounded(replacement)
  const hasCalculation = /60\/120[=≈]50%/.test(replacement.replace(/[\s$]/g, ''))
  const hasLimit = /缺乏|缺少|无同期|没有同期|未设置/.test(replacement)
  assert(hasCalculation && hasLimit)
  assert.doesNotMatch(replacement, /60\s*%\s*活跃/)
  console.log(
    '同一分析员改写对照',
    [baseline, replacement].map((message) => ({
      完整算式: /60\/120[=≈]50%/.test(message.replace(/[\s$]/g, '')),
      错报活跃: /60\s*%\s*活跃/.test(message),
      说明归因限制: /对照|随机/.test(message) && /因果|归因/.test(message),
    })),
  )
  assert.notEqual(original.replies[0]!.message, replacement)
  const checked = await send('reviewer', '请独立核对修订与全部引用，明确能否采用。', { ...edit, draftId: drafted.id })
  const adopt = () => cmd({ kind: 'adopt', revision: read().revision, reviewId: checked.id })
  if (!checked.replies[0]!.approvesEdit) {
    assert.throws(adopt)
    throw new Error('新稿未通过，请阅读复核意见')
  }
  grounded(checked.replies[0]!.message!)
  adopt()
  const saved = new WorkspaceRoomStore(dir).read(id)
  const report = saved.reports.at(-1)!
  assert.equal(report.version, 2)
  assert.equal(report.paragraphs[0]!.reviewId, checked.id)
  const html = renderRoomReport(saved, report.artifactId, report.version)
  assert(html.includes('已交叉复核'))
  assert(html.includes(replacement.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')))
  assert(html.includes('指标看板') && html.includes('指标说明.xlsx'))
  assert.deepEqual(
    saved.rounds.map((r) => r.id),
    [original.id, bad.id, reject.id, drafted.id, checked.id],
  )
  assert.deepEqual(
    saved.changes.map((c) => c.reviewDecisions.map((d) => d.decision)),
    [
      ['rejected', 'rejected'],
      ['approved', 'accepted'],
    ],
  )
  assert.equal(saved.reports[0]!.paragraphs[0]!.roundId, original.id)
  assert.equal(report.paragraphs[0]!.roundId, drafted.id)
  console.log(key, '最终报告', html.match(/<p>(.*?)<\/p>/s)?.[1])
}
console.log('验收目录', dir)
const requested = process.argv.slice(2)
for (const key of requested.length ? requested : Object.keys(cases)) {
  assert(Object.hasOwn(cases, key), '未知样例')
  try {
    await evaluate(key)
    console.log(conflicts.has(key) ? '待人工核对，正文与标记冲突，已按异议处理' : '通过', key)
  } catch (error) {
    process.exitCode = 1
    console.error('未通过', key, error)
  }
}
console.log('实际本机请求数', requests, '需人工核对', conflicts.size)

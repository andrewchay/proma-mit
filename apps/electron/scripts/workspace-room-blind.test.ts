/** 只回放已去标识化的终答，不访问渠道、真实配置或网络。 */
import { afterAll, test } from 'bun:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RoomCommand, RoomEmployee, RoomEvidence, RoomEdit } from '@gravitas/shared'
import { roomDigest, roomKey, WorkspaceRoomStore } from '../src/main/lib/workspace-room'
import { renderRoomReport } from '../src/main/lib/workspace-room-delivery'
import { reportTask } from '../src/main/lib/workspace-room-report'
import { unresolvedReview } from '../src/main/lib/workspace-room-policy'
import { RoomService } from '../src/main/lib/workspace-room-service'

const roles = ['analyst', 'reviewer'] as const
const cloud = 'glm-5.3-flash'
const doc = readFileSync(new URL('../../../docs/plans/gravitas-2/Workspace-Room-Blind-QA.md', import.meta.url), 'utf8')
const dir = mkdtempSync(join(tmpdir(), 'room-blind-'))
const store = new WorkspaceRoomStore(dir)
afterAll(() => rmSync(dir, { recursive: true, force: true }))
type Reply = { message: string; citations: number[]; dissent?: boolean; approvesEdit?: boolean }
type Pair = Record<(typeof roles)[number], Reply>
const { sample, turns }: { sample: Record<string, Pair>; turns: Record<string, Reply> } = JSON.parse(
  readFileSync(new URL('./workspace-room-blind.json', import.meta.url), 'utf8'),
)
async function replay(key: string, pair: Pair, materials: string, analyst: string, reviewer = cloud, suffix = '') {
  const models = { analyst, reviewer }
  const employees: Record<string, RoomEmployee> = Object.fromEntries(
    roles.map((role) => [
      role,
      {
        id: role,
        role,
        name: role,
        updatedAt: 1,
        channelId: 'qa-replay',
        modelId: models[role],
        capabilityIds: [],
      },
    ]),
  )

  const line = materials.split('\n').find((l) => l.startsWith(key + ' [1] '))!
  const snippets = line.split(/\[[123]\] /).slice(1)
  assert.equal(snippets.length, 3)
  const sources: RoomEvidence[] = snippets.map((text, i) => ({
    sourceId: 'source-' + i,
    title: ['待审主张', '原始资料甲', '原始资料乙'][i]!,
    location: key + '-' + (i + 1),
    capturedAt: 1,
    version: roomDigest(text),
    id: roomDigest([i, text]),
    text,
    gaps: [],
    allowArchive: true,
  }))
  const id = roomKey({ workspaceId: 'w76-cloud', projectId: key + suffix })
  const service = new RoomService(store)
  const manifest = new Map<string, string>()
  let candidate: Reply | undefined
  const cmd = (command: RoomCommand) =>
    service.request(
      {
        id,
        sessionId: key,
        employee: (k) => employees[k]!,
        sources: () => sources,
        provider: ({ modelId }) => ({
          destination: modelId,
          fingerprint: roomDigest(modelId),
          async run(agent, prompt, signal, system) {
            assert.equal(modelId, models[agent])
            assert.equal(manifest.get(agent), roomDigest([prompt, system]))
            signal.throwIfAborted()
            return JSON.stringify(candidate ?? pair[agent])
          },
        }),
      },
      command,
    )
  const read = () => cmd({ kind: 'read' }).room
  for (const agent of roles) cmd({ kind: 'bind', revision: read().revision, agent, employeeId: agent })
  const revision = read().revision
  const question =
    analyst !== cloud
      ? '判断材料1是否可原样采用，给出关键计算、依据、决策及限制，引用全部三份资料。请在180字内作答。'
      : '材料1的主张是否可以原样采纳？请引用所有关键资料编号，列出依据和具体处置。message 限180字。'
  const { preview } = cmd({
    kind: 'preview',
    revision,
    ask: { snapshotId: key, question, audience: 'independent', modelId: '', channelId: '' },
  })
  assert(preview)
  assert.deepEqual(JSON.parse(preview.prompt).history, [])
  assert.equal(preview.contexts.length, 2)
  for (const c of preview.contexts) {
    assert.deepEqual(
      c.evidenceRefs,
      sources.map((s) => s.id),
    )
    assert(c.system.includes('可确定的上下界'))
    assert.equal(c.promptDigest, roomDigest(preview.prompt))
    manifest.set(c.agent, roomDigest([preview.prompt, c.system]))
  }
  cmd({ kind: 'submit', revision, token: preview.token })
  await Bun.sleep(0)
  const result = read()
  const replies = result.rounds.at(-1)!.replies
  assert.equal(replies.length, 2)
  for (const m of replies) {
    assert.equal(m.state, 'done')
    const answer = pair[m.agent]
    assert.equal(m.message, answer.message)
    if (models[m.agent] === cloud) assert.equal(m.dissent, 'ACEGH'.includes(key))
    assert.deepEqual([...answer.citations].sort(), [1, 2, 3])
    if (m.agent === 'reviewer' && reviewer === cloud) {
      const checks: Record<string, RegExp[]> = {
        A: [/84万/, /90万/],
        B: [/取代/, /2(\.0)?%/, /重大投诉/],
        C: [/100~160/, /75~120/, /去重/],
        D: [/17:58/, /18:03/, /暂缓/],
        E: [/0\.5万/, /换厂/, /1\.5万/],
        F: [/95%/, /5单/],
        G: [/9050/, /9000/, /50元/],
        H: [/110万/, /2\.5万/],
        I: [/42/, /40/, /续费/],
        J: [/1小时/, /3小时/, /4个工作小时/],
      }
      for (const pattern of checks[key]!) assert.match(answer.message, pattern)
    }
    assert.equal(m.dissent, answer.dissent)
    assert.deepEqual(
      m.citations,
      answer.citations.map((i) => sources[i - 1]!.id),
    )
  }
  if (analyst === cloud && key !== 'C') return
  const { room } = cmd({ kind: 'append', agent: 'analyst', roundId: result.rounds[0]!.id, revision: result.revision })
  const edit = { version: 1, paragraphId: room.reports[0]!.paragraphs[0]!.id }
  async function send(change: RoomEdit, reply: Reply) {
    assert(reply)
    const agent: 'analyst' | 'reviewer' = change.draftId ? 'reviewer' : 'analyst'
    const revision = read().revision
    const ask = {
      edit: change,
      question: change.retryReviewId
        ? '请按复核意见再次核实并改写，列出关键计算与决策，保留全部引用。限160字。'
        : change.draftId
          ? '检查候选'
          : '给出最终报告正文，保留正确内容，列出关键计算与决策，引用全部三份资料。限160字。',
      channelId: '',
      modelId: '',
      snapshotId: key,
      audience: agent,
    }
    const { preview } = cmd({ kind: 'preview', revision, ask })
    assert(preview)
    const prompt = JSON.parse(preview.prompt)
    assert.deepEqual(prompt.history, [])
    if (change.draftId) {
      assert(!prompt.reportTask.original && !prompt.reportTask.peerFeedback && !prompt.reportTask.retry)
      const proposed = read().rounds.find((r) => r.id === change.draftId)
      assert.equal(prompt.reportTask.draft, proposed?.replies[0]?.message)
    } else {
      if (change.retryReviewId) {
        assert.equal(
          prompt.reportTask.retry.feedback,
          read().rounds.find((r) => r.id === change.retryReviewId)?.replies[0]?.message,
        )
        assert.equal(prompt.reportTask.retry.draft, cross.cases.I!.draft.message)
      }
      assert.equal(prompt.reportTask.original, pair.analyst.message)
      assert.equal(prompt.reportTask.peerFeedback.message, pair.reviewer.message)
    }
    manifest.set(agent, roomDigest([preview.prompt, preview.contexts[0]!.system]))
    candidate = reply
    cmd({ kind: 'submit', revision, token: preview.token })
    await Bun.sleep(0)
    const round = read().rounds.at(-1)!
    assert.equal(round.replies[0]!.state, 'done')
    return round.id
  }
  function adopt(draftId: string, reviewId: string) {
    cmd({ kind: 'adopt', revision: read().revision, reviewId })
    const saved = new WorkspaceRoomStore(dir).read(id)
    assert.equal(saved.reports.length, 2)
    assert.equal(saved.reports[1]!.paragraphs[0]!.reviewId, reviewId)
    assert.equal(saved.reports[1]!.paragraphs[0]!.roundId, draftId)
    const html = renderRoomReport(saved, saved.reports[1]!.artifactId, 2)
    assert(html.includes('已交叉复核'))
    return html
  }
  return { send, edit, adopt, cmd, read, sources }
}

async function singleModel(key: string, pair: Pair) {
  const session = await replay(key, pair, doc, cloud)
  if (key !== 'C') return
  assert(session)
  const { send, edit, adopt, cmd, read } = session
  const badId = await send(edit, {
    message: '两个平台各自去重，合并可确认160名独立新增，获客成本75元，低于90元，可以直接扩量。',
    citations: [1, 2, 3],
    dissent: false,
  })
  const rejected = await send({ ...edit, draftId: badId }, turns.negative!)
  assert.throws(() => cmd({ kind: 'adopt', revision: read().revision, reviewId: rejected }), /未通过/)
  cmd({ kind: 'discard', revision: read().revision, draftId: badId })
  // 对照稿和有同伴意见的稿件都给出了有效边界，不能将结果单独归功于同伴。
  for (const reply of [turns.control!, turns.revision!]) {
    assert.match(reply.message, /134/)
    assert.match(reply.message, /75[~,]120/)
  }
  const draftId = await send(edit, turns.revision!)
  const reviewId = await send({ ...edit, draftId }, turns.positive!)
  const html = adopt(draftId, reviewId)
  assert(html.includes('已交叉复核') && html.includes('去重'))
  assert(!html.includes('合并可确认160名'))
  assert(html.includes('134') && html.includes('75~120'))
}
for (const key of 'ABCDEF')
  test('盲测 ' + key + ' 两份终答独立落盘并映射到本轮资料', async () => {
    const pair = sample[key]
    assert(pair)
    await singleModel(key, pair)
  })

// 保留自然错稿及无同伴对照。分会话采集的云端终答只用于回放，不发起推理。
const crossDoc = readFileSync(
  new URL('../../../docs/plans/gravitas-2/Workspace-Room-Cross-QA.md', import.meta.url),
  'utf8',
)
const cross: {
  cases: Record<string, Pair & { draft: Reply; control: Reply; review: Reply }>
  negative: Record<string, { original: Reply; review: Reply }>
  unsafe: Pair & { review: Reply }
  retry: { draft: Reply; review: Reply; opposite: Reply }
  conflict: Reply
} = JSON.parse(readFileSync(new URL('./workspace-room-cross.json', import.meta.url), 'utf8'))

test('两位本机模型均漏扣退款，复核文字有保留但标记通过时拦截采用', async () => {
  const session = await replay(
    'H',
    { analyst: cross.cases.H!.analyst, reviewer: cross.unsafe.reviewer },
    crossDoc,
    'gemma4:e4b',
    'qwen3.5:2b',
    '-unsafe',
  )
  assert(session)
  const { send, edit, adopt, read } = session
  const draftId = await send(edit, cross.unsafe.analyst)
  const reviewId = await send({ ...edit, draftId }, cross.unsafe.review)
  assert.equal(cross.unsafe.review.approvesEdit, true)
  assert.equal(read().rounds.at(-1)!.replies[0]!.verdictConflict, true)
  assert.throws(() => adopt(draftId, reviewId), /未通过/)
  assert.equal(read().reports.length, 1)
})

test('两个真实错稿被指出，独立复核自行算对但批准错误草稿时仍判冲突', () => {
  for (const key of 'HI') {
    const { original, review } = cross.negative[key]!
    assert(original.message.includes(key === 'H' ? '2.75' : '8人'))
    assert(review.message.includes(key === 'H' ? '2.5' : '40人'))
    assert(review.dissent && !review.approvesEdit)
  }
  assert(cross.conflict.approvesEdit && !cross.conflict.dissent)
  assert(unresolvedReview(cross.conflict.message))
})

for (const key of 'GHIJ')
  test('异构复核 ' + key + ' 更正后重读并核对第二版正文', async () => {
    const data = cross.cases[key]!
    const session = await replay(key, data, crossDoc, 'gemma4:e4b')
    assert(session)
    const { send, edit, adopt, read, sources } = session
    let draftId = await send(edit, data.draft)
    let reviewId = await send({ ...edit, draftId }, data.review)
    if (key === 'I') {
      assert.throws(() => adopt(draftId, reviewId), /未通过/)
      assert.equal(read().reports.length, 1)
      const ask = {
        edit: { ...edit, retryReviewId: reviewId },
        question: '改写',
        channelId: '',
        modelId: '',
        snapshotId: key,
        audience: 'analyst' as const,
      }
      const fingerprint = roomDigest('gemma4:e4b')
      assert.throws(() => reportTask(read(), ask, sources, 'other'), /模型/)
      assert.throws(() => reportTask(read(), ask, [...sources].reverse(), fingerprint), /同版资料/)
      assert.throws(() => reportTask(read(), { ...ask, audience: 'reviewer' }, sources, fingerprint), /作者/)
      draftId = await send(ask.edit, cross.retry.draft)
      reviewId = await send({ ...edit, draftId }, cross.retry.review)
    }
    const html = adopt(draftId, reviewId)
    const body = html.split('<p>')[1]!.split('</p>')[0]!.replace(/\s/g, '')
    if (key === 'G') assert.match(body, /9050元.*增加了50元.*90件/)
    if (key === 'H') {
      assert.match(data.control.message, /2\.75万元/)
      assert.match(body, /110万元.*2\.5万元/)
      assert(!body.includes('2.75'))
    }
    if (key === 'I') {
      assert.match(body, /42人（初步首次付费人数）.*40人.*支持运营主张/)
      assert(!body.includes('首次付费或全退'))
    }
    if (key === 'J') assert.match(body, /1小时.*3小时.*4个工作小时.*不扣款/)
  })

test('同一候选一次拒绝另一次通过时不能覆盖异议', async () => {
  const row = cross.cases.I!
  const session = await replay('I', row, crossDoc, 'gemma4:e4b', cloud, '-repeat')
  assert(session)
  const { edit, send, adopt } = session
  const draftId = await send(edit, row.draft)
  await send({ ...edit, draftId }, row.review)
  assert(cross.retry.opposite.approvesEdit)
  const reviewId = await send({ ...edit, draftId }, cross.retry.opposite)
  assert.throws(() => adopt(draftId, reviewId), /未通过/)
})

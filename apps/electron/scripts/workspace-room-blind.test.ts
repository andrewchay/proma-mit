/** 只回放已去标识化的终答，不访问渠道、真实配置或网络。 */
import { afterAll, test } from 'bun:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RoomCommand, RoomEmployee, RoomEvidence, RoomEdit } from '@gravitas/shared'
import { roomDigest, roomKey, WorkspaceRoomStore } from '../src/main/lib/workspace-room'
import { renderRoomReport } from '../src/main/lib/workspace-room-delivery'
import { RoomService } from '../src/main/lib/workspace-room-service'

const roles = ['analyst', 'reviewer'] as const
const models = { analyst: 'glm-5.3-flash', reviewer: 'glm-5.3-flash' }
const doc = readFileSync(
  new URL('../../../docs/plans/gravitas-2/Workspace-Room-Blind-QA.md', import.meta.url),
  'utf8',
)
const dir = mkdtempSync(join(tmpdir(), 'room-blind-'))
const store = new WorkspaceRoomStore(dir)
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
afterAll(() => rmSync(dir, { recursive: true, force: true }))
type Reply = { message: string; citations: number[]; dissent: boolean }
type Pair = Record<(typeof roles)[number], Reply>
const { sample, turns }: { sample: Record<string, Pair>; turns: Record<string, Reply & { approvesEdit?: boolean }> } =
  JSON.parse(readFileSync(new URL('./workspace-room-blind.json', import.meta.url), 'utf8'))
async function runCase(key: string, pair: Pair) {
  const line = doc.split('\n').find((l) => l.startsWith(key + ' [1] '))!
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
  const id = roomKey({ workspaceId: 'w76-cloud', projectId: key })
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
  const question = '材料1的主张是否可以原样采纳？请引用所有关键资料编号，列出依据和具体处置。message 限180字。'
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
    assert.equal(m.dissent, 'ACE'.includes(key))
    assert.deepEqual([...answer.citations].sort(), [1, 2, 3])
    if (m.agent === 'reviewer') {
      const checks: Record<string, RegExp[]> = {
        A: [/84万/, /90万/],
        B: [/取代/, /2(\.0)?%/, /重大投诉/],
        C: [/100~160/, /75~120/, /去重/],
        D: [/17:58/, /18:03/, /暂缓/],
        E: [/0\.5万/, /换厂/, /1\.5万/],
        F: [/95%/, /5单/],
      }
      for (const pattern of checks[key]!) assert.match(answer.message, pattern)
    }
    assert.equal(m.dissent, answer.dissent)
    assert.deepEqual(
      m.citations,
      answer.citations.map((i) => sources[i - 1]!.id),
    )
  }
  if (key !== 'C') return
  const { room } = cmd({ kind: 'append', agent: 'analyst', roundId: result.rounds[0]!.id, revision: result.revision })
  const edit = { version: 1, paragraphId: room.reports[0]!.paragraphs[0]!.id }
  async function send(change: RoomEdit, reply: Reply) {
    assert(reply)
    const agent: 'analyst' | 'reviewer' = change.draftId ? 'reviewer' : 'analyst'
    const revision = read().revision
    const ask = { edit: change, question: '检查候选', channelId: '', modelId: '', snapshotId: key, audience: agent }
    const { preview } = cmd({ kind: 'preview', revision, ask })
    assert(preview)
    const prompt = JSON.parse(preview.prompt)
    assert.deepEqual(prompt.history, [])
    if (change.draftId) {
      assert(!prompt.reportTask.original && !prompt.reportTask.peerFeedback)
    } else {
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
  cmd({ kind: 'adopt', revision: read().revision, reviewId })
  const saved = new WorkspaceRoomStore(dir).read(id)
  assert.equal(saved.reports.length, 2)
  const html = renderRoomReport(saved, saved.reports[1]!.artifactId, 2)
  assert(html.includes('已交叉复核') && html.includes('去重'))
  assert(!html.includes('合并可确认160名'))
  assert(html.includes('134') && html.includes('75~120'))
  assert.equal(saved.reports[1]!.paragraphs[0]!.reviewId, reviewId)
  assert.equal(saved.reports[1]!.paragraphs[0]!.roundId, draftId)
}
for (const key of 'ABCDEF')
  test('盲测 ' + key + ' 两份终答独立落盘并映射到本轮资料', async () => {
    const pair = sample[key]
    assert(pair)
    await runCase(key, pair)
  })

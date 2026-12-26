import { randomUUID } from 'node:crypto'
import type { RoomAgent, RoomAsk, RoomCommand, RoomEvidence, RoomResult, WorkspaceSession } from '@gravitas/shared'
import { beginRound, contextFor, logRoom, recipients, roomDigest, takeControl, type WorkspaceRoomStore } from './workspace-room'

export interface RoomAccess {
  id: string
  sessionId: string
  sources(snapshotId: string): RoomEvidence[]
  provider(ask: RoomAsk): {
    destination: string
    fingerprint: string
    run(agent: RoomAgent, prompt: string, signal: AbortSignal): Promise<string>
  }
}

function prepare(access: RoomAccess, room: WorkspaceSession, ask: RoomAsk) {
  if (room.paused || room.rounds.some(r => r.replies.some(m => m.state === 'working'))) throw new Error('协同已暂停或仍在运行')
  if (typeof ask.question !== 'string' || !ask.question.trim() || ask.question.length > 4000) throw new Error('请输入 1 至 4000 字的问题')
  const agents = recipients(ask.audience)
  const sources = access.sources(ask.snapshotId)
  if (!sources.length) throw new Error('请先读取要共享的资料')
  const provider = access.provider(ask)
  const prompt = JSON.stringify({
    question: ask.question,
    materials: sources.map(({ title, text, version, location, gaps }, i) => ({ index: i + 1, title, location, version, text, gaps })),
    history: contextFor({ ...room, focus: sources.map(s => s.id) }, ask.audience),
  }, null, 2)
  if (Buffer.byteLength(prompt) > 64 * 1024) throw new Error('资料过长，请缩小选区')
  const digest = roomDigest([access.id, access.sessionId, room.revision, sources, ask, prompt, provider.fingerprint])
  return { prompt, digest, provider, sources, agents }
}

function parseReply(raw: string, sources: RoomEvidence[]) {
  const data = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')) as {
    message: string; citations: number[]; dissent?: boolean
  }
  if (!data || typeof data.message !== 'string' || !data.message.trim() || data.message.length > 8000 ||
      !Array.isArray(data.citations) || !data.citations.length || data.citations.some(i => !Number.isInteger(i) || !sources[i - 1])) {
    throw new Error('无法核实引文')
  }
  return { message: data.message, dissent: data.dissent === true, citations: [...new Set(data.citations.map(i => sources[i - 1]!.id))] }
}

export class RoomService {
  private reviews = new Map<string, { ask: RoomAsk; digest: string; token: string; expires: number }>()
  private active = new Map<string, AbortController>()
  constructor(private store: WorkspaceRoomStore) {}

  close(sessionId: string) {
    this.reviews.delete(sessionId)
  }

  request(access: RoomAccess, cmd: RoomCommand): RoomResult {
    const { id, sessionId } = access
    const room = this.store.read(id)
    if (cmd.kind === 'read') return { room }
    if (cmd.kind === 'pause') {
      const paused = this.store.change(id, room.revision, takeControl)
      this.active.get(id)?.abort()
      this.reviews.delete(sessionId)
      return { room: paused }
    }
    if (!('revision' in cmd) || room.revision !== cmd.revision) throw new Error('协同现场已更新，请刷新')
    if (cmd.kind === 'resume') return { room: this.store.change(id, room.revision, r => {
      r.paused = false
      logRoom(r, 'user', '恢复协同，旧轮次不重发')
    }) }
    if (cmd.kind === 'preview') {
      const { digest, agents, provider, prompt } = prepare(access, room, cmd.ask)
      const token = randomUUID()
      this.reviews.set(sessionId, { token, digest, ask: cmd.ask, expires: Date.now() + 120_000 })
      return { room, preview: { token, destination: provider.destination, agents, prompt } }
    }
    const review = this.reviews.get(sessionId)
    if (cmd.kind !== 'submit' || !review || review.token !== cmd.token || review.expires <= Date.now()) throw new Error('请重新预览协同请求')
    this.reviews.delete(sessionId)
    const plan = prepare(access, room, review.ask)
    if (plan.digest !== review.digest) throw new Error('资料或目标已变化，请重新预览')
    let roundId = ''
    const updated = this.store.change(id, cmd.revision, r => {
      roundId = beginRound(r, review.ask.question, review.ask.audience, plan.provider.destination, plan.sources)
    })
    const controller = new AbortController()
    this.active.set(id, controller)
    // 两份输入先冻结再并发调用，按成员分别落盘，失败不覆盖成功的分支。
    void Promise.allSettled(plan.agents.map(async agent => {
      let result: ReturnType<typeof parseReply> | undefined
      try {
        const answer = await plan.provider.run(agent, plan.prompt, controller.signal)
        if (controller.signal.aborted) return
        result = parseReply(answer, plan.sources)
      } catch { /* 不把可能带渠道信息的供应商错误持久化 */ }
      const current = this.store.read(id)
      if (controller.signal.aborted || current.paused || current.rounds.at(-1)?.id !== roundId) return
      this.store.change(id, current.revision, r => {
        const reply = r.rounds.at(-1)!.replies.find(m => m.agent === agent)!
        if (result) Object.assign(reply, result, { state: 'done' })
        else reply.state = 'failed'
        logRoom(r, agent, result ? '已提交引用与结论' : '调用失败或引文无效，未重试', roundId)
      })
    })).then(() => {
      if (this.active.get(id) === controller) this.active.delete(id)
    })
    return { room: updated }
  }
}

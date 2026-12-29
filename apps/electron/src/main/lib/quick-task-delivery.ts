import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from '@gravitas/shared/utils/node'
import type { QuickTaskOpenSessionData } from '../../types/settings'
import { isQuickCommand } from '../../types/window-events'

type Receipt = { hash: string; state: 'pending' | 'accepted' | 'failed' }
type Active = { data: QuickTaskOpenSessionData; target?: string; id: string; receiver: number; finish: (accepted?: boolean) => void }

/** 一次只交接一个快速任务。接收确认只代表已进入指定会话，不代表模型成功。 */
export class QuickTaskDelivery {
  private active?: Active
  constructor(private root: string, private persisted: (data: QuickTaskOpenSessionData, target: string) => boolean, private timeout = 30000) {
    mkdirSync(root, { recursive: true })
  }

  private receipt(id: string) { return join(this.root, id + '.json') }
  private draft(mode: string) { return join(this.root, mode + '-draft.json') }
  private read(id: string): Receipt | undefined {
    const path = this.receipt(id)
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined
  }

  save(data: QuickTaskOpenSessionData) {
    if (!isQuickCommand(data, true)) throw Error('草稿无效')
    writeFileAtomic(this.draft(data.mode), JSON.stringify(data))
  }

  restore() {
    const drafts: QuickTaskOpenSessionData[] = []
    for (const mode of ['chat', 'agent']) {
      const file = this.draft(mode)
      if (!existsSync(file)) continue
      const data: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (!isQuickCommand(data, true) || data.mode !== mode) throw Error('草稿已损坏，保留原文件')
      if (this.read(data.commandId)?.state !== 'accepted') drafts.push(data)
    }
    return drafts
  }

  // 窗口只能报告目标，接收成功由主进程从会话文件独立核实。
  acknowledge(receiver: number, id: string, target: unknown) {
    const active = this.active
    if (!active || active.receiver !== receiver || active.id !== id || active.target) return
    if (target === false) return active.finish(false)
    if (typeof target !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(target)) return
    active.target = target
    const verify = () => {
      if (this.active !== active) return
      try {
        if (this.persisted(active.data, target)) return active.finish(true)
      } catch (error) {
        console.warn('[快速任务] 会话回读失败，保留待核对状态', error)
        return active.finish()
      }
      setTimeout(verify, 250)
    }
    verify()
  }

  async send(data: QuickTaskOpenSessionData, receiver: number | undefined, deliver: () => void) {
    if (!isQuickCommand(data)) throw Error('快速任务参数无效')
    const id = data.commandId
    const hash = createHash('sha256').update(JSON.stringify([data.mode, data.text, data.files ?? []])).digest('hex')
    const previous = this.read(id)
    if (previous && previous.hash !== hash) throw Error('快速任务编号与内容不符')
    if (previous?.state === 'accepted') return
    if (previous?.state === 'pending') throw Error('交接结果待核对，请先检查原会话，未重复发送')
    if (!receiver || this.active) throw Error('主窗口未就绪或正在交接，草稿已保留')
    this.save(data)
    const mark = (state: Receipt['state']) => writeFileAtomic(this.receipt(id), JSON.stringify({hash, state}))
    mark('pending')
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => finish(), this.timeout)
      const finish = (accepted?: boolean) => {
        clearTimeout(timer)
        this.active = undefined
        try {
          if (accepted !== undefined) mark(accepted ? 'accepted' : 'failed')
          if (accepted) resolve()
          else reject(Error(accepted === false ? '主窗口未接收，草稿已保留' : '交接未确认，请核对原会话，勿重复发送'))
        } catch (error) { reject(error) }
      }
      this.active = { data, id, receiver, finish }
      try { deliver() } catch { finish(false) }
    })
  }
}

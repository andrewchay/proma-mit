import { catalog, videoOptions, type VideoProvider } from './catalog.ts'
import { directionModels } from './kling.ts'
import { googleModels } from './google.ts'
import { runwayModels } from './runway.ts'
import type { AssetKind } from './assets.ts'

export interface EnabledMediaChannel {
  channelId: string
  provider: string
  enabled: boolean
  models: readonly string[]
}
interface MediaFilter {
  kind?: AssetKind
  localOnly?: boolean
  automatic?: boolean
}
interface Entry {
  provider: string
  model: string
  operation: string
  kind: AssetKind
  local: boolean
  options?: ReturnType<typeof videoOptions>
}

export function legacyVideoProvider(engine: string): VideoProvider | undefined {
  if (engine === 'minimax-h3') return 'minimax'
  if (engine === 'seedance') return 'seedance'
  return undefined
}
function entries() {
  const all: Entry[] = []
  for (const provider of Object.keys(catalog) as VideoProvider[]) {
    const cap = catalog[provider]
    for (const operation of cap.modes) {
      const entry = {
        provider,
        model: cap.model,
        operation,
        kind: 'video' as const,
        local: false,
        options: videoOptions(provider, operation),
      }
      all.push(entry)
      if (provider === 'happywan') all.push({ ...entry, provider: 'happywan-token' })
    }
  }
  for (const [operation, model] of Object.entries(directionModels))
    all.push({ provider: 'kling', model, operation, kind: 'video', local: false })
  for (const [operation, info] of Object.entries(runwayModels))
    all.push({ provider: 'runway', operation, ...info, local: false })
  for (const operation of ['generate', 'revise'])
    all.push({ provider: 'google-omni', operation, model: googleModels.omni, local: false, kind: 'video' })
  for (const operation of ['text', 'frames'])
    all.push({ provider: 'google-veo', operation, model: googleModels.veo, local: false, kind: 'video' })
  for (const model of ['wan', 'ltx'])
    all.push({ provider: 'comfy', model, operation: 'workflow', local: true, kind: 'video' })
  return all
}

// 渲染端和工具端只接收已开通能力投影。未知渠道不回退，禁止把原渠道对象直接展开。
export function listMediaModels(channels: readonly EnabledMediaChannel[], filter: MediaFilter = {}) {
  const ids = new Set<string>()
  for (const { channelId } of channels) {
    if (
      typeof channelId !== 'string' ||
      !channelId.trim() ||
      channelId.trim() !== channelId ||
      ids.has(channelId)
    )
      throw new Error('渠道标识缺失或重复')
    ids.add(channelId)
  }
  const available = entries()
  return channels.flatMap(({ channelId, provider, models, enabled }) => {
    if (enabled !== true || !Array.isArray(models)) return []
    if (filter.automatic && provider === 'happywan-token') return []
    return available
      .filter(
        (e) =>
          e.provider === provider &&
          models.includes(e.model) &&
          (!filter.kind || filter.kind === e.kind) &&
          (!filter.localOnly || e.local),
      )
      .map((e) => ({ ...structuredClone(e), channelId }))
  })
}

interface Rate {
  unit: string
  version: string
  expiresAt: number
  perOutputSecond: number
  perInputSecond: number
  perJob: number
}
interface Usage {
  inputMs: number
  outputMs: number
  copies: number
}
function natural(v: number) {
  return Number.isSafeInteger(v) && v >= 0
}
// 费率由调用方按渠道、模型、规格选定，金额统一以指定最小单位计。试算不产生占额。
export function quoteMedia(rate: Rate | undefined, usage: Usage, now: number) {
  const unknown = { status: 'unknown' } as const
  if (
    !rate ||
    !rate.unit?.trim() ||
    !rate.version?.trim() ||
    !natural(now) ||
    !natural(rate.expiresAt) ||
    rate.expiresAt <= now
  )
    return unknown
  if (
    ![rate.perJob, rate.perInputSecond, rate.perOutputSecond, usage.copies].every(natural) ||
    !usage.copies ||
    ![usage.inputMs, usage.outputMs].every(natural)
  )
    return unknown
  const milli =
    BigInt(rate.perJob) * 1000n +
    BigInt(usage.inputMs) * BigInt(rate.perInputSecond) +
    BigInt(usage.outputMs) * BigInt(rate.perOutputSecond)
  // 单次合计后向上取整，不让浮点误差改变报价。
  const amount = Number(((milli + 999n) / 1000n) * BigInt(usage.copies))
  if (!natural(amount)) return unknown
  return { status: 'estimated', unit: rate.unit, version: rate.version, amount } as const
}

export interface MediaRun {
  id: string
  brief: string
  model: string
  source: 'real' | 'mock'
  accepted: boolean
  cost: number | null
  unit: string
  elapsedMs: number
  manualMs: number
}
interface Sample {
  model: string
  attempts: number
  accepted: number
  cost: number | null
  unit: string
  elapsedMs: number
  manualMs: number
}
// 只按调用方指定的同版本简报汇总，保留失败及未知费用，不产生模型排名或路由决策。
export function compareMediaRuns(runs: readonly MediaRun[]) {
  const seen = new Set<string>()
  const groups = new Map<string, Sample>()
  for (const r of runs) {
    if (
      !r.id?.trim() ||
      seen.has(r.id) ||
      !r.brief?.trim() ||
      !r.unit?.trim() ||
      !r.model?.trim() ||
      r.brief !== runs[0]?.brief ||
      r.unit !== runs[0]?.unit ||
      r.source !== 'real' ||
      typeof r.accepted !== 'boolean' ||
      !natural(r.elapsedMs) ||
      !natural(r.manualMs) ||
      (r.cost !== null && !natural(r.cost))
    )
      throw new Error('样本重复、缺失或不可比')
    seen.add(r.id)
    const row = groups.get(r.model) ?? {
      model: r.model,
      attempts: 0,
      accepted: 0,
      cost: 0,
      unit: r.unit,
      elapsedMs: 0,
      manualMs: 0,
    }
    row.attempts++
    if (r.accepted) row.accepted++
    row.cost = row.cost === null || r.cost === null ? null : row.cost + r.cost
    row.elapsedMs += r.elapsedMs
    row.manualMs += r.manualMs
    if (!natural(row.manualMs) || !natural(row.elapsedMs) || (row.cost !== null && !natural(row.cost)))
      throw new Error('累计值超限')
    groups.set(r.model, row)
  }
  return [...groups.values()]
}

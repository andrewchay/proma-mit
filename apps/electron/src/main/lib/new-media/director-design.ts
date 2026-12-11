import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { NewMediaContentDraft, WechatBodyImage } from '@gravitas/shared'
import { getNewMediaDir } from '../config-paths'
import { getNewMediaRecord, listNewMediaRecords, putNewMediaRecord, putNewMediaRecords } from './new-media-sqlite-store'
import { getDirectorPlan } from './director-workflow'
import { renderDirectorSvg, validateDirectorSvg } from './director-design-renderer'
import { withDirectorDraftLock } from './director-draft-lock'
import type { ToolContext } from '../agent-runtime/types'
import { assertDirectorToolActive } from './director-tool-gate'

/**
 * 设计素材角色。
 *
 * cover：公众号封面（900×383）/ 小红书封面（1080×1440）
 * body：正文配图，尺寸见 BODY_IMAGE_DIMENSIONS
 */
type DirectorDesignRole = 'cover' | 'body'

interface DirectorDesignAsset {
  id: string
  draftId: string
  planId: string
  version: number
  /** 旧记录没有该字段，按 cover 处理。 */
  role?: DirectorDesignRole
  /** 正文配图序号，对应正文里的 nm-img:N；cover 无此字段。 */
  bodyIndex?: number
  pngSha256: string
  svgSha256?: string
  createdAt: number
}

interface DirectorDraft { id: string; directorPlanId?: string }
const ASSET_KIND = 'director-design-asset'
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

/**
 * 正文配图尺寸。
 *
 * 900 宽与封面一致，高度取 16:9。选这个比例是因为公众号正文栏宽固定，
 * 900px 在手机上恰好满宽且不触发额外压缩；同时留足高度避免裁切。
 */
const BODY_IMAGE_DIMENSIONS = { width: 900, height: 506 } as const

function dimensionsFor(plan: { channel: string }, role: DirectorDesignRole): { width: number; height: number } | undefined {
  if (role === 'body') return BODY_IMAGE_DIMENSIONS
  if (plan.channel === 'douyin') return { width: 1080, height: 1920 }
  // 公众号封面 900×383；小红书用渲染器默认尺寸（不传参数）。
  return plan.channel === 'wechat-official-account' ? { width: 900, height: 383 } : undefined
}

function assetPath(id: string, extension: 'png' | 'svg'): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new Error('设计素材标识无效')
  return join(getNewMediaDir(), 'director-assets', `${id}.${extension}`)
}

/** 封面保存入口（保持原签名，现有调用方不受影响）。 */
export async function saveDirectorDesign(draftId: string, svg: string, render = renderDirectorSvg, ctx?: ToolContext): Promise<DirectorDesignAsset> {
  return withDirectorDraftLock(draftId, () => saveDirectorDesignLocked(draftId, svg, { role: 'cover' }, render, ctx))
}

/**
 * 正文配图保存入口。
 *
 * 与封面分开版本序列：正文图可以有多张，各自按 bodyIndex 独立编号；
 * 混在一起会让「最新版本」既可能是封面也可能是配图，取图时无从判断。
 */
export async function saveDirectorBodyImage(
  draftId: string,
  bodyIndex: number,
  svg: string,
  render = renderDirectorSvg,
  ctx?: ToolContext,
): Promise<DirectorDesignAsset> {
  if (!Number.isInteger(bodyIndex) || bodyIndex < 1) throw new Error('正文图片序号必须是从 1 开始的整数')
  return withDirectorDraftLock(draftId, () => saveDirectorDesignLocked(draftId, svg, { role: 'body', bodyIndex }, render, ctx))
}

async function saveDirectorDesignLocked(
  draftId: string,
  svg: string,
  target: { role: DirectorDesignRole; bodyIndex?: number },
  render: typeof renderDirectorSvg,
  ctx?: ToolContext,
): Promise<DirectorDesignAsset> {
  if (ctx) assertDirectorToolActive(ctx)
  const draft = await getNewMediaRecord<DirectorDraft>('content-draft', draftId)
  if (!draft?.directorPlanId) throw new Error('该草稿不属于总监方案')
  const plan = await getDirectorPlan(draft.directorPlanId)
  if (plan.status !== 'confirmed' || !['xiaohongshu', 'wechat-official-account', 'douyin'].includes(plan.channel)) throw new Error('请先确认对应渠道方案')
  if (target.role === 'body' && plan.channel !== 'wechat-official-account') throw new Error('只有公众号草稿支持正文配图')
  await assertDraftAssetsEditable(draftId)
  validateDirectorSvg(svg)
  const dimensions = dimensionsFor(plan, target.role)
  const png = dimensions ? await render(svg, dimensions) : await render(svg)
  if (ctx) assertDirectorToolActive(ctx)
  if (png.length > 10_000_000 || png.length < 8 || !png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error('设计渲染未返回有效 PNG')
  const id = randomUUID()
  const current = target.role === 'body'
    ? await getLatestDirectorBodyImage(draftId, target.bodyIndex ?? 0)
    : await getLatestDirectorDesign(draftId)
  if (ctx) assertDirectorToolActive(ctx)
  const asset: DirectorDesignAsset = {
    id,
    draftId,
    planId: plan.id,
    version: (current?.version ?? 0) + 1,
    role: target.role,
    ...(target.bodyIndex === undefined ? {} : { bodyIndex: target.bodyIndex }),
    pngSha256: sha256(png),
    svgSha256: sha256(Buffer.from(svg)),
    createdAt: Date.now(),
  }
  mkdirSync(join(getNewMediaDir(), 'director-assets'), { recursive: true })
  let wrotePng = false
  let wroteSvg = false
  let recordWriteAttempted = false
  try {
    writeFileSync(assetPath(id, 'png'), png, { flag: 'wx', mode: 0o600 })
    wrotePng = true
    writeFileSync(assetPath(id, 'svg'), svg, { flag: 'wx', mode: 0o600 })
    wroteSvg = true
    if (ctx) assertDirectorToolActive(ctx)
    // SQLite 原子写可能在替换数据库后同步目录失败；此时记录是否落盘未知，必须保留素材。
    recordWriteAttempted = true
    return await putNewMediaRecord(ASSET_KIND, asset, ctx ? () => assertDirectorToolActive(ctx) : undefined)
  } catch (error) {
    if (!recordWriteAttempted && wrotePng) rmSync(assetPath(id, 'png'), { force: true })
    if (!recordWriteAttempted && wroteSvg) rmSync(assetPath(id, 'svg'), { force: true })
    throw error
  }
}

async function assertDraftAssetsEditable(draftId: string): Promise<void> {
  const handoffs = await listNewMediaRecords<{ draftId: string }>('xiaohongshu-handoff')
  if (handoffs.some(handoff => handoff.draftId === draftId)) throw new Error('草稿已准备交接；修改设计请新建草稿')
  const syncs = await listNewMediaRecords<{ draftId: string }>('wechat-director-sync')
  if (syncs.some(sync => sync.draftId === draftId)) throw new Error('草稿已开始同步；修改设计请新建草稿')
}

export async function saveDirectorRasterImage(
  draftId: string,
  target: { role: DirectorDesignRole; bodyIndex?: number; alt?: string },
  png: Buffer,
  assertCurrent: () => Promise<void>,
): Promise<DirectorDesignAsset> {
  return withDirectorDraftLock(draftId, async () => {
    await assertCurrent()
    const draft = await getNewMediaRecord<NewMediaContentDraft>('content-draft', draftId)
    if (!draft?.directorPlanId) throw new Error('该草稿不属于总监方案')
    const plan = await getDirectorPlan(draft.directorPlanId)
    if (plan.status !== 'confirmed') throw new Error('制作方案未确认')
    await assertDraftAssetsEditable(draftId)
    if (!png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || png.length > 10_000_000) {
      throw new Error('配图必须是有效的 PNG，且小于 10 MB')
    }
    const bodyIndex = target.bodyIndex
    const current = bodyIndex === undefined
      ? await getLatestDirectorDesign(draftId)
      : await getLatestDirectorBodyImage(draftId, bodyIndex)
    const id = randomUUID()
    const asset: DirectorDesignAsset = {
      id, draftId, planId: plan.id, role: target.role, bodyIndex,
      version: (current?.version ?? 0) + 1, pngSha256: sha256(png), createdAt: Date.now(),
    }
    const records: Array<{ kind: string; value: { id: string } }> = [{ kind: ASSET_KIND, value: asset }]
    const wechatCopy = draft.platformCopies['wechat-official-account']
    if (bodyIndex !== undefined && wechatCopy) {
      const image: WechatBodyImage = {
        index: bodyIndex, source: 'generated', alt: target.alt ?? '',
        localPath: assetPath(id, 'png'), generatedByModel: 'gpt-image-2',
      }
      const placeholder = '![]' + '(nm-img:' + bodyIndex + ')'
      const body = wechatCopy.body.includes('(nm-img:' + bodyIndex + ')')
        ? wechatCopy.body : wechatCopy.body + '\n\n' + placeholder
      const updated: NewMediaContentDraft = {
        ...draft,
        platformCopies: { ...draft.platformCopies, 'wechat-official-account': { ...wechatCopy, body } },
        bodyImages: [...(draft.bodyImages ?? []).filter(item => item.index !== bodyIndex), image].sort((left, right) => left.index - right.index),
      }
      records.push({ kind: 'content-draft', value: updated })
    }
    mkdirSync(join(getNewMediaDir(), 'director-assets'), { recursive: true })
    writeFileSync(assetPath(id, 'png'), png, { flag: 'wx', mode: 0o600 })
    await putNewMediaRecords(records)
    return asset
  })
}

/** 最新封面。旧记录没有 role 字段，按封面处理以保持向后兼容。 */
export async function getLatestDirectorDesign(draftId: string): Promise<DirectorDesignAsset | undefined> {
  return (await listNewMediaRecords<DirectorDesignAsset>(ASSET_KIND))
    .filter(asset => asset.draftId === draftId && (asset.role ?? 'cover') === 'cover')
    .sort((a, b) => (b.version ?? 0) - (a.version ?? 0) || b.createdAt - a.createdAt)[0]
}

/** 指定序号的正文配图最新版本。 */
export async function getLatestDirectorBodyImage(draftId: string, bodyIndex: number): Promise<DirectorDesignAsset | undefined> {
  return (await listNewMediaRecords<DirectorDesignAsset>(ASSET_KIND))
    .filter(asset => asset.draftId === draftId && asset.role === 'body' && asset.bodyIndex === bodyIndex)
    .sort((a, b) => (b.version ?? 0) - (a.version ?? 0) || b.createdAt - a.createdAt)[0]
}

/** 列出草稿的全部正文配图（每序号取最新一版），按序号升序。 */
export async function listDirectorBodyImages(draftId: string): Promise<DirectorDesignAsset[]> {
  const latest = new Map<number, DirectorDesignAsset>()
  for (const asset of await listNewMediaRecords<DirectorDesignAsset>(ASSET_KIND)) {
    if (asset.draftId !== draftId || asset.role !== 'body' || asset.bodyIndex === undefined) continue
    const existing = latest.get(asset.bodyIndex)
    if (!existing || (asset.version ?? 0) > (existing.version ?? 0)) latest.set(asset.bodyIndex, asset)
  }
  return [...latest.values()].sort((left, right) => (left.bodyIndex ?? 0) - (right.bodyIndex ?? 0))
}

/** 把正文配图物化为 WechatBodyImage 清单；同步阶段可直接使用。 */
export async function materializeBodyImages(draftId: string): Promise<WechatBodyImage[]> {
  const assets = await listDirectorBodyImages(draftId)
  return assets.map((asset) => ({
    index: asset.bodyIndex ?? 0,
    source: 'generated' as const,
    alt: '',
    localPath: assetPath(asset.id, 'png'),
    generatedByModel: 'director-designer',
  }))
}

export async function readDirectorDesign(assetId: string): Promise<{ asset: DirectorDesignAsset; png: Buffer; svg: Buffer }> {
  const asset = await getNewMediaRecord<DirectorDesignAsset>(ASSET_KIND, assetId)
  if (!asset) throw new Error('设计素材不存在')
  const png = readFileSync(assetPath(asset.id, 'png'))
  const svg = asset.svgSha256 ? readFileSync(assetPath(asset.id, 'svg')) : Buffer.alloc(0)
  if (sha256(png) !== asset.pngSha256 || (asset.svgSha256 && sha256(svg) !== asset.svgSha256)) throw new Error('设计素材已变更或损坏，请重新制作')
  return { asset, png, svg }
}

export async function getDirectorDesignPreview(draftId: string): Promise<{ assetId: string; dataUrl: string } | null> {
  const asset = await getLatestDirectorDesign(draftId)
  if (!asset) return null
  const { png } = await readDirectorDesign(asset.id)
  return { assetId: asset.id, dataUrl: `data:image/png;base64,${png.toString('base64')}` }
}

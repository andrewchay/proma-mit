/**
 * 公众号正文图片上传。
 *
 * 为什么单独成模块：正文图走 `media/uploadimg`（inline），与封面走的永久素材
 * 是两套限制；同步主流程只应该关心「拿到 URL 映射」，不该堆满图片细节。
 *
 * 关键约束（来自平台文档快照，见 WECHAT_MEDIA_LIMITS）：
 * - inline 模式单图上限 1MB，比封面（10MB）小一个量级，必须在出网前拦住；
 * - inline 返回的是 url 而不是 media_id，因此图片不能进素材库复用；
 * - 顺序即顺序：正文占位 nm-img:N 必须按序对应，任何一张失败都整体中止，
 *   否则会出现「图 A 的内容配了图 B 的位」这种静默错位。
 */
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import type { WechatBodyImage } from '@gravitas/shared'
import { ensureWechatMedia, precheckWechatMedia } from './adapters/wechat-direct-media-service'

/** inline 模式单图上限；与 WECHAT_MEDIA_LIMITS.image.inline.maxBytes 保持一致。 */
const INLINE_MAX_BYTES = 1024 * 1024

export interface BodyImageUploadContext {
  credentialRef: string
  accountId: string
  /** 请求前检查（账号撤权、会话取消）；抛错即中止且不重试。 */
  beforeRequest?: () => void
  /** 注入点，便于测试不出网。 */
  upload?: typeof ensureWechatMedia
}

export interface BodyImageUploadResult {
  /** 序号 → 平台可访问 URL。 */
  urls: Map<number, string>
  /** 每张图的失败原因；为空表示全部成功。 */
  failures: Array<{ index: number; reason: string }>
}

/** 出网前的本地预检：只读文件头与大小，不发起任何请求。 */
async function precheckLocalImage(image: WechatBodyImage): Promise<{ bytes: Buffer; fileName: string } | { reason: string }> {
  if (!image.localPath) return { reason: `第 ${image.index} 张图片缺少本地路径` }
  let bytes: Buffer
  try {
    bytes = await readFile(image.localPath)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return { reason: code === 'ENOENT' ? `图片不存在：${image.localPath}` : `无法读取图片：${image.localPath}` }
  }
  if (bytes.byteLength > INLINE_MAX_BYTES) {
    return { reason: `图片 ${(bytes.byteLength / 1024 / 1024).toFixed(2)}MB 超过正文图 1MB 上限：${basename(image.localPath)}` }
  }
  const check = precheckWechatMedia({ fileName: basename(image.localPath), bytes, type: 'image', mode: 'inline' })
  if (!check.ok) return { reason: `图片不符合平台要求（${basename(image.localPath)}）：${check.problems.join('；')}` }
  return { bytes, fileName: basename(image.localPath) }
}

/**
 * 逐张上传正文图片。
 *
 * 全部成功才返回 urls；任一失败返回 failures 供调用方中止整个同步。
 * 不用 Promise.all：平台对并发上传有频控，且失败时要能说清是哪一张。
 */
export async function uploadBodyImages(
  images: readonly WechatBodyImage[],
  context: BodyImageUploadContext,
): Promise<BodyImageUploadResult> {
  const urls = new Map<number, string>()
  const failures: Array<{ index: number; reason: string }> = []
  if (images.length === 0) return { urls, failures }

  // 先整体预检：任何一个本地文件不合格就完全不发请求，避免上传到一半失败。
  const prepared: Array<{ image: WechatBodyImage; bytes: Buffer; fileName: string }> = []
  for (const image of images) {
    const checked = await precheckLocalImage(image)
    if ('reason' in checked) {
      failures.push({ index: image.index, reason: checked.reason })
      continue
    }
    prepared.push({ image, bytes: checked.bytes, fileName: checked.fileName })
  }
  if (failures.length > 0) return { urls, failures }

  for (const { image, bytes, fileName } of prepared) {
    context.beforeRequest?.()
    try {
      const uploaded = await (context.upload ?? ensureWechatMedia)({
        credentialRef: context.credentialRef,
        accountId: context.accountId,
        fileName,
        bytes,
        type: 'image',
        mode: 'inline',
        // 正文图来源必须登记，否则发布时的 provenance 检查会阻断整个草稿。
        provenance: image.source === 'generated'
          ? { kind: 'generated', model: image.generatedByModel ?? 'director-designer', labelApplied: true }
          : { kind: 'uploaded', uploadedBy: 'local-user' },
        dependencies: context.beforeRequest ? { beforeRequest: context.beforeRequest } : {},
      })
      // inline 模式返回 url；没有 url 说明平台响应异常，不能静默跳过。
      const url = uploaded.asset.currentUrl
      if (!url) throw new Error('平台未返回图片 URL')
      urls.set(image.index, url)
    } catch (error) {
      failures.push({ index: image.index, reason: error instanceof Error ? error.message : String(error) })
      // 已上传的图无法撤回，但后续图片不再继续，让用户修好后整体重试。
      break
    }
  }
  return { urls, failures }
}

/** 把失败列表格式化成可读错误；成功时返回空字符串。 */
export function describeBodyImageFailures(failures: ReadonlyArray<{ index: number; reason: string }>): string {
  if (failures.length === 0) return ''
  return failures.map((failure) => `第 ${failure.index} 张：${failure.reason}`).join('；')
}

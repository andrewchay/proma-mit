import type { ToolResult } from '@gravitas/core'
import type { ToolContext } from '../types'
import { assertOwnerToolGate, formatToolError, guardOwnerTool } from './tool-utils'
import { assertPlainObject, requireFiniteNumber, requireId, requireRichText } from '../../new-media/new-media-ipc-validation'

export const EDITORIAL_SEEDANCE_TOOL_NAME = 'GenerateEditorialSeedanceVideo'
export const EDITORIAL_SEEDANCE_DESCRIPTION = '使用已保存的当前抖音分镜和指定 Seedance 渠道制作成片。使用工作台复制的选题与版本，以及渠道目录返回的渠道字段。新生成需要用户确认外发和费用，成片保存到工作台。只返工一镜时同时提供 baseAssetId、shotNumber 和 visual，保留原字幕。'

const approve = '授权外发并生成'
const decline = '暂不生成'

async function execute(input: unknown, ctx: ToolContext): Promise<ToolResult> {
  const { onAskUser, abortSignal } = ctx
  if (!onAskUser || !abortSignal) {
    return { toolCallId: '', content: 'Seedance 制作需要可接收人工确认的活动 Agent 会话', isError: true }
  }
  const assertAccess = () => {
    abortSignal.throwIfAborted()
    assertOwnerToolGate(ctx, EDITORIAL_SEEDANCE_TOOL_NAME, {})
    if (ctx.permissionMode === 'plan' || ctx.planModeEntered) throw new Error('请退出计划模式后再制作视频')
    if (ctx.permissionMode === 'safe') throw new Error('安全模式仅允许查询视频渠道，请切换到允许制作的模式')
  }

  try {
    assertAccess()
    const args = assertPlainObject(input, 'Seedance 制作请求')
    const reference = {
      topicId: requireId(args.topicId, '选题'),
      platform: 'douyin' as const,
      fingerprint: requireId(args.fingerprint, '成稿版本'),
    }
    if (args.subtitle !== undefined || args.revision !== undefined || args.shotIndex !== undefined) {
      throw new Error('单镜制作请使用原成片、镜号和新画面，字幕在工作台核对')
    }
    const channelId = requireId(args.channelId, '视频渠道')
    const channelUpdatedAt = requireFiniteNumber(args.channelUpdatedAt, '视频渠道版本', { min: 1 })
    const model = requireRichText(args.model, '视频模型', 256)
    const { listEditorialVideoOptions } = await import('../../marketing/video/video-catalog-service')
    const selection = listEditorialVideoOptions().find(option => option.engine === 'seedance' && option.channelId === channelId
      && option.model === model && option.channelUpdatedAt === channelUpdatedAt)
    if (!selection) throw new Error('Seedance 渠道或模型已失效，请重新查询视频目录')

    const { requireEditorialVersion } = await import('../../new-media/editorial-topics')
    const copy = await requireEditorialVersion(reference)
    const revise = args.baseAssetId !== undefined || args.shotNumber !== undefined || args.visual !== undefined
    const revision = revise ? {
      index: requireFiniteNumber(args.shotNumber, '镜头序号', { min: 1, max: copy.videoShotCount ?? 0 }) - 1,
      visual: requireRichText(args.visual, '新画面', 1500),
    } : undefined
    if (revision && (!Number.isInteger(revision.index) || requireId(args.baseAssetId, '原成片') !== copy.videoAssetId)) {
      throw new Error('原成片或镜头序号已失效，请从当前成片重新复制返工指令')
    }
    const { generateEditorialVideo } = await import('../../new-media/editorial-media')
    assertAccess()
    const assetId = await generateEditorialVideo(reference, selection, revision, {
      assertAccess,
      signal: abortSignal,
      isRevoked: () => abortSignal.aborted,
      confirm: async ({ origin, shotCount, additionalFen, committedFen, limitFen }) => {
        assertAccess()
        const yuan = (fen: number) => (fen / 100).toFixed(2)
        const question = [
          '允许向 ' + origin + ' 外发该抖音分镜的提示词？',
          '选题 ' + reference.topicId + ' · 版本 ' + reference.fingerprint,
          revision ? '原成片 ' + copy.videoAssetId + ' · 仅重做第 ' + (revision.index + 1) + ' 镜，保留字幕。新画面 ' + JSON.stringify(revision.visual) : '制作全部镜头',
          selection.label + ' · ' + model + ' · ' + shotCount + ' 个镜头',
          '已有预留 ¥' + yuan(committedFen) + '，新增预留 ¥' + yuan(additionalFen) + '，作业上限 ¥' + yuan(limitFen) + '。',
          '文生视频，实际费用待账单核对。',
        ].join('\n')
        const result = await onAskUser({ questions: [{
          header: '确认 Seedance 制作', question, multiSelect: false,
          options: [
            { label: decline, description: '结束本次确认' },
            { label: approve, description: '允许发送当前分镜提示词，并按所示金额预留' },
          ],
        }] }, abortSignal)
        assertAccess()
        return result.behavior === 'allow' && (result.answers[question] ?? result.answers['0']) === approve
      },
    })
    return {
      toolCallId: '',
      content: JSON.stringify({
        status: 'ready-for-review', topicId: reference.topicId, draftId: copy.draftId, assetId,
        message: '成片已保存到新媒体选题工作台，可在抖音成稿里预览和审阅。',
      }),
    }
  } catch (error) {
    return { toolCallId: '', content: formatToolError(error), isError: true }
  }
}

export const editorialSeedanceTool = {
  name: EDITORIAL_SEEDANCE_TOOL_NAME,
  description: EDITORIAL_SEEDANCE_DESCRIPTION,
  parameters: {
    type: 'object' as const,
    properties: {
      baseAssetId: { type: 'string' as const, description: '单镜返工时的当前成片 ID' },
      shotNumber: { type: 'number' as const, description: '单镜返工序号，从 1 开始' },
      visual: { type: 'string' as const, description: '返工镜头的新画面描述' },
      topicId: { type: 'string' as const, description: '工作台复制的选题 ID' },
      fingerprint: { type: 'string' as const, description: '工作台复制的成稿版本' },
      channelId: { type: 'string' as const, description: '视频目录返回的 Seedance 渠道 ID' },
      channelUpdatedAt: { type: 'number' as const, description: '视频目录返回的渠道配置版本' },
      model: { type: 'string' as const, description: '视频目录返回的 Seedance 模型 ID' },
    },
    required: ['topicId', 'fingerprint', 'channelId', 'channelUpdatedAt', 'model'],
  },
  execute: guardOwnerTool(EDITORIAL_SEEDANCE_TOOL_NAME, execute),
}

import { guardOwnerTool } from './tool-utils'

export const VIDEO_CATALOG_TOOL_NAME = 'ListEditorialVideoOptions'
export const VIDEO_CATALOG_DESCRIPTION = '列出新媒体工作台当前可选的视频渠道和模型。结果来自本机配置，未核验账户权益，不会发起生成。'

export const videoCatalogTool = {
  name: VIDEO_CATALOG_TOOL_NAME,
  description: VIDEO_CATALOG_DESCRIPTION,
  parameters: { type: 'object' as const, properties: {} },
  execute: guardOwnerTool(VIDEO_CATALOG_TOOL_NAME, async () => {
    const { listEditorialVideoOptions } = await import('../../marketing/video/video-catalog-service')
    return { toolCallId: '', content: JSON.stringify(listEditorialVideoOptions()) }
  }),
}

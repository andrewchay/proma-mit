import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { getMarketingPluginDir } from '../marketing-skills-sync'
import { directoryAllowed } from './official-registry'

export function officialWorkspacePlugins(slug: string): Array<{ type: 'local'; path: string }> {
  const path = getMarketingPluginDir(slug)
  if (!existsSync(join(path, 'skills')) || !directoryAllowed('marketing', 'shared')) return []
  return [{ type: 'local', path }]
}

export async function addOfficialCatalog(sdk: typeof import('@anthropic-ai/claude-agent-sdk'),
  mcpServers: Record<string, Record<string, unknown>>) {
  if (!mcpServers.gravitas_media_catalog) {
    try {
      const { VIDEO_CATALOG_DESCRIPTION, VIDEO_CATALOG_TOOL_NAME } = await import('../agent-runtime/tool-impls/video-catalog-tool')
      mcpServers.gravitas_media_catalog = sdk.createSdkMcpServer({
        name: 'gravitas_media_catalog',
        version: '1.0.0',
        tools: [sdk.tool(VIDEO_CATALOG_TOOL_NAME, VIDEO_CATALOG_DESCRIPTION, {}, async () => {
          const { listEditorialVideoOptions } = await import('../marketing/video/video-catalog-service')
          return { content: [{ type: 'text' as const, text: JSON.stringify(listEditorialVideoOptions()) }] }
        }, { annotations: { readOnlyHint: true } })],
      }) as unknown as Record<string, unknown>
    } catch (error) {
      console.warn('[Agent 编排] 视频目录工具注册失败:', error)
    }
  }
}

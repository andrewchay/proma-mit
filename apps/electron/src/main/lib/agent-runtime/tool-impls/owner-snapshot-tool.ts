import type { RuntimeToolDefinition } from '../types'
import { ownerDevelopmentArtifactFromPrompt, ownerSnapshotSessionDirectory, readOwnerPagedSnapshot } from '../../project-owner-development-artifact'
import { READ_OWNER_SNAPSHOT_TOOL, readOwnerSnapshotPage, recordOwnerSnapshotRange } from '../../project-owner-snapshot-pages'
import { getAgentExecution } from '../../project-sqlite-store'
import { formatToolError } from './tool-utils'

export const ownerSnapshotTool: RuntimeToolDefinition = {
  name: READ_OWNER_SNAPSHOT_TOOL,
  description: '只读当前独立评审绑定的代码快照。一页最多 4000 字符，行和列从 1 开始，按 next 继续。before 为变更前，after 为变更后。提供 query 时在指定文件中搜索精确文本，只返回位置；随后可按该位置读取正文。',
  parameters: {
    type: 'object',
    properties: {
      fileId: { type: 'string' },
      side: { type: 'string', enum: ['before', 'after'] },
      line: { type: 'integer' },
      column: { type: 'integer' },
      query: { type: 'string' },
    },
    required: ['fileId'],
  },
  async execute(input, ctx) {
    try {
      const gates = require('../../project-owner-execution-gates') as typeof import('../../project-owner-execution-gates')
      gates.assertBoundToolSession(ctx)
      ctx.abortSignal?.throwIfAborted()
      gates.assertToolAllowedForSessionPurpose(ctx.sessionId, READ_OWNER_SNAPSHOT_TOOL)
      const context = gates.resolveOwnerExecutionGateSession(ctx.sessionId)
      const execution = context.kind === 'owner_business' && context.reviewer ? getAgentExecution(context.executionId) : null
      const artifact = execution && ownerDevelopmentArtifactFromPrompt(execution.prompt ?? '')
      if (!execution || !artifact?.snapshotBodySha256) throw new Error('当前会话缺少可分段读取的冻结快照')
      const { files } = readOwnerPagedSnapshot(artifact)
      const page = readOwnerSnapshotPage(files, input)
      const result = JSON.stringify({ snapshotHash: artifact.contentHash, ...page.result })
      if (page.range) recordOwnerSnapshotRange(ownerSnapshotSessionDirectory(ctx.sessionId), execution.id, artifact.snapshotBodySha256, page.range)
      return { toolCallId: '', content: result }
    } catch (error) {
      return { toolCallId: '', content: formatToolError(error), isError: true }
    }
  },
}

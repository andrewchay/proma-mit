/**
 * Write 工具实现
 *
 * 将内容写入指定文件，若文件所在目录不存在则自动创建。
 */

import { writeFileSync, mkdirSync, existsSync, openSync, closeSync, fstatSync, ftruncateSync, constants, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { ToolResult } from '@gravitas/core'
import type { ToolContext } from '../types.ts'
import { resolveToolPath, assertDescriptorMatchesStat, formatToolError, requiresOwnerToolGate } from './tool-utils.ts'

export interface WriteToolInput {
  file_path: string
  content: string
}

export const WRITE_TOOL_NAME = 'Write'

export function createWriteToolDefinition() {
  return {
    name: WRITE_TOOL_NAME,
    description: '将内容写入指定文件。若文件已存在则覆盖；若目录不存在则自动创建。',
    parameters: {
      type: 'object' as const,
      properties: {
        file_path: {
          type: 'string',
          description: '要写入的文件路径，相对于当前工作目录',
        },
        content: {
          type: 'string',
          description: '要写入的文件内容',
        },
      },
      required: ['file_path', 'content'],
    },
  }
}

export async function executeWriteTool(input: unknown, ctx: ToolContext): Promise<ToolResult> {
  const params = input as WriteToolInput
  const { path, error: pathError } = resolveToolPath(params.file_path, ctx.cwd)
  if (pathError) {
    return { toolCallId: '', content: pathError, isError: true }
  }

  let mutation: import('../file-mutation-journal').FileMutationHandle | undefined
  let settle: typeof import('../file-mutation-journal').settleFileMutation | undefined
  try {
    let exclusiveCreate = false
    let ownerGated = false
    const gates = require('../../project-owner-execution-gates') as typeof import('../../project-owner-execution-gates')
    gates.assertBoundToolSession(ctx)
    if (requiresOwnerToolGate(ctx.sessionId, ctx.ownerWorkspaceWrite)) {
      ownerGated = true
      const toolInput = input as Record<string, unknown>
      gates.assertOwnerToolWorkingDirectory(ctx.sessionId, ctx.cwd)
      gates.assertToolAllowedForSessionPurpose(ctx.sessionId, 'Write', toolInput)
      const autoAllowed = gates.isOwnerAutoAllowedWorkspaceWrite(ctx.sessionId, 'Write', toolInput)
      exclusiveCreate = autoAllowed && !gates.isOwnerAutoAllowedExistingWorkspaceWrite(ctx.sessionId, toolInput)
      if (!autoAllowed) {
        const { consumeApprovedOwnerAction } = require('../../project-owner-action-approval') as typeof import('../../project-owner-action-approval')
        if (!consumeApprovedOwnerAction(ctx.sessionId, { toolName: 'Write', toolInput })) throw new Error('Owner动作批准已使用或失效，请重新审批')
      }
    }
    const dir = dirname(path)
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true })
    }
    if (ownerGated) gates.assertOwnerCanonicalWorkspacePath(ctx.sessionId, join(realpathSync(dir), basename(path)))
    // 先记写入意图：崩溃后能定位"哪个文件可能半写"，而不是靠猜。
    const journal = require('../file-mutation-journal') as typeof import('../file-mutation-journal')
    settle = journal.settleFileMutation
    mutation = await journal.beginFileMutation({ sessionId: ctx.sessionId, tool: 'Write', path })
    // 新建必须独占；已存在文件先打开再核验，不能在核验前截断链接目标。
    let descriptor: number
    try {
      descriptor = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    } catch (error) {
      if (exclusiveCreate) throw error
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error
      descriptor = openSync(path, constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    }
    let resolvedPath: string
    try {
      const stat = fstatSync(descriptor)
      if (!stat.isFile() || stat.nlink !== 1) throw new Error('Write拒绝符号链接、硬链接和非普通文件')
      // 新建文件无法在打开前 stat，组合两道校验：打开后 stat 预期路径比 inode（捕获
      // "换出去再换回来"），再按规范化路径复核范围（捕获替换后持续指向外部）。
      const expected = join(realpathSync(dirname(path)), basename(path))
      resolvedPath = expected
      if (ownerGated) gates.assertOwnerCanonicalWorkspacePath(ctx.sessionId, expected)
      assertDescriptorMatchesStat(descriptor, statSync(expected))
      const scope = resolveToolPath(expected, ctx.cwd)
      if (scope.error) throw new Error(scope.error)
      ftruncateSync(descriptor, 0)
      writeFileSync(descriptor, params.content, 'utf-8')
    } finally { closeSync(descriptor) }
    await settle?.(mutation, 'ok')
    // PH2-A：文件共享事件流（谁改了什么，团队成员可见）
    try {
      const { recordFileEvent } = await import('../../workspace-file-event-service')
      recordFileEvent(ctx.sessionId, 'write', params.file_path, undefined, resolvedPath)
    } catch {
      // 记录失败静默
    }
    return {
      toolCallId: '',
      content: `文件已写入：${params.file_path}`,
    }
  } catch (error) {
    // 失败也要结算：留下"尝试过但没写成"的痕迹，避免它被当成崩溃遗留反复对账。
    await settle?.(mutation, 'error', error instanceof Error ? error.message : String(error))
    return {
      toolCallId: '',
      content: formatToolError(error),
      isError: true,
    }
  }
}

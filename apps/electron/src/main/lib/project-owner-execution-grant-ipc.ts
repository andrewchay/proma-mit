/** Owner执行授权账本六入口：读取/发行preview+confirm/撤权preview+confirm。
 * 发行确认是"允许按账本消费"的许可动作，不创建命令/执行/会话，不调用Provider。
 * 不注册任何active派工、命令、占额或停止类通道。 */
import { PROJECT_IPC_CHANNELS, type ProjectOwnerGoalResult } from '@gravitas/shared'
import {
  confirmOwnerExecutionGrantIssue,
  confirmOwnerExecutionGrantRevoke,
  getOwnerExecutionGrant,
  listOwnerExecutionGrantHistory,
  previewOwnerExecutionGrantIssue,
  previewOwnerExecutionGrantRevoke,
} from './project-owner-execution-grant-issue'
import {
  OwnerExecutionPreparationConflictError,
  ownerExecutionObject,
  parseOwnerExecutionSubject,
} from './project-owner-execution-source'
interface Registrar {
  handle: (channel: string, handler: (event: unknown, request: unknown) => unknown) => void
}
function result<T>(operation: () => T): ProjectOwnerGoalResult<T> {
  try {
    return { ok: true, value: operation() }
  } catch (error) {
    return {
      ok: false,
      error: {
        code: error instanceof OwnerExecutionPreparationConflictError ? 'conflict' : 'failed',
        message: error instanceof Error ? error.message : 'Owner授权账本操作失败',
      },
    }
  }
}
function subjectOf(value: Record<string, unknown>) {
  return parseOwnerExecutionSubject({
    projectId: value.projectId,
    ...(value.taskId === undefined ? {} : { taskId: value.taskId }),
  })
}
export function registerProjectOwnerExecutionGrantIpcHandlers(ipc: Registrar): void {
  for (const [channel, operation] of [
    [PROJECT_IPC_CHANNELS.GET_OWNER_EXECUTION_GRANT, getOwnerExecutionGrant],
    [PROJECT_IPC_CHANNELS.LIST_OWNER_EXECUTION_GRANT_HISTORY, listOwnerExecutionGrantHistory],
  ] as const) {
    ipc.handle(channel, (_, request) => result(() => operation(parseOwnerExecutionSubject(request))))
  }
  ipc.handle(PROJECT_IPC_CHANNELS.PREVIEW_OWNER_EXECUTION_GRANT_ISSUE, (_, request) =>
    result(() => {
      const value = ownerExecutionObject(request, ['projectId', 'taskId', 'input'])
      return previewOwnerExecutionGrantIssue(subjectOf(value), value.input)
    }),
  )
  ipc.handle(PROJECT_IPC_CHANNELS.CONFIRM_OWNER_EXECUTION_GRANT_ISSUE, (_, request) =>
    result(() => {
      const value = ownerExecutionObject(request, [
        'projectId',
        'taskId',
        'input',
        'preview',
        'confirmedFingerprint',
      ])
      return confirmOwnerExecutionGrantIssue(subjectOf(value), {
        input: value.input,
        preview: value.preview,
        confirmedFingerprint: value.confirmedFingerprint,
      })
    }),
  )
  ipc.handle(PROJECT_IPC_CHANNELS.PREVIEW_OWNER_EXECUTION_GRANT_REVOKE, (_, request) =>
    result(() => {
      const value = ownerExecutionObject(request, ['projectId', 'taskId', 'grantId'])
      return previewOwnerExecutionGrantRevoke(subjectOf(value), { grantId: value.grantId })
    }),
  )
  ipc.handle(PROJECT_IPC_CHANNELS.CONFIRM_OWNER_EXECUTION_GRANT_REVOKE, (_, request) =>
    result(() => {
      const value = ownerExecutionObject(request, [
        'projectId',
        'taskId',
        'grantId',
        'confirmedFingerprint',
      ])
      return confirmOwnerExecutionGrantRevoke(subjectOf(value), {
        grantId: value.grantId,
        confirmedFingerprint: value.confirmedFingerprint,
      })
    }),
  )
}

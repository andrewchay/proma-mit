/** Owner业务准备与显式命令入口；人工模式逐条确认，自主模式仅由主进程Scheduler派发。 */
import { randomUUID } from 'node:crypto'
import { PROJECT_IPC_CHANNELS, type ProjectOwnerGoalResult } from '@gravitas/shared'
import {
  getOwnerExecutionPreparation,
  listOwnerExecutionPreparationHistory,
  previewOwnerExecutionPreparation,
  saveOwnerExecutionPreparation,
} from './project-owner-execution-preparation'
import {
  OwnerExecutionPreparationConflictError,
  ownerExecutionObject,
  parseOwnerExecutionSubject,
} from './project-owner-execution-source'
import { listOwnerExecutionCommands, previewOwnerExecutionCommandAck, reserveAndQueueOwnerCommand } from './project-owner-execution-command'
import { dispatchOwnerCommandExecution } from './project-owner-execution-dispatcher'
import { cancelQueuedOwnerCommand, readUnclaimedOwnerDevelopmentWorkspaceBlock, resumeOwnerDevelopmentAfterWorkspaceCheck } from './project-owner-execution-stop'
import { confirmOwnerPreflightReconciliation, previewOwnerPreflightReconciliation } from './project-owner-execution-preflight-reconciliation'
import { assertLocalActorEnabled } from './project-owner-plan-service'
import { approveOwnerEndpointCheck, getOwnerAutonomousScheduleStatus } from './project-owner-autonomous-scheduler'
import { requestOwnerAutonomousScheduleWake } from './project-owner-autonomous-scheduler-events'
import { assertOwnerDispatchManagementCurrent, getOwnerDispatchControl, listOwnerDispatchControlEvents, setOwnerDispatchPaused } from './project-owner-dispatch-control'
import { listOwnerExecutionAssignmentRuns, prepareOwnerExecutionAssignment } from './project-owner-execution-assignment-service'
import { resumeOwnerExecutionStartIntent, saveOwnerExecutionStartIntent } from './project-owner-execution-start-intent'
import { inspectDevelopmentWorkspaceBlocker } from './development-workspace-blocker'
import { readOwnerCommandFrozenSource } from './project-owner-employee-runtime'
import { getOwnerExecutionRevalidation } from './project-owner-execution-revalidation'
import { hasProjectWorkspaceBinding } from './project-workspace-bindings'
import { getAgentSessionMeta } from './agent-session-manager'
import { getAgentWorkspace } from './agent-workspace-manager'
import * as store from './project-sqlite-store'
interface Registrar {
  handle: (channel: string, handler: (event: unknown, request: unknown) => unknown) => void
}
async function result<T>(operation: () => T | Promise<T>): Promise<ProjectOwnerGoalResult<Awaited<T>>> {
  try {
    return { ok: true, value: await operation() }
  } catch (error) {
    return {
      ok: false,
      error: {
        code: error instanceof OwnerExecutionPreparationConflictError ? 'conflict' : 'failed',
        message: error instanceof Error ? error.message : 'Owner执行准备操作失败',
      },
    }
  }
}
export function registerProjectOwnerExecutionIpcHandlers(ipc: Registrar): void {
  ipc.handle(PROJECT_IPC_CHANNELS.LAUNCH_OWNER_PREPARED_EXECUTION, (_, request) => result(async () => {
    const { launchOwnerPreparedExecution } = await import('./project-owner-execution-launch')
    return launchOwnerPreparedExecution(request)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.SAVE_OWNER_EXECUTION_START_INTENT, (_, request) => result(() => saveOwnerExecutionStartIntent(request)))
  ipc.handle(PROJECT_IPC_CHANNELS.RESUME_OWNER_EXECUTION_START_INTENT, (_, request) => result(() => {
    const value = ownerExecutionObject(request, ['projectId', 'taskId', 'intentId'])
    if (typeof value.intentId !== 'string' || !value.intentId.trim()) throw new Error('Owner启动确认意图ID无效')
    const subject = parseOwnerExecutionSubject({ projectId: value.projectId, ...(value.taskId === undefined ? {} : { taskId: value.taskId }) })
    return resumeOwnerExecutionStartIntent(value.intentId, subject)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.REFRESH_OWNER_DELIVERY_BROWSER, (_, request) => result(async () => {
    const { projectId, taskId, messageId, stepKey, artifactHash, anchorId, failedValidationId } = ownerExecutionObject(request,
      ['projectId', 'taskId', 'messageId', 'stepKey', 'artifactHash', 'anchorId', 'failedValidationId'])
    const subject = parseOwnerExecutionSubject({ projectId, ...(taskId === undefined ? {} : { taskId }) })
    if (typeof messageId !== 'string' || !/^[a-f0-9]{64}$/.test(messageId) || typeof stepKey !== 'string' || !stepKey.trim() || stepKey.length > 100
      || typeof artifactHash !== 'string' || !/^[a-f0-9]{64}$/.test(artifactHash) || typeof anchorId !== 'string' || !/^val-[a-f0-9]{64}$/.test(anchorId)
      || (failedValidationId !== undefined && (typeof failedValidationId !== 'string' || !/^val-[a-f0-9]{64}$/.test(failedValidationId)))) throw new Error('成果补验引用无效')
    const { refreshOwnerDeliveryBrowser } = await import('./project-owner-management-delivery')
    return refreshOwnerDeliveryBrowser({ ...subject, messageId, stepKey, artifactHash, anchorId, failedValidationId })
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.RETRY_OWNER_QUALITY_DECISION, (_, request) => result(async () => {
    const { projectId, taskId, executionId, failedValidationId } = ownerExecutionObject(request, ['projectId', 'taskId', 'executionId', 'failedValidationId'])
    const subject = parseOwnerExecutionSubject({ projectId, ...(taskId === undefined ? {} : { taskId }) })
    if (typeof executionId !== 'string' || !executionId.trim() || executionId.length > 128) throw new Error('原验收执行ID无效')
    if (failedValidationId !== undefined && (typeof failedValidationId !== 'string' || !/^val-[a-f0-9]{64}$/.test(failedValidationId))) throw new Error('浏览器失败回执编号无效')
    const { prepareOwnerQualityRetry } = await import('./project-owner-quality-retry')
    return prepareOwnerQualityRetry(subject.projectId, subject.taskId, executionId, failedValidationId)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.RETRY_OWNER_MARKDOWN_REVIEW, (_, request) => result(async () => {
    const { projectId, reviewerCommandId } = ownerExecutionObject(request, ['projectId', 'reviewerCommandId'])
    const subject = parseOwnerExecutionSubject({ projectId })
    if (typeof reviewerCommandId !== 'string' || !reviewerCommandId.trim() || reviewerCommandId.length > 128) throw new Error('独立评审ID无效')
    const { retryOwnerMarkdownReview } = await import('./project-owner-document-review-retry')
    return retryOwnerMarkdownReview(subject.projectId, reviewerCommandId)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.SUPPLEMENT_OWNER_COUNTER_REVIEW, (_, request) => result(async () => {
    assertLocalActorEnabled()
    const { projectId, reviewerCommandId } = ownerExecutionObject(request, ['projectId', 'reviewerCommandId'])
    const subject = parseOwnerExecutionSubject({ projectId })
    if (typeof reviewerCommandId !== 'string' || !reviewerCommandId.trim() || reviewerCommandId.length > 128) throw new Error('独立评审ID无效')
    const { supplementOwnerCounterReview } = await import('./project-owner-counter-supplement')
    return supplementOwnerCounterReview(subject.projectId, reviewerCommandId)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.RECHECK_OWNER_DEVELOPMENT_WORKSPACE, (_, request) => result(() => {
    const value = ownerExecutionObject(request, ['projectId', 'taskId', 'executionId'])
    if (typeof value.executionId !== 'string' || !value.executionId.trim()) throw new Error('执行ID无效')
    const subject = parseOwnerExecutionSubject({ projectId: value.projectId, ...(value.taskId === undefined ? {} : { taskId: value.taskId }) })
    const execution = store.getAgentExecution(value.executionId)
    if (!execution || execution.projectId !== subject.projectId) throw new Error('执行不属于当前项目')
    const commandId = execution.ownerCommandId
    const grant = store.getProjectDb().prepare(`SELECT g.task_id,g.revalidation_id,g.dispatch_mode FROM project_owner_execution_commands c
      JOIN project_owner_execution_grants g ON g.id=c.grant_id AND g.project_id=c.project_id
      WHERE c.id=? AND c.project_id=? AND c.execution_id=?`).get(commandId ?? '', subject.projectId, execution.id) as
      { task_id: string | null; revalidation_id: string; dispatch_mode: string } | undefined
    if (subject.taskId && grant?.task_id !== subject.taskId) throw new Error('执行不属于当前Owner任务')
    if (!commandId || !grant) throw new Error('执行不属于当前Owner会话')
    const blockedBeforeClaim = readUnclaimedOwnerDevelopmentWorkspaceBlock(subject.projectId, commandId)
    let workspaceId = execution.sessionId ? getAgentSessionMeta(execution.sessionId)?.workspaceId : undefined
    if (blockedBeforeClaim) {
      const { source, taskId } = readOwnerCommandFrozenSource(commandId)
      const scope = source.tasks.find(task => task.taskId === taskId)?.developmentScope
      if (taskId !== execution.entityId || scope?.workspaceId !== source.workspaceId || !hasProjectWorkspaceBinding(subject.projectId, source.workspaceId)) {
        throw new Error('研发执行与原授权的工作区已变化，无法重新核对')
      }
      workspaceId = source.workspaceId
    }
    const workspace = workspaceId ? getAgentWorkspace(workspaceId) : undefined
    if (!workspace?.rootPath) throw new Error('执行工作区已失效，无法重新核对')
    const blocker = inspectDevelopmentWorkspaceBlocker(workspace.rootPath, workspace.id, workspace.name)
    if (blocker.kind === 'ready') {
      if (blockedBeforeClaim) {
        assertLocalActorEnabled()
        const view = getOwnerExecutionRevalidation({ projectId: subject.projectId, ...(grant.task_id ? { taskId: grant.task_id } : {}) })
        if (view.status !== 'current' || view.revalidation?.id !== grant.revalidation_id) throw new Error('工作区已清理，原执行范围已变化，请重新核对授权。')
        if (grant.dispatch_mode === 'autonomous') assertOwnerDispatchManagementCurrent(subject.projectId, blockedBeforeClaim.grant_id)
        resumeOwnerDevelopmentAfterWorkspaceCheck(subject.projectId, commandId)
        requestOwnerAutonomousScheduleWake(subject.projectId)
      }
      return { state: 'clean' as const }
    }
    if (blocker.kind === 'not_git_root') {
      return { state: 'blocked' as const, blocker: { kind: blocker.kind, detail: blocker.detail, trackedFiles: [], untrackedFiles: [], remedy: '请把工作区指向 Git 仓库根目录后重试。' } }
    }
    return { state: 'blocked' as const, blocker: { kind: blocker.kind, detail: blocker.detail, trackedFiles: blocker.trackedFiles, untrackedFiles: blocker.untrackedFiles, remedy: blocker.remedy } }
  }))
  for (const [channel, operation] of [
    [PROJECT_IPC_CHANNELS.GET_OWNER_EXECUTION_PREPARATION, getOwnerExecutionPreparation],
    [
      PROJECT_IPC_CHANNELS.LIST_OWNER_EXECUTION_PREPARATION_HISTORY,
      listOwnerExecutionPreparationHistory,
    ],
  ] as const) {
    ipc.handle(channel, (_, request) =>
      result(() => operation(parseOwnerExecutionSubject(request))),
    )
  }
  ipc.handle(PROJECT_IPC_CHANNELS.PREVIEW_OWNER_EXECUTION_PREPARATION, (_, request) =>
    result(() => {
      const value = ownerExecutionObject(request, ['projectId', 'taskId', 'input'])
      return previewOwnerExecutionPreparation(
        parseOwnerExecutionSubject({
          projectId: value.projectId,
          ...(value.taskId === undefined ? {} : { taskId: value.taskId }),
        }),
        value.input,
      )
    }),
  )
  ipc.handle(PROJECT_IPC_CHANNELS.PREPARE_OWNER_EXECUTION_ASSIGNMENT, (_, request) =>
    result(() => {
      const value = ownerExecutionObject(request, ['projectId', 'taskId', 'input'])
      return prepareOwnerExecutionAssignment(parseOwnerExecutionSubject({ projectId: value.projectId, ...(value.taskId === undefined ? {} : { taskId: value.taskId }) }), value.input)
    }),
  )
  ipc.handle(PROJECT_IPC_CHANNELS.LIST_OWNER_EXECUTION_ASSIGNMENT_RUNS, (_, request) =>
    result(() => listOwnerExecutionAssignmentRuns(parseOwnerExecutionSubject(request))),
  )
  ipc.handle(PROJECT_IPC_CHANNELS.SAVE_OWNER_EXECUTION_PREPARATION, (_, request) =>
    result(() => {
      const value = ownerExecutionObject(request, [
        'projectId',
        'taskId',
        'input',
        'previewFingerprint',
      ])
      return saveOwnerExecutionPreparation(
        parseOwnerExecutionSubject({
          projectId: value.projectId,
          ...(value.taskId === undefined ? {} : { taskId: value.taskId }),
        }),
        value.input,
        value.previewFingerprint as string,
      )
    }),
  )
  ipc.handle(PROJECT_IPC_CHANNELS.GET_OWNER_AUTONOMOUS_SCHEDULE_STATUS, (_, request) =>
    result(() => {
      const { projectId, taskId } = parseOwnerExecutionSubject(request)
      return getOwnerAutonomousScheduleStatus(projectId, taskId)
    }),
  )
  ipc.handle(PROJECT_IPC_CHANNELS.APPROVE_OWNER_ENDPOINT_CHECK, (_, request) => result(() => {
    assertLocalActorEnabled()
    const { projectId, taskId, validationId, credential } = ownerExecutionObject(request, ['projectId', 'taskId', 'validationId', 'credential'])
    if (typeof validationId !== 'string' || !/^val-[a-f0-9]{64}$/.test(validationId)
      || (credential !== undefined && (typeof credential !== 'string' || credential.length > 2048))) throw new Error('接口确认参数无效')
    return approveOwnerEndpointCheck(parseOwnerExecutionSubject({ projectId, ...(taskId === undefined ? {} : { taskId }) }), validationId, credential)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.GET_OWNER_DISPATCH_CONTROL, (_, request) => result(() => {
    const value = ownerExecutionObject(request, ['projectId', 'grantId'])
    if (typeof value.projectId !== 'string' || typeof value.grantId !== 'string') throw new Error('派工控制主体无效')
    return getOwnerDispatchControl(value.projectId, value.grantId)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.SET_OWNER_DISPATCH_CONTROL, (_, request) => result(() => {
    const value = ownerExecutionObject(request, ['projectId', 'grantId', 'expectedRevision', 'paused'])
    return setOwnerDispatchPaused(value as unknown as Parameters<typeof setOwnerDispatchPaused>[0])
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.LIST_OWNER_DISPATCH_CONTROL_EVENTS, (_, request) => result(() => listOwnerDispatchControlEvents(parseOwnerExecutionSubject(request))))
  ipc.handle(PROJECT_IPC_CHANNELS.PREVIEW_OWNER_EXECUTION_COMMAND_ACK, (_, request) =>
    result(() => {
      const value = ownerExecutionObject(request, ['projectId', 'taskId', 'input'])
      return previewOwnerExecutionCommandAck({ projectId: value.projectId, ...(value.taskId === undefined ? {} : { taskId: value.taskId }) }, value.input)
    }),
  )
  ipc.handle(PROJECT_IPC_CHANNELS.QUEUE_OWNER_EXECUTION_COMMAND, (_, request) =>
    result(() => {
      const value = ownerExecutionObject(request, ['projectId', 'taskId', 'input', 'acknowledgement'])
      const input = ownerExecutionObject(value.input, ['requestId', 'grantId', 'taskId', 'role', 'reworkOrdinal', 'expectedRevalidationRevision'])
      if (typeof input.requestId !== 'string' || !input.requestId.trim()) throw new Error('Owner命令requestId无效')
      const grantId = input.grantId
      if (typeof grantId !== 'string' || !grantId.trim()) throw new Error('Owner命令grantId无效')
      const previous = store.getProjectDb().prepare('SELECT id, execution_id FROM project_owner_execution_commands WHERE grant_id=? AND idempotency_key=?').get(grantId, input.requestId) as { id: string; execution_id: string | null } | undefined
      return reserveAndQueueOwnerCommand(
        { projectId: value.projectId, ...(value.taskId === undefined ? {} : { taskId: value.taskId }) },
        { commandId: previous?.id ?? randomUUID(), grantId, taskId: input.taskId, role: input.role, reworkOrdinal: input.reworkOrdinal, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: input.requestId },
        value.acknowledgement,
        { executionId: previous?.execution_id ?? randomUUID() },
      )
    }),
  )
  ipc.handle(PROJECT_IPC_CHANNELS.LIST_OWNER_EXECUTION_COMMANDS, (_, request) =>
    result(() => listOwnerExecutionCommands(parseOwnerExecutionSubject(request))),
  )
  ipc.handle(PROJECT_IPC_CHANNELS.DISPATCH_OWNER_EXECUTION_COMMAND, (_, request) =>
    result(() => dispatchOwnerCommandExecution(ownerExecutionObject(request, ['commandId', 'ackFingerprint', 'acknowledgeExecution']))),
  )
  ipc.handle(PROJECT_IPC_CHANNELS.CANCEL_QUEUED_OWNER_EXECUTION_COMMAND, (_, request) => result(() => {
    assertLocalActorEnabled()
    const value = ownerExecutionObject(request, ['commandId'])
    if (typeof value.commandId !== 'string' || !value.commandId.trim()) throw new Error('Owner命令ID无效')
    cancelQueuedOwnerCommand(value.commandId)
    return { commandId: value.commandId }
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.PREVIEW_OWNER_PREFLIGHT_RECONCILIATION, (_, request) => result(() => {
    const value = ownerExecutionObject(request, ['projectId', 'taskId', 'commandId'])
    const subject = parseOwnerExecutionSubject({ projectId: value.projectId, ...(value.taskId === undefined ? {} : { taskId: value.taskId }) })
    return previewOwnerPreflightReconciliation(subject, { commandId: value.commandId })
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.CONFIRM_OWNER_PREFLIGHT_RECONCILIATION, (_, request) => result(() => {
    const value = ownerExecutionObject(request, ['projectId', 'taskId', 'commandId', 'confirmedFingerprint', 'providerConsoleCheckedNoUsage'])
    const subject = parseOwnerExecutionSubject({ projectId: value.projectId, ...(value.taskId === undefined ? {} : { taskId: value.taskId }) })
    return confirmOwnerPreflightReconciliation(subject, {
      commandId: value.commandId,
      confirmedFingerprint: value.confirmedFingerprint,
      providerConsoleCheckedNoUsage: value.providerConsoleCheckedNoUsage,
    })
  }))
}

import { WorkChecks } from './agent-work-check'
import type { WorkCheckRequest } from '../../types/agent-trace'
import { writeFile } from 'node:fs/promises'
import { dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { AGENT_TRACE_IPC, type TraceReviewInput } from '../../types/agent-trace'
import { getMainWindow } from '../main-window'
import { getAgentSessionMeta } from './agent-session-manager'
import { isAgentSessionActive } from './agent-service'
import { authorizeNextAgentTrace, listAgentTraces, readAgentTraceOriginal } from './agent-trace'
import { hasOwnerCommandExecutionSession, isControlledProviderSession } from './controlled-provider-boundary'
import { getTraceReviewEvidence, saveTraceReview } from './agent-trace-review'
import { listOwnerPlanningSessionProjects } from './project-owner-task-evidence'
import { fingerprintFileMutation } from './agent-runtime/file-mutation-journal'

function requireSession(event: IpcMainInvokeEvent, sessionId: string) {
  const window = getMainWindow()
  if (!window || event.sender.id !== window.webContents.id || event.senderFrame !== window.webContents.mainFrame) {
    throw new Error('只有 Gravitas 主窗口可以操作会话 Trace')
  }
  if (typeof sessionId !== 'string' || !/^[\da-z-]{1,160}$/i.test(sessionId)) throw new Error('会话标识无效')
  const session = getAgentSessionMeta(sessionId)
  if (!session) throw new Error('会话不存在')
  return { window, session }
}

export function registerAgentTraceIpc(): void {
  ipcMain.handle(AGENT_TRACE_IPC.LIST, (event, sessionId: string) => {
    requireSession(event, sessionId)
    return listAgentTraces(sessionId)
  })

  function requireReviewSession(event: IpcMainInvokeEvent, sessionId: string) {
    const { session } = requireSession(event, sessionId)
    if (isControlledProviderSession(sessionId) || hasOwnerCommandExecutionSession(sessionId) || listOwnerPlanningSessionProjects().has(sessionId)) {
      throw new Error('受控会话的证据请在所属项目中复核')
    }
    return session
  }

  const checks=new WorkChecks()
  ipcMain.handle(AGENT_TRACE_IPC.CHECK,async(event,input:WorkCheckRequest)=>{
    const {sessionId,traceId}=input
    const guard=()=>{
      requireReviewSession(event,sessionId)
      if (isAgentSessionActive(sessionId)) throw new Error('本轮还在运行，请完成后再复核')
    }
    guard()
    const {roomProvider}=await import('./workspace-room-model')
    return checks.check(input,()=>getTraceReviewEvidence(requireReviewSession(event,sessionId),traceId),roomProvider,guard)
  })
  ipcMain.handle(AGENT_TRACE_IPC.REVIEW, (event, sessionId: string, traceId: string) => getTraceReviewEvidence(requireReviewSession(event, sessionId), traceId))
  ipcMain.handle(AGENT_TRACE_IPC.SAVE_REVIEW, async (event, sessionId: string, traceId: string, input: TraceReviewInput) => {
    const session = requireReviewSession(event, sessionId)
    if (isAgentSessionActive(sessionId)) throw new Error('请在本轮完成后复核 Trace')
    if (!input?.acceptedArtifactRef) return saveTraceReview(session, traceId, input)
    const { window } = requireSession(event, sessionId)
    const selection = await dialog.showOpenDialog(window, { title: '选择最终产物以核对 Trace 指纹', properties: ['openFile'] })
    if (selection.canceled || !selection.filePaths[0]) return null
    const fingerprint = await fingerprintFileMutation(selection.filePaths[0])
    requireReviewSession(event, sessionId)
    if (isAgentSessionActive(sessionId)) throw new Error('请在本轮完成后复核 Trace')
    return saveTraceReview(session, traceId, input, fingerprint)
  })

  ipcMain.handle(AGENT_TRACE_IPC.AUTHORIZE_NEXT, async (event, sessionId: string) => {
    const { window, session } = requireSession(event, sessionId)
    const assertEligible = (): void => {
      if (session.agentRuntime === 'claude' || isControlledProviderSession(sessionId) || hasOwnerCommandExecutionSession(sessionId)) {
        throw new Error('当前会话可查看 Trace 状态，原文授权仅支持普通会话的 HTTP 模型调用')
      }
      if (isAgentSessionActive(sessionId)) throw new Error('请等当前会话运行结束，再授权下一条消息')
    }
    assertEligible()
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning', title: '授权本机保存模型原文', message: '保存本会话下一条手动消息的模型请求与响应？',
      detail: '请求正文可能包含完整历史、文件和工具结果。原文将单独保存在本机，授权最多有效 10 分钟。超出记录上限的调用只保留指纹。',
      buttons: ['取消', '授权下一条'], defaultId: 0, cancelId: 0,
    })
    if (response !== 1) return null
    requireSession(event, sessionId)
    assertEligible()
    return authorizeNextAgentTrace(sessionId)
  })

  ipcMain.handle(AGENT_TRACE_IPC.EXPORT_ORIGINAL, async (event, sessionId: string, traceId: string, callId: string) => {
    const { window } = requireSession(event, sessionId)
    const result = await dialog.showSaveDialog(window, {
      title: '导出含会话内容的模型原文', defaultPath: 'gravitas-model-call.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (result.canceled || !result.filePath) return false
    requireSession(event, sessionId)
    const original = await readAgentTraceOriginal(sessionId, traceId, callId)
    await writeFile(result.filePath, original, { mode: 0o600 })
    return true
  })
}

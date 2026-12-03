import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ipcMain } from 'electron'
import { AGENT_RETRY_REVIEW_IPC, agentRetryBlockers, type AgentRetryReview } from '../../types/agent-retry-review'
import { getMainWindow } from '../main-window'
import { APP_AUTOMATIC_SIDE_EFFECTS } from './app-identity'
import { getConfigDir } from './config-paths'
import { getSettings } from './settings-service'
import { sendSystemNotification } from './system-notification-service'

const MAX_REPORTS = 100
const pathForReports = (): string => join(getConfigDir(), 'agent-retry-reviews.json')

let writes = Promise.resolve()

function isTimestamp(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8.64e15
}

function isReport(value: Partial<AgentRetryReview> | null): value is AgentRetryReview {
  return !!value && typeof value.sessionId === 'string' && typeof value.toolName === 'string'
    && typeof value.blocker === 'string' && Object.hasOwn(agentRetryBlockers, value.blocker)
    && isTimestamp(value.firstFailureAt) && isTimestamp(value.lastFailureAt)
    && Array.isArray(value.attempts) && value.attempts.length === 3
    && value.attempts.every(item => typeof item?.toolUseId === 'string' && isTimestamp(item.failedAt))
}

async function readReports(path: string): Promise<AgentRetryReview[]> {
  try {
    const list: unknown = JSON.parse(await readFile(path, 'utf8'))
    return Array.isArray(list) ? list.slice(0, MAX_REPORTS).filter(isReport) : []
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

export function registerAgentRetryReviewIpc(): void {
  ipcMain.handle(AGENT_RETRY_REVIEW_IPC.GET, async (event, sessionId: unknown): Promise<AgentRetryReview | null> => {
    const window = getMainWindow()
    if (!window || event.sender.id !== window.webContents.id || typeof sessionId !== 'string') return null
    await writes
    return (await readReports(pathForReports())).find(report => report.sessionId === sessionId) ?? null
  })
}

export function publishAgentRetryReview(report: AgentRetryReview): void {
  // 持久化与通知延迟到流事件分发结束后，避免在模型输出链路上做磁盘读写。
  writes = writes.then(async () => {
    const path = pathForReports()
    const previous = await readReports(path)
    const next = [report, ...previous.filter(item => item.sessionId !== report.sessionId)].slice(0, MAX_REPORTS)
    await writeFile(`${path}.tmp`, JSON.stringify(next), { mode: 0o600 })
    await rename(`${path}.tmp`, path)
  }).catch(error => { console.warn('[Agent 重试复盘] 保存失败', error) })

  setImmediate(() => {
    try {
      const window = getMainWindow()
      if (window && !window.webContents.isDestroyed()) window.webContents.send(AGENT_RETRY_REVIEW_IPC.UPDATED, report)
      if (!APP_AUTOMATIC_SIDE_EFFECTS || getSettings().notificationsEnabled === false) return
      sendSystemNotification({
        title: 'Gravitas 检测到重复失败',
        body: `${report.toolName} 连续失败 ${report.attempts.length} 次。${agentRetryBlockers[report.blocker].suggestion}`,
        sessionId: report.sessionId,
      })
    } catch (error) {
      console.warn('[Agent 重试复盘] 提醒发送失败', error)
    }
  })
}

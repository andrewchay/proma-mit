import { afterAll, expect, mock, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { AGENT_RETRY_REVIEW_IPC, type AgentRetryReview } from '../../types/agent-retry-review'

const directory = await mkdtemp(join(tmpdir(), 'gravitas-agent-retry-review-'))
const handlers = new Map<string, (sender: { sender: { id: number } }, sessionId: string) => Promise<AgentRetryReview | null>>()
const sent: AgentRetryReview[] = []
const notify = mock(() => true)
let notificationsEnabled = true
mock.module('electron', () => ({ ipcMain: { handle: handlers.set.bind(handlers) } }))
mock.module('../main-window', () => ({ getMainWindow: () => ({
  webContents: { id: 1, isDestroyed: () => false, send: (_channel: string, report: AgentRetryReview) => sent.push(report) },
}) }))
mock.module('./app-identity', () => ({ APP_AUTOMATIC_SIDE_EFFECTS: true }))
mock.module('./config-paths', () => ({ getConfigDir: () => directory }))
mock.module('./settings-service', () => ({ getSettings: () => ({ notificationsEnabled }) }))
mock.module('./system-notification-service', () => ({ sendSystemNotification: notify }))
const { publishAgentRetryReview, registerAgentRetryReviewIpc } = await import('./agent-retry-review-service')
afterAll(() => rm(directory, { recursive: true, force: true }))

function report(sessionId: string, at: number): AgentRetryReview {
  return { sessionId, toolName: 'Read', blocker: 'missing', firstFailureAt: at - 20, lastFailureAt: at,
    attempts: [0, 1, 2].map(index => ({ toolUseId: `tool-${index}`, failedAt: at - 20 + index * 10 })) }
}

test('Given 有两轮复盘 When 报告发布 Then 保存会话最新报告并尊重全局通知设置', async () => {
  registerAgentRetryReviewIpc()
  const get = handlers.get(AGENT_RETRY_REVIEW_IPC.GET)!
  const first = report('task', 1000)
  publishAgentRetryReview(first)
  await expect(get({ sender: { id: 1 } }, 'task')).resolves.toEqual(first)
  await setImmediate()
  expect(notify).toHaveBeenCalledTimes(1)

  notificationsEnabled = false
  const latest = report('task', 2000)
  publishAgentRetryReview(latest)
  await expect(get({ sender: { id: 1 } }, 'task')).resolves.toEqual(latest)
  await setImmediate()
  expect(sent).toEqual([first, latest])
  expect(notify).toHaveBeenCalledTimes(1)
  await expect(get({ sender: { id: 2 } }, 'task')).resolves.toBeNull()
  expect(JSON.parse(await readFile(join(directory, 'agent-retry-reviews.json'), 'utf8'))).toEqual([latest])
})

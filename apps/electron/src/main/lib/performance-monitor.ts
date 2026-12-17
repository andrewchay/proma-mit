import { piActivities } from './pi-performance'
import { app, dialog, ipcMain, shell } from 'electron'
import { mkdir, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PerformanceSample, PerformanceSnapshotResult } from '../../types/performance-monitor'
import { PERFORMANCE_LATEST_REVIEW_CHANNEL, PERFORMANCE_REVIEW_CHANNEL, PERFORMANCE_REVIEW_NOTIFICATION, PERFORMANCE_REVIEW_UPDATED_CHANNEL } from '../../types/performance-monitor'
import { getMainWindow } from '../main-window'
import { getConfigDir } from './config-paths'
import { validateSamples } from './performance-monitor-validation'
import { PERFORMANCE_SNAPSHOT_LIMIT, PERFORMANCE_SNAPSHOT_NAME, PERFORMANCE_STALL_THRESHOLD_MS, reviewPerformanceHistory } from './performance-review'
import { createPerformanceSelfReview, makePerformanceReport, PERFORMANCE_REVIEW_INTERVAL_MS } from './performance-self-review'

interface MainSample { timestamp: number; delayMs: number; processes: { pid: number; type: string; cpu: number; memoryKB: number }[] }
const samples: MainSample[] = []

export function registerPerformanceMonitor(automaticReview = false, openReview?: () => void): void {
  const directory = join(app.getPath('userData'), 'performance-diagnostics')
  const selfReview = createPerformanceSelfReview({
    directory,
    analyze: files => reviewPerformanceHistory(directory, getConfigDir(), files),
    notify: message => {
      const { getSettings } = require('./settings-service') as typeof import('./settings-service')
      if (getSettings().notificationsEnabled === false) return false
      const { sendSystemNotification } = require('./system-notification-service') as typeof import('./system-notification-service')
      return sendSystemNotification({
        title: 'Gravitas 卡顿复盘', body: message, force: true, callbackId: PERFORMANCE_REVIEW_NOTIFICATION,
      }, openReview)
    },
    onReport: () => {
      const window = getMainWindow()
      if (window && !window.webContents.isDestroyed()) window.webContents.send(PERFORMANCE_REVIEW_UPDATED_CHANNEL)
    },
  })
  let expected = performance.now() + 1000
  const timer = setInterval(() => {
    const now = performance.now()
    const delayMs = Math.max(0, Math.round(now - expected))
    try {
      samples.push({ timestamp: Date.now(), delayMs, processes: app.getAppMetrics().map(metric => ({ pid: metric.pid, type: metric.type, cpu: metric.cpu.percentCPUUsage, memoryKB: metric.memory.workingSetSize })) })
    } catch {
      // 诊断失败不能影响应用正常运行。
      samples.push({ timestamp: Date.now(), delayMs, processes: [] })
    }
    if (samples.length > 30) samples.shift()
    if (delayMs >= PERFORMANCE_STALL_THRESHOLD_MS) getMainWindow()?.webContents.send('performance-monitor:main-stall')
    expected = now + 1000
  }, 1000)
  timer.unref()
  let review: ReturnType<typeof reviewPerformanceHistory> | undefined
  ipcMain.handle(PERFORMANCE_LATEST_REVIEW_CHANNEL, async event => {
    const window = getMainWindow()
    if (!window || event.sender.id !== window.webContents.id) throw new Error('只有主窗口可以查看卡顿复盘')
    return { enabled: automaticReview, ...await selfReview.getLatest() }
  })
  ipcMain.handle(PERFORMANCE_REVIEW_CHANNEL, async event => {
    const window = getMainWindow()
    if (!window || event.sender.id !== window.webContents.id) throw new Error('只有主窗口可以分析性能记录')
    if (!review) {
      review = reviewPerformanceHistory(directory, getConfigDir())
        .finally(() => { review = undefined })
    }
    return makePerformanceReport(await review, Date.now(), false)
  })
  ipcMain.handle('performance-monitor:open-folder', async event => {
    const window = getMainWindow()
    if (!window || event.sender.id !== window.webContents.id) throw new Error('只有主窗口可以查看性能记录')
    await mkdir(directory, { recursive: true })
    const error = await shell.openPath(directory)
    if (error) throw new Error(error)
  })
  let lastAutoSave = 0
  ipcMain.handle('performance-monitor:auto', async (event, input: unknown, reason: unknown): Promise<void> => {
    const window = getMainWindow()
    if (!window || event.sender.id !== window.webContents.id) throw new Error('只有主窗口可以保存性能记录')
    const renderer = validateSamples(input)
    const rendererStall = reason === 'renderer' && renderer.some(sample => sample.kind === 'long-task' && sample.durationMs >= PERFORMANCE_STALL_THRESHOLD_MS)
    const mainStall = reason === 'main' && samples.some(sample => sample.delayMs >= PERFORMANCE_STALL_THRESHOLD_MS && sample.timestamp >= Date.now() - 15_000)
    if ((!rendererStall && !mainStall) || Date.now() - lastAutoSave < 60_000) return
    lastAutoSave = Date.now()
    const capturedAt = lastAutoSave
    const snapshot = JSON.stringify({ version: 1, appVersion: app.getVersion(), capturedAt, reason, windowSeconds: 30, pi: piActivities(capturedAt), main: samples, renderer })
    await mkdir(directory, { recursive: true })
    const snapshotPath = join(directory, `performance-${capturedAt}.json`)
    await writeFile(`${snapshotPath}.tmp`, snapshot, 'utf8')
    await rename(`${snapshotPath}.tmp`, snapshotPath)
    const files = (await readdir(directory)).filter(name => PERFORMANCE_SNAPSHOT_NAME.test(name)).sort().reverse()
    await Promise.all(files.slice(PERFORMANCE_SNAPSHOT_LIMIT).map(name => unlink(join(directory, name))))
  })
  ipcMain.handle('performance-monitor:save', async (event, input: unknown): Promise<PerformanceSnapshotResult> => {
    const window = getMainWindow()
    if (!window || event.sender.id !== window.webContents.id) throw new Error('只有主窗口可以保存性能记录')
    const renderer = validateSamples(input)
    const cutoff = Date.now() - 30_000
    const main = samples.filter(sample => sample.timestamp >= cutoff)
    const capturedAt = Date.now()
    const result = await dialog.showSaveDialog(window, { title: '保存性能记录', defaultPath: `gravitas-performance-${Date.now()}.json`, filters: [{ name: 'JSON', extensions: ['json'] }] })
    if (result.canceled || !result.filePath) return { saved: false }
    await writeFile(result.filePath, JSON.stringify({ version: 1, appVersion: app.getVersion(), capturedAt, windowSeconds: 30, pi: piActivities(capturedAt), main, renderer }, null, 2), 'utf8')
    return { saved: true, path: result.filePath }
  })
  if (automaticReview) {
    const reviewTimer = setInterval(() => {
      void selfReview.run().catch(error => console.warn('[卡顿复盘] 自动复盘失败，将在下次检查时重试', error))
    }, PERFORMANCE_REVIEW_INTERVAL_MS)
    reviewTimer.unref()
  }
}

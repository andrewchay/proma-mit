import { getMainWindow } from '../main-window'
import type { IpcMain } from 'electron'
import { WORKBENCH_BROWSER_IPC_CHANNELS as channels } from '@gravitas/shared'
import * as workbenchBrowser from './workbench-browser-service'

export function registerWorkbenchBrowserIpc(ipcMain: Pick<IpcMain, 'handle'>) {
  // 工作台 preload 仅供当前主窗口的顶层文档调用。包括建立会话和返回完整记录的收藏操作。
  const handle: IpcMain['handle'] = (channel, listener) => ipcMain.handle(channel, (event, ...args) => {
    const host = getMainWindow()
    const frame = event.senderFrame
    if (!host || host.isDestroyed() || event.sender.isDestroyed() || event.sender !== host.webContents ||
        !frame || frame.detached || frame !== event.sender.mainFrame) {
      throw new Error('仅主窗口的主框架可访问工作台浏览器')
    }
    return listener(event, ...args)
  })

  handle(channels.DATA, (event, id, input) => workbenchBrowser.workbenchData(event, id, input))
  handle(channels.WATCH, (event, id, input) => workbenchBrowser.workbenchWatch(event, id, input))
  handle(channels.CONTROL, (event, action) => workbenchBrowser.workbenchControl(event, action))
  handle(channels.READ, (event, id, input) => workbenchBrowser.readWorkbenchSource(event, id, input))
  handle(channels.FILE_QUESTIONS, (event, id, key, turnId, citation) => workbenchBrowser.workbenchFileQuestions(event, id, key, turnId, citation))
  handle(channels.LOCATE_ANSWER, (event, id, key, turnId, citation) => workbenchBrowser.locateAnswerQuote(event, id, key, turnId, citation))
  handle(channels.VIDEO_IMPACT, (event, id, key) => workbenchBrowser.workbenchVideoImpact(event, id, key))
  handle(channels.STORYBOARD, (event, id, input) => workbenchBrowser.saveWorkbenchStoryboard(event, id, input))
  handle(channels.COMPARE, (event, id, picks, corrects) => workbenchBrowser.compareWorkbenchSources(event, id, picks, corrects))
  handle(channels.REMOVE, (event, id, key) => workbenchBrowser.removeWorkbenchSource(event, id, key))
  handle(channels.RESOURCES, (event, id, server) => workbenchBrowser.listWorkbenchResources(event, id, server))
  handle(channels.LIBRARY, (event, id, action) => workbenchBrowser.workbenchLibrary(event, id, action))
  handle(channels.SYNC, (event, id) => workbenchBrowser.syncWorkbench(event, id))
  handle(channels.BOOKMARK, (event, id) => workbenchBrowser.bookmarkWorkbench(event, id))
  handle(channels.TRAVEL, (event, id, action) => workbenchBrowser.travelWorkbench(event, id, action))
  handle(channels.OPEN, async (event, input) => workbenchBrowser.openWorkbenchBrowser(event, input))
  handle(channels.NAVIGATE, async (event, sessionId, url) => workbenchBrowser.navigateWorkbenchBrowser(event, sessionId, url))
  handle(channels.CREATE_TAB, async (event, sessionId, url) => workbenchBrowser.createWorkbenchBrowserTab(event, sessionId, url))
  handle(channels.SELECT_TAB, async (event, sessionId, tabId) => workbenchBrowser.selectWorkbenchBrowserTab(event, sessionId, tabId))
  handle(channels.CLOSE_TAB, async (event, sessionId, tabId) => workbenchBrowser.closeWorkbenchBrowserTab(event, sessionId, tabId))
  handle(channels.REPORT_NOTICE, async (_event, projectId, messageId, latest) => {
    const {readReportNotice} = await import('./workspace-room-notice')
    return readReportNotice(projectId,messageId,latest)
  })
  handle(channels.TEAM, async (_event, scope, command) => {
    return workbenchBrowser.workspaceTeam(scope, command)
  })
  handle(channels.ROOMS, () => {
    return workbenchBrowser.listWorkbenchRooms()
  })
  handle(channels.ROOM, async (event, id, command) => {
    return workbenchBrowser.workspaceRoom(event, id, command)
  })
  handle(channels.PREVIEW, (event, input) => workbenchBrowser.previewCurrentSnapshot(event, input))
  handle(channels.CAPTURE_SNAPSHOT, async (event, sessionId, mode) => workbenchBrowser.captureWorkbenchBrowserSnapshot(event, sessionId, mode))
  handle(channels.CREATE_EVIDENCE, async (event, sessionId) => workbenchBrowser.createWorkbenchBrowserEvidence(event, sessionId))
  handle(channels.LOCATE_EVIDENCE, async (event, sessionId, evidenceId) => workbenchBrowser.locateWorkbenchBrowserEvidence(event, sessionId, evidenceId))
  handle(channels.SET_BOUNDS, async (event, sessionId, bounds) => workbenchBrowser.setWorkbenchBrowserBounds(event, sessionId, bounds))
  handle(channels.CLOSE, async (event, sessionId) => workbenchBrowser.closeWorkbenchBrowser(event, sessionId))
}

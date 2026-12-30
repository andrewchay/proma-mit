import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { getMainWindow } from '../main-window'

/** 只认主进程持有的窗口和仍在使用的顶层文档。 */
export function isWindowFrame(event: IpcMainInvokeEvent, host: BrowserWindow | null): host is BrowserWindow {
  const frame = event.senderFrame
  return !!host && !host.isDestroyed() && !!event.sender && !event.sender.isDestroyed() &&
    event.sender === host.webContents && !!frame && !frame.detached && frame === event.sender.mainFrame
}

export function requireMainFrame(event: IpcMainInvokeEvent) {
  const host = getMainWindow()
  if (!isWindowFrame(event, host)) {
    throw new Error('仅主窗口的主框架可执行此操作')
  }
  return host
}

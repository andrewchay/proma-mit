import type { IpcMainInvokeEvent } from 'electron'
import { getMainWindow } from '../main-window'

/** 只认主进程持有的窗口和仍在使用的顶层文档。 */
export function requireMainFrame(event: IpcMainInvokeEvent) {
  const host = getMainWindow()
  const frame = event.senderFrame
  if (!host || host.isDestroyed() || !event.sender || event.sender.isDestroyed() ||
      event.sender !== host.webContents || !frame || frame.detached || frame !== event.sender.mainFrame) {
    throw new Error('仅主窗口的主框架可执行此操作')
  }
  return host
}

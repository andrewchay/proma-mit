import type { IpcMain } from 'electron'
import { requireMainFrame } from './main-frame'

/** 仅用于主窗口独占的通道组。独立窗口须另行登记权限。 */
export function mainFrameHandler(ipc: Pick<IpcMain, 'handle'>): IpcMain['handle'] {
  return (channel, listener) => ipc.handle(channel, async (event, ...args) => {
    requireMainFrame(event)
    return listener(event, ...args)
  })
}

/**
 * 小红书封面上传。
 *
 * 走 CDP 的 DOM.setFileInputFiles：直接给页面的 <input type="file"> 赋值，
 * 不弹系统对话框、不依赖坐标。比模拟点击可靠——后者在小红书改版后会静默点错。
 *
 * 明确不降级到 Computer Use：那条路需要屏幕录制权限、依赖元素位置，
 * 容错反而更差。找不到 input 就让用户手动传，并说清楚原因。
 */
import { existsSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { BrowserWindow } from 'electron'

/** 封面上传控件的选择器候选。小红书换过实现，按优先级试。 */
const FILE_INPUT_SELECTORS = [
  'input[type="file"][accept*="image"]',
  'input[type="file"]',
]

/** 上传前的路径校验。错了会静默传错文件，所以单独抽出来测。 */
export function assertCoverPath(filePath: string): void {
  if (!filePath.trim()) throw new Error('封面路径不能为空')
  if (!isAbsolute(filePath)) throw new Error(`封面路径必须是绝对路径，收到 ${filePath}`)
  if (!/\.png$/i.test(filePath)) throw new Error('封面必须是 PNG 文件')
}

export type CdpFailureKind = 'no_file_input' | 'debugger_unavailable'

/** 把 CDP 的失败翻译成用户能照做的提示。 */
export function describeCdpFailure(kind: CdpFailureKind | string, detail?: string): string {
  if (kind === 'no_file_input') {
    return '没找到上传控件。请确认创作页已打开图片编辑模式（先手动上传一次图片进入编辑器），再重试。'
  }
  if (kind === 'debugger_unavailable') {
    return `无法连接页面调试接口${detail ? `：${detail}` : ''}。请关闭创作窗口重新打开后重试。`
  }
  return detail ?? '封面上传失败'
}

/**
 * 把封面写入临时文件并返回路径。
 *
 * CDP 的 setFileInputFiles 只认磁盘路径，不认内存 Buffer。
 * 用临时目录而不是用户目录：传完由系统回收，不污染用户文件。
 */
export function writeCoverTempFile(png: Buffer, handoffId: string): string {
  const safeId = handoffId.replace(/[^A-Za-z0-9_-]/g, '')
  if (!safeId) throw new Error('交接标识无效')
  const path = join(tmpdir(), `gravitas-xhs-cover-${safeId}.png`)
  writeFileSync(path, png)
  return path
}

/** 确认临时文件还在且非空——CDP 报的错通常很模糊，先自己查一遍。 */
export function assertCoverFileUsable(filePath: string): void {
  if (!existsSync(filePath)) throw new Error('封面文件不存在，请重新生成')
  if (statSync(filePath).size === 0) throw new Error('封面文件为空，请重新生成')
}

/** 在页面上下文里跑：返回第一个存在的 file input 选择器。 */
function findFileInputSelector(candidates: string[]): string | null {
  for (const selector of candidates) {
    if (document.querySelector(selector)) return selector
  }
  return null
}

/**
 * 用 CDP 把文件塞进页面的 file input。
 *
 * 失败时抛错并带上可操作的提示——静默失败比报错更糟，用户会以为传上去了。
 */
export async function uploadCoverToWindow(window: BrowserWindow, coverPath: string): Promise<void> {
  assertCoverPath(coverPath)
  assertCoverFileUsable(coverPath)

  const debuggerClient = window.webContents.debugger
  let attachedHere = false
  try {
    if (!debuggerClient.isAttached()) {
      debuggerClient.attach('1.3')
      attachedHere = true
    }
  } catch (error) {
    throw new Error(describeCdpFailure('debugger_unavailable', error instanceof Error ? error.message : undefined))
  }

  try {
    await debuggerClient.sendCommand('DOM.enable')

    const evaluated = await debuggerClient.sendCommand('Runtime.evaluate', {
      expression: `(${String(findFileInputSelector)})(${JSON.stringify(FILE_INPUT_SELECTORS)})`,
      returnByValue: true,
    }) as { result: { value?: string | null } }

    const selector = evaluated.result.value
    if (!selector) throw new Error(describeCdpFailure('no_file_input'))

    const { root } = await debuggerClient.sendCommand('DOM.getDocument') as { root: { nodeId: number } }
    const { nodeId } = await debuggerClient.sendCommand('DOM.querySelector', {
      nodeId: root.nodeId,
      selector,
    }) as { nodeId: number }
    if (!nodeId) throw new Error(describeCdpFailure('no_file_input'))

    await debuggerClient.sendCommand('DOM.setFileInputFiles', { nodeId, files: [coverPath] })
  } finally {
    // 只 detach 自己 attach 的，避免影响别处正在用的调试会话。
    if (attachedHere && debuggerClient.isAttached()) {
      try { debuggerClient.detach() } catch { /* 窗口可能已关闭 */ }
    }
  }
}

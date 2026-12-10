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

/** 图文发布页的路径。与 xiaohongshu-draft-editor.ts 的判定口径一致。 */
const PUBLISH_PATH = '/publish/publish'

/**
 * 当前页面是不是图文发布页。
 *
 * 必须有这道守卫：兜底选择器 `input[type="file"]` 会匹配页面上**任意**
 * file input（头像、视频……）。同 origin 下用户点到别的页面是允许的，
 * 不校验就会把封面静默传进头像控件——正好违背「宁可失败也不误导」。
 */
export function isCoverUploadPage(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  return parsed.origin === 'https://creator.xiaohongshu.com'
    && parsed.pathname === PUBLISH_PATH
    && parsed.searchParams.get('target') === 'image'
    && !parsed.searchParams.has('useDraft')
}

/** CDP 命令的超时。页面主线程卡住时 sendCommand 可能永不 settle。 */
const CDP_TIMEOUT_MS = 8000

/** 给 CDP 命令加超时——否则页面卡死会让 IPC 永不返回，按钮永久锁死。 */
async function withTimeout<T>(promise: Promise<T>, method: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`页面无响应（${method} 超时），请重新打开创作页后重试`)), CDP_TIMEOUT_MS)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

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
  return uploadImagesToXiaohongshuWindow(window, [coverPath])
}

export async function uploadImagesToXiaohongshuWindow(window: BrowserWindow, imagePaths: string[]): Promise<void> {
  if (!imagePaths.length) throw new Error('没有可上传的图片')
  for (const path of imagePaths) {
    assertCoverPath(path)
    assertCoverFileUsable(path)
  }

  // URL 守卫必须在 attach 之前：兜底选择器会匹配页面上任意 file input，
  // 停在头像页也会「成功」，把封面传错地方。
  if (!isCoverUploadPage(window.webContents.getURL())) {
    throw new Error('请先在创作窗口打开图文发布页，再上传封面。')
  }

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
    await withTimeout(debuggerClient.sendCommand('DOM.enable'), 'DOM.enable')

    const evaluated = await withTimeout(debuggerClient.sendCommand('Runtime.evaluate', {
      expression: `(${String(findFileInputSelector)})(${JSON.stringify(FILE_INPUT_SELECTORS)})`,
      returnByValue: true,
    }), 'Runtime.evaluate') as {
      result: { value?: string | null }
      exceptionDetails?: { text?: string }
    }

    // 页面脚本抛异常时 value 是 undefined，会被误判成「没找到控件」。
    // 分开报，否则归因错误会把人引向错误的方向。
    if (evaluated.exceptionDetails) {
      throw new Error(`页面脚本执行失败：${evaluated.exceptionDetails.text ?? '未知错误'}。请刷新创作页后重试。`)
    }

    const selector = evaluated.result.value
    if (!selector) throw new Error(describeCdpFailure('no_file_input'))

    const { root } = await withTimeout(debuggerClient.sendCommand('DOM.getDocument'), 'DOM.getDocument') as { root: { nodeId: number } }
    const { nodeId } = await withTimeout(debuggerClient.sendCommand('DOM.querySelector', {
      nodeId: root.nodeId,
      selector,
    }), 'DOM.querySelector') as { nodeId: number }
    if (!nodeId) throw new Error(describeCdpFailure('no_file_input'))

    if (!isCoverUploadPage(window.webContents.getURL())) throw new Error('创作页已切换，请重新打开图文发布页')
    await withTimeout(debuggerClient.sendCommand('DOM.setFileInputFiles', { nodeId, files: imagePaths }), 'DOM.setFileInputFiles')
  } catch (error) {
    // 已知错误（带中文提示的）原样抛；CDP 的英文原始错误翻译成可操作的话。
    if (error instanceof Error && /[一-龥]/.test(error.message)) throw error
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`上传控件已失效（${detail}）。请刷新创作页后重试。`)
  } finally {
    // 只 detach 自己 attach 的，避免影响别处正在用的调试会话。
    if (attachedHere && debuggerClient.isAttached()) {
      try { debuggerClient.detach() } catch { /* 窗口可能已关闭 */ }
    }
  }
}

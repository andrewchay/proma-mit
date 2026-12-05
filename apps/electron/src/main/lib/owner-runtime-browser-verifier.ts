/**
 * Owner 运行验证：受管浏览器断言执行器。
 *
 * 职责：只读打开工作区内的 HTML 成果，在受管浏览器上下文执行系统内置断言，产出逐项结果。
 * 边界：
 * - 文件必须落在给定工作区根内，拒绝符号链接、非 HTML、越界路径；
 * - 使用独立 partition，网络请求被阻断；本地仅加载目标 HTML 和冻结范围中明确列出的脚本/样式；
 * - 断言脚本来自内置模板，本模块不接受调用方传入脚本；
 * - 本模块只产出证据，不判断业务质量，也不写入工作区文件。
 */

import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { constants as osConstants, setPriority, tmpdir } from 'node:os'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { OWNER_RUNTIME_ASSERTION_TEMPLATES, type OwnerRuntimeAssertionTemplate, selectOwnerRuntimeAssertionTemplates } from './owner-runtime-assertion-templates'
import { browserCaseFixtureScript, browserCaseStepsScript, OWNER_BROWSER_CASE_REQUEST_COUNT } from './owner-runtime-browser-case'

export interface OwnerRuntimeBrowserCheckResult {
  id: string
  title: string
  status: 'passed' | 'failed' | 'skipped'
  detail: string
}

export interface OwnerRuntimeBrowserRunResult {
  checks: OwnerRuntimeBrowserCheckResult[]
  durationMs: number
  timedOut: boolean
  notStarted?: true
  /** 实际验证的文件（相对工作区） */
  relativePath: string
}

export interface OwnerRuntimeBrowserRunInput {
  filePath: string
  resourcePaths?: readonly string[]
  templates: readonly OwnerRuntimeAssertionTemplate[]
  timeoutMs: number
}

export type OwnerRuntimeBrowserRunner = (input: OwnerRuntimeBrowserRunInput) => Promise<OwnerRuntimeBrowserRunResult>

export class OwnerRuntimeVerificationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OwnerRuntimeVerificationError'
  }
}

async function checkCounterInput(contents: Electron.WebContents, targetUrl: string): Promise<{ passed: boolean; detail: string }> {
  const inspect = async <T>(script: string): Promise<T> => {
    if (contents.getURL() !== targetUrl) throw new Error('计数器检查期间已离开目标页面')
    return contents.executeJavaScript(script)
  }
  const readCount = () => inspect<string>("document.querySelector('#count').textContent.trim()")
  const selectors = ['#increment', '#increment', '#reset']
  const input = contents.debugger
  const press = async (key: 'Tab' | 'Enter', windowsVirtualKeyCode: number) => {
    const event = { key, code: key, windowsVirtualKeyCode }
    await input.sendCommand('Input.dispatchKeyEvent', key === 'Enter'
      ? { ...event, type: 'keyDown', text: '\r', unmodifiedText: '\r' }
      : { ...event, type: 'rawKeyDown' })
    await input.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' })
  }
  input.attach()
  try {
    await input.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
    const mouse = [await readCount()]
    for (const selector of selectors) {
      const point = await inspect<{ x: number; y: number }>(`(() => {
        const button = document.querySelector(${JSON.stringify(selector)})
        button.scrollIntoView({ block: 'center', inline: 'center' })
        const rect = button.getBoundingClientRect()
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      })()`)
      await input.sendCommand('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 })
      await input.sendCommand('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 })
      mouse.push(await readCount())
    }
    const keyboard = [await readCount()]
    const focusTrace: string[] = []
    for (const selector of selectors) {
      const targetFocused = () => inspect<boolean>(`document.activeElement?.matches(${JSON.stringify(selector)}) === true`)
      let tabs = 0
      for (; tabs < 30 && !await targetFocused(); tabs++) await press('Tab', 9)
      if (!await targetFocused()) return { passed: false, detail: '无法通过 Tab 聚焦计数器按钮' }
      focusTrace.push(`${selector}（${tabs} 次 Tab）`)
      await press('Enter', 13)
      keyboard.push(await readCount())
    }
    return {
      passed: mouse.join(',') === '0,1,2,0' && keyboard.join(',') === '0,1,2,0',
      detail: `鼠标：${mouse.join(' → ')}；Enter：${keyboard.join(' → ')}；Tab 焦点：${focusTrace.join(' → ')}`,
    }
  } finally { if (input.isAttached()) input.detach() }
}

const DEFAULT_TIMEOUT_MS = 60_000
/**
 * 每次验证使用独立的内存 partition（无 `persist:` 前缀即不落盘）。
 * 共用同一 partition 时，并行验证会互相清空/覆盖 localStorage，
 * 让"持久化"证据串到别的项目上。
 */
function createVerificationPartition(): string {
  return `owner-runtime-verification-${randomUUID()}`
}

let injectedRunner: OwnerRuntimeBrowserRunner | null = null

/** 测试与后续发行片注入执行器；传 null 恢复默认受管浏览器实现。 */
export function setOwnerRuntimeBrowserRunner(runner: OwnerRuntimeBrowserRunner | null): void {
  injectedRunner = runner
}

/**
 * 解析并校验待验证文件：必须位于工作区根内、非符号链接、扩展名为 HTML。
 * 校验失败直接抛错，不做"降级为跳过"，避免把环境问题伪装成通过。
 */
export function resolveOwnerRuntimeVerificationTarget(workspaceRoot: string, relativePath: string): string {
  if (!workspaceRoot?.trim()) throw new OwnerRuntimeVerificationError('缺少工作区根目录')
  const trimmed = relativePath?.trim()
  if (!trimmed) throw new OwnerRuntimeVerificationError('缺少待验证文件路径')
  if (isAbsolute(trimmed)) throw new OwnerRuntimeVerificationError('只接受工作区内相对路径')
  const root = resolve(workspaceRoot)
  const target = resolve(root, trimmed)
  const inside = relative(root, target)
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) throw new OwnerRuntimeVerificationError('待验证文件不在工作区内')
  if (!existsSync(target)) throw new OwnerRuntimeVerificationError(`待验证文件不存在：${relativePath}`)
  if (lstatSync(target).isSymbolicLink()) throw new OwnerRuntimeVerificationError('拒绝对符号链接验证')
  if (!['.html', '.htm'].includes(extname(target).toLowerCase())) throw new OwnerRuntimeVerificationError('目前只支持验证 HTML 成果')
  // 再次用真实路径确认没有借父目录软链逃出工作区。
  const realTarget = realpathSync(target)
  const realInside = relative(realpathSync(root), realTarget)
  if (!realInside || realInside.startsWith('..') || isAbsolute(realInside)) throw new OwnerRuntimeVerificationError('待验证文件真实路径不在工作区内')
  return realTarget
}

/**
 * 执行一次浏览器断言验证。
 *
 * @param input.workspaceRoot 工作区根（成果必须在其内）
 * @param input.relativePath 相对工作区的 HTML 路径
 * @param input.intents Owner 声明的检查意图，用于选择内置断言
 */
export async function runOwnerRuntimeBrowserAssertions(input: {
  workspaceRoot: string
  relativePath: string
  intents: readonly string[]
  /** 显式指定断言模板（来自 browser: 验证命令）；缺省才按意图选择。 */
  templates?: readonly OwnerRuntimeAssertionTemplate[]
  /** 已冻结范围中明确列出的脚本及样式，不能扩展到其他本地文件。 */
  resourcePaths?: readonly string[]
  timeoutMs?: number
  /** 拿到唯一浏览器槽位后重新核对授权和快照。 */
  beforeStart?: () => string | void
}): Promise<OwnerRuntimeBrowserRunResult> {
  const runner = injectedRunner ?? defaultBrowserRunner
  const run = browserQueue.then((): OwnerRuntimeBrowserRunResult | Promise<OwnerRuntimeBrowserRunResult> => {
    const templates = input.templates ? [...input.templates] : selectOwnerRuntimeAssertionTemplates(input.intents)
    const denied = input.beforeStart?.()
    if (denied) return {
      checks: templates.map(template => ({ id: template.id, title: template.title, status: 'skipped', detail: denied.slice(0, 500) })),
      relativePath: input.relativePath, durationMs: 0, timedOut: false, notStarted: true,
    }
    const filePath = resolveOwnerRuntimeVerificationTarget(input.workspaceRoot, input.relativePath)
    const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const root = resolve(input.workspaceRoot), realRoot = realpathSync(root)
    const resourcePaths = (input.resourcePaths ?? []).map(path => {
      if (isAbsolute(path) || !['.js', '.mjs', '.css'].includes(extname(path).toLowerCase())) throw new OwnerRuntimeVerificationError('验证资源必须是范围内的脚本或样式')
      const target = resolve(root, path), inside = relative(root, target)
      if (!inside || inside.startsWith('..') || isAbsolute(inside) || !existsSync(target)) throw new OwnerRuntimeVerificationError('验证资源不在工作区内或不存在')
      const stat = lstatSync(target)
      if (stat.isSymbolicLink() || !stat.isFile()) throw new OwnerRuntimeVerificationError('验证资源必须是普通文件，不能为符号链接')
      const real = realpathSync(target), realInside = relative(realRoot, real)
      if (!realInside || realInside.startsWith('..') || isAbsolute(realInside)) throw new OwnerRuntimeVerificationError('验证资源真实路径不在工作区内')
      return real
    })
    return runner({ filePath, resourcePaths, templates, timeoutMs })
  })
  browserQueue = run.then(() => undefined, () => undefined)
  const result = await run
  return { ...result, relativePath: input.relativePath }
}

/** 内置断言总数，供诊断与边界展示使用。 */
export function ownerRuntimeAssertionCount(): number {
  return OWNER_RUNTIME_ASSERTION_TEMPLATES.length
}

let browserQueue = Promise.resolve()

export function createOwnerBrowserResourceLimit() {
  let previous: { pid: number; creationTime: number; seconds: number; sampledAt: number } | undefined
  let busySamples = 0
  let memorySamples = 0
  return (metric: Electron.ProcessMetric | undefined, sampledAt: number): string | null => {
    if (!metric) { previous = undefined; busySamples = memorySamples = 0; return null }
    if (previous && (metric.pid !== previous.pid || metric.creationTime !== previous.creationTime)) {
      previous = undefined
      busySamples = memorySamples = 0
    }
    memorySamples = metric.memory.workingSetSize > 512 * 1024 ? memorySamples + 1 : 0
    const seconds = metric.cpu.cumulativeCPUUsage
    if (seconds !== undefined) {
      const elapsed = previous ? (sampledAt - previous.sampledAt) / 1000 : 0
      const used = previous ? seconds - previous.seconds : 0
      busySamples = elapsed > 0 && used / elapsed >= 0.90 ? busySamples + 1 : 0
      previous = { pid: metric.pid, creationTime: metric.creationTime, seconds, sampledAt }
    } else {
      busySamples = 0
      previous = undefined
    }
    if (memorySamples >= 2) return '验证浏览器连续超过 512 MiB 内存预算'
    if (busySamples >= 4) return '验证浏览器持续占用约一个逻辑核，超过本地 CPU 预算'
    return null
  }
}

/**
 * 默认执行器：隐藏窗口 + 独立 partition + 阻断非 file 请求。
 * 单独抽出以便测试注入假实现，真实执行路径需要 Electron 运行时。
 */
const defaultBrowserRunner: OwnerRuntimeBrowserRunner = async ({ filePath, resourcePaths = [], templates, timeoutMs }) => {
  const { app, BrowserWindow, session, webContents } = await import('electron')
  const partition = createVerificationPartition()
  const partitionSession = session.fromPartition(partition)
  // 只允许本次 HTML、明确声明的脚本/样式、data: 与 about:。放宽到任意 file: 会让页面跳到本机其他文件，
  // 而断言会把页面文本写进证据详情，等于把本地文件内容带进证据链。
  const allowedTarget = pathToFileURL(filePath).href
  const allowedResources = new Set(resourcePaths.map(path => pathToFileURL(path).href))
  const pageErrors: string[] = []
  partitionSession.webRequest.onBeforeRequest((details, callback) => {
    const url = new URL(details.url)
    url.hash = ''
    url.search = ''
    const allowed = url.href === allowedTarget || (details.resourceType !== 'mainFrame' && allowedResources.has(url.href))
    const blocked = !allowed && !/^(data|about):/i.test(details.url)
    if (blocked && (details.resourceType === 'script' || details.resourceType === 'stylesheet')) pageErrors.push('页面脚本或样式未在冻结验证范围内，已阻止加载')
    callback({ cancel: blocked })
  })
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: false,
    },
  })
  const startedAt = Date.now()
  const interrupt = new AbortController()
  const resourceLimit = createOwnerBrowserResourceLimit()
  let prioritizedProcess: string | undefined
  const sampleResources = setInterval(() => {
    if (window.isDestroyed() || interrupt.signal.aborted) return
    const contents = window.webContents
    const pid = contents.getOSProcessId()
    if (pid <= 0 || webContents.getAllWebContents().some(other => other.id !== contents.id && other.getOSProcessId() === pid)) return
    const metric = app.getAppMetrics().find(item => item.pid === pid)
    if (metric) {
      const processKey = `${pid}:${metric.creationTime}`
      if (prioritizedProcess !== processKey) {
        prioritizedProcess = processKey
        try { setPriority(pid, osConstants.priority.PRIORITY_BELOW_NORMAL) }
        catch { /* 平台不允许调整时仍保留资源监测与约束。 */ }
      }
    }
    const limit = resourceLimit(metric, performance.now())
    if (!limit) return
    interrupt.abort(new OwnerRuntimeVerificationError(limit + '，已停止本次验证，原成果已保留'))
    // 只销毁本次独占的渲染进程，异常页面卡死也能释放资源。
    try { contents.forcefullyCrashRenderer() }
    catch { /* 渲染进程可能刚自行退出；中断回执已保留。 */ }
  }, 1000)
  sampleResources.unref()
  const onConsole = (_event: unknown, level: number, message: string) => {
    if (level >= 3) pageErrors.push(message.slice(0, 200))
  }
  window.webContents.on('console-message', onConsole as never)
  window.webContents.on('did-fail-load', (_event, code, description) => { pageErrors.push(`${code} ${description}`.slice(0, 200)) })
  // 验证 partition 是一次性数据；断言之间必须能重载，不能让页面的 beforeunload 阻断整个验证器。
  window.webContents.on('will-prevent-unload', event => event.preventDefault())
  // 成果不能把窗口导航到别处：离开本次目标即取消，防止借导航读取其他本地文件。
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== allowedTarget && !url.startsWith(`${allowedTarget}#`) && !url.startsWith(`${allowedTarget}?`)) {
      event.preventDefault()
      pageErrors.push('页面尝试导航到其他地址，已阻止')
    }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const checks: OwnerRuntimeBrowserCheckResult[] = []
  let timedOut = false
  const deadline = startedAt + timeoutMs
  /** 受控等待：超过剩余预算即放弃并终止页面加载，避免异常页面让验证长期不返回。 */
  const withinDeadline = async <T>(work: () => Promise<T>, label: string): Promise<T> => {
    interrupt.signal.throwIfAborted()
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error(`${label} 超时`)
    let timer: ReturnType<typeof setTimeout> | undefined
    let onInterrupt: (() => void) | undefined
    try {
      return await Promise.race([
        new Promise<never>((_resolve, reject) => {
          onInterrupt = () => reject(interrupt.signal.reason)
          interrupt.signal.addEventListener('abort', onInterrupt, { once: true })
        }),
        work(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            // 停止加载，让挂起的 loadFile/求值尽快结束；随后由外层按超时处理。
            if (!window.isDestroyed()) window.webContents.stop()
            reject(new Error(`${label} 超时`))
          }, remaining)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
      if (onInterrupt) interrupt.signal.removeEventListener('abort', onInterrupt)
    }
  }
  const fixture = templates[0]?.browserCase?.fixture
  let fixtureDirectory: string | undefined
  let fixturePreloadId: string | undefined
  const installFixture = (failure: boolean) => {
    if (!fixture) return
    fixtureDirectory ??= mkdtempSync(join(tmpdir(), 'owner-browser-fixture-'))
    const preloadPath = join(fixtureDirectory, failure ? 'failure.cjs' : 'response.cjs')
    // 由隔离分区在每次页面脚本执行前安装模拟，重载时更换为离线响应。
    writeFileSync(preloadPath, `if (process.isMainFrame) require('electron').contextBridge.executeInMainWorld({
      func: () => { ${browserCaseFixtureScript(fixture, failure)} }
    })`, { mode: 0o600 })
    if (fixturePreloadId) partitionSession.unregisterPreloadScript(fixturePreloadId)
    fixturePreloadId = partitionSession.registerPreloadScript({ type: 'frame', filePath: preloadPath })
  }
  try {
    // 独立 partition 已隔离历史数据；仍清一次，防止同名会话被复用时残留。
    await withinDeadline(() => partitionSession.clearStorageData({
      storages: ['localstorage', 'indexdb', 'websql', 'cookies', 'serviceworkers', 'cachestorage'],
    }), '清理历史存储')
    if (fixture) installFixture(fixture.body === null)
    await withinDeadline(() => window.loadFile(filePath), '页面加载')
    // 注入错误收集器，供 html.loads 断言读取；注入失败不致命。
    await withinDeadline(
      () => window.webContents.executeJavaScript(`window.__ownerAssertionErrors = ${JSON.stringify(pageErrors)}; true`),
      '错误收集器注入',
    ).catch(() => undefined)
    for (const template of templates) {
      if (Date.now() >= deadline) { timedOut = true; break }
      // 成果可能在加载期把窗口导航到别的本地文件：一旦离开目标地址，
      // 后面的断言会读到另一份文档，必须立即失败并停止，不能产出任何证据。
      const currentUrl = window.webContents.getURL()
      if (currentUrl !== allowedTarget) {
        pageErrors.push(`页面已离开目标地址：${currentUrl.slice(0, 200)}`)
        checks.push({ id: template.id, title: template.title, status: 'failed', detail: '页面已导航到其他地址，拒绝读取该文档' })
        break
      }
      try {
        if (template.id.startsWith('diary.')) {
          await withinDeadline(() => window.loadFile(filePath), '日记断言初始化')
          if (window.webContents.getURL() !== allowedTarget) throw new Error('初始化后已离开目标页面')
        }
        type AssertionResult = { passed?: boolean; skipped?: boolean; detail?: string; bestScore?: string } | null
        let raw: AssertionResult
        if (template.browserCase) {
          const { steps } = template.browserCase
          const perform = async (phase: typeof steps) => {
            if (window.webContents.getURL() !== allowedTarget) throw new Error('交互检查期间已离开目标页面')
            const result = await withinDeadline(() => window.webContents.executeJavaScriptInIsolatedWorld(1001, [{
              code: browserCaseStepsScript(phase.filter(step => step[0] !== 'reload')),
            }], true), `断言 ${template.id}`) as AssertionResult
            if (result?.passed && template.browserCase?.fixture) {
              const requested = await withinDeadline(() => window.webContents.executeJavaScript(
                `window[${JSON.stringify(OWNER_BROWSER_CASE_REQUEST_COUNT)}] > 0`,
              ), '核对离线模拟请求')
              if (!requested) return { passed: false, detail: '页面未发出冻结用例指定的模拟请求' }
            }
            return result
          }
          const reload = steps.findIndex(step => step[0] === 'reload')
          raw = await perform(reload < 0 ? steps : steps.slice(0, reload))
          if (raw?.passed && reload >= 0) {
            installFixture(true)
            await withinDeadline(() => window.loadFile(filePath), '重新打开页面检查缓存')
            const after = await perform(steps.slice(reload + 1))
            raw = { passed: after?.passed === true, detail: `${raw.detail}；重新加载后：${after?.detail ?? '没有结果'}` }
          }
          if (pageErrors.length) raw = { passed: false, detail: '交互期间存在页面脚本或资源错误' }
          else if (template.browserCase.fixture) raw = { ...raw, detail: `离线模拟：${raw?.detail ?? '没有结果'}` }
        } else {
          raw = await withinDeadline(() => window.webContents.executeJavaScript(template.script, true), `断言 ${template.id}`) as AssertionResult
        }
        if (template.id === 'counter.mouse-keyboard' && raw?.passed === true) {
          raw = await withinDeadline(() => checkCounterInput(window.webContents, allowedTarget), '计数器鼠标与键盘检查')
        }
        if (template.id === 'storage.best-score' && raw?.passed === true) {
          const before = raw.bestScore
          await withinDeadline(() => window.loadFile(filePath), '最高分刷新检查')
          if (window.webContents.getURL() !== allowedTarget) throw new Error('刷新后已离开目标页面')
          const after = await withinDeadline(() => window.webContents.executeJavaScript(template.script, true), '刷新后最高分检查') as typeof raw
          raw = after?.passed === true && before && after.bestScore === before
            ? { ...after, detail: `${after.detail}；刷新后保持一致` }
            : { passed: false, detail: '刷新后最高分未恢复，或持久值发生变化' }
        }
        if (template.id === 'diary.save-reload' && raw?.passed === true) {
          await withinDeadline(() => window.loadFile(filePath), '日记刷新检查')
          if (window.webContents.getURL() !== allowedTarget) throw new Error('刷新后已离开目标页面')
          const after = await withinDeadline(() => window.webContents.executeJavaScript(template.script, true), '刷新后日记检查') as typeof raw
          raw = after?.passed === true ? { ...after, detail: `${after.detail}；刷新后保持一致` } : { passed: false, detail: '刷新后日记未在原日期回顾中恢复' }
        }
        const status = raw?.passed === true ? 'passed' : raw?.skipped === true ? 'skipped' : 'failed'
        checks.push({ id: template.id, title: template.title, status, detail: String(raw?.detail ?? '').slice(0, 500) })
      } catch (error) {
        const message = (error as Error).message
        const isTimeout = message.includes('超时') || message.includes('timeout')
        if (isTimeout) timedOut = true
        checks.push({ id: template.id, title: template.title, status: 'failed', detail: `断言执行失败：${message}`.slice(0, 500) })
        if (timedOut || interrupt.signal.aborted) break
      }
    }
  } catch (error) {
    // 加载失败或被导航中止：此时没有断言结果，必须为每条断言留下失败记录，
    // 而不是返回"空证据"让调用方自行解读。
    const message = (error as Error).message
    if (message.includes('超时') || message.includes('timeout')) timedOut = true
    pageErrors.push(message.slice(0, 200))
    for (const template of templates) {
      if (checks.some(check => check.id === template.id)) continue
      checks.push({ id: template.id, title: template.title, status: 'failed', detail: `页面未能完成加载：${message}`.slice(0, 500) })
    }
  } finally {
    clearInterval(sampleResources)
    window.webContents.off('console-message', onConsole as never)
    if (!window.isDestroyed()) window.destroy()
    if (fixturePreloadId) partitionSession.unregisterPreloadScript(fixturePreloadId)
    if (fixtureDirectory) rmSync(fixtureDirectory, { recursive: true, force: true })
  }
  // 预算中断是未完成的验证，沿用现有 timeout 证据分类，避免误当行为断言失败。
  return { checks, durationMs: Date.now() - startedAt, timedOut: timedOut || interrupt.signal.aborted, relativePath: filePath }
}

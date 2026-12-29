import { createDockIcon } from './lib/dock-icon'
import { getMainWindow, setMainWindow } from './main-window'
import { app, BrowserWindow, dialog, Menu, nativeTheme, powerMonitor, protocol, screen, shell } from 'electron'
import { dirname, join } from 'path'
import { existsSync, readFileSync } from 'fs'
import { AGENT_IPC_CHANNELS, PROJECT_IPC_CHANNELS, SYSTEM_NOTIFICATION_IPC_CHANNELS } from '@gravitas/shared'
import { PERFORMANCE_REVIEW_NOTIFICATION } from '../types/performance-monitor'
import {
  APP_DEEP_LINK_PROTOCOL,
  APP_DISPLAY_NAME,
  APP_CONFIG_DIR_NAME,
  APP_PROCESS_NAME,
  APP_IS_DEV,
  APP_DEV_USER_DATA_DIR_NAME,
  APP_AUTOMATIC_SIDE_EFFECTS,
  APP_UPDATES_ENABLED,
  APP_SERVICE_PORTS,
} from './lib/app-identity'
export { getMainWindow } from './main-window'
import { bindStartupProfile, validateIsolatedPath } from './lib/startup-profile'
import { assertSmokeTestConfigDir, getPackagedTestConfigDir } from './lib/test-build-identity'

app.setName(APP_DISPLAY_NAME)
const requestedRoot = process.env.PROMA_TEST_CONFIG_DIR
if (requestedRoot !== undefined) validateIsolatedPath(requestedRoot, app.getPath('appData'))
const allowMultipleInstancesForTest = process.env.PROMA_ALLOW_MULTI_INSTANCE === '1' && requestedRoot !== undefined
const packagedMetadata: unknown = app.isPackaged
  ? JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8'))
  : undefined
const packagedTestConfigDir = getPackagedTestConfigDir(
  app.isPackaged,
  packagedMetadata,
  app.getPath('appData'),
  process.env.PROMA_TEST_CONFIG_DIR,
  allowMultipleInstancesForTest,
)
assertSmokeTestConfigDir(process.env.GRAVITAS_PACKAGE_SMOKE === '1', packagedTestConfigDir, process.env.PROMA_TEST_CONFIG_DIR)
const explicitIsolation = process.env.GRAVITAS_PACKAGE_SMOKE === '1' || allowMultipleInstancesForTest
if (!packagedTestConfigDir && requestedRoot !== undefined && !explicitIsolation) {
  throw new Error('测试配置必须显式启用隔离模式')
}
const isolatedRoot = packagedTestConfigDir ?? requestedRoot
const isolatedUserData = packagedTestConfigDir
  ? join(dirname(packagedTestConfigDir), 'electron')
  : isolatedRoot ? join(isolatedRoot, 'electron') : undefined
bindStartupProfile(APP_CONFIG_DIR_NAME, app.getPath('appData'), isolatedRoot, isolatedUserData)
if (isolatedUserData && isolatedRoot) {
  process.env.PROMA_TEST_CONFIG_DIR = isolatedRoot
  app.setPath('userData', isolatedUserData)
} else if (APP_IS_DEV) {
  // 必须在获取单实例锁之前设置，Stable 的原 userData 路径保持不变。
  app.setPath('userData', join(app.getPath('appData'), APP_DEV_USER_DATA_DIR_NAME))
}
console.log(`[启动] ${APP_DISPLAY_NAME} userData=${app.getPath('userData')}`)

// 不同渠道使用独立 userData；每个渠道仍只允许一个实例。

// 单实例锁：防止重复启动同一个版本（dev/prod 因 userData 已隔离，互不影响）
//
// 失败的常见原因：用户升级新版本时旧版进程仍在后台运行（macOS 关闭窗口 = hide
// 不退出）。原先此处直接 process.exit(0)，没有任何用户可见反馈——如果旧进程
// 卡在启动期，second-instance 也唤不起窗口，用户表现就是"双击应用没反应"。
// 改为：留下 stderr 排查线索后正常退出，让 Electron 触发已存在实例的
// second-instance 事件，由主实例负责显示窗口。
if (!allowMultipleInstancesForTest && !app.requestSingleInstanceLock()) {
  console.warn(
    `[启动] 已有 ${APP_DISPLAY_NAME} 进程持有单实例锁，本次启动将退出。\n` +
      `  如果窗口未出现，可能旧进程已卡死。请运行 \`killall ${APP_PROCESS_NAME}\` 后重试。`,
  )
  app.quit()
} else {
  if (allowMultipleInstancesForTest) console.warn('[启动] 开发/测试多实例模式已启用')
  // 主流程：正常启动（单实例锁已获取）
  registerProtocolsAndHandlers()
}

function registerProtocolsAndHandlers(): void {
  // 注册自定义协议方案为"特权"（必须在 app ready 之前）
  // 用于内联预览本地文件（renderer 用 iframe 加载 proma-file:// 资源）
  protocol.registerSchemesAsPrivileged([
    { scheme: 'proma-file', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
    { scheme: APP_DEEP_LINK_PROTOCOL, privileges: { standard: true, secure: true } },
  ])

  // Windows: 禁用 LCD 次像素抗锯齿（ClearType），改用灰度 AA。
  // ClearType 是为浅色背景+深色文字设计的，在深色代码块背景下会产生彩色边缘，导致文字模糊。
  if (process.platform === 'win32') {
    app.commandLine.appendSwitch('disable-lcd-text')
  }

  // macOS 文件关联：在 app ready 之前注册 open-file 事件
  app.on('open-file', (event, filePath) => {
    event.preventDefault()
    handleMigrationFileOpen(filePath)
  })

  // Windows 文件关联：当用户双击文件时，新实例的参数会通过 second-instance 传给已有实例
  app.on('second-instance', (_event, argv) => {
    showAndFocusMainWindow()
    const fileArg = argv.find((arg) => arg.endsWith('.gravi-backup') || arg.endsWith('.gravi-team'))
    if (fileArg) {
      handleMigrationFileOpen(fileArg)
    }
    const mcpAuthArg = argv.find((arg) => arg.startsWith(`${APP_DEEP_LINK_PROTOCOL}://mcp-auth`))
    if (mcpAuthArg) {
      handleMcpOAuthCallback(mcpAuthArg)
    }
  })

  // macOS DeepLink 回调
  app.on('open-url', (event, url) => {
    if (url.startsWith(`${APP_DEEP_LINK_PROTOCOL}://mcp-auth`)) {
      event.preventDefault()
      handleMcpOAuthCallback(url)
    }
  })
}



import { getSettings, updateSettings } from './lib/settings-service'
import { handlePromaFileRequest } from './lib/local-file-protocol'

// 处理 EPIPE 错误：当 stdout/stderr 管道被关闭时（如 electronmon 重启），忽略写入错误
// 这在开发环境热重载时经常发生，不影响应用功能
process.stdout?.on?.('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EPIPE') return
  throw err
})
process.stderr?.on?.('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EPIPE') return
  throw err
})

// 清理本地环境中的 ANTHROPIC_* 变量，防止干扰应用的认证流程
// Electron 桌面应用通过渠道系统管理 API Key，不应受终端环境变量影响
// 注意：此操作必须在 initializeRuntime()（loadShellEnv）之前执行
for (const key of Object.keys(process.env)) {
  if (key.startsWith('ANTHROPIC_')) {
    delete process.env[key]
  }
}

import { createApplicationMenu } from './menu'
import { registerIpcHandlers } from './ipc'
import { createTray, destroyTray } from './tray'
import { initializeRuntime } from './lib/runtime-init'
import { seedBundledWorkflowTemplates, seedDefaultSkills, seedDefaultAgents, seedDefaultTools, seedMarketingSkills, seedNewMediaSkills } from './lib/config-paths'
import { syncMarketingSkillsForAllWorkspaces } from './lib/marketing-skills-sync'
import { upgradeDefaultSkillsInWorkspaces } from './lib/agent-workspace-manager'
import { stopAllAgents, killOrphanedClaudeSubprocesses } from './lib/agent-service'
import { completeMcpOAuthCallback } from './lib/agent-runtime/mcp-oauth-pending'
import { stopAllGenerations } from './lib/chat-service'
import { initAutoUpdater, cleanupUpdater } from './lib/updater/auto-updater'
import { rescanProjectRoots, startWorkspaceWatcher, stopWorkspaceWatcher } from './lib/workspace-watcher'
import { startChatToolsWatcher, stopChatToolsWatcher } from './lib/chat-tools-watcher'
import { getIsQuitting, setQuitting } from './lib/app-lifecycle'
import { resolveWindowCloseAction } from './lib/window-close-policy'
import { registerBridge, startAllBridges, stopAllBridges } from './lib/bridge-registry'
import { feishuBridgeManager } from './lib/feishu-bridge-manager'
import { getFeishuMultiBotConfig } from './lib/feishu-config'
import { dingtalkBridgeManager } from './lib/dingtalk-bridge-manager'
import { getDingTalkMultiBotConfig } from './lib/dingtalk-config'
import { wechatBridge } from './lib/wechat-bridge'
import { getWeChatConfig } from './lib/wechat-config'
import { createQuickTaskWindow, toggleQuickTaskWindow, destroyQuickTaskWindow } from './lib/quick-task-window'
import {
  createVoiceDictationWindow,
  toggleVoiceDictationWindow,
  destroyVoiceDictationWindow,
  shouldSuppressVoiceDictationActivate,
} from './lib/voice-dictation-window'
import { registerGlobalShortcut, unregisterAllGlobalShortcuts } from './lib/global-shortcut-service'
import { TRAY_IPC_CHANNELS } from '../types'

const MIGRATION_IPC_OPEN = 'migration:open-import-file'

/** 检查文件路径是否为迁移文件，如果是则通知渲染进程打开导入流程 */
function handleMigrationFileOpen(filePath: string): void {
  if (filePath.endsWith('.gravi-backup') || filePath.endsWith('.gravi-team')) {
    sendToMainWindow(MIGRATION_IPC_OPEN, { filePath })
  }
}

/** 处理当前版本的 MCP OAuth 回调。 */
async function handleMcpOAuthCallback(callbackUrl: string): Promise<void> {
  const result = await completeMcpOAuthCallback(callbackUrl, APP_DEEP_LINK_PROTOCOL)
  if (!result) return
  showAndFocusMainWindow()
  getMainWindow()?.webContents.send(AGENT_IPC_CHANNELS.MCP_AUTH_RESOLVED, result)
}

// ===== Bridge 注册（新增 Bridge 只需在此添加一个 registerBridge 调用） =====

registerBridge({
  name: '飞书 BridgeManager',
  shouldAutoStart: () => {
    const config = getFeishuMultiBotConfig()
    return config.bots.some((b) => b.enabled && b.appId && b.appSecret)
  },
  start: () => feishuBridgeManager.startAll(),
  stop: () => feishuBridgeManager.stopAll(),
})

registerBridge({
  name: '钉钉 BridgeManager',
  shouldAutoStart: () => {
    const config = getDingTalkMultiBotConfig()
    return config.bots.some((b) => b.enabled && b.clientId && b.clientSecret)
  },
  start: () => dingtalkBridgeManager.startAll(),
  stop: () => dingtalkBridgeManager.stopAll(),
})

registerBridge({
  name: '微信 Bridge',
  shouldAutoStart: () => {
    const config = getWeChatConfig()
    return !!(config.enabled && config.credentials)
  },
  start: () => wechatBridge.start(),
  stop: () => wechatBridge.stop(),
})

let mainWindow: BrowserWindow | null = null

function installWindowsZoomInFallback(win: BrowserWindow): void {
  if (process.platform !== 'win32') return

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.control || input.alt || input.meta) return

    // Windows 下主键盘的 Ctrl++ 常会以 Ctrl+= 上报；小键盘加号也需要兜底。
    const key = input.key.toLowerCase()
    if (!['=', '+', 'numadd', 'add'].includes(key)) return

    event.preventDefault()
    const currentZoomLevel = win.webContents.getZoomLevel()
    win.webContents.setZoomLevel(Math.min(currentZoomLevel + 0.5, 9))
  })
}

/**
 * 检查窗口是否在可用显示器范围内
 * 处理外接显示器断开后窗口位于不可见区域的情况
 */
function ensureWindowOnScreen(win: BrowserWindow): void {
  const bounds = win.getBounds()
  const displays = screen.getAllDisplays()
  // 检查窗口中心点是否在任一显示器范围内
  const centerX = bounds.x + bounds.width / 2
  const centerY = bounds.y + bounds.height / 2
  const isOnScreen = displays.some((display) => {
    const { x, y, width, height } = display.workArea
    return centerX >= x && centerX <= x + width && centerY >= y && centerY <= y + height
  })
  if (!isOnScreen) {
    // 窗口不在任何屏幕内，移动到主显示器居中位置
    const primary = screen.getPrimaryDisplay()
    const { x, y, width, height } = primary.workArea
    win.setBounds({
      x: x + Math.round((width - bounds.width) / 2),
      y: y + Math.round((height - bounds.height) / 2),
      width: bounds.width,
      height: bounds.height,
    })
    console.log('[窗口] 窗口已重新定位到主显示器')
  }
}

/** 显示并聚焦主窗口，确保窗口在可见区域；若窗口已销毁则重新创建 */
function showAndFocusMainWindow(): void {
  if (process.platform === 'darwin') {
    app.show()
  }

  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  ensureWindowOnScreen(mainWindow)
  if (mainWindow.isMinimized()) {
    mainWindow.restore()
  }
  mainWindow.show()
  mainWindow.focus()
}

/**
 * Get the appropriate app icon path for the current platform
 */
function _getIconPath(): string {
  // resources 在 build:resources 阶段被复制到 dist/ 下，与 main.cjs 同级
  const resourcesDir = join(__dirname, 'resources')

  if (process.platform === 'darwin') {
    return join(resourcesDir, 'icon.icns')
  } else if (process.platform === 'win32') {
    return join(resourcesDir, 'icon.ico')
  } else {
    return join(resourcesDir, 'icon.png')
  }
}

function saveMainWindowState(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const isMaximized = mainWindow.isMaximized()
  // 最大化时用恢复尺寸（unmaximize 后的尺寸），避免记录最大化的全屏 bounds
  const bounds = isMaximized ? mainWindow.getNormalBounds() : mainWindow.getBounds()
  updateSettings({
    mainWindowState: {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      isMaximized,
    },
  })
}

function createWindow(): void {
  const isMac = process.platform === 'darwin'
  const isWindows = process.platform === 'win32'

  const titleBarOptions = isMac
    ? {
        titleBarStyle: 'hiddenInset' as const,
        trafficLightPosition: { x: 18, y: 18 },
        vibrancy: 'under-window' as const,
        visualEffectState: 'followWindow' as const,
      }
    : isWindows
      ? { titleBarStyle: 'hidden' as const }
      : {}

  const savedState = getSettings().mainWindowState
  const initialBounds = savedState
    ? { width: savedState.width, height: savedState.height, x: savedState.x, y: savedState.y }
    : { width: 1400, height: 900 }

  mainWindow = new BrowserWindow({
    ...initialBounds,
    title: APP_DISPLAY_NAME,
    minWidth: 800,
    minHeight: 600,
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
    ...titleBarOptions,
  })
  setMainWindow(mainWindow)
  installWindowsZoomInFallback(mainWindow)

  // Load the renderer
  const isDev = !app.isPackaged
  if (isDev) {
    mainWindow.loadURL('http://localhost:5173')
    mainWindow.webContents.openDevTools()
  } else {
    mainWindow.loadFile(join(__dirname, 'renderer', 'index.html'))
  }

  // 窗口就绪后，按保存的状态决定是否最大化
  mainWindow.once('ready-to-show', () => {
    if (savedState?.isMaximized ?? true) {
      mainWindow?.maximize()
    }
    mainWindow?.show()
  })

  // 持久化窗口大小和位置（防抖 500ms，避免频繁写入）
  let windowStateSaveTimer: ReturnType<typeof setTimeout> | null = null
  const scheduleWindowStateSave = (): void => {
    if (windowStateSaveTimer) clearTimeout(windowStateSaveTimer)
    windowStateSaveTimer = setTimeout(() => {
      windowStateSaveTimer = null
      saveMainWindowState()
    }, 500)
  }
  mainWindow.on('resize', scheduleWindowStateSave)
  mainWindow.on('move', scheduleWindowStateSave)

  // 拦截页面内导航，外部链接用系统浏览器打开，防止 Electron 窗口被覆盖
  mainWindow.webContents.on('will-navigate', (event, url) => {
    // 允许开发模式下的 Vite HMR 热重载
    if (isDev && url.startsWith('http://localhost:')) return
    event.preventDefault()
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url)
    }
  })

  // 拦截 window.open / target="_blank" 链接
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  // 点击关闭按钮时隐藏到托盘而不是退出：Owner 管理回路、autonomous scheduler、
  // 外部事件触发都跑在主进程里，窗口一关就退出等于把后台能力一起停掉。
  // 真正的退出走 before-quit 置位的 isQuitting（Cmd+Q / 菜单退出 / 系统关机）。
  // 各平台行为一致，避免「macOS 能常驻、Windows 一关就没」的分裂。
  mainWindow.on('close', (event) => {
    if (resolveWindowCloseAction({ isQuitting: getIsQuitting() }) === 'allow-close') return
    // 隐藏前先刷新挂起的窗口状态保存
    if (windowStateSaveTimer) {
      clearTimeout(windowStateSaveTimer)
      windowStateSaveTimer = null
    }
    saveMainWindowState()
    event.preventDefault()
    mainWindow?.hide()
    // macOS 需额外隐藏应用，确保点击 Dock 图标时能触发 activate 事件。
    if (process.platform === 'darwin') app.hide()
  })

  mainWindow.on('closed', () => {
    mainWindow = null
    setMainWindow(null)
  })
}

function sendToMainWindow(channel: string, data?: unknown): void {
  showAndFocusMainWindow()

  const win = mainWindow
  if (!win || win.isDestroyed()) return

  const send = (): void => {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, data)
    }
  }

  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', send)
  } else {
    send()
  }
}

function openPerformanceReview(): void {
  sendToMainWindow(SYSTEM_NOTIFICATION_IPC_CHANNELS.CLICKED, { callbackId: PERFORMANCE_REVIEW_NOTIFICATION })
}

app.whenReady().then(bootstrap).catch(handleBootstrapFailure)

/**
 * 启动主流程。所有非关键步骤用 safeRun / safeAwait 隔离，
 * 单点失败不应阻止窗口和托盘的创建（用户至少要能看到界面）。
 */
async function bootstrap(): Promise<void> {
  // 调试放开状态：启动时打印一次，避免“以为放开了其实没生效”的反复排查。
  {
    const { describeDevUnlock, DEV_UNLOCK_ENV } = await import('./lib/dev-unlock')
    console.log(`[调试放开] ${DEV_UNLOCK_ENV}=1 状态：${describeDevUnlock()}`)
  }

  if (process.env.GRAVITAS_PACKAGE_SMOKE === '1') {
    try { await (await import('./lib/package-smoke')).runPackageSmoke(); app.exit(0) }
    catch (error) { console.error(error); app.exit(1) }
    return
  }
  // 出错时 bootstrap 会打开降级窗口；初始化自身先切换到保守串行，避免错误后恢复默认并行。
  const { initializeHarnessFlags } = await import('./lib/agent-runtime/harness-startup')
  const { getConfigDir } = await import('./lib/config-paths')
  await initializeHarnessFlags(getConfigDir)
  // 普通单实例启动时尽早重建遗留动作；失败后工具门禁仍会重新读取并拒绝损坏账本。
  // 显式多实例模式无法判断其他进程是否存活，不在启动时推断中断。
  if (!allowMultipleInstancesForTest) {
    await safeAwait('reconcileUnknownActionsAfterRestart', async () => {
      const { reconcileUnknownActionsAfterRestart } = await import('./lib/agent-runtime/unknown-action-store')
      const records = await reconcileUnknownActionsAfterRestart()
      if (records.length) console.warn(`[未知动作] 启动时发现 ${records.length} 条中断记录，需在操作审计中核对`)
    })
  }
  // 注册自定义协议 proma-file:// 用于内联预览本地文件。
  // 协议只接受主进程签发的 opaque token，不解析 renderer 提供的绝对路径。
  protocol.handle('proma-file', handlePromaFileRequest)

  // 注册 proma-mit:// DeepLink 协议，用于 MCP OAuth 回调
  if (APP_IS_DEV) {
    app.setAsDefaultProtocolClient(APP_DEEP_LINK_PROTOCOL, process.execPath, [process.argv[1] ?? '.'])
  } else {
    app.setAsDefaultProtocolClient(APP_DEEP_LINK_PROTOCOL)
  }

  // 初始化运行时环境（Shell 环境 + Bun + Git 检测）
  // 必须在其他初始化之前执行，确保环境变量正确加载
  await safeAwait('initializeRuntime', () => initializeRuntime())

  // 同步默认 Skills 模板到 ~/.proma-mit/default-skills/
  safeRun('seedDefaultSkills', seedDefaultSkills)
  safeRun('seedDefaultAgents', seedDefaultAgents)
  safeRun('seedDefaultTools', seedDefaultTools)
  safeRun('seedMarketingSkills', seedMarketingSkills)
  safeRun('seedNewMediaSkills', seedNewMediaSkills)
  safeRun('seedBundledWorkflowTemplates', seedBundledWorkflowTemplates)
  safeRun('foldLegacyAgentOverrides', () => void import('./lib/agent-definition-store').then((m) => m.foldLegacyAgentOverridesIntoDirs()))

  // 升级所有工作区中版本过旧的默认 Skills
  safeRun('upgradeDefaultSkillsInWorkspaces', upgradeDefaultSkillsInWorkspaces)

  // 按营销订阅状态把营销 skills 分发到各工作区（未订阅时幂等清理）
  safeRun('syncMarketingSkillsForAllWorkspaces', syncMarketingSkillsForAllWorkspaces)

  // 营销订阅启用时，自动安装营销 Campaign 工作流到工作区
  safeRun('ensureMarketingWorkflowForAllWorkspaces', () => {
    const { ensureMarketingWorkflowForAllWorkspaces } = require('./lib/marketing/marketing-workflow-installer') as {
      ensureMarketingWorkflowForAllWorkspaces: () => void
    }
    ensureMarketingWorkflowForAllWorkspaces()
  })

  // 领域包订阅启用时，自动安装随包 Workflow 模板（出海 sourcing 等）
  safeRun('ensureDomainWorkflowsForAllWorkspaces', () => {
    const { ensureDomainWorkflowsForAllWorkspaces } = require('./lib/domain-workflow-installer') as {
      ensureDomainWorkflowsForAllWorkspaces: () => void
    }
    ensureDomainWorkflowsForAllWorkspaces()
  })

  // Create application menu
  const menu = createApplicationMenu()
  Menu.setApplicationMenu(menu)

  // Register IPC handlers
  await registerIpcHandlers(openPerformanceReview)

  // 初始化项目管理 SQLite 数据库（本地唯一数据源）
  await safeAwait('initProjectDb', async () => {
    const { initProjectDb } = await import('./lib/project-sqlite-store')
    await initProjectDb()
  })
  await safeAwait('recoverAllPilotPauseQueues', async () => {
    const { recoverAllPilotPauseQueues } = await import('./lib/project-pilot-pause-decision')
    for (const recovery of recoverAllPilotPauseQueues()) {
      if (recovery.result.state === 'needs_attention') {
        console.warn(`[Pilot] 暂停恢复需人工对账 project=${recovery.projectId} revision=${recovery.policyRevision}: ${recovery.result.reason}`)
      }
    }
  })
  await safeAwait('recoverInterruptedOwnerRuntimeExecutions', async () => {
    const { recoverInterruptedOwnerRuntimeExecutions } = await import('./lib/project-owner-execution-stop')
    for (const recovery of recoverInterruptedOwnerRuntimeExecutions()) {
      console.log(`[Owner] 恢复对称扫描：execution=${recovery.executionId} command=${recovery.commandId} state=${recovery.state} boundary=${recovery.startBoundary}`)
    }
  })
  await safeAwait('recoverInterruptedPilotRuntimeExecutions', async () => {
    const { recoverInterruptedPilotRuntimeExecutions } = await import('./lib/project-pilot-runtime-recovery')
    for (const recovery of recoverInterruptedPilotRuntimeExecutions()) {
      const log = recovery.state === 'needs_attention' ? console.warn : console.info
      log(`[Pilot] 重启恢复 execution=${recovery.executionId} command=${recovery.commandId} startBoundary=${recovery.startBoundary}: ${recovery.reason}`)
    }
  })
  await safeAwait('startOwnerAutonomousScheduler', async () => {
    const { startOwnerAutonomousScheduler } = await import('./lib/project-owner-autonomous-scheduler')
    startOwnerAutonomousScheduler()
  })
  await safeAwait('recoverPendingOwnerExecutionStartIntents', async () => {
    const { recoverPendingOwnerExecutionStartIntents } = await import('./lib/project-owner-execution-start-intent')
    await recoverPendingOwnerExecutionStartIntents()
  })
  await safeAwait('recoverOwnerPublications', async () => {
    if (allowMultipleInstancesForTest) return
    const { recoverOwnerPublications } = await import('./lib/project-owner-publication')
    recoverOwnerPublications()
    const { recoverOwnerReworkReplays } = await import('./lib/project-owner-rework-replay')
    recoverOwnerReworkReplays()
  })
  await safeAwait('startOwnerFollowUpNoticeDelivery', async () => {
    const { startOwnerFollowUpNoticeDelivery } = await import('./lib/project-owner-followup-notifications')
    const { getSettings } = await import('./lib/settings-service')
    const { sendSystemNotification } = await import('./lib/system-notification-service')
    stopOwnerFollowUpNoticeDelivery = startOwnerFollowUpNoticeDelivery(input => {
      if (getSettings().notificationsEnabled === false || BrowserWindow.getFocusedWindow()) return 'suppressed'
      return sendSystemNotification(input) ? 'submitted' : 'failed'
    })
  })
  await safeAwait('startOwnerManagementLoop', async () => {
    const { startOwnerManagementLoop } = await import('./lib/project-owner-management-loop')
    stopOwnerManagementLoop = startOwnerManagementLoop(change => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(PROJECT_IPC_CHANNELS.OWNER_MANAGEMENT_CHANGED, change)
      }
    })
  })
  await safeAwait('startPilotBackgroundReconcile', async () => {
    const { startPilotBackgroundReconcile } = await import('./lib/project-pilot-background-reconcile')
    stopPilotBackgroundReconcile = startPilotBackgroundReconcile()
  })
  powerMonitor.on('resume', handleSystemResume)
  await safeAwait('startOwnerExternalSourceScheduler', async () => {
    if (!APP_AUTOMATIC_SIDE_EFFECTS) return
    const { startOwnerExternalSourceScheduler } = await import('./lib/project-owner-external-sources')
    stopOwnerExternalSourceScheduler = startOwnerExternalSourceScheduler()
  })
  await safeAwait('startProjectWebWatchScheduler', async () => {
    if (!APP_AUTOMATIC_SIDE_EFFECTS) return
    const { startProjectWebWatchScheduler } = await import('./lib/project-web-watch-service')
    startProjectWebWatchScheduler()
  })

  // 启动 Brief 回执服务（H5 表单 + 回调，供核心任务回执使用）
  await safeAwait('startBriefCallbackServer', async () => {
    const { startBriefCallbackServer } = await import('./lib/brief-callback-server')
    const settings = getSettings()
    const port = APP_SERVICE_PORTS.brief === 0 ? 0 : settings.briefCallback?.port ?? APP_SERVICE_PORTS.brief
    await startBriefCallbackServer(port)
  })

  // 启动 Companion 远程访问服务（手机浏览器；仅在设置开启时监听）
  await safeAwait('startCompanionServer', async () => {
    if (getSettings().companionServer?.enabled) {
      const { startCompanionServer } = await import('./lib/companion-server')
      await startCompanionServer({ port: APP_SERVICE_PORTS.companion })
    }
  })

  // 默认款和自定义款统一添加透明留白，启动时与设置中的切换效果一致。
  if (process.platform === 'darwin' && app.dock) {
    await app.dock.show()
    const { resolveAppIconPath } = require('./ipc')
    const settings = getSettings()
    const dockIconPath = resolveAppIconPath(settings.appIconVariant ?? 'default')
    if (dockIconPath && existsSync(dockIconPath)) {
      app.dock.setIcon(createDockIcon(dockIconPath))
    }
  }

  // Create main window (will be shown when ready)
  createWindow()

  // Create system tray icon
  createTray({
    showMainWindow: showAndFocusMainWindow,
    openAgentSession: (sessionId, title) => {
      sendToMainWindow(TRAY_IPC_CHANNELS.OPEN_AGENT_SESSION, { sessionId, title })
    },
    createChatSession: () => {
      sendToMainWindow(TRAY_IPC_CHANNELS.CREATE_SESSION, { mode: 'chat' })
    },
    createAgentSession: () => {
      sendToMainWindow(TRAY_IPC_CHANNELS.CREATE_SESSION, { mode: 'agent' })
    },
  })

  // 启动工作区文件监听（Agent MCP/Skills + 文件浏览器自动刷新）
  if (mainWindow) {
    safeRun('startWorkspaceWatcher', () => startWorkspaceWatcher(mainWindow!))
  }

  // 启动 Chat 工具配置文件监听（Agent 创建工具后自动通知渲染进程）
  safeRun('startChatToolsWatcher', startChatToolsWatcher)

  // 只有正式安装包可以访问正式更新渠道。
  if (APP_UPDATES_ENABLED && mainWindow) {
    safeRun('initAutoUpdater', () => initAutoUpdater(mainWindow!))
  }

  // 预创建快速任务窗口（隐藏状态，首次唤起秒开）
  safeRun('createQuickTaskWindow', createQuickTaskWindow)
  if (getSettings().voiceDictation?.enabled === true) {
    safeRun('createVoiceDictationWindow', createVoiceDictationWindow)
  }

  // 恢复自动评测定时任务（benchmark 自动跑 baseline）
  safeRun('recoverAutoEvaluations', async () => {
    const { recoverAutoEvaluations } = await import('./lib/agent-runtime/eval/eval-scheduler')
    await recoverAutoEvaluations()
  })

  // 注册全局快捷键
  safeRun('registerGlobalShortcut:quick-task', () =>
    registerGlobalShortcut('quick-task', toggleQuickTaskWindow),
  )
  safeRun('registerGlobalShortcut:show-main-window', () =>
    registerGlobalShortcut('show-main-window', showAndFocusMainWindow),
  )
  safeRun('registerGlobalShortcut:voice-dictation', () =>
    registerGlobalShortcut('voice-dictation', () => {
      toggleVoiceDictationWindow({ targetIsProma: mainWindow?.isFocused() === true })
    }),
  )

  // 启动所有已注册的 Bridge（飞书/钉钉/微信等）
  await safeAwait('startAllBridges', () => startAllBridges())

  if (APP_AUTOMATIC_SIDE_EFFECTS) {
    safeRun('startEditorialFeedbackMonitor', async () => {
      const { startEditorialFeedbackMonitor } = await import('./lib/new-media/editorial-wechat')
      startEditorialFeedbackMonitor()
    })
  }

  // 启动 Workflow 调度器并恢复待处理副作用
  safeRun('startRoomFileChecks', () => {
    const { startRoomFileChecks } = require('./lib/workbench-browser-service') as typeof import('./lib/workbench-browser-service')
    startRoomFileChecks()
  })
  safeRun('startWorkflowScheduler', () => {
    import('./lib/workflow-scheduler').then((m) => m.startWorkflowScheduler())
  })
  safeRun('recoverWorkflowSideEffects', () => {
    import('./lib/workflow-service').then((m) => m.recoverWorkflowSideEffects())
  })
  // 启动灵动岛通知服务（macOS 专属，非 mac 静默跳过）
  safeRun('startDynamicIslandService', () => {
    import('./lib/dynamic-island/dynamic-island-service').then((m) => m.startDynamicIslandService())
  })
  // 启动统一任务事件总线（P0-2：灵动岛/飞书/托盘/Run Center 统一消费）
  safeRun('startAppEventBus', () => {
    import('./lib/app-event-bus').then((m) => m.startAppEventBus())
  })
  // 启动通知协调器（P0-3：订阅统一事件 → 系统通知 + 提示音）
  safeRun('startNotificationCoordinator', () => {
    import('./lib/notification-coordinator').then((m) => m.startNotificationCoordinator())
  })
  // 启动运行记录存储（P2-1：统一事件 → 本地 JSONL 运行记录）
  safeRun('startRunStore', () => {
    import('./lib/run-store').then((m) => m.startRunStore())
  })

  app.on('activate', () => {
    if (shouldSuppressVoiceDictationActivate()) {
      return
    }

    // 直接检查 mainWindow 引用，避免 getAllWindows() 包含 DevTools 等其他窗口导致误判
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow()
    } else {
      // 窗口已存在但可能被隐藏（macOS 关闭按钮 = hide），重新显示
      showAndFocusMainWindow()
    }
  })
}

/** Dev 默认不恢复任何后台执行或外部监听；纯本地初始化仍可运行。 */
const automaticStartupHooks = new Set([
  'recoverAllPilotPauseQueues',
  'recoverInterruptedPilotRuntimeExecutions',
  'startPilotBackgroundReconcile',
  'startBriefCallbackServer',
  'startCompanionServer',
  'recoverAutoEvaluations',
  'startAllBridges',
  'startWorkflowScheduler',
  'recoverWorkflowSideEffects',
  'startDynamicIslandService',
  'startAppEventBus',
  'startNotificationCoordinator',
  'startRunStore',
  'registerGlobalShortcut:quick-task',
  'registerGlobalShortcut:show-main-window',
  'registerGlobalShortcut:voice-dictation',
])

function shouldSkipStartupHook(name: string): boolean {
  if (APP_AUTOMATIC_SIDE_EFFECTS || !automaticStartupHooks.has(name)) return false
  console.log(`[启动] Dev 默认跳过自动服务: ${name}`)
  return true
}

/** 同步启动钩子隔离：单点失败仅记录日志，不阻断启动链。 */
function safeRun(name: string, fn: () => void): void {
  if (shouldSkipStartupHook(name)) return
  try {
    fn()
  } catch (err) {
    console.error(`[启动] ${name} 失败（已隔离）:`, err)
  }
}

/** 异步启动钩子隔离：同 safeRun，但适用于返回 Promise 的钩子。 */
async function safeAwait(name: string, fn: () => Promise<unknown>): Promise<void> {
  if (shouldSkipStartupHook(name)) return
  try {
    await fn()
  } catch (err) {
    console.error(`[启动] ${name} 失败（已隔离）:`, err)
  }
}

/**
 * whenReady 顶层兜底：理论上 bootstrap 内的 safeRun/safeAwait 已经把所有可预期
 * 异常隔离掉了，能走到这里说明出了 bootstrap 本身控制流的意外（极端情况），
 * 此时仍尝试创建一个降级窗口，让用户至少能看到界面、复制日志、提交反馈。
 */
async function handleBootstrapFailure(err: unknown): Promise<void> {
  console.error('[启动] bootstrap 致命错误，进入降级模式:', err)

  try {
    const message = err instanceof Error ? (err.stack ?? err.message) : String(err)
    dialog.showErrorBox(
      `${APP_DISPLAY_NAME} 启动遇到错误`,
      `部分功能可能不可用：\n\n${message}\n\n` +
        `日志位置：${app.getPath('logs')}\n\n` +
        `常见原因与排查：\n` +
        `1. 旧版 ${APP_DISPLAY_NAME} 进程未退出（终端运行 killall ${APP_PROCESS_NAME} 后重试）\n` +
        `2. ~/.proma-mit/ 配置损坏（重命名 ~/.proma-mit 后重启）\n` +
        `3. 系统 Keychain 无法解密保存的凭证（删除 ~/.proma-mit/feishu.json 等后重新登录）\n\n` +
        `如需协助请到 GitHub Issues 反馈。`,
    )
  } catch {
    /* dialog 也失败，无能为力 */
  }

  try {
    await registerIpcHandlers(openPerformanceReview)
    createWindow()
  } catch (fallbackErr) {
    console.error('[启动] 降级窗口创建也失败:', fallbackErr)
  }
}

app.on('window-all-closed', () => {
  // 关窗已被 close 处理器拦成「隐藏到托盘」，这里只处理窗口真的被销毁的情况
  // （例如渲染进程崩溃）。此时保持常驻，用户可从托盘菜单重新打开；
  // 真正退出仍走 before-quit 置位的 isQuitting。
  if (resolveWindowCloseAction({ isQuitting: getIsQuitting() }) === 'allow-close') app.quit()
})

let stopPilotBackgroundReconcile: (() => void) | null = null
let stopOwnerManagementLoop: (() => void) | null = null
let stopOwnerFollowUpNoticeDelivery: (() => void) | null = null
let stopOwnerExternalSourceScheduler: (() => void) | null = null

function handleSystemResume(): void {
  console.info('[项目管理] 系统唤醒，重新扫描项目状态')
  void import('./lib/workbench-browser-service').then(service=>service.recheckRoomFiles())
    .catch(()=>console.warn('[协同] 唤醒后未能检查文件'))
  rescanProjectRoots()
  void import('./lib/agent-service').then(service => service.resumeProactiveSchedulesAfterSleep())
    .catch(cause => console.warn('[Proactive Scheduler] 唤醒后核对失败:', cause))
  try {
    const { rescanOwnerManagementProjects } = require('./lib/project-owner-management-loop') as typeof import('./lib/project-owner-management-loop')
    const { noteOwnerSystemResume } = require('./lib/project-owner-management-execution') as typeof import('./lib/project-owner-management-execution')
    const { reconcilePilotProjectsAfterWake } = require('./lib/project-pilot-background-reconcile') as typeof import('./lib/project-pilot-background-reconcile')
    noteOwnerSystemResume()
    rescanOwnerManagementProjects()
    reconcilePilotProjectsAfterWake()
  } catch (cause) {
    console.warn('[项目管理] 唤醒后的项目状态扫描未完成', cause)
  }
}

app.on('before-quit', () => {
  // 标记正在退出，让 close 事件不再阻止关闭
  setQuitting()
  stopOwnerManagementLoop?.()
  stopOwnerFollowUpNoticeDelivery?.()
  stopOwnerExternalSourceScheduler?.()
  stopPilotBackgroundReconcile?.()
  powerMonitor.off('resume', handleSystemResume)
  // 释放应用自启的本地 HTTP 服务，避免退出后残留端口。
  try {
    const { stopBriefCallbackServer } = require('./lib/brief-callback-server') as { stopBriefCallbackServer: () => void }
    stopBriefCallbackServer()
  } catch {
    // 未初始化时忽略
  }
  void import('./lib/companion-server')
    .then(({ stopCompanionServer }) => stopCompanionServer())
    .catch(() => {
      // 未初始化或已停止时忽略
    })
  try {
    const { stopAllMonitors } = require('./lib/monitor-service') as { stopAllMonitors: () => void }
    stopAllMonitors()
  } catch {
    // 未初始化时忽略
  }

  // 中止所有活跃的 Agent 和 Chat 子进程
  stopAllAgents()
  stopAllGenerations()
  // 最后兜底：扫描并强杀所有孤儿 claude-agent-sdk 子进程（Issue #357）
  // 针对 pidMap 未覆盖、dispose 漏杀等极端场景，确保不遗留残留进程
  killOrphanedClaudeSubprocesses()
  // 清理更新器定时器
  cleanupUpdater()
  // 停止工作区文件监听
  stopWorkspaceWatcher()
  // 停止 AI 员工心跳扫描
  try {
    const { stopAgentEmployeeHeartbeat } = require('./lib/agent-employee-service') as { stopAgentEmployeeHeartbeat: () => void }
    stopAgentEmployeeHeartbeat()
  } catch {
    // 未初始化时忽略
  }
  // 释放本地自动同步（成员同步定时器 + onTaskChange 监听），避免退出残留
  try {
    const { stopProjectAutoSync } = require('./lib/project-auto-sync') as { stopProjectAutoSync: () => void }
    stopProjectAutoSync()
  } catch {
    // 未初始化时忽略
  }
  // 关闭项目管理 SQLite 数据库（持久化未写入的数据）
  try {
    const { closeProjectDb } = require('./lib/project-sqlite-store') as { closeProjectDb: () => void }
    closeProjectDb()
  } catch {
    // 数据库未初始化时忽略
  }
  // 停止 Chat 工具配置文件监听
  stopChatToolsWatcher()
  // 停止所有 Bridge
  stopAllBridges()
  // 停止 Workflow 调度器
  try {
    const { stopWorkflowScheduler } = require('./lib/workflow-scheduler')
    stopWorkflowScheduler()
  } catch (_e) {
    // 忽略，可能在测试环境中不可用
  }
  // 停止灵动岛通知服务
  try {
    const { stopDynamicIslandService } = require('./lib/dynamic-island/dynamic-island-service')
    stopDynamicIslandService()
  } catch (_e) {
    // 忽略，可能在测试环境中不可用
  }
  // 停止统一任务事件总线
  try {
    const { stopAppEventBus } = require('./lib/app-event-bus')
    stopAppEventBus()
  } catch (_e) {
    // 忽略，可能在测试环境中不可用
  }
  // 停止通知协调器
  try {
    const { stopNotificationCoordinator } = require('./lib/notification-coordinator')
    stopNotificationCoordinator()
  } catch (_e) {
    // 忽略，可能在测试环境中不可用
  }
  // 停止运行记录存储
  try {
    const { stopRunStore } = require('./lib/run-store')
    stopRunStore()
  } catch (_e) {
    // 忽略，可能在测试环境中不可用
  }
  // 注销全局快捷键
  unregisterAllGlobalShortcuts()
  // 销毁快速任务窗口
  destroyQuickTaskWindow()
  destroyVoiceDictationWindow()
  // Clean up system tray before quitting
  destroyTray()
})

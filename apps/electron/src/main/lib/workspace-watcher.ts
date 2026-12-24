/**
 * 工作区文件监听器
 *
 * 使用 fs.watch 递归监听 ~/.proma/agent-workspaces/ 目录，
 * 根据变化的文件路径区分事件类型：
 * - mcp.json / skills/ 变化 → 推送 CAPABILITIES_CHANGED（侧边栏刷新）
 * - 其他文件变化 → 推送 WORKSPACE_FILES_CHANGED（文件浏览器刷新）
 *
 * 同时支持监听附加目录（外部路径），变化时统一推送 WORKSPACE_FILES_CHANGED。
 *
 * 所有事件均做 debounce 防抖，避免高频文件操作导致渲染进程风暴。
 */

import { watch, existsSync } from 'node:fs'
import type { FSWatcher } from 'node:fs'
import type { BrowserWindow } from 'electron'
import { AGENT_IPC_CHANNELS } from '@gravitas/shared'
import { getAgentWorkspacesDir } from './config-paths'
import { listAgentWorkspaces } from './agent-workspace-manager'
import { scanProjectFileChanges } from './project-file-changes'
import { invalidateWorkspaceFileChangePolicies } from './project-file-change-policy'

/** debounce 延迟（ms） */
const DEBOUNCE_MS = 300
const PROJECT_SCAN_DEBOUNCE_MS = 2000
const PROJECT_SCAN_RETRY_MS = 30000
const PROJECT_SCAN_MAX_RETRY_MS = 15 * 60_000

/** watcher 'error' 事件后的自愈重启延迟（ms），避免对持续故障状态紧密重试 */
const WATCHER_RESTART_DELAY_MS = 5000

// 高频变动目录：跳过其中的变更事件，防止 node_modules / .next 等产生 IPC 事件风暴
const HIGH_NOISE_SEGMENTS = new Set([
  'node_modules', '.next', '.nuxt', '.git', 'dist', 'build',
  '.cache', '__pycache__', '.turbo', '.parcel-cache', '.svelte-kit',
])

function isHighNoisePath(normalizedPath: string): boolean {
  return normalizedPath.split('/').some((seg) => HIGH_NOISE_SEGMENTS.has(seg))
}

let watcher: FSWatcher | null = null
const projectRootWatchers = new Map<string, FSWatcher>()
let projectRootRetryTimer: ReturnType<typeof setInterval> | null = null
const projectScanTimers = new Map<string, ReturnType<typeof setTimeout>>()
const projectScans = new Map<string, Promise<void>>()
const projectScanDirty = new Map<string, string>()
const projectScanFailures = new Map<string, { root: string; attempts: number; retryAt: number }>()

function scheduleProjectScan(workspaceId: string, root: string, delay = PROJECT_SCAN_DEBOUNCE_MS): void {
  let failure = projectScanFailures.get(workspaceId)
  if (failure && failure.root !== root) {
    projectScanFailures.delete(workspaceId)
    failure = undefined
  }
  const timer = projectScanTimers.get(workspaceId)
  if (timer) clearTimeout(timer)
  projectScanTimers.set(workspaceId, setTimeout(() => {
    projectScanTimers.delete(workspaceId)
    if (projectScans.has(workspaceId)) {
      projectScanDirty.set(workspaceId, root)
      return
    }
    const next = (async () => {
      if (!mainWin || !listAgentWorkspaces().some(item => item.id === workspaceId && item.rootPath === root)) return
      await scanProjectFileChanges(workspaceId, root)
      const { reconcileProjectFileChangeObservations } = await import('./project-file-change-observations')
      await reconcileProjectFileChangeObservations(workspaceId, root)
      projectScanFailures.delete(workspaceId)
    })().catch(error => {
      if (!mainWin || !listAgentWorkspaces().some(item => item.id === workspaceId && item.rootPath === root)) return
      const previous = projectScanFailures.get(workspaceId)
      const attempts = previous?.root === root ? previous.attempts + 1 : 1
      const retryDelay = Math.min(PROJECT_SCAN_MAX_RETRY_MS, PROJECT_SCAN_RETRY_MS * 2 ** Math.min(attempts - 1, 5))
      projectScanFailures.set(workspaceId, { root, attempts, retryAt: Date.now() + retryDelay })
      console.error(`[项目变化扫描] 失败，将在 ${retryDelay / 1000} 秒后重试:`, error)
      scheduleProjectScan(workspaceId, root, retryDelay)
    })
    projectScans.set(workspaceId, next)
    void next.finally(() => {
      projectScans.delete(workspaceId)
      const dirtyRoot = projectScanDirty.get(workspaceId)
      projectScanDirty.delete(workspaceId)
      if (dirtyRoot && mainWin) scheduleProjectScan(workspaceId, dirtyRoot)
    })
  }, Math.max(delay, (failure?.retryAt ?? 0) - Date.now())))
}

function invalidateProjectRootPolicies(root: string): void {
  for (const workspace of listAgentWorkspaces()) {
    if (workspace.rootPath !== root) continue
    try { invalidateWorkspaceFileChangePolicies(workspace.id) }
    catch (error) { console.error('[项目变化授权] 撤销失败:', error) }
  }
}

/** 同步本地项目根目录监听，独立于会话附加目录的生命周期。 */
export function syncProjectRootWatchers(): void {
  if (!mainWin || mainWin.isDestroyed()) return
  const workspaces = listAgentWorkspaces()
  const roots = new Set(workspaces.flatMap((workspace) => workspace.rootPath ? [workspace.rootPath] : []))
  for (const [path, existing] of projectRootWatchers) {
    if (!roots.has(path)) {
      existing.close()
      projectRootWatchers.delete(path)
    }
  }
  for (const path of roots) {
    if (!existsSync(path)) {
      const existing = projectRootWatchers.get(path)
      projectRootWatchers.delete(path)
      invalidateProjectRootPolicies(path)
      existing?.close()
      continue
    }
    if (projectRootWatchers.has(path)) continue
    try {
      const rootWatcher = watch(path, { recursive: true }, (_eventType, filename) => {
        if (filename && isHighNoisePath(filename.replace(/\\/g, '/'))) return
        scheduleAttachedFilesRefresh()
        const ignoreChanged = filename?.replace(/\\/g, '/') === '.gravitasignore'
        if (!filename || ignoreChanged) invalidateProjectRootPolicies(path)
        for (const workspace of listAgentWorkspaces()) {
          if (workspace.rootPath !== path) continue
          if (ignoreChanged) projectScanFailures.delete(workspace.id)
          scheduleProjectScan(workspace.id, path)
        }
      })
      rootWatcher.on('error', (error) => {
        if (projectRootWatchers.get(path) !== rootWatcher) return
        console.error('[项目目录监听] 运行时错误:', path, error)
        projectRootWatchers.delete(path)
        // 监听中断期间可能漏掉规则变化，恢复后不能沿用旧授权。
        invalidateProjectRootPolicies(path)
        rootWatcher.close()
      })
      projectRootWatchers.set(path, rootWatcher)
      for (const workspace of workspaces) {
        if (workspace.rootPath === path) scheduleProjectScan(workspace.id, path)
      }
    } catch (error) {
      console.error('[项目目录监听] 启动失败:', path, error)
      invalidateProjectRootPolicies(path)
    }
  }
}

export function isProjectRootWatched(root: string): boolean {
  return projectRootWatchers.has(root)
}

/** 系统唤醒后补扫，覆盖休眠期间可能漏掉的事件。 */
export function rescanProjectRoots(): void {
  for (const workspace of listAgentWorkspaces()) {
    if (workspace.rootPath) scheduleProjectScan(workspace.id, workspace.rootPath)
  }
}

function scheduleAttachedFilesRefresh(): void {
  if (!mainWin || mainWin.isDestroyed()) return
  if (attachedFilesTimer) clearTimeout(attachedFilesTimer)
  attachedFilesTimer = setTimeout(() => {
    if (mainWin && !mainWin.isDestroyed()) {
      mainWin.webContents.send(AGENT_IPC_CHANNELS.WORKSPACE_FILES_CHANGED)
    }
    attachedFilesTimer = null
  }, DEBOUNCE_MS)
}

/** 附加目录监听器：路径 → FSWatcher */
const attachedWatchers = new Map<string, FSWatcher>()
/** 附加目录防抖定时器 */
let attachedFilesTimer: ReturnType<typeof setTimeout> | null = null
/** 主窗口引用（供附加目录监听器使用） */
let mainWin: BrowserWindow | null = null

/**
 * 启动工作区文件监听
 *
 * @param win 主窗口引用，用于向渲染进程推送事件
 */
export function startWorkspaceWatcher(win: BrowserWindow): void {
  mainWin = win
  syncProjectRootWatchers()
  rescanProjectRoots()
  if (!projectRootRetryTimer) projectRootRetryTimer = setInterval(syncProjectRootWatchers, WATCHER_RESTART_DELAY_MS)
  const watchDir = getAgentWorkspacesDir()

  if (!existsSync(watchDir)) {
    console.warn('[工作区监听] 目录不存在，跳过:', watchDir)
    return
  }

  // 防抖定时器：按事件类型分别 debounce
  let capabilitiesTimer: ReturnType<typeof setTimeout> | null = null
  let filesTimer: ReturnType<typeof setTimeout> | null = null

  try {
    watcher = watch(watchDir, { recursive: true }, (_eventType, filename) => {
      if (!filename || win.isDestroyed()) return

      // filename 格式: {slug}/mcp.json 或 {slug}/skills/xxx/SKILL.md 或 {slug}/{sessionId}/file.txt
      const normalizedFilename = filename.replace(/\\/g, '/')

      // 跳过 node_modules / .next 等高频变动目录，防止大规模工作区触发 IPC 事件风暴
      if (isHighNoisePath(normalizedFilename)) return

      const pathParts = normalizedFilename.split('/').filter(Boolean)

      // 仅忽略工作区顶层 config.json；会话目录内同名文件仍属于用户文件。
      if (pathParts.length === 2 && pathParts[1] === 'config.json') {
        return
      }

      const isCapabilitiesChange =
        normalizedFilename.endsWith('/mcp.json') ||
        normalizedFilename.includes('/skills/')

      if (isCapabilitiesChange) {
        // MCP/Skills 变化 → 通知侧边栏刷新
        if (capabilitiesTimer) clearTimeout(capabilitiesTimer)
        capabilitiesTimer = setTimeout(() => {
          if (!win.isDestroyed()) {
            win.webContents.send(AGENT_IPC_CHANNELS.CAPABILITIES_CHANGED)
          }
          capabilitiesTimer = null
        }, DEBOUNCE_MS)
      } else {
        // 其他文件变化 → 通知文件浏览器刷新
        if (filesTimer) clearTimeout(filesTimer)
        filesTimer = setTimeout(() => {
          if (!win.isDestroyed()) {
            win.webContents.send(AGENT_IPC_CHANNELS.WORKSPACE_FILES_CHANGED)
          }
          filesTimer = null
        }, DEBOUNCE_MS)
      }
    })

    // EventEmitter 在 'error' 事件无监听器时会抛出未捕获异常并终止 Electron 主进程，
    // 当目录被删除/权限变更/iCloud 同步异常等运行时错误发生时即触发。必须显式监听并降级。
    watcher.on('error', (err) => {
      console.error('[工作区监听] 运行时错误，将尝试自愈重启:', err)
      try { watcher?.close() } catch { /* watcher 可能已自动关闭 */ }
      watcher = null
      setTimeout(() => {
        if (!win.isDestroyed() && !watcher) startWorkspaceWatcher(win)
      }, WATCHER_RESTART_DELAY_MS)
    })

    console.log('[工作区监听] 已启动文件监听:', watchDir)
  } catch (error) {
    console.error('[工作区监听] 启动失败:', error)
  }
}

/**
 * 停止工作区文件监听
 */
export function stopWorkspaceWatcher(): void {
  if (watcher) {
    watcher.close()
    watcher = null
    console.log('[工作区监听] 已停止')
  }
  for (const timer of projectScanTimers.values()) clearTimeout(timer)
  projectScanTimers.clear()
  projectScanDirty.clear()
  projectScanFailures.clear()
  if (projectRootRetryTimer) clearInterval(projectRootRetryTimer)
  projectRootRetryTimer = null
  for (const rootWatcher of projectRootWatchers.values()) rootWatcher.close()
  projectRootWatchers.clear()
  if (attachedFilesTimer) clearTimeout(attachedFilesTimer)
  attachedFilesTimer = null
  // 同时清理所有附加目录监听器
  for (const [dirPath, w] of attachedWatchers) {
    w.close()
    console.log('[附加目录监听] 已停止:', dirPath)
  }
  attachedWatchers.clear()
  mainWin = null
}

/**
 * 开始监听附加目录
 * 当目录内文件变化时，推送 WORKSPACE_FILES_CHANGED 事件
 */
export function watchAttachedDirectory(dirPath: string): void {
  if (attachedWatchers.has(dirPath)) return
  if (!existsSync(dirPath)) {
    console.warn('[附加目录监听] 目录不存在，跳过:', dirPath)
    return
  }

  try {
    const w = watch(dirPath, { recursive: true }, () => {
      scheduleAttachedFilesRefresh()
    })

    // 同主 watcher：监听 'error' 防止运行时异常拖死主进程。
    // 附加目录通常是用户外接的项目目录，断电/挂载/权限变化更易触发。
    w.on('error', (err) => {
      console.error('[附加目录监听] 运行时错误，移除监听器:', dirPath, err)
      try { w.close() } catch { /* 已关闭 */ }
      attachedWatchers.delete(dirPath)
    })

    attachedWatchers.set(dirPath, w)
    console.log('[附加目录监听] 已启动:', dirPath)
  } catch (error) {
    console.error('[附加目录监听] 启动失败:', dirPath, error)
  }
}

/**
 * 停止监听附加目录
 */
export function unwatchAttachedDirectory(dirPath: string): void {
  const w = attachedWatchers.get(dirPath)
  if (w) {
    w.close()
    attachedWatchers.delete(dirPath)
    console.log('[附加目录监听] 已停止:', dirPath)
  }
}

/**
 * 主题状态原子
 *
 * 管理应用主题模式（浅色/深色/跟随系统/特殊风格）和特殊风格。
 * - themeModeAtom: 用户选择的主题模式，持久化到 ~/.proma/settings.json
 * - themeStyleAtom: 特殊风格主题
 * - systemIsDarkAtom: 系统当前是否为深色模式
 * - resolvedThemeAtom: 派生的最终主题（light | dark）
 *
 * 使用 localStorage 作为缓存，避免页面加载时闪烁。
 */

import { atom } from 'jotai'
import type { AppSettings, ThemeMode, ThemeStyle } from '../../types'

/** localStorage 缓存键 */
const windowType = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('window')
const standalone = ['quick-task', 'voice-dictation', 'detached-preview'].includes(windowType ?? '')
const THEME_CACHE_KEY = standalone ? 'proma-theme-mode' : 'gravitas-studio-theme-mode'
const THEME_STYLE_CACHE_KEY = 'proma-theme-style'

/**
 * 从 localStorage 读取缓存的主题模式
 */
function getCachedThemeMode(): ThemeMode {
  try {
    const cached = localStorage.getItem(THEME_CACHE_KEY)
    if (cached === 'light' || cached === 'dark' || cached === 'system' || cached === 'special') {
      return cached
    }
  } catch {
    // localStorage 不可用时忽略
  }
  return 'dark'
}

/**
 * 从 localStorage 读取缓存的特殊风格
 */
function getCachedThemeStyle(): ThemeStyle {
  try {
    const cached = localStorage.getItem(THEME_STYLE_CACHE_KEY)
    if (cached === 'default' || cached === 'ocean-light' || cached === 'ocean-dark' || cached === 'forest-light' || cached === 'forest-dark' || cached === 'slate-light' || cached === 'slate-dark' || cached === 'ember-light' || cached === 'ember-dark' || cached === 'porcelain' || cached === 'landscape' || cached === 'sage' || cached === 'peach' || cached === 'lavender' || cached === 'landscape-night' || cached === 'vermeer-night' || cached === 'caravaggio-night' || cached === 'vangogh-night' || cached === 'synthwave-night') {
      return cached
    }
  } catch {
    // localStorage 不可用时忽略
  }
  return 'default'
}

/**
 * 缓存主题模式到 localStorage
 */
function cacheThemeMode(mode: ThemeMode): void {
  try {
    localStorage.setItem(THEME_CACHE_KEY, mode)
  } catch {
    // localStorage 不可用时忽略
  }
}

/**
 * 缓存特殊风格到 localStorage
 */
function cacheThemeStyle(style: ThemeStyle): void {
  try {
    localStorage.setItem(THEME_STYLE_CACHE_KEY, style)
  } catch {
    // localStorage 不可用时忽略
  }
}

/** 用户选择的主题模式 */
export const themeModeAtom = atom<ThemeMode>(getCachedThemeMode())

/** 用户选择的特殊风格 */
export const themeStyleAtom = atom<ThemeStyle>(getCachedThemeStyle())

/** 系统当前是否为深色模式 */
export const systemIsDarkAtom = atom<boolean>(true)

/** 派生：最终解析的主题（light | dark） */
export const resolvedThemeAtom = atom<'light' | 'dark'>((get) => {
  const mode = get(themeModeAtom)
  if (mode === 'system') {
    return get(systemIsDarkAtom) ? 'dark' : 'light'
  }
  if (mode === 'special') {
    const style = get(themeStyleAtom)
    // 浅色基调的特殊风格清单（不以 -light 后缀命名的也在这里登记）
    return LIGHT_THEME_STYLES.includes(style) ? 'light' : 'dark'
  }
  return mode
})

/** 所有特殊风格 class（用于清理旧值） */
const ALL_THEME_STYLE_CLASSES = [
  'theme-ocean-light',
  'theme-ocean-dark',
  'theme-forest-light',
  'theme-forest-dark',
  'theme-slate-light',
  'theme-slate-dark',
  'theme-ember-light',
  'theme-ember-dark',
  'theme-porcelain',
  'theme-landscape',
  'theme-sage',
  'theme-peach',
  'theme-lavender',
  'theme-landscape-night',
  'theme-vermeer-night',
  'theme-caravaggio-night',
  'theme-vangogh-night',
  'theme-synthwave-night',
] as const

/** 浅色基调的特殊风格（porcelain / landscape / sage / peach / lavender 无 -light 后缀，单独登记） */
const LIGHT_THEME_STYLES: ThemeStyle[] = [
  'ocean-light',
  'forest-light',
  'slate-light',
  'ember-light',
  'porcelain',
  'landscape',
  'sage',
  'peach',
  'lavender',
]

/**
 * 应用主题到 DOM
 *
 * 在 <html> 元素上切换 dark 类名和特殊风格类名。
 *
 * 幂等实现：先计算目标 class 状态，与当前 DOM 对比，一致时直接 return，
 * 不触发任何 classList mutation。避免与 vibrancy + backdrop-blur 合成层叠加
 * 导致 Chromium 重建合成层造成的全屏闪烁。
 */
export function applyThemeToDOM(themeMode: ThemeMode, themeStyle: ThemeStyle = 'default', systemIsDark: boolean = true): void {
  const html = document.documentElement

  // 计算目标状态
  let targetStyleClass: string | null = null
  let targetIsDark: boolean

  if (themeMode === 'special' && themeStyle !== 'default') {
    targetStyleClass = `theme-${themeStyle}`
    targetIsDark = !LIGHT_THEME_STYLES.includes(themeStyle)
  } else if (themeMode === 'system') {
    targetIsDark = systemIsDark
  } else {
    targetIsDark = themeMode === 'dark'
  }

  // 读取当前状态
  const currentIsDark = html.classList.contains('dark')
  const currentStyleClass = ALL_THEME_STYLE_CLASSES.find((c) => html.classList.contains(c)) ?? null

  // 与目标一致 → 直接跳过，避免触发 CSS 重新级联
  if (currentIsDark === targetIsDark && currentStyleClass === targetStyleClass) {
    return
  }

  // 只修改确实需要变的 class
  if (currentStyleClass !== targetStyleClass) {
    if (currentStyleClass) {
      html.classList.remove(currentStyleClass)
    }
    if (targetStyleClass) {
      html.classList.add(targetStyleClass)
    }
  }
  if (currentIsDark !== targetIsDark) {
    html.classList.toggle('dark', targetIsDark)
  }
}

/** 老版特殊配色只覆盖部分模块。首次进入统一主窗口时保留明暗偏好，不改写旧配置。 */
export function studioTheme(settings: Pick<AppSettings, 'themeMode' | 'themeStyle' | 'studioThemeSelected'>): ThemeMode {
  if (settings.themeMode !== 'special' || settings.studioThemeSelected) return settings.themeMode
  return settings.themeStyle && !LIGHT_THEME_STYLES.includes(settings.themeStyle) ? 'dark' : 'light'
}

/**
 * 初始化主题系统
 *
 * 从主进程加载设置，监听系统主题变化。
 * 返回清理函数。
 */
export async function initializeTheme(
  setThemeMode: (mode: ThemeMode) => void,
  setSystemIsDark: (isDark: boolean) => void,
  setThemeStyle?: (style: ThemeStyle) => void,
): Promise<() => void> {
  // 从主进程加载持久化设置
  const settings = await window.electronAPI.getSettings()
  const mode = standalone ? settings.themeMode : studioTheme(settings)
  setThemeMode(mode)
  cacheThemeMode(mode)

  // 加载特殊风格
  if (setThemeStyle && settings.themeStyle) {
    setThemeStyle(settings.themeStyle)
    cacheThemeStyle(settings.themeStyle)
  }

  // 获取系统主题
  const isDark = await window.electronAPI.getSystemTheme()
  setSystemIsDark(isDark)

  // 监听系统主题变化
  const cleanupSystem = window.electronAPI.onSystemThemeChanged((newIsDark) => {
    setSystemIsDark(newIsDark)
  })

  // 监听用户手动切换主题（跨窗口同步，如 Quick Task 面板）
  const cleanupThemeSettings = window.electronAPI.onThemeSettingsChanged((payload) => {
    const mode = payload.themeMode as ThemeMode
    const style = (payload.themeStyle || 'default') as ThemeStyle
    setThemeMode(mode)
    cacheThemeMode(mode)
    if (setThemeStyle) {
      setThemeStyle(style)
      cacheThemeStyle(style)
    }
  })

  return () => {
    cleanupSystem()
    cleanupThemeSettings()
  }
}

/** 风格和模式一次保存，避免跨窗口收到一半是旧配色的中间状态。 */
export async function updateTheme(mode: ThemeMode, style: ThemeStyle): Promise<void> {
  cacheThemeStyle(style)
  cacheThemeMode(mode)
  await window.electronAPI.updateSettings({ themeMode: mode, themeStyle: style, studioThemeSelected: true })
}

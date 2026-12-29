import { existsSync, realpathSync, mkdirSync, accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path'
import { getAppIdentity } from './app-channel'

// 先解析已存在的祖先，避免通过符号链接把测试资料写回正式目录。
function canonical(path: string): string {
  let parent = path
  while (!existsSync(parent)) {
    if (parent === dirname(parent)) throw new Error('配置根不可访问')
    parent = dirname(parent)
  }
  return resolve(realpathSync(parent), ...path.slice(parent.length).split(sep)).toLowerCase()
}

export function validateIsolatedPath(raw: string, appData?: string): string {
  if (!raw.trim() || raw.trim() !== raw || !isAbsolute(raw)) throw new Error('隔离配置必须指定绝对路径')
  const path = resolve(raw)
  const key = canonical(path)
  const reserved = [join(homedir(), '.proma-mit')]
  if (key === parse(key).root || key === canonical(homedir()) || (appData && key === canonical(appData))) {
    throw new Error('禁止使用系统目录作为隔离根')
  }
  for (const channel of ['stable', 'dev'] as const) {
    const identity = getAppIdentity(channel)
    reserved.push(join(homedir(), identity.configDirName))
    if (appData) reserved.push(join(appData, identity.userDataDirName))
  }
  for (const dir of reserved) {
    const other = canonical(dir)
    if (key === other || key.startsWith(other + sep) || other.startsWith(key + sep)) {
      throw new Error('隔离路径与应用资料目录重叠')
    }
  }
  return path
}

let profile: Readonly<{ root: string; isolated: boolean }> | undefined

/** 只在 Electron 主进程启动时绑定。独立工具进程不持有应用 profile。 */
export function bindStartupProfile(defaultName: string, appData: string, override?: string, userData?: string): void {
  if (profile) throw new Error('应用配置已冻结')
  const root = override === undefined ? join(homedir(), defaultName) : validateIsolatedPath(override, appData)
  if (userData) {
    validateIsolatedPath(userData, appData)
    if (canonical(userData) === canonical(root)) throw new Error('用户数据与配置路径冲突')
  }
  for (const dir of userData ? [root, userData] : [root]) {
    mkdirSync(dir, { recursive: true })
    accessSync(dir, constants.W_OK | constants.X_OK)
  }
  profile = Object.freeze({ root, isolated: override !== undefined })
}

export function configRoot(defaultName: string): string {
  return profile?.root ?? isolatedConfigDir() ?? join(homedir(), defaultName)
}

export function isolatedConfigDir(): string | undefined {
  if (profile) return profile.isolated ? profile.root : undefined
  const value = process.env.PROMA_TEST_CONFIG_DIR
  return value === undefined ? undefined : validateIsolatedPath(value)
}

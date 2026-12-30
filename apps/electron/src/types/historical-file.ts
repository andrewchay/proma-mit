/** 只识别旧版托管目录。目录名相似或文件同名均不构成新版本的映射。 */
export function isLegacyWorkspacePath(path: string): boolean {
  const normalized = path.trim().replaceAll('\\', '/')
  return /^(?:\/|[a-z]:\/|~\/)/i.test(normalized) && /\/\.proma\/+agent-workspaces\//i.test(normalized)
}

/** 旧目录仍可能是本会话明确绑定的项目根。其他目录只能回看历史记录。 */
export function historicalFileOnly(path: string, sessionRoot?: string | null): boolean {
  if (!isLegacyWorkspacePath(path)) return false
  const file = path.trim().replaceAll('\\', '/')
  const root = sessionRoot?.replaceAll('\\', '/').replace(/\/+$/, '')
  if (!root || !isLegacyWorkspacePath(root) || !file.startsWith(root + '/')) return true
  return file.split('/').some(part => part === '..' || part === '.')
}

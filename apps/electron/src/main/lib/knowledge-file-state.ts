import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

export type KnowledgeFileState = 'available' | 'missing' | 'unavailable'

function isDescendant(root: string, path: string): boolean {
  const child = relative(root, path)
  return Boolean(child) && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child)
}

function availableRoot(root: string): string | undefined {
  try {
    return statSync(root).isDirectory() ? realpathSync(root) : undefined
  } catch {
    return undefined
  }
}

/** 原件不在索引里。来源离线或不可读时保留索引，确认删除后才清理。 */
export function checkKnowledgeFiles(root: string): ((path: string) => KnowledgeFileState) | undefined {
  const canonicalRoot = availableRoot(root)
  if (!canonicalRoot) return undefined
  return (filePath) => {
    if (isAbsolute(filePath)) return 'unavailable'
    const target = resolve(root, filePath)
    if (!isDescendant(root, target)) return 'unavailable'
    try {
      const canonical = realpathSync(target)
      return isDescendant(canonicalRoot, canonical) && statSync(canonical).isFile() ? 'available' : 'unavailable'
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      return (code === 'ENOENT' || code === 'ENOTDIR') && availableRoot(root) === canonicalRoot ? 'missing' : 'unavailable'
    }
  }
}

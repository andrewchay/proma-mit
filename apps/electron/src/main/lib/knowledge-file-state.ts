import {createHash} from 'node:crypto'
import type {KnowledgeSource} from '@gravitas/shared'
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'

export type KnowledgeFileState = 'changed' | 'available' | 'missing' | 'unavailable'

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

/** 只核验获准命中的原件。按块读取，不把文件正文加入索引结果或日志。 */
export function checkIndexedFile(source: KnowledgeSource, path: string, expected: string): KnowledgeFileState {
  if (!source.enabled || source.type !== 'vault' || !expected ||
    source.excludePatterns?.some(p => path.startsWith(p) || basename(path) === p)) return 'unavailable'
  const state = checkKnowledgeFiles(source.locator)?.(path)
  if (state !== 'available') return state ?? 'unavailable'
  const target = resolve(source.locator, path)
  if (source.scopePath) {
    const root = resolve(source.locator,source.scopePath)
    if (checkKnowledgeFiles(root)?.(relative(root,target)) !== 'available') return 'unavailable'
  }
  try {
    const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const before = fstatSync(fd,{bigint:true})
      if (!before.isFile()) return 'unavailable'
      const hash = createHash('sha256')
      const block = Buffer.allocUnsafe(65536)
      let remaining = Number(before.size)
      while (remaining > 0) {
        const size = readSync(fd,block,0,Math.min(remaining,block.length),null)
        if (!size) return 'changed'
        hash.update(block.subarray(0,size))
        remaining -= size
      }
      const after = statSync(target,{bigint:true})
      if (before.dev !== after.dev || before.ino !== after.ino || before.ctimeNs !== after.ctimeNs) return 'changed'
      return hash.digest('hex') === expected ? 'available' : 'changed'
    } finally { closeSync(fd) }
  } catch { return 'unavailable' }
}

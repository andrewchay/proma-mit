import { cpSync, existsSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

// 调用方在启动单实例锁内执行。若上轮在两次 rename 之间中断，先恢复原件。
export function recoverResource(target: string): void {
  const previous = join(dirname(target), '.gravitas-previous-' + basename(target))
  if (!existsSync(target) && existsSync(previous)) renameSync(previous, target)
}

export function installResource(source: string, target: string, filter?: (path: string) => boolean, prepare?: (staged: string) => void): void {
  recoverResource(target)
  const previous = join(dirname(target), '.gravitas-previous-' + basename(target))
  const temp = mkdtempSync(join(dirname(target), '.install-'))
  const staged = join(temp, 'payload')
  try {
    cpSync(source, staged, { recursive: Boolean(filter), filter })
    if (filter && !readdirSync(staged).length) throw new Error('拒绝安装空资源')
    prepare?.(staged)
    if (existsSync(target)) {
      if (existsSync(previous)) throw new Error('上次升级副本仍存在，保留两版待核实')
      renameSync(target, previous)
    }
    try {
      renameSync(staged, target)
    } catch (error) {
      recoverResource(target)
      throw error
    }
    if (existsSync(previous)) rmSync(previous, { recursive: true })
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

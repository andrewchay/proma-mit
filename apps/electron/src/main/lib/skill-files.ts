import { createHash } from 'node:crypto'
import { existsSync, writeFileSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { installResource, recoverResource } from './resource-install'
import { basename, join } from 'node:path'

export function assertComponent(name: string): void {
  if (!name || name === '.' || name === '..' || /[\\/\0]/.test(name)) throw new Error('无效的目录或文件标识')
}

// 按相对路径和文件内容核对，拒绝跟随指向其他资料的链接。
export function skillDigest(root: string, omitReceipt = false): string {
  const hash = createHash('sha256')
  function add(path: string, key: string): void {
    const stat = lstatSync(path)
    hash.update(JSON.stringify([key, stat.isDirectory()]))
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) {
        if (omitReceipt && !key && name === receipt) continue
        add(join(path, name), key + '/' + name)
      }
    } else if (stat.isFile()) {
      hash.update(createHash('sha256').update(readFileSync(path)).digest())
    } else throw new Error('Skill 含无法安全复制的链接或特殊文件')
  }
  add(root, '')
  return hash.digest('hex')
}

const receipt = '.gravitas-origin.json'
const metadata = new Set([receipt, '.source.json', '.external-source.json'])

export function checkSkillOrigin(target: string, origin: string, force = false): void {
  if (!existsSync(target)) return
  const path = join(target, receipt)
  if (!existsSync(path)) throw new Error('已存在同名 Skill，无法核实原来源')
  const record = JSON.parse(readFileSync(path, 'utf8'))
  if (record.origin !== origin) throw new Error('Skill 来源冲突，拒绝覆盖')
  const digest = skillDigest(target, true)
  if (!force && digest !== record.digest) throw new Error('本地 Skill 已修改，拒绝覆盖')
}

export function installSkillFiles(source: string, target: string, origin: string, options: {
  force?: boolean
  filter?: (file: string) => boolean
  prepare?: (staged: string) => void
} = {}): void {
  recoverResource(target)
  checkSkillOrigin(target, origin, options.force)
  if (lstatSync(source).isSymbolicLink()) throw new Error('Skill 来源目录不能为链接')
  installResource(source, target, file => {
    if (file === source) return true
    if (metadata.has(basename(file)) || options.filter?.(file) === false) return false
    const stat = lstatSync(file)
    if (!stat.isFile() && !stat.isDirectory()) throw new Error('不支持 Skill 内的链接或特殊文件')
    return true
  }, staged => {
    if (!readFileSync(join(staged, 'SKILL.md'), 'utf8').trim()) throw new Error('Skill 内容为空')
    options.prepare?.(staged)
    writeFileSync(join(staged, receipt), JSON.stringify({ origin, digest: skillDigest(staged, true) }))
    checkSkillOrigin(target, origin, options.force)
  })
}

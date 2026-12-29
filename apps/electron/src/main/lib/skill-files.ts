import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export function assertComponent(name: string): void {
  if (!name || name === '.' || name === '..' || /[\\/\0]/.test(name)) throw new Error('无效的目录或文件标识')
}

// 按相对路径和文件内容核对，拒绝跟随指向其他资料的链接。
export function skillDigest(root: string, omitSource = false): string {
  const hash = createHash('sha256')
  function add(path: string, key: string): void {
    const stat = lstatSync(path)
    hash.update(JSON.stringify([key, stat.isDirectory()]))
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) {
        if (omitSource && !key && name === '.source.json') continue
        add(join(path, name), key + '/' + name)
      }
    } else if (stat.isFile()) {
      hash.update(createHash('sha256').update(readFileSync(path)).digest())
    } else throw new Error('Skill 含无法安全复制的链接或特殊文件')
  }
  add(root, '')
  return hash.digest('hex')
}

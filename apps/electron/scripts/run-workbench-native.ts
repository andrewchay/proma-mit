/** 用 Electron 包内桌面二进制启动原生验收，避免 npm CLI 在部分环境误切 Node 模式。 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dir, '../../..')
const dist = join(root, 'node_modules', 'electron', 'dist')
const executable = process.platform === 'darwin'
  ? join(dist, 'Electron.app', 'Contents', 'MacOS', 'Electron')
  : process.platform === 'win32' ? join(dist, 'electron.exe') : join(dist, 'electron')
if (!existsSync(executable)) throw new Error(`未找到 Electron 桌面二进制: ${executable}`)

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const result = spawnSync(executable, [join(root, 'apps/electron/out/workbench-native-acceptance.cjs')], {
  cwd: join(root, 'apps/electron'), env, stdio: 'inherit',
})
if (result.error) throw result.error
process.exit(result.status ?? 1)

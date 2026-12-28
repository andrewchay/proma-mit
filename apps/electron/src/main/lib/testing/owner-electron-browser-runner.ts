import { execFile, execFileSync } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { buildSync } from 'esbuild'
import type { OwnerRuntimeBrowserRunner, OwnerRuntimeBrowserRunResult } from '../owner-runtime-browser-verifier'

// Bun 首次安装中断后，重试可能只补依赖，未执行 Electron 的安装脚本。
// 只修复当前工作树已安装的同版依赖。仍不能启动时必须让原生验收失败。
export function ownerTestElectronBinary(root: string): string {
  const pkg = join(root, 'node_modules/electron')
  const version: string = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version
  const executable = 'Electron.app/Contents/MacOS/Electron'
  const binary = join(pkg, 'dist', executable)
  const marker = join(pkg, 'path.txt')
  const installed = join(pkg, 'dist/version')
  if (!existsSync(marker) || !existsSync(binary) || !existsSync(installed)) {
    if (process.env.ELECTRON_SKIP_BINARY_DOWNLOAD || process.env.ELECTRON_OVERRIDE_DIST_PATH) {
      throw Error('当前配置禁用了 Electron 安装或指定了其他运行时，请先准备同版原生依赖')
    }
    execFileSync('node', [join(pkg, 'install.js')], { cwd: pkg, timeout: 90_000, stdio: 'pipe' })
  }
  if (readFileSync(marker, 'utf8').trim() !== executable ||
      readFileSync(installed, 'utf8').trim().replace(/^v/, '') !== version) {
    throw Error('Electron 可执行文件或版本与依赖不一致，请重新安装')
  }
  accessSync(binary, constants.X_OK)
  return binary
}

/** 在独立 Electron 进程运行正式验证器，使测试可保留本机真实浏览器回执。 */
export function createOwnerElectronBrowserRunner(directory: string): OwnerRuntimeBrowserRunner {
  const entry = join(directory, 'owner-electron-browser-entry.ts')
  const bundle = join(directory, 'owner-electron-browser-entry.cjs')
  const verifierPath = join(import.meta.dir, '..', 'owner-runtime-browser-verifier.ts')
  writeFileSync(entry, `import { app } from 'electron'
import { basename, dirname, join, relative } from 'node:path'
import { runOwnerRuntimeBrowserAssertions } from ${JSON.stringify(verifierPath)}
app.setPath('userData', join(dirname(process.argv[1]), 'owner-electron-browser-user-data'))
app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  const input = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'))
  const workspaceRoot = dirname(input.filePath)
  const result = await runOwnerRuntimeBrowserAssertions({
    workspaceRoot, relativePath: basename(input.filePath), intents: [],
    resourcePaths: input.resourcePaths?.map(path => relative(workspaceRoot, path)),
    templates: input.templates, timeoutMs: input.timeoutMs,
  })
  process.stdout.write('RESULT:' + JSON.stringify(result) + '\\n', () => app.exit(0))
}).catch(error => { process.stderr.write(String(error.stack || error)); app.exit(1) })`)
  buildSync({ entryPoints: [entry], outfile: bundle, bundle: true, platform: 'node', format: 'cjs', external: ['electron'], logLevel: 'silent' })
  const binary = ownerTestElectronBinary(resolve(import.meta.dir, '../../../../../..'))
  return async input => {
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    let stdout: string
    try {
      const args = [bundle, Buffer.from(JSON.stringify(input)).toString('base64')]
      stdout = (await promisify(execFile)(binary, args, { env, encoding: 'utf8', timeout: 30_000 })).stdout
    } catch (error) {
      const detail = error as { signal?: string; code?: string | number; stderr?: string }
      // execFile 默认错误包含完整的命令行及测试输入。
      throw Error('原生 Electron 验证进程未完成（' + (detail.signal || detail.code || '无退出码') + '）' +
        (detail.stderr?.trim().slice(-350) || '，请核对图形会话和进程启动权限'))
    }
    const result = stdout.split('\n').find(line => line.startsWith('RESULT:'))
    if (!result) throw new Error('真实Electron没有返回浏览器验证结果')
    return JSON.parse(result.slice('RESULT:'.length)) as OwnerRuntimeBrowserRunResult
  }
}

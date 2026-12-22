/**
 * 每个测试文件独立进程：隔离 Bun mock.module、环境变量和模块级单例。
 * 只要有一个子进程失败就返回非零；真实集成测试的 skip 仍原样输出。
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const listing = Bun.spawnSync(['git', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'])
if (listing.exitCode !== 0) throw new Error('无法读取测试文件清单')
const selectors = process.argv.slice(2)
const files = [...new Set(listing.stdout.toString().split('\0'))]
  .filter((path) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(path))
  .filter((path) => selectors.length === 0 || selectors.some((selector) => path.includes(selector)))
  .sort()
if (!files.length) throw new Error('没有匹配的测试文件')
const testProcessTimeoutMs = 4 * 60 * 1000
const disabledEmployeeScenario = 'Given 首次授权前已有待审方案且项目员工被停用'
const quotedFileRestartScenario = 'Given 等指定工作区报价文件'
const documentWakeScenario = '已验证的文档回调立即唤醒巡检'
const fileBatches: Record<string, string[]> = {
  'apps/electron/src/main/lib/project-owner-management-conversation.test.ts': [
    `^${documentWakeScenario}`,
    `^(?!${documentWakeScenario})`,
  ],
  'apps/electron/src/main/lib/project-owner-management-delegation.test.ts': [
    `^${disabledEmployeeScenario}`,
    `^${quotedFileRestartScenario}`,
    `^(?!${disabledEmployeeScenario}|${quotedFileRestartScenario})`,
  ],
  'apps/electron/src/renderer/atoms/owner-delivery-flow.integration.test.ts': [
    '^Given真实任务服务与旧手动',
    '^Given真实任务服务与Owner自主',
    '^(?!Given真实任务服务与(?:旧手动|Owner自主))',
  ],
}
const marker = process.env.GRAVITAS_TEST_MARKER
function reportBatch(fields: object) {
  if (marker) console.error(marker + JSON.stringify(fields))
}
let failures = 0
for (const path of files) {
  // Owner 集成测试会累积数据及后台调度；互补筛选保证每项只运行一次，
  // 分进程隔离数据库、浏览器和异步任务，避免前一批超时污染后一批。
  const patterns = path === 'apps/electron/src/main/lib/project-owner-quality-actions.test.ts'
    ? (() => {
      const source = readFileSync(path, 'utf8')
      const declarations = source.split('\n').filter(line => /^test(?:\.|\()/.test(line))
      const names = declarations.map(line => {
        const match = line.match(/^test(?:\.[^(]+\([^\n]*?\))?\('([^']+)'/)
        if (!match) throw new Error(`无法识别质量测试名称：${line}`)
        return match[1]!.split('%s').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')
      })
      if (new Set(names).size !== names.length) throw new Error('质量测试名称重复，无法安全分组')
      // 重启持久库和多级交付链各用独立进程，隔离已退出用例的异步调度和历史数据。
      const isolated = names.filter(name => /缺少公众号原文时只暂停竞品分析|最终手册经中间步骤依赖原始时间表/.test(name))
      const remaining = names.filter(name => !isolated.includes(name))
      const groups = isolated.map(name => `^${name}$`)
      for (let start = 0; start < remaining.length; start += 8) {
        groups.push(`^(?:${remaining.slice(start, start + 8).join('|')})$`)
      }
      // 动态生成的测试名称无法从静态声明中提取，补集确保它们也会执行。
      groups.push(`^(?!(?:${names.join('|')})$).+$`)
      return groups
    })()
    : fileBatches[path] ?? [null]
  let fileFailed = false
  for (const pattern of patterns) {
    const directory = mkdtempSync(join(tmpdir(), 'gravitas-test-'))
    try {
      const args = [process.execPath, 'test']
      // Electron 测试使用固定系统读数；资源策略、数据库并发及其断言照常运行。
      if (path.startsWith('apps/electron/')) args.push('--preload', './apps/electron/src/main/lib/testing/mock-owner-host-resources.ts')
      args.push('./' + path)
      if (pattern) args.push('--test-name-pattern', pattern)
      reportBatch({ path, pattern, preload: args.includes('--preload') })
      let timedOut = false
      const child = Bun.spawn(args, {
        env: { ...process.env, PROMA_TEST_CONFIG_DIR: directory },
        stdout: 'inherit', stderr: 'inherit',
      })
      const watchdog = setTimeout(() => {
        const batch = pattern ? `（筛选：${pattern}）` : ''
        console.error(`测试进程超过 ${testProcessTimeoutMs / 1000} 秒，已终止：${path}${batch}`)
        timedOut = true
        child.kill('SIGKILL')
      }, testProcessTimeoutMs)
      watchdog.unref()
      try {
        const exitCode = await child.exited
        reportBatch({ exitCode, timedOut, signal: child.signalCode })
        if (exitCode !== 0 || timedOut) fileFailed = true
      } finally { clearTimeout(watchdog) }
    } finally { rmSync(directory, { recursive: true, force: true }) }
  }
  if (fileFailed) failures++
}
console.log('测试文件: ' + files.length + '，失败文件: ' + failures)
process.exitCode = failures ? 1 : 0

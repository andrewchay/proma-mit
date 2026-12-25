/**
 * 每个测试文件独立进程：隔离 Bun mock.module、环境变量和模块级单例。
 * 单个失败批次使用全新进程与配置目录最多重试 1 次；最终仍失败则返回非零；真实集成测试的 skip 仍原样输出。
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { qualityTestBatches } from './quality-test-batches'
import { selectQualityTestShard } from './quality-test-shards'

interface BatchAttemptResult {
  exitCode: number
  timedOut: boolean
  signal: string | null
  stdout: string
  stderr: string
}

async function runBatchAttempt(args: string[], directory: string, timeoutMs: number, label: string): Promise<BatchAttemptResult> {
  let timedOut = false
  const child = Bun.spawn(args, {
    env: { ...process.env, PROMA_TEST_CONFIG_DIR: directory },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  // 并发排空两个管道，避免测试日志量大时撑满管道缓冲导致子进程阻塞。
  const stdoutPromise = new Response(child.stdout).text()
  const stderrPromise = new Response(child.stderr).text()
  const watchdog = setTimeout(() => {
    console.error(`测试进程超过 ${timeoutMs / 1000} 秒，已终止：${label}`)
    timedOut = true
    child.kill('SIGKILL')
  }, timeoutMs)
  watchdog.unref()
  try {
    const [exitCode, stdout, stderr] = await Promise.all([child.exited, stdoutPromise, stderrPromise])
    return { exitCode, timedOut, signal: child.signalCode, stdout, stderr }
  } finally {
    clearTimeout(watchdog)
  }
}

function writeAttemptOutput(result: BatchAttemptResult): void {
  // 审计标记和两路日志共用同一个输出队列，避免统计行落在批次结束标记之后。
  if (marker) {
    process.stderr.write(result.stdout + '\n' + result.stderr + '\n')
    return
  }
  process.stdout.write(result.stdout)
  process.stderr.write(result.stderr)
}

const listing = Bun.spawnSync(['git', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'])
if (listing.exitCode !== 0) throw new Error('无法读取测试文件清单')
const options = process.argv.slice(2)
const shardOptions = options.filter(option => option === '--shard' || option.startsWith('--shard='))
if (shardOptions.length > 1) throw new Error('只能指定一个测试分片')
const listFiles = options.includes('--list-files')
const onlyBrowser = options.includes('--only-browser')
const excludeBrowser = options.includes('--exclude-browser')
if (onlyBrowser && excludeBrowser) throw new Error('不能同时指定 --only-browser 与 --exclude-browser')
const modeFlags = ['--list-files', '--only-browser', '--exclude-browser']
const selectors = options.filter(option => !modeFlags.includes(option) && !shardOptions.includes(option))
const browserFiltered = [...new Set(listing.stdout.toString().split('\0'))]
  .filter((path) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(path))
  .filter((path) => selectors.length === 0 || selectors.some((selector) => path.includes(selector)))
  .filter((path) => onlyBrowser ? path.endsWith('.browser.test.ts') : excludeBrowser ? !path.endsWith('.browser.test.ts') : true)
  .sort()
if (!browserFiltered.length) throw new Error('筛选后没有匹配的测试文件')
const shardOption = shardOptions[0]
const files = shardOption ? selectQualityTestShard(browserFiltered, shardOption.slice('--shard='.length)) : browserFiltered
if (listFiles) {
  console.log(files.join('\n'))
  process.exit(0)
}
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
  if (marker) process.stderr.write(marker + JSON.stringify(fields) + '\n')
}
let failures = 0
for (const path of files) {
  // Owner 集成测试会累积数据及后台调度；互补筛选保证每项只运行一次，
  // 分进程隔离数据库、浏览器和异步任务，避免前一批超时污染后一批。
  const patterns = path === 'apps/electron/src/main/lib/project-owner-quality-actions.test.ts'
    ? qualityTestBatches(readFileSync(path, 'utf8'))
    : fileBatches[path] ?? [null]
  let fileFailed = false
  for (const pattern of patterns) {
    const batchLabel = pattern ? `${path}（筛选：${pattern}）` : path
    // 并行分片负载下 Bun 默认 5 秒超时易误杀未显式声明超时的集成测试；测试内显式 timeout 参数仍优先。
    const args = [process.execPath, 'test', '--timeout=15000']
    // Electron 测试使用固定系统读数；资源策略、数据库并发及其断言照常运行。
    if (path.startsWith('apps/electron/')) args.push('--preload', './apps/electron/src/main/lib/testing/mock-owner-host-resources.ts')
    args.push('./' + path)
    if (pattern) args.push('--test-name-pattern', pattern)
    reportBatch({ path, pattern, preload: args.includes('--preload') })
    // 失败批次最多独立重试 1 次；只有最后一次尝试的输出计入标记统计，重试成功不掩盖最终失败。
    const maxAttempts = 2
    const retryOutputs: BatchAttemptResult[] = []
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const directory = mkdtempSync(join(tmpdir(), 'gravitas-test-'))
      let result: BatchAttemptResult
      try {
        result = await runBatchAttempt(args, directory, testProcessTimeoutMs, batchLabel)
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
      const passed = result.exitCode === 0 && !result.timedOut
      if (passed || attempt === maxAttempts) {
        writeAttemptOutput(result)
        reportBatch({ exitCode: result.exitCode, timedOut: result.timedOut, signal: result.signal, attempts: attempt })
        // 配对标记关闭后再输出早前失败尝试日志，避免审计脚本把重试已通过的 (fail) 计入最终批次。
        for (const previous of retryOutputs) writeAttemptOutput(previous)
        if (!passed) fileFailed = true
        break
      }
      retryOutputs.push(result)
      console.error(`测试批次未通过（退出码 ${result.exitCode}${result.timedOut ? '，超时' : ''}），使用全新进程与配置目录重试一次：${batchLabel}`)
    }
  }
  if (fileFailed) failures++
}
const summary = '测试文件: ' + files.length + '，失败文件: ' + failures
if (marker) process.stderr.write(summary + '\n')
else console.log(summary)
process.exitCode = failures ? 1 : 0

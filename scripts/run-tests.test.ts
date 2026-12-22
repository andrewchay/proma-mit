import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const runnerPath = join(import.meta.dir, 'run-tests.ts')
const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function createFixtureRepo(fileName: string, source: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'run-tests-retry-fixture-'))
  tempDirs.push(dir)
  const init = Bun.spawnSync(['git', 'init', '-q'], { cwd: dir })
  expect(init.exitCode).toBe(0)
  mkdirSync(join(dir, 'scripts'))
  writeFileSync(join(dir, 'scripts', fileName), source)
  return dir
}

function runRunner(cwd: string, selector: string): { exitCode: number; output: string; markers: Record<string, unknown>[] } {
  const result = Bun.spawnSync([process.execPath, runnerPath, selector], {
    cwd,
    env: { ...process.env, GRAVITAS_TEST_MARKER: 'TEST_MARKER:' },
  })
  const output = result.stdout.toString() + result.stderr.toString()
  const lines = (result.stdout.toString() + '\n' + result.stderr.toString()).split('\n')
  const markers = lines.filter(line => line.startsWith('TEST_MARKER:')).map(line => JSON.parse(line.slice('TEST_MARKER:'.length)) as Record<string, unknown>)
  return { exitCode: result.exitCode, output, markers }
}

test('Given 批次首次偶发失败 When 运行测试入口 Then 用新配置目录独立重试一次并以通过收尾', () => {
  const source = [
    "import { test } from 'bun:test'",
    "import { appendFileSync, existsSync, writeFileSync } from 'node:fs'",
    "import { join } from 'node:path'",
    "const stateDir = String(process.env.FIXTURE_STATE_DIR)",
    "test('偶发批次', () => {",
    "  appendFileSync(join(stateDir, 'attempts.log'), process.env.PROMA_TEST_CONFIG_DIR + '\\n')",
    "  const flag = join(stateDir, 'seen-once')",
    "  if (!existsSync(flag)) { writeFileSync(flag, '1'); console.error('first-attempt-marker'); throw new Error('首次偶发失败') }",
    "})",
  ].join('\n')
  const dir = createFixtureRepo('flaky-only.test.ts', source)
  // FIXTURE_STATE_DIR 通过 runner 继承给子进程，保证重试换了配置目录仍能共享计数文件。
  process.env.FIXTURE_STATE_DIR = dir
  try {
    const result = runRunner(dir, 'flaky-only')
    const attemptDirs = readFileSync(join(dir, 'attempts.log'), 'utf8').trim().split('\n')
    expect(result.exitCode).toBe(0)
    expect(attemptDirs).toHaveLength(2)
    expect(attemptDirs[0]).not.toBe(attemptDirs[1])
    expect(result.output).toContain('测试批次未通过')
    expect(result.output).toContain('测试文件: 1，失败文件: 0')
    // 审计标记严格一一配对：一个起始标记对应一个最终通过结果标记。
    const closing = result.markers.filter(item => 'exitCode' in item)
    expect(result.markers.filter(item => 'path' in item)).toHaveLength(1)
    expect(closing).toHaveLength(1)
    expect(closing[0]).toMatchObject({ exitCode: 0, attempts: 2 })
  } finally {
    delete process.env.FIXTURE_STATE_DIR
  }
}, 60_000)

test('Given 批次持续失败 When 运行测试入口 Then 只重试一次后保留失败并返回非零', () => {
  const source = [
    "import { test } from 'bun:test'",
    "import { appendFileSync } from 'node:fs'",
    "import { join } from 'node:path'",
    "test('持续失败批次', () => {",
    "  appendFileSync(join(String(process.env.FIXTURE_STATE_DIR), 'fail-attempts.log'), '1\\n')",
    "  throw new Error('持续失败')",
    "})",
  ].join('\n')
  const dir = createFixtureRepo('always-fail.test.ts', source)
  process.env.FIXTURE_STATE_DIR = dir
  try {
    const result = runRunner(dir, 'always-fail')
    const attempts = readFileSync(join(dir, 'fail-attempts.log'), 'utf8').trim().split('\n')
    expect(result.exitCode).toBe(1)
    expect(attempts).toHaveLength(2)
    expect(result.output).toContain('测试文件: 1，失败文件: 1')
    const closing = result.markers.filter(item => 'exitCode' in item)
    expect(closing).toHaveLength(1)
    expect(closing[0]).toMatchObject({ exitCode: 1, attempts: 2 })
  } finally {
    delete process.env.FIXTURE_STATE_DIR
  }
}, 60_000)

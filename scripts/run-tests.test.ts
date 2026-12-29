import { verify,receipt } from './verify-impact'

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

function runRunner(cwd: string, ...args: string[]): { exitCode: number; output: string; markers: Record<string, unknown>[] } {
  const result = Bun.spawnSync([process.execPath, runnerPath, ...args], {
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

test('Given 三个测试分片 When 枚举和运行 Then 每个文件只分到一片且运行入口遵守分片', () => {
  const source = "import { test } from 'bun:test'; test('分片夹具', () => {})"
  const dir = createFixtureRepo('shard-case-1.test.ts', source)
  for (let index = 2; index <= 7; index++) {
    writeFileSync(join(dir, 'scripts', `shard-case-${index}.test.ts`), source)
  }
  const tracked = Bun.spawnSync(['git', 'add', 'scripts/shard-case-1.test.ts'], { cwd: dir })
  expect(tracked.exitCode).toBe(0)
  const baseline = runRunner(dir, '--list-files')
  expect(baseline.exitCode).toBe(0)
  const expected = baseline.output.trim().split('\n')
  expect(expected).toHaveLength(7)
  const shards = [1, 2, 3].map(index => {
    const args = ['--list-files', `--shard=${index}/3`]
    const listed = runRunner(dir, ...args)
    expect(listed.exitCode).toBe(0)
    expect(runRunner(dir, ...args).output).toBe(listed.output)
    return listed.output.trim().split('\n')
  })
  expect(shards.flat().sort()).toEqual(expected)

  const result = runRunner(dir, '--shard=2/3')
  expect(result.exitCode).toBe(0)
  expect(result.markers.filter(item => 'path' in item).map(item => item.path)).toEqual(shards[1]!)
  expect(result.markers.filter(item => 'exitCode' in item)).toHaveLength(shards[1]!.length)
}, 60_000)

test('Given 不合法的分片 When 启动测试 Then 返回失败而不启动任何测试批次', () => {
  const dir = createFixtureRepo('invalid-shard.test.ts', '')
  for (const args of [['--shard=0/1'], ['--shard=2/1'], ['--shard=1/2'], ['--shard'], ['--shard=1/1', '--shard=1/1']]) {
    const result = runRunner(dir, ...args)
    expect(result.exitCode).not.toBe(0)
    expect(result.output).toContain('测试分片')
    expect(result.markers).toEqual([])
  }
})

test('Given 普通测试与浏览器测试混排 When 指定浏览器过滤参数 Then 筛选结果互斥且完整覆盖分片', () => {
  const source = "import { test } from 'bun:test'; test('夹具', () => {})"
  const dir = createFixtureRepo('plain.test.ts', source)
  writeFileSync(join(dir, 'scripts', 'demo.browser.test.ts'), source)
  writeFileSync(join(dir, 'scripts', 'second.browser.test.ts'), source)
  writeFileSync(join(dir, 'scripts', 'second.test.ts'), source)

  const baseline = runRunner(dir, '--list-files').output.trim().split('\n')
  const nonBrowser = runRunner(dir, '--list-files', '--exclude-browser').output.trim().split('\n')
  const browserOnly = runRunner(dir, '--list-files', '--only-browser').output.trim().split('\n')
  expect(nonBrowser).toEqual(['scripts/plain.test.ts', 'scripts/second.test.ts'])
  expect(browserOnly).toEqual(['scripts/demo.browser.test.ts', 'scripts/second.browser.test.ts'])
  expect([...nonBrowser, ...browserOnly].sort()).toEqual(baseline)

  // 非浏览器分片之间互不重叠，合并后恰好等于非浏览器全集。
  const shard1 = runRunner(dir, '--list-files', '--exclude-browser', '--shard=1/2').output.trim().split('\n')
  const shard2 = runRunner(dir, '--list-files', '--exclude-browser', '--shard=2/2').output.trim().split('\n')
  expect([...shard1, ...shard2].sort()).toEqual(nonBrowser)
  expect(shard1.some(file => shard2.includes(file))).toBe(false)

  // 两个互斥标志同时传入时拒绝执行且不启动测试批次。
  const conflict = runRunner(dir, '--list-files', '--only-browser', '--exclude-browser')
  expect(conflict.exitCode).not.toBe(0)
  expect(conflict.markers).toEqual([])
}, 60_000)

test('Given 审计批次输出大量日志 When 收集测试结果 Then 统计始终位于本批标记内', () => {
  const dir = createFixtureRepo('noisy.test.ts', `
    import { test } from 'bun:test'
    test('输出日志', () => { console.log('x'.repeat(128 * 1024)); console.error('y'.repeat(128 * 1024)) })
  `)
  const result = runRunner(dir, 'noisy.test.ts')
  expect(result.exitCode).toBe(0)
  const parts = result.output.split('TEST_MARKER:')
  expect(parts).toHaveLength(3)
  expect(parts[1]?.includes('xxx')).toBe(true)
  expect(parts[1]?.includes('1 pass')).toBe(true)
  expect(parts[1]?.includes('0 fail')).toBe(true)
  expect(parts[2]?.trimEnd().endsWith('测试文件: 1，失败文件: 0')).toBe(true)
}, 30_000)

test('Q01 组件无同名测试时拒绝空选择，纯文档单独验证',()=>{
  expect(verify(['src/missing.ts']).state).toBe('uncovered')
  expect(verify([]).state).toBe('empty')
  expect(verify(['AGENTS.md']).state).toBe('docs')
})

test('Q02 退出码为零仍核对逐项覆盖，全跳过、部分、失败、补齐分别判定',()=>{
  const dir=mkdtempSync('impact-fixture-')
  const file=dir+'/entry.test.ts'
  const mapping={'src/noname.ts':[{file,names:['打开','恢复']}]}
  const run=(body:string)=>{
    writeFileSync(file,"import {test,expect} from 'bun:test'\n"+body)
    return verify(['src/noname.ts'],mapping)
  }
  try {
    expect(run("test.skip('打开',()=>{})").state).toBe('skipped')
    const first="test('打开',()=>expect(1).toBe(1))\n"
    expect(run(first+"test('恢复',()=>expect(1).toBe(1));test.skip('另项',()=>{})").state).toBe('incomplete')
    expect(run(first).checks[0]).toMatchObject({state:'incomplete',missing:['恢复'],code:0,executed:1})
    expect(run(first+"test('恢复',()=>expect(1).toBe(0))").state).toBe('failed')
    expect(run(first+"test('恢复',()=>expect(1).toBe(1))").state).toBe('passed')
    expect(run(first+"import {writeFileSync} from 'node:fs';writeFileSync(import.meta.path,'')").state).toBe('stale')
    expect(receipt('<testsuites tests="1"><testcase','x',[],0).state).toBe('invalid')
  } finally {rmSync(dir,{recursive:true,force:true})}
})

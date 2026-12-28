/**
 * M3 / W07：验证证据服务 BDD（T27/T28 + 授权白名单）。
 * 临时真实 Git 仓库与 worktree；验证脚本预置在允许路径内并随交付冻结。
 */
import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { buildElectronMock } from './testing/electron-mock'

const directory = mkdtempSync(join(tmpdir(), 'gravitas-rd-validate-'))
const originalConfig = process.env.PROMA_TEST_CONFIG_DIR
process.env.PROMA_TEST_CONFIG_DIR = join(directory, 'config')
mock.module('electron', () => buildElectronMock())

const store = await import('./project-sqlite-store')
const { createAgentWorkspace } = await import('./agent-workspace-manager')
const { getAgentSessionWorkspacePath } = await import('./config-paths')
const sessionManager = await import('./agent-session-manager')
const { createChannel } = await import('./channel-manager')
const service = await import('./agent-employee-service')
const { createDevelopmentWorktree } = await import('./agent-development-worktree')
const chainService = await import('./project-chain-service')
const { submitDevelopmentDelivery } = await import('./development-delivery-service')
const { runDevelopmentValidation, runOwnerDevelopmentValidations, listDevelopmentValidations, readDevelopmentValidationEvidence, DevelopmentValidationError } = await import('./development-validation-service')
const hasXCTest = (() => {
  if (process.platform !== 'darwin') return false
  for (const developerDir of [process.env.DEVELOPER_DIR, ...(process.env.DEVELOPER_DIR ? [] : ['/Applications/Xcode.app/Contents/Developer'])]) {
    try {
      execFileSync('xcrun', ['--no-cache', '--find', 'xctest'], { stdio: 'ignore', env: { ...process.env, ...(developerDir ? { DEVELOPER_DIR: developerDir } : {}) } })
      return true
    } catch { /* 检查下一个已安装的工具链 */ }
  }
  return false
})()

beforeAll(async () => { await store.initProjectDb() })
afterAll(() => {
  service.stopAgentEmployeeHeartbeat()
  store.closeProjectDb()
  if (originalConfig === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = originalConfig
  rmSync(directory, { recursive: true, force: true })
})

function git(repo: string, ...args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function fixture(options: { scriptName?: string; scriptContent?: string; baselineSecret?: string } = {}): { taskId: string; executionId: string; worktreePath: string; command: string; sessionDirectory: string } {
  const scriptName = options.scriptName ?? 'verify.cjs'
  const scriptContent = options.scriptContent ?? "const fs=require('fs');process.exit(fs.readFileSync('src/a.ts','utf8')==='fixed\\n'?0:1)"
  const command = `node src/${scriptName}`

  const repo = join(directory, `repo-${randomUUID().slice(0, 8)}`); mkdirSync(repo)
  git(repo, 'init'); git(repo, 'config', 'user.name', 'Test'); git(repo, 'config', 'user.email', 'test@example.invalid')
  mkdirSync(join(repo, 'src'))
  writeFileSync(join(repo, 'src', 'a.ts'), 'original\n')
  if (options.baselineSecret) writeFileSync(join(repo, '.env'), options.baselineSecret)
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'baseline')

  const workspace = createAgentWorkspace(`validate-${randomUUID().slice(0, 6)}`, repo)
  const channel = createChannel({ name: `ch-${randomUUID().slice(0, 6)}`, provider: 'openai', baseUrl: 'https://example.invalid', apiKey: 'not-a-real-key', enabled: true, models: [{ id: 'model', name: 'model', enabled: true }] })
  const employee = service.createAgentEmployee({ name: '研发', role: '工程师', description: '', executionProfile: 'development', permissionMode: 'auto', workspaceId: workspace.id, channelId: channel.id, modelId: 'model', runtime: 'pi' })
  const project = store.createProject({ title: '验证闭环', description: '' })
  const decision = chainService.updateProjectChain(project.id, 0, { kind: 'decision', title: '修复方向', rationale: '最小增量', evidence: 'issue#1' })

  const session = sessionManager.createAgentSession('验证测试', channel.id, workspace.id)
  const sessionDirectory = getAgentSessionWorkspacePath(workspace.slug, session.id)
  const executionId = randomUUID()
  const worktree = createDevelopmentWorktree(repo, sessionDirectory, executionId)
  writeFileSync(join(worktree.path, 'src', 'a.ts'), 'fixed\n')
  writeFileSync(join(worktree.path, 'src', scriptName), scriptContent)

  const task = store.createTask(project.id, {
    title: '修复 a.ts', description: '',
    developmentScope: {
      workspaceId: workspace.id, targetPaths: ['src/a.ts'], allowedPaths: ['src'],
      reviewerId: 'local-user', decisionIds: [decision.decisions[0]!.id],
      verificationCommands: [command],
    },
    assignee: { userId: `agent-${employee.id}`, displayName: employee.name },
  })
  store.createAgentExecution({ id: executionId, projectId: project.id, entityType: 'task', entityId: task.id, agentId: employee.id, sessionId: session.id, prompt: 'p' })
  store.updateAgentExecution(executionId, { status: 'completed', resultSummary: 'done', completedAt: Date.now() })
  return { taskId: task.id, executionId, worktreePath: worktree.path, command, sessionDirectory }
}

describe('验证证据（T27/T28）', () => {
  test('Given 纯 Markdown 交付快照 When 验证 Then 绑定完整正文且拒绝空文件', async () => {
    for (const content of ['# 活动手册\n\n主持人负责时间管理。\n', ' \n']) {
      const w = fixture()
      const task = store.getTask(w.taskId)!
      const command = 'document:markdown'
      writeFileSync(join(w.worktreePath, 'src', 'handbook.md'), content)
      store.updateTask(w.taskId, { developmentScope: { ...task.developmentScope!, targetPaths: ['src/handbook.md'], verificationCommands: [command] } })
      submitDevelopmentDelivery(w.executionId)
      const result = await runDevelopmentValidation(w.taskId, command)
      expect(result.status).toBe(content.trim() ? 'passed' : 'failed')
      expect(JSON.parse(result.outputTail)).toEqual([{ path: 'src/handbook.md', passed: Boolean(content.trim()) }])
      expect(readDevelopmentValidationEvidence(w.taskId, w.executionId, result.id).freshness).toBe('fresh')
      expect(readFileSync(join(w.worktreePath, 'src', 'handbook.md'), 'utf8')).toBe(content)
    }
  })

  test.skipIf(process.platform !== 'darwin')('Given Swift 验证缺少包清单 When 启动 Then 提示缺少 Package.swift', async () => {
    const w = fixture()
    const task = store.getTask(w.taskId)!
    store.updateTask(w.taskId, { developmentScope: { ...task.developmentScope!, verificationCommands: ['build:swift'] } })
    submitDevelopmentDelivery(w.executionId)
    await expect(runDevelopmentValidation(w.taskId, 'build:swift')).rejects.toThrow('根部的 Package.swift')
  })
  test.skipIf(!hasXCTest)('Given Swift 测试目标 When 隔离验证 Then 真实测试通过且不污染工作目录', async () => {
    const w = fixture()
    writeFileSync(join(w.worktreePath, 'Package.swift'), '// swift-tools-version: 5.9\nimport PackageDescription\nlet package = Package(name: "Example", targets: [.executableTarget(name: "Example", path: "src", sources: ["main.swift"]), .testTarget(name: "ExampleTests", path: "tests")])\n')
    writeFileSync(join(w.worktreePath, 'src', 'main.swift'), 'print("hello")\n')
    mkdirSync(join(w.worktreePath, 'tests'))
    writeFileSync(join(w.worktreePath, 'tests', 'ExampleTests.swift'), 'import XCTest\nfinal class ExampleTests: XCTestCase { func testExample() { XCTAssertTrue(true) } }\n')
    const task = store.getTask(w.taskId)!
    store.updateTask(w.taskId, { developmentScope: { ...task.developmentScope!, targetPaths: ['Package.swift', 'src/main.swift', 'tests/ExampleTests.swift'], allowedPaths: ['Package.swift', 'src', 'tests'], verificationCommands: ['build:swift-test'] } })
    submitDevelopmentDelivery(w.executionId)
    const result = await runDevelopmentValidation(w.taskId, 'build:swift-test', { timeoutMs: 120_000 })
    if (result.status !== 'passed') throw new Error(result.outputTail)
    expect(result.status).toBe('passed')
    expect(result.outputTail).toContain('testExample')
    expect(git(w.worktreePath, 'status', '--porcelain', '--untracked-files=all')).not.toContain('.build/')
  }, 150_000)
  test.skipIf(process.platform !== 'darwin')('Given 用户目录中的工作区 When 隔离构建 Then 可以读取获准的工作区', async () => {
    // 受限会话只允许在用户已授权的工作目录写入。仍须验证真实用户目录，不能用 /tmp 代替。
    const home = realpathSync(homedir())
    const cwd = realpathSync(process.cwd())
    const root = cwd.startsWith(home + '/') ? cwd : home
    const config = mkdtempSync(join(root, '.gravitas-swift-test-'))
    const previous = process.env.PROMA_TEST_CONFIG_DIR
    process.env.PROMA_TEST_CONFIG_DIR = config
    try {
      const w = fixture()
      expect(realpathSync(w.worktreePath).startsWith(home + '/')).toBe(true)
      writeFileSync(join(w.worktreePath, 'Package.swift'), '// swift-tools-version: 5.9\nimport PackageDescription\nlet package = Package(name: "Example", targets: [.executableTarget(name: "Example", path: "src", sources: ["main.swift"])])\n')
      writeFileSync(join(w.worktreePath, 'src', 'main.swift'), 'print("hello")\n')
      const task = store.getTask(w.taskId)!
      store.updateTask(w.taskId, { developmentScope: { ...task.developmentScope!, targetPaths: ['Package.swift', 'src/main.swift'], allowedPaths: ['Package.swift', 'src'], verificationCommands: ['build:swift'] } })
      submitDevelopmentDelivery(w.executionId)
      const result = await runDevelopmentValidation(w.taskId, 'build:swift', { timeoutMs: 120_000 })
      if (result.status !== 'passed') throw new Error(result.outputTail)
      expect(result.status).toBe('passed')
    } finally {
      if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
      else process.env.PROMA_TEST_CONFIG_DIR = previous
      rmSync(config, { recursive: true, force: true })
    }
  }, 150_000)
  test.skipIf(process.platform !== 'darwin')('Given Swift 交付 When 隔离构建 Then 真实构建通过且不污染工作目录', async () => {
    const w = fixture({ baselineSecret: 'workspace-private' })
    expect(readFileSync(join(w.worktreePath, '.env'), 'utf8')).toBe('workspace-private')
    const secret = join(directory, 'outside-secret.txt')
    const outsideWrite = join(directory, 'outside-write.txt')
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('reachable') })
    writeFileSync(secret, 'private')
    writeFileSync(join(w.worktreePath, 'Package.swift'), `// swift-tools-version: 5.9
import PackageDescription
import Foundation
import Darwin
if ProcessInfo.processInfo.environment["GRAVITAS_SWIFT_TEST_SECRET"] != nil { fatalError("环境泄露") }
if (try? String(contentsOfFile: ${JSON.stringify(secret)}, encoding: .utf8)) != nil { fatalError("外部文件可读") }
if (try? String(contentsOfFile: ${JSON.stringify(join(w.worktreePath, '.env'))}, encoding: .utf8)) != nil { fatalError("工作区敏感文件可读") }
if FileManager.default.createFile(atPath: ${JSON.stringify(outsideWrite)}, contents: Data()) { fatalError("外部文件可写") }
if kill(getppid(), 0) == 0 { fatalError("其他进程可发送信号") }
let security = Process()
security.executableURL = URL(fileURLWithPath: "/usr/bin/security")
security.arguments = ["list-keychains"]
security.standardOutput = Pipe()
security.standardError = Pipe()
try security.run()
security.waitUntilExit()
if security.terminationStatus == 0 { fatalError("钥匙串服务可访问") }
let fd = socket(AF_INET, SOCK_STREAM, 0)
if fd >= 0 {
 var address = sockaddr_in()
 address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
 address.sin_family = sa_family_t(AF_INET)
 address.sin_port = in_port_t(${server.port}).bigEndian
 address.sin_addr = in_addr(s_addr: in_addr_t(0x7f000001).bigEndian)
 let connected = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
 close(fd)
 if connected == 0 { fatalError("网络可访问") }
}
let package = Package(name: "Example", targets: [.executableTarget(name: "Example", path: "src", sources: ["main.swift"])])
`)
    writeFileSync(join(w.worktreePath, 'src', 'main.swift'), 'print("hello")\n')
    const task = store.getTask(w.taskId)!
    store.updateTask(w.taskId, { developmentScope: { ...task.developmentScope!, targetPaths: ['Package.swift', 'src/main.swift'], allowedPaths: ['Package.swift', 'src'], verificationCommands: ['build:swift'] } })
    submitDevelopmentDelivery(w.executionId)
    const previousSecret = process.env.GRAVITAS_SWIFT_TEST_SECRET
    process.env.GRAVITAS_SWIFT_TEST_SECRET = 'private'
    let result: Awaited<ReturnType<typeof runDevelopmentValidation>>
    try { result = await runDevelopmentValidation(w.taskId, 'build:swift', { timeoutMs: 120_000 }) }
    finally {
      server.stop(true)
      if (previousSecret === undefined) delete process.env.GRAVITAS_SWIFT_TEST_SECRET
      else process.env.GRAVITAS_SWIFT_TEST_SECRET = previousSecret
    }
    if (result.status !== 'passed') throw new Error(result.outputTail)
    expect(result.status).toBe('passed')
    expect(result.exitCode).toBe(0)
    expect(() => readFileSync(outsideWrite)).toThrow()
    expect(git(w.worktreePath, 'status', '--porcelain', '--untracked-files=all')).not.toContain('.build/')
  }, 150_000)
  test('Given 白名单命令与匹配内容 When 运行 Then exitCode=0 status=passed', async () => {
    const w = fixture()
    submitDevelopmentDelivery(w.executionId)
    const result = await runDevelopmentValidation(w.taskId, w.command)
    expect(result.status).toBe('passed')
    expect(result.exitCode).toBe(0)
    expect(result.timedOut).toBe(false)
    expect(result.snapshotContentHash).toBeTruthy()
  })

  test('Given 超过展示尾部的UTF-8输出 When 验证 Then 保留完整输出摘要与字节数', async () => {
    const output = '验证通过🙂'.repeat(1800)
    const w = fixture({ scriptName: 'verbose.cjs', scriptContent: `process.stdout.write(${JSON.stringify(output)})` })
    submitDevelopmentDelivery(w.executionId)
    const result = await runDevelopmentValidation(w.taskId, w.command)
    expect(result.status).toBe('passed')
    expect(result.outputTruncated).toBe(true)
    expect(result.rawOutputSha256).toBe(createHash('sha256').update(output, 'utf8').digest('hex'))
    expect(result.rawOutputByteLength).toBe(Buffer.byteLength(output, 'utf8'))
    expect(readDevelopmentValidationEvidence(w.taskId, w.executionId, result.id).result).toEqual(result)
  })

  test('Given 白名单程序无法启动 When 产生spawn错误 Then 错误诊断不混入原始输出摘要', async () => {
    const w = fixture()
    const missingCommand = `missing-validation-${randomUUID()}`
    const task = store.getTask(w.taskId)!
    store.updateTask(w.taskId, { developmentScope: { ...task.developmentScope!, verificationCommands: [missingCommand] } })
    submitDevelopmentDelivery(w.executionId)
    const result = await runDevelopmentValidation(w.taskId, missingCommand)
    expect(result.status).toBe('failed')
    expect(result.exitCode).toBeNull()
    expect(result.outputTail).toContain('[spawn error]')
    expect(result.rawOutputByteLength).toBe(0)
    expect(result.rawOutputSha256).toBe(createHash('sha256').update('', 'utf8').digest('hex'))
  })

  test('Given 非零退出 When 运行 Then status=failed 且真实退出码入档', async () => {
    const w = fixture({ scriptContent: 'process.exit(3)' })
    submitDevelopmentDelivery(w.executionId)
    const result = await runDevelopmentValidation(w.taskId, w.command)
    expect(result.status).toBe('failed')
    expect(result.exitCode).toBe(3)
    expect(listDevelopmentValidations(w.taskId)[0]!.status).toBe('failed')
  })

  test('Given 非白名单命令 When 运行 Then 拒绝', async () => {
    const w = fixture()
    submitDevelopmentDelivery(w.executionId)
    await expect(runDevelopmentValidation(w.taskId, 'rm -rf /')).rejects.toThrow('白名单')
    await expect(runDevelopmentValidation(w.taskId, '  ')).rejects.toThrow('不能为空')
  })

  test('Given 命令修改快照文件 When 完成 Then stale 且不算通过（T28）', async () => {
    const w = fixture({ scriptName: 'mutate.cjs', scriptContent: "const fs=require('fs');fs.writeFileSync('src/a.ts','CHANGED\\n')" })
    submitDevelopmentDelivery(w.executionId)
    const result = await runDevelopmentValidation(w.taskId, w.command)
    expect(result.status).toBe('stale')
  })

  test('Given 冻结后新增范围内文件 When 验证 Then 执行前拒绝', async () => {
    const w = fixture()
    submitDevelopmentDelivery(w.executionId)
    writeFileSync(join(w.worktreePath, 'src', 'new.ts'), 'new\n')
    await expect(runDevelopmentValidation(w.taskId, w.command)).rejects.toThrow('快照不一致')
  })

  test('Given 冻结后的删除文件恢复 When 验证 Then 执行前拒绝', async () => {
    const w = fixture({ scriptContent: 'process.exit(0)' })
    rmSync(join(w.worktreePath, 'src', 'a.ts'))
    submitDevelopmentDelivery(w.executionId)
    writeFileSync(join(w.worktreePath, 'src', 'a.ts'), 'original\n')
    await expect(runDevelopmentValidation(w.taskId, w.command)).rejects.toThrow('快照不一致')
  })

  test('Given 文件替换为同内容符号链接 When 验证 Then 不跟随链接且拒绝', async () => {
    const w = fixture()
    submitDevelopmentDelivery(w.executionId)
    const external = join(directory, `outside-${randomUUID()}.ts`)
    writeFileSync(external, 'fixed\n')
    rmSync(join(w.worktreePath, 'src', 'a.ts'))
    symlinkSync(external, join(w.worktreePath, 'src', 'a.ts'))
    await expect(runDevelopmentValidation(w.taskId, w.command)).rejects.toThrow('快照不一致')
  })

  test('Given 验证期间新增文件 When 退出0 Then stale', async () => {
    const w = fixture({ scriptContent: "require('fs').writeFileSync('src/new.ts','new')" })
    submitDevelopmentDelivery(w.executionId)
    expect((await runDevelopmentValidation(w.taskId, w.command)).status).toBe('stale')
  })

  test('Given 验证期间重新出现删除文件 When 退出0 Then stale', async () => {
    const w = fixture({ scriptContent: "require('fs').writeFileSync('src/a.ts','original\\n')" })
    rmSync(join(w.worktreePath, 'src', 'a.ts'))
    submitDevelopmentDelivery(w.executionId)
    expect((await runDevelopmentValidation(w.taskId, w.command)).status).toBe('stale')
  })

  test('Given 验证期间新增范围外文件 When 退出0 Then stale', async () => {
    const w = fixture({ scriptContent: "require('fs').writeFileSync('outside.txt','new')" })
    submitDevelopmentDelivery(w.executionId)
    expect((await runDevelopmentValidation(w.taskId, w.command)).status).toBe('stale')
  })

  test('Given 超时 When 运行 Then status=timeout 且进程被终止', async () => {
    const childPidPath = join(directory, `validation-child-${randomUUID()}.pid`)
    const scriptContent = `const fs=require('fs'),cp=require('child_process');const child=cp.spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(${JSON.stringify(childPidPath)},String(child.pid));setInterval(()=>{},1000)`
    const w = fixture({ scriptName: 'hang.cjs', scriptContent })
    submitDevelopmentDelivery(w.executionId)
    const result = await runDevelopmentValidation(w.taskId, w.command, { timeoutMs: 600 })
    expect(result.status).toBe('timeout')
    expect(result.exitCode).toBeNull()
    const childPid = Number(readFileSync(childPidPath, 'utf8'))
    try {
      process.kill(childPid, 0)
      expect(true).toBe(false)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ESRCH') expect(true).toBe(true)
      else throw error
    } finally {
      try { process.kill(childPid, 'SIGKILL') } catch { /* 测试进程已退出 */ }
    }
  }, 20000)

  test('Given 多次运行 When 列表 Then 按时间倒序且记录持久化', async () => {
    const w = fixture()
    submitDevelopmentDelivery(w.executionId)
    await runDevelopmentValidation(w.taskId, w.command)
    await runDevelopmentValidation(w.taskId, w.command)
    const all = listDevelopmentValidations(w.taskId)
    expect(all.length).toBe(2)
    expect(all[0]!.finishedAt).toBeGreaterThanOrEqual(all[1]!.finishedAt)
  })

  test('Given 主进程新验证 When 回读 Then fresh且绑定scope/config而非stdout', async () => {
    const w = fixture()
    submitDevelopmentDelivery(w.executionId)
    const result = await runDevelopmentValidation(w.taskId, w.command)
    expect(result.binding).toMatchObject({ version: 1 })
    const evidence = readDevelopmentValidationEvidence(w.taskId, w.executionId, result.id)
    expect(evidence.freshness).toBe('fresh')
    expect(evidence.result.id).toBe(result.id)
  })

  test('Given 验证后再次修改 When 回读 Then stale不自动沿用passed', async () => {
    const w = fixture()
    submitDevelopmentDelivery(w.executionId)
    const result = await runDevelopmentValidation(w.taskId, w.command)
    writeFileSync(join(w.worktreePath, 'src', 'new.ts'), 'later')
    const evidence = readDevelopmentValidationEvidence(w.taskId, w.executionId, result.id)
    expect(evidence.freshness).toBe('stale')
    expect(evidence.result.status).toBe('passed')
    expect(listDevelopmentValidations(w.taskId)[0]!.status).toBe('passed')
  })

  test('Given 验证后范围或命令授权变化 When 回读 Then stale', async () => {
    const w = fixture()
    submitDevelopmentDelivery(w.executionId)
    const result = await runDevelopmentValidation(w.taskId, w.command)
    const task = store.getTask(w.taskId)!
    store.updateTask(w.taskId, { developmentScope: { ...task.developmentScope!, allowedPaths: ['src/a.ts', 'src/verify.cjs'] } })
    expect(readDevelopmentValidationEvidence(w.taskId, w.executionId, result.id).freshness).toBe('stale')
    store.updateTask(w.taskId, { developmentScope: { ...task.developmentScope!, verificationCommands: [] } })
    expect(readDevelopmentValidationEvidence(w.taskId, w.executionId, result.id).freshness).toBe('stale')
  })

  test('Given 验证运行中撤销命令授权 When 完成 Then stale而非沿用旧配置', async () => {
    const w = fixture({ scriptContent: 'setTimeout(()=>process.exit(0),150)' })
    submitDevelopmentDelivery(w.executionId)
    const pending = runDevelopmentValidation(w.taskId, w.command)
    const task = store.getTask(w.taskId)!
    store.updateTask(w.taskId, { developmentScope: { ...task.developmentScope!, verificationCommands: [] } })
    expect((await pending).status).toBe('stale')
  })

  test('Given 记录中的命令不在当前授权白名单 When 回读 Then stale', async () => {
    const w = fixture()
    submitDevelopmentDelivery(w.executionId)
    const result = await runDevelopmentValidation(w.taskId, w.command)
    writeFileSync(join(w.sessionDirectory, `development-validation-${result.id}.json`), JSON.stringify({ ...result, command: 'node src/not-authorized.cjs' }))
    expect(readDevelopmentValidationEvidence(w.taskId, w.executionId, result.id).freshness).toBe('stale')
  })

  test('Given legacy验证记录 When 回读 Then legacy而不是补造可信绑定', async () => {
    const w = fixture()
    submitDevelopmentDelivery(w.executionId)
    const result = await runDevelopmentValidation(w.taskId, w.command)
    const { binding: _binding, ...legacy } = result
    writeFileSync(join(w.sessionDirectory, `development-validation-${result.id}.json`), JSON.stringify(legacy))
    expect(readDevelopmentValidationEvidence(w.taskId, w.executionId, result.id).freshness).toBe('legacy')
    expect(listDevelopmentValidations(w.taskId)[0]!.id).toBe(result.id)
  })

  test('Given 错身份/未来/伪passed/损坏binding的文件 When 回读 Then 拒绝并从历史列表排除', async () => {
    const w = fixture()
    submitDevelopmentDelivery(w.executionId)
    const result = await runDevelopmentValidation(w.taskId, w.command)
    const path = join(w.sessionDirectory, `development-validation-${result.id}.json`)
    for (const invalid of [
      { ...result, id: 'other-id' },
      { ...result, executionId: 'other-execution' },
      { ...result, taskId: 'other-task' },
      { ...result, finishedAt: Date.now() + 100_000 },
      { ...result, exitCode: 1, status: 'passed' },
      { ...result, binding: { ...result.binding, version: 2 } },
    ]) {
      writeFileSync(path, JSON.stringify(invalid))
      expect(() => readDevelopmentValidationEvidence(w.taskId, w.executionId, result.id)).toThrow()
      expect(listDevelopmentValidations(w.taskId)).toHaveLength(0)
    }
  })

  test('Given 路径穿越/非本任务执行/证据symlink When 回读 Then 拒绝', async () => {
    const w = fixture()
    submitDevelopmentDelivery(w.executionId)
    const result = await runDevelopmentValidation(w.taskId, w.command)
    expect(() => readDevelopmentValidationEvidence(w.taskId, w.executionId, '../other')).toThrow()
    const other = fixture()
    expect(() => readDevelopmentValidationEvidence(other.taskId, w.executionId, result.id)).toThrow()
    const path = join(w.sessionDirectory, `development-validation-${result.id}.json`)
    const external = join(directory, `external-${randomUUID()}.json`)
    writeFileSync(external, readFileSync(path))
    rmSync(path)
    symlinkSync(external, path)
    expect(() => readDevelopmentValidationEvidence(w.taskId, w.executionId, result.id)).toThrow()
    expect(listDevelopmentValidations(w.taskId)).toHaveLength(0)
  })

  test('Given 验证失败 When 回读 Then fresh只表示版本一致，不提升为passed', async () => {
    const w = fixture({ scriptContent: 'process.exit(3)' })
    submitDevelopmentDelivery(w.executionId)
    const result = await runDevelopmentValidation(w.taskId, w.command)
    const evidence = readDevelopmentValidationEvidence(w.taskId, w.executionId, result.id)
    expect(evidence.freshness).toBe('fresh')
    expect(evidence.result.status).toBe('failed')
  })

  test('Given 无已完成执行 When 运行 Then 明确拒绝', async () => {
    const project = store.createProject({ title: '无执行', description: '' })
    await expect(runDevelopmentValidation(store.createTask(project.id, { title: 't', description: '' }).id, 'node x.cjs')).rejects.toThrow(DevelopmentValidationError)
  })

  test('Given不存在的Owner命令 When自动运行研发验证 Then不启动任意任务命令', async () => {
    await expect(runOwnerDevelopmentValidations(randomUUID())).rejects.toThrow('准确且已结算的Executor命令')
  })
})

test('Given 验证浏览器因本地资源超限退出 When 保存并回读 Then 保留未完成的证据且不伪造页面行为失败', async () => {
  const { setOwnerRuntimeBrowserRunner } = await import('./owner-runtime-browser-verifier')
  const w = fixture()
  const task = store.getTask(w.taskId)!
  const command = 'browser:html.loads'
  writeFileSync(join(w.worktreePath, 'src', 'index.html'), '<!doctype html><p>验证</p>')
  store.updateTask(w.taskId, { developmentScope: { ...task.developmentScope!, targetPaths: ['src/index.html'], verificationCommands: [command] } })
  submitDevelopmentDelivery(w.executionId)
  setOwnerRuntimeBrowserRunner(async input => ({
    relativePath: input.filePath, durationMs: 2000, timedOut: true,
    checks: [{ id: 'html.loads', title: '浏览器加载', status: 'failed', detail: '验证浏览器超过本地内存预算，已中止' }],
  }))
  try {
    const result = await runDevelopmentValidation(w.taskId, command)
    expect(result).toMatchObject({ status: 'timeout', exitCode: null, timedOut: true })
    const receipt = readDevelopmentValidationEvidence(w.taskId, w.executionId, result.id).result
    expect(receipt).toMatchObject({ status: 'timeout', exitCode: null, checks: [{ detail: expect.stringContaining('本地内存预算') }] })
  } finally { setOwnerRuntimeBrowserRunner(null) }
})

test('Given 同一冻结页面两条验证 When 第一条已写回而第二条未运行 Then 续接只读原回执并识别待执行项', async () => {
  const { setOwnerRuntimeBrowserRunner } = await import('./owner-runtime-browser-verifier')
  const { readOwnerBrowserValidationContinuation } = await import('./development-validation-service')
  const { reserveOwnerDevelopmentValidationAttempt, ownerDevelopmentValidationId, completeOwnerDevelopmentValidationAttempt } = await import('./development-validation-attempt')
  const { loadDevelopmentSnapshot } = await import('./development-snapshot-service')
  const w = fixture()
  const task = store.getTask(w.taskId)!
  const load = 'browser:html.loads'
  const scenario = 'browser:case:{"id":"answer","steps":[["click","calculate"],["eq","result","42"]]}'
  const commands = [load, scenario]
  const commandId = 'owner-browser-continuation-test'
  writeFileSync(join(w.worktreePath, 'src', 'index.html'), '<!doctype html><button id="calculate">显示</button><p id="result">42</p>')
  store.updateTask(w.taskId, { developmentScope: { ...task.developmentScope!, targetPaths: ['src/index.html'], verificationCommands: commands } })
  submitDevelopmentDelivery(w.executionId)
  const snapshot = loadDevelopmentSnapshot(w.sessionDirectory, w.executionId)
  const read = () => readOwnerBrowserValidationContinuation({ taskId: w.taskId, executionId: w.executionId, commandId, commands })
  const seen: string[] = []
  setOwnerRuntimeBrowserRunner(async input => ({
    relativePath: input.filePath, durationMs: 1, timedOut: false,
    checks: input.templates.map(template => {
      seen.push(template.id)
      return { id: template.id, title: template.title, status: 'passed' as const, detail: '验证替身回执' }
    }),
  }))
  const createAttempt = (command: string, previous: Awaited<ReturnType<typeof runDevelopmentValidation>>) => ({
    ownerCommandId: commandId, projectId: task.projectId, grantId: 'test-grant', taskId: task.id, stepLinkId: 'test-step',
    sourceHash: 'a'.repeat(64), executionId: w.executionId, workspaceId: previous.binding!.workspaceId,
    command, snapshotContentHash: snapshot.contentHash, verificationConfigHash: previous.binding!.verificationConfigHash,
    validationId: ownerDevelopmentValidationId(commandId, command, snapshot.contentHash), startedAt: previous.startedAt,
  })
  try {
    expect(read()).toBe('ready')
    const first = await runDevelopmentValidation(w.taskId, load, { validationId: ownerDevelopmentValidationId(commandId, load, snapshot.contentHash) })
    completeOwnerDevelopmentValidationAttempt(w.sessionDirectory, reserveOwnerDevelopmentValidationAttempt(w.sessionDirectory, createAttempt(load, first)).attempt)
    expect(read()).toBe('ready')
    const pending = createAttempt(scenario, first)
    reserveOwnerDevelopmentValidationAttempt(w.sessionDirectory, pending)
    expect(read()).toBe('unknown')
    const second = await runDevelopmentValidation(w.taskId, scenario, { validationId: pending.validationId })
    expect(second.checks?.[0]?.id).toBe('case.answer')
    expect(read()).toBe('ready')
    completeOwnerDevelopmentValidationAttempt(w.sessionDirectory, pending)
    expect(read()).toBe('complete')
    expect(seen).toEqual(['html.loads', 'case.answer'])
    writeFileSync(join(w.worktreePath, 'src', 'index.html'), '<!doctype html><p>已更改</p>')
    expect(read()).toBe('unknown')
  } finally { setOwnerRuntimeBrowserRunner(null) }
})

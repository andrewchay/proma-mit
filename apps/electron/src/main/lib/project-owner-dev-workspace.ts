/**
 * Owner 专用工作区的本地 Git 基线。
 *
 * 背景：绿地研发交付以 Git worktree 快照为边界，要求工作区 rootPath 是
 * HEAD 可解析的仓库。此前 Owner 专用工作区没有 rootPath，安排上下文只能
 * 提供纯文本交付，浏览器运行核验无法落地。
 *
 * 边界：
 * - 仓库建在应用受管目录下（owner-dev-repos/{slug}），不触碰用户既有目录；
 * - Git 不可用或基线建立失败时回退为无 rootPath 的托管工作区（旧行为）；
 * - 只做空初始提交，不预置任何业务文件，也不自动提交后续改动。
 */
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync } from 'node:fs'
import { devNull } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { AgentWorkspace } from '@gravitas/shared'
import { createAgentWorkspace } from './agent-workspace-manager'
import { getConfigDir } from './config-paths'

const execFileAsync = promisify(execFile)
const gitHeadArgs = ['-c', 'core.fsmonitor=false', 'rev-parse', '--verify', 'HEAD']
const creatingRepositories = new Set<string>()

/**
 * 研发交付依赖 worktree 快照，其基线来自仓库 HEAD。
 * 只有 `git init` 而没有首个提交的空仓会在执行准备阶段失败，因此这里就要求 HEAD 可解析，
 * 避免把一条必然失败的路径提供成候选。
 */
export function isGitRepositoryWithHead(rootPath: string): boolean {
  if (!existsSync(join(rootPath, '.git'))) return false
  try {
    execFileSync('git', ['-C', rootPath, ...gitHeadArgs], { stdio: 'ignore', timeout: 5_000, env: isolatedGitEnvironment() })
    return true
  } catch {
    return false
  }
}

function isolatedGitEnvironment(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')))
  return { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull, GIT_TERMINAL_PROMPT: '0' }
}

function assertManagedRepoPath(repoRoot: string, requireGit = false): void {
  // 每次启动 Git 前检查路径，异步等待期间目录可能发生变化。
  for (const path of [dirname(repoRoot), repoRoot, join(repoRoot, '.git')]) {
    try {
      if (!lstatSync(path).isDirectory()) throw new Error('Owner工作区目录不安全')
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause
      if (requireGit) throw new Error('Owner工作区 Git 基线不可用')
    }
  }
}

async function runGit(repoRoot: string, args: string[], timeout: number): Promise<void> {
  assertManagedRepoPath(repoRoot)
  await execFileAsync('git', ['-C', repoRoot, ...args], { timeout, env: isolatedGitEnvironment() })
}

async function hasGitHead(repoRoot: string): Promise<boolean> {
  if (!existsSync(join(repoRoot, '.git'))) return false
  try {
    await runGit(repoRoot, gitHeadArgs, 5_000)
    return true
  } catch {
    return false
  }
}

/** 为 Owner 专用工作区建立带 Git 基线的本地仓库目录；基线不可用时回退为托管工作区。 */
export async function createOwnerDedicatedWorkspace(name: string): Promise<AgentWorkspace> {
  const trimmed = name.trim()
  const slug = trimmed.toLowerCase()
  if (trimmed.length > 100 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error('Owner工作区名称无效')
  const repoRoot = join(getConfigDir(), 'owner-dev-repos', slug)
  assertManagedRepoPath(repoRoot)
  if (creatingRepositories.has(repoRoot)) throw new Error(`工作区「${trimmed}」正在创建，请稍后再试`)
  creatingRepositories.add(repoRoot)
  try {
    try {
      await ensureGitBaseline(repoRoot)
    } catch (cause) {
      assertManagedRepoPath(repoRoot)
      // Git 缺失或基线失败时仍可交付文本。
      console.warn('[Owner工作区] 无法建立 Git 基线，回退为托管工作区', cause)
      return createAgentWorkspace(trimmed)
    }
    // 工作区登记失败时返回原错误，避免把重名错误误当作 Git 故障。
    assertManagedRepoPath(repoRoot, true)
    return createAgentWorkspace(trimmed, repoRoot, slug)
  } finally {
    creatingRepositories.delete(repoRoot)
  }
}

/** 目录可能来自上次中断的半成品；缺失哪一步补哪一步，最终 HEAD 必须可解析。 */
async function ensureGitBaseline(repoRoot: string): Promise<void> {
  mkdirSync(repoRoot, { recursive: true })
  const flags = ['-c', `core.hooksPath=${devNull}`, '-c', 'init.templateDir=', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgsign=false']
  if (!existsSync(join(repoRoot, '.git'))) await runGit(repoRoot, [...flags, 'init', '-q'], 15_000)
  // 绿地基线只需要可解析的 HEAD；空提交即可，不预置业务文件。
  if (await hasGitHead(repoRoot)) return
  await runGit(repoRoot, [...flags, '-c', 'user.email=owner-dev@gravitas.local', '-c', 'user.name=gravitas-owner', 'commit', '--allow-empty', '-q', '-m', 'init'], 15_000)
  if (!await hasGitHead(repoRoot)) throw new Error('Owner工作区 Git 基线不可用')
}

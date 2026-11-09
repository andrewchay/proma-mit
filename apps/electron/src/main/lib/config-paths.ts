/**
 * 配置路径工具
 *
 * 管理当前应用渠道的本地配置文件路径。
 * Stable 存储在 ~/.gravitas/，Dev 存储在 ~/.gravitas-dev/。
 */

import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { mkdirSync, existsSync, cpSync, rmSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { APP_CONFIG_DIR_NAME } from './app-identity'
import { readJsonFileSafe } from './safe-file'

/**
 * 获取配置目录名称
 *
 * 按安装渠道返回 '.gravitas' 或 '.gravitas-dev'。
 */
let _configDirName: string | undefined

export function getConfigDirName(): string {
  if (_configDirName === undefined) {
    // 统一从应用身份读取，禁止 Dev 回退到生产目录。
    _configDirName = APP_CONFIG_DIR_NAME
    console.log(`[配置] 配置目录: ~/${_configDirName}/`)
  }
  return _configDirName
}

/**
 * 获取配置目录路径
 *
 * 统一返回 ~/.proma-mit/。
 * 如果目录不存在则自动创建。
 */
export function getConfigDir(): string {
  const overrideDir = process.env.PROMA_TEST_CONFIG_DIR?.trim()
  if (overrideDir) {
    if (!existsSync(overrideDir)) {
      mkdirSync(overrideDir, { recursive: true })
    }
    return overrideDir
  }

  const configDir = join(homedir(), getConfigDirName())

  if (!existsSync(configDir)) {
    mkdirSync(configDir, { recursive: true })
    console.log(`[配置] 已创建配置目录: ${configDir}`)
  }

  return configDir
}

/**
 * 获取渠道配置文件路径
 *
 * @returns ~/.proma/channels.json
 */
export function getChannelsPath(): string {
  return join(getConfigDir(), 'channels.json')
}

/**
 * 获取事件路由规则文件路径
 *
 * 事件路由器（event-router-service）的声明式规则：
 * 所有触发源（IM 消息 / 内部事件 / webhook）统一归一为事件后按此文件路由。
 *
 * @returns ~/.proma/event-rules.json
 */
export function getEventRulesPath(): string {
  return join(getConfigDir(), 'event-rules.json')
}

/**
 * 获取对话索引文件路径
 *
 * @returns ~/.proma/conversations.json
 */
export function getConversationsIndexPath(): string {
  return join(getConfigDir(), 'conversations.json')
}

/**
 * 获取对话消息目录路径
 *
 * 如果目录不存在则自动创建。
 *
 * @returns ~/.proma/conversations/
 */
export function getConversationsDir(): string {
  const dir = join(getConfigDir(), 'conversations')

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建对话目录: ${dir}`)
  }

  return dir
}

/**
 * 获取指定对话的消息文件路径
 *
 * @param id 对话 ID
 * @returns ~/.proma/conversations/{id}.jsonl
 */
export function getConversationMessagesPath(id: string): string {
  return join(getConversationsDir(), `${id}.jsonl`)
}

/**
 * 获取 Token 使用统计目录路径
 *
 * @returns ~/.proma-mit/token-usage/
 */
export function getTokenUsageDir(): string {
  const dir = join(getConfigDir(), 'token-usage')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建 Token 统计目录: ${dir}`)
  }
  return dir
}

/**
 * 获取指定时间所在月份的 Token 使用统计文件路径
 *
 * @param ts 毫秒时间戳
 * @returns ~/.proma-mit/token-usage/{YYYY-MM}.jsonl
 */
export function getTokenUsageMonthPath(ts: number): string {
  const d = new Date(ts)
  const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  return join(getTokenUsageDir(), `${month}.jsonl`)
}

/**
 * 获取 Token 使用统计索引文件路径
 *
 * @returns ~/.proma-mit/token-usage/index.json
 */
export function getTokenUsageIndexPath(): string {
  return join(getTokenUsageDir(), 'index.json')
}

/**
 * 获取 Agent 运行 span 目录路径
 *
 * @returns ~/.proma-mit/agent-spans/
 */
export function getAgentSpansDir(): string {
  const dir = join(getConfigDir(), 'agent-spans')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建 Agent span 目录: ${dir}`)
  }
  return dir
}

/**
 * 获取指定时间所在月份的 Agent span 文件路径
 *
 * @param ts 毫秒时间戳
 * @returns ~/.proma-mit/agent-spans/{YYYY-MM}.jsonl
 */
export function getAgentSpanMonthPath(ts: number): string {
  const d = new Date(ts)
  const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  return join(getAgentSpansDir(), `${month}.jsonl`)
}

/**
 * 获取 Goal 状态目录路径
 *
 * @returns ~/.proma-mit/goals/
 */
export function getGoalsDir(): string {
  const dir = join(getConfigDir(), 'goals')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建 Goal 目录: ${dir}`)
  }
  return dir
}

/**
 * 获取单个 Goal 状态文件路径
 *
 * @returns ~/.proma-mit/goals/{goalId}.json
 */
export function getGoalPath(id: string): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || id.toLowerCase() === 'index') throw new Error('Goal ID 无效')
  return join(getGoalsDir(), `${id}.json`)
}

/**
 * 获取 Goal 索引文件路径
 *
 * @returns ~/.proma-mit/goals/index.json
 */
export function getGoalIndexPath(): string {
  return join(getGoalsDir(), 'index.json')
}

/**
 * 获取附件存储根目录
 *
 * 如果目录不存在则自动创建。
 *
 * @returns ~/.proma/attachments/
 */
export function getAttachmentsDir(): string {
  const dir = join(getConfigDir(), 'attachments')

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建附件目录: ${dir}`)
  }

  return dir
}

/**
 * 获取指定对话的附件目录
 *
 * 如果目录不存在则自动创建。
 *
 * @param conversationId 对话 ID
 * @returns ~/.proma/attachments/{conversationId}/
 */
export function getConversationAttachmentsDir(conversationId: string): string {
  if (!conversationId || basename(conversationId) !== conversationId || conversationId === '.' || conversationId === '..') {
    throw new Error('附件对话 ID 必须是单个安全路径段')
  }

  const dir = join(getAttachmentsDir(), conversationId)

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }

  return dir
}

/**
 * 解析附件相对路径为完整路径
 *
 * @param localPath 相对路径 {conversationId}/{uuid}.ext
 * @returns 完整路径 ~/.proma/attachments/{conversationId}/{uuid}.ext
 */
export function resolveAttachmentPath(localPath: string): string {
  if (!localPath || isAbsolute(localPath)) {
    throw new Error('附件路径必须是非空相对路径')
  }

  return resolvePathWithinDirectory(getAttachmentsDir(), localPath, '附件路径')
}

/**
 * 解析目录内的相对路径，并拒绝路径穿越。
 */
export function resolvePathWithinDirectory(directory: string, localPath: string, label: string): string {
  if (isAbsolute(localPath)) {
    throw new Error(`${label}必须是相对路径`)
  }

  const root = resolve(directory)
  const target = resolve(root, localPath)
  const pathFromRoot = relative(root, target)
  if (!pathFromRoot || pathFromRoot === '..' || pathFromRoot.startsWith(`..${sep}`) || isAbsolute(pathFromRoot)) {
    throw new Error(`${label}不在安全目录内`)
  }

  return target
}

/**
 * 验证绝对路径位于本机 Proma 配置目录内。
 */
export function resolveConfigPath(localPath: string): string {
  if (!isAbsolute(localPath)) {
    throw new Error('配置附件路径必须是绝对路径')
  }

  const configDir = resolve(getConfigDir())
  const target = resolve(localPath)
  const pathFromConfigDir = relative(configDir, target)
  if (!pathFromConfigDir || pathFromConfigDir === '..' || pathFromConfigDir.startsWith(`..${sep}`) || isAbsolute(pathFromConfigDir)) {
    throw new Error(`附件路径不在安全目录内: ${localPath}`)
  }

  return target
}

/**
 * 获取应用设置文件路径
 *
 * @returns ~/.proma/settings.json
 */
export function getSettingsPath(): string {
  return join(getConfigDir(), 'settings.json')
}

/**
 * 获取用户档案文件路径
 *
 * @returns ~/.proma/user-profile.json
 */
export function getUserProfilePath(): string {
  return join(getConfigDir(), 'user-profile.json')
}

/**
 * 获取订阅权益缓存文件路径
 *
 * 只保存服务端签名的非敏感权益快照，不保存 access/refresh token。
 *
 * @returns ~/.proma/subscription/entitlement-cache.json
 */
export function getSubscriptionEntitlementCachePath(): string {
  return join(getSubscriptionDir(), 'entitlement-cache.json')
}

/**
 * 获取订阅服务目录路径
 */
export function getSubscriptionDir(): string {
  const dir = join(getConfigDir(), 'subscription')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  return dir
}

/**
 * 获取订阅令牌加密存储路径
 *
 * 令牌由 Electron safeStorage 加密后落盘，禁止明文保存。
 */
export function getSubscriptionTokensPath(): string {
  return join(getSubscriptionDir(), 'tokens.json')
}

/**
 * 获取订阅服务地址配置文件路径。
 *
 * 存放用户自定义的服务地址，用于分发给外部用户时用户可自行指向部署实例。
 */
export function getSubscriptionConfigPath(): string {
  return join(getSubscriptionDir(), 'endpoint.json')
}

/**
 * 获取代理配置文件路径
 *
 * @returns ~/.proma/proxy-settings.json
 */
export function getProxySettingsPath(): string {
  return join(getConfigDir(), 'proxy-settings.json')
}

/**
 * 获取系统提示词配置文件路径
 *
 * @returns ~/.proma/system-prompts.json
 */
export function getSystemPromptsPath(): string {
  return join(getConfigDir(), 'system-prompts.json')
}

/**
 * 获取记忆配置文件路径
 *
 * @returns ~/.proma/memory.json
 */
export function getMemoryConfigPath(): string {
  return join(getConfigDir(), 'memory.json')
}

/**
 * 获取 Chat 工具配置文件路径
 *
 * @returns ~/.proma/chat-tools.json
 */
export function getChatToolsConfigPath(): string {
  return join(getConfigDir(), 'chat-tools.json')
}

/**
 * 获取 MCP 服务器 client_secret 加密存储文件路径
 *
 * @returns ~/.proma/mcp-client-secrets.json
 */
export function getMcpClientSecretsPath(): string {
  return join(getConfigDir(), 'mcp-client-secrets.json')
}

/**
 * 获取 Agent 会话索引文件路径
 *
 * @returns ~/.proma/agent-sessions.json
 */
export function getAgentSessionsIndexPath(): string {
  return join(getConfigDir(), 'agent-sessions.json')
}

/** Goal 索引文件路径。Goal 的运行事件单独追加到 goals/ 目录，避免污染会话历史。 */
export function getAgentGoalsIndexPath(): string {
  return join(getConfigDir(), 'goals.json')
}

/** Goal 事件目录；按 Goal ID 保存 append-only JSONL 审计记录。 */
export function getAgentGoalsDir(): string {
  const dir = join(getConfigDir(), 'goals')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  return dir
}

/** 指定 Goal 的事件日志路径。 */
export function getAgentGoalEventsPath(goalId: string): string {
  return join(getAgentGoalsDir(), `${goalId}.jsonl`)
}

/** Proactive Scheduler 的本地持久化目录。 */
export function getProactiveDir(): string {
  const dir = join(getConfigDir(), 'proactive')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

export function getProactiveConfigPath(): string {
  return getProactiveDir()
}

export function getProactiveSchedulesPath(): string {
  return join(getProactiveDir(), 'schedules.json')
}

export function getProactiveRunsPath(): string {
  return join(getProactiveDir(), 'runs.json')
}

/**
 * 获取 Agent 会话消息目录路径
 *
 * 如果目录不存在则自动创建。
 *
 * @returns ~/.proma/agent-sessions/
 */
export function getAgentSessionsDir(): string {
  const dir = join(getConfigDir(), 'agent-sessions')

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建 Agent 会话目录: ${dir}`)
  }

  return dir
}

/**
 * 获取指定 Agent 会话的消息文件路径
 *
 * @param id 会话 ID
 * @returns ~/.proma/agent-sessions/{id}.jsonl
 */
export function getAgentSessionMessagesPath(id: string): string {
  return join(getAgentSessionsDir(), `${id}.jsonl`)
}

/**
 * 获取 Agent 工作区索引文件路径
 *
 * @returns ~/.proma/agent-workspaces.json
 */
export function getAgentWorkspacesIndexPath(): string {
  return join(getConfigDir(), 'agent-workspaces.json')
}

/**
 * 获取 Agent 工作区根目录路径
 *
 * 如果目录不存在则自动创建。
 *
 * @returns ~/.proma/agent-workspaces/
 */
export function getAgentWorkspacesDir(): string {
  const dir = join(getConfigDir(), 'agent-workspaces')

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建 Agent 工作区目录: ${dir}`)
  }

  return dir
}

/**
 * 获取指定 Agent 工作区的目录路径
 *
 * 如果目录不存在则自动创建。
 *
 * @param slug 工作区 slug
 * @returns ~/.proma/agent-workspaces/{slug}/
 */
export function getAgentWorkspacePath(slug: string): string {
  const dir = join(getAgentWorkspacesDir(), slug)

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建 Agent 工作区: ${dir}`)
  }

  return dir
}

/**
 * Owner 规划归档目录（按工作区 slug 隔离）。
 *
 * 归档必须落在仓库之外：它由产品自动写入，一旦进到工作区仓库里就会变成未跟踪文件，
 * 让派发前的「仓库必须干净」检查把后续研发任务全部挡住（产品自己写、自己挡）。
 *
 * @param slug 工作区 slug
 * @returns ~/.gravitas/owner-planning-archives/{slug}/
 */
export function getOwnerPlanningArchiveDir(slug: string): string {
  const dir = join(getConfigDir(), 'owner-planning-archives', slug)
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建 Owner 规划归档目录: ${dir}`)
  }
  return dir
}

/** 获取 Workflow Definition 根目录。 */
export function getWorkflowsDir(): string {
  const dir = join(getConfigDir(), 'workflows')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  return dir
}

/** 本地 Workflow 模板目录；模板只保存无凭证的 Definition 快照。 */
export function getWorkflowTemplatesDir(): string {
  const dir = join(getWorkflowsDir(), 'templates')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/** Workflow/Run 标识符会参与本地路径拼接，必须拒绝路径分隔符和相对路径。 */
function assertWorkflowStorageIdentifier(value: string, label: 'Workflow' | 'Run'): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) {
    throw new Error(`${label} ID 非法`)
  }
}

/** 获取单个 Workflow 的存储目录。 */
export function getWorkflowDir(workflowId: string): string {
  assertWorkflowStorageIdentifier(workflowId, 'Workflow')
  const dir = join(getWorkflowsDir(), workflowId)
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  return dir
}

/** 获取 Workflow Definition 的原子快照文件。 */
export function getWorkflowDefinitionPath(workflowId: string): string {
  return join(getWorkflowDir(workflowId), 'definition.json')
}

export function getWorkflowTemplatePath(templateId: string): string {
  assertWorkflowStorageIdentifier(templateId, 'Workflow')
  return join(getWorkflowTemplatesDir(), `${templateId}.json`)
}

export function getWorkflowTemplateInstallationPath(workflowId: string): string {
  return join(getWorkflowDir(workflowId), 'template-installation.json')
}

/** 获取单个 Workflow 的 Run 目录。 */
export function getWorkflowRunsDir(workflowId: string): string {
  const dir = join(getWorkflowDir(workflowId), 'runs')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  return dir
}

/** Workflow 定时调度的轻量状态：nextRunAt 仅属于调度器，不污染已发布 Definition。 */
export function getWorkflowSchedulerStatePath(): string {
  return join(getWorkflowsDir(), 'scheduler-state.json')
}

/** Workflow 审批主体与角色目录；未来可由企业 IdP/飞书同步服务覆盖。 */
export function getWorkflowIdentityDirectoryPath(): string {
  return join(getWorkflowsDir(), 'identity-directory.json')
}

/** 获取某次 Run 的快照文件。 */
export function getWorkflowRunPath(workflowId: string, runId: string): string {
  assertWorkflowStorageIdentifier(runId, 'Run')
  return join(getWorkflowRunsDir(workflowId), `${runId}.json`)
}

/** 获取某次 Run 的审计事件日志。 */
export function getWorkflowRunEventsPath(workflowId: string, runId: string): string {
  assertWorkflowStorageIdentifier(runId, 'Run')
  return join(getWorkflowRunsDir(workflowId), `${runId}.jsonl`)
}

/** 获取某次 Run 的不可变 checkpoint 日志。 */
export function getWorkflowRunCheckpointsPath(workflowId: string, runId: string): string {
  assertWorkflowStorageIdentifier(runId, 'Run')
  return join(getWorkflowRunsDir(workflowId), `${runId}.checkpoints.jsonl`)
}

// ===== 评测（Benchmark / Self-Evolution）路径 =====

/** 评测根目录（全局，不绑定具体用户工作区）。 */
export function getEvalDir(): string {
  const dir = join(getConfigDir(), 'eval')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/** Benchmark 标识符会参与路径拼接，须拒绝路径分隔符/相对路径。 */
function assertBenchmarkId(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) {
    throw new Error(`Benchmark ID 非法: ${value}`)
  }
  return value
}

/** 评测自动调度配置路径。 */
export function getEvalAutoSchedulePath(): string {
  return join(getEvalDir(), 'auto-schedule.json')
}

/** 单个 Benchmark 的目录。 */
export function getBenchmarkDir(benchmarkId: string): string {
  const dir = join(getEvalDir(), 'benchmarks', assertBenchmarkId(benchmarkId))
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/** benchmarks 根目录。 */
export function getBenchmarksRootDir(): string {
  const dir = join(getEvalDir(), 'benchmarks')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/** Benchmark 配置文件路径。 */
export function getBenchmarkConfigPath(benchmarkId: string): string {
  return join(getBenchmarkDir(benchmarkId), 'benchmark.json')
}

/** Benchmark scoreboard 路径。 */
export function getBenchmarkScoreboardPath(benchmarkId: string): string {
  return join(getBenchmarkDir(benchmarkId), 'scoreboard.json')
}

/** 单个 Case 目录（一个 Case 含 statement + rubric）。 */
export function getBenchmarkCaseDir(benchmarkId: string, caseId: string): string {
  const dir = join(getBenchmarkDir(benchmarkId), 'cases', assertBenchmarkId(caseId))
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/** Case 公开 statement 路径（正文）。 */
export function getBenchmarkCaseStatementPath(benchmarkId: string, caseId: string): string {
  return join(getBenchmarkCaseDir(benchmarkId, caseId), 'statement.md')
}

/** Case 公开素材子目录（可选样例文件，送入被测沙箱）。 */
export function getBenchmarkCaseStatementAssetsDir(benchmarkId: string, caseId: string): string {
  const dir = join(getBenchmarkCaseDir(benchmarkId, caseId), 'statement')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/** Case 私有 rubric 路径（绝不进入被测上下文）。 */
export function getBenchmarkCaseRubricPath(benchmarkId: string, caseId: string): string {
  return join(getBenchmarkCaseDir(benchmarkId, caseId), 'rubric.json')
}

/** 评测运行根目录（每次评测的隔离沙箱都放这里）。 */
export function getEvalRunsDir(): string {
  const dir = join(getEvalDir(), 'runs')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/** 某次评测运行的隔离沙箱目录。 */
export function getEvalRunWorkspaceDir(runId: string): string {
  const dir = join(getEvalRunsDir(), assertBenchmarkId(runId))
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/** 评测 trace 根目录（per-run 决策序列 JSONL）。 */
export function getEvalTracesDir(): string {
  const dir = join(getEvalDir(), 'traces')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/** 某次评测运行的 trace 文件路径。 */
export function getEvalTracePath(runId: string): string {
  return join(getEvalTracesDir(), `${assertBenchmarkId(runId)}.jsonl`)
}

/**
 * 获取指定工作区的 MCP 配置文件路径
 *
 * @param slug 工作区 slug
 * @returns ~/.proma/agent-workspaces/{slug}/mcp.json
 */
export function getWorkspaceMcpPath(slug: string): string {
  return join(getAgentWorkspacePath(slug), 'mcp.json')
}

/**
 * 获取指定工作区的 Skills 目录路径
 *
 * 如果目录不存在则自动创建。
 *
 * @param slug 工作区 slug
 * @returns ~/.proma/agent-workspaces/{slug}/skills/
 */
export function getWorkspaceSkillsDir(slug: string): string {
  const dir = join(getAgentWorkspacePath(slug), 'skills')

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }

  return dir
}

/**
 * 获取工作区文件目录路径
 *
 * 工作区内所有会话可访问的文件存放于此。
 * 如果目录不存在则自动创建。
 *
 * @param slug 工作区 slug
 * @returns ~/.proma/agent-workspaces/{slug}/workspace-files/
 */
export function getWorkspaceFilesDir(slug: string): string {
  const dir = join(getAgentWorkspacePath(slug), 'workspace-files')

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }

  return dir
}

/**
 * 获取工作区不活跃 Skills 目录路径
 *
 * 禁用的 Skill 会被移动到此目录，Agent SDK 不会扫描该目录。
 * 如果目录不存在则自动创建。
 *
 * @param slug 工作区 slug
 * @returns ~/.proma/agent-workspaces/{slug}/skills-inactive/
 */
export function getInactiveSkillsDir(slug: string): string {
  const dir = join(getAgentWorkspacePath(slug), 'skills-inactive')

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }

  return dir
}

/**
 * 获取默认 Skills 模板目录路径
 *
 * 新建工作区时自动复制此目录的内容到工作区 skills/ 下。
 *
 * @returns ~/.proma/default-skills/
 */
export function getDefaultSkillsDir(): string {
  const dir = join(getConfigDir(), 'default-skills')

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }

  return dir
}

/**
 * 获取营销 Skills 资源目录路径
 *
 * 营销 Skills 由营销 plugin（com.gravitas.marketing）按订阅状态分发到
 * 工作区 .marketing-plugin/，不进 default-skills（避免出现在集市/默认注入）。
 *
 * @returns ~/.proma-mit/marketing-skills/
 */
export function getMarketingSkillsDir(): string {
  const dir = join(getConfigDir(), 'marketing-skills')

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }

  return dir
}

/**
 * 获取新媒体运营 Skills 资源目录。
 *
 * 新媒体 Skills 由 `com.gravitas.new-media` 插件按能力订阅分发，
 * 不进入默认 Skill 集市，也不会自动注入新建工作区。
 */
export function getNewMediaSkillsDir(): string {
  const dir = join(getConfigDir(), 'new-media-skills')

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }

  return dir
}

/**
 * 从 SKILL.md 的 YAML frontmatter 中解析 version 字段
 *
 * 无 version 字段时返回 '0.0.0'（确保旧 Skill 会被更新）。
 */
export function parseSkillVersion(skillDir: string): string {
  const skillMdPath = join(skillDir, 'SKILL.md')
  if (!existsSync(skillMdPath)) return '0.0.0'

  try {
    const content = readFileSync(skillMdPath, 'utf-8')
    const fmMatch = content.match(/^---\s*\n([\s\S]*?)\n---/)
    if (!fmMatch?.[1]) return '0.0.0'

    for (const line of fmMatch[1].split('\n')) {
      const colonIdx = line.indexOf(':')
      if (colonIdx === -1) continue
      const key = line.slice(0, colonIdx).trim()
      const value = line.slice(colonIdx + 1).trim().replace(/^["']|["']$/g, '')
      if (key === 'version' && value) return value
    }
  } catch {
    // 解析失败视为最低版本
  }

  return '0.0.0'
}

/** 比较两个 semver 版本字符串
 *
 * @returns 正数表示 a > b，0 表示相等，负数表示 a < b
 */
export function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/** 防御性目录基名集合：复制 default skills 时永远跳过这些目录，避免
 *  .git 0444 文件、node_modules 文件爆炸等场景把启动期同步链路炸掉。 */
const DEFAULT_SKILL_COPY_BLOCKLIST = new Set([
  '.git',
  '.DS_Store',
  'node_modules',
  'dist',
  '.next',
  '.cache',
  '.turbo',
  '__pycache__',
])

function defaultSkillCopyFilter(src: string): boolean {
  return !DEFAULT_SKILL_COPY_BLOCKLIST.has(basename(src))
}

// ===== Agent 即目录（default-agents）=====

/** 内置 agent 目录不受复制污染限制的防御性基名集合。 */
const _DEFAULT_AGENT_COPY_BLOCKLIST = DEFAULT_SKILL_COPY_BLOCKLIST

/** 内置 agent id 集合（也是目录可 seed 的白名单）。 */
export const BUILTIN_AGENT_IDS = ['code-reviewer', 'explorer', 'researcher', 'marketing-campaign'] as const

/**
 * 用户可写的 default-agents 根目录。
 * @returns ~/.proma/default-agents/
 */
export function getDefaultAgentsUserDir(): string {
  const dir = join(getConfigDir(), 'default-agents')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * 某个内置 agent 的用户目录（agent 即目录）。
 * @returns ~/.proma/default-agents/<id>/
 */
export function getAgentDir(agentId: string): string {
  const dir = join(getDefaultAgentsUserDir(), agentId)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * 读取内置 agent 目录的 version（system_config.json 的整数字段，缺省 1）。
 * 供 semver 比较同步与目录级快照使用。
 */
export function parseAgentDirVersion(agentDir: string): number {
  const cfgPath = join(agentDir, 'system_config.json')
  if (!existsSync(cfgPath)) return 1
  try {
    const raw = readFileSync(cfgPath, 'utf-8')
    const cfg = JSON.parse(raw) as { version?: unknown }
    const v = typeof cfg.version === 'number' ? cfg.version : Number(cfg.version)
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : 1
  } catch {
    return 1
  }
}

/**
 * 从 app bundle 同步默认 Agents 到用户目录（镜像 seedDefaultSkills）。
 * - 缺失的 agent：直接复制目录
 * - 已存在的：比较 system_config.version，bundled 更新时才覆盖（避免每次启动读盘）
 */
export function seedDefaultAgents(): void {
  const { app } = require('electron')
  const bundledDir = app.isPackaged
    ? join(process.resourcesPath, 'default-agents')
    : join(__dirname, '../default-agents')

  if (!existsSync(bundledDir)) {
    console.log('[配置] 未找到内置 default-agents 目录，跳过')
    return
  }

  const userDir = getDefaultAgentsUserDir()
  try {
    const entries = readdirSync(bundledDir, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (!(BUILTIN_AGENT_IDS as readonly string[]).includes(entry.name)) continue

      const source = join(bundledDir, entry.name)
      const target = join(userDir, entry.name)

      try {
        if (!existsSync(target)) {
          cpSync(source, target, { recursive: true, filter: defaultSkillCopyFilter })
          console.log(`[配置] 已同步默认 Agent: ${entry.name}`)
          continue
        }
        const bundledVer = parseAgentDirVersion(source)
        const existingVer = parseAgentDirVersion(target)
        if (bundledVer > existingVer) {
          rmSync(target, { recursive: true, force: true })
          cpSync(source, target, { recursive: true, filter: defaultSkillCopyFilter })
          console.log(`[配置] 已升级默认 Agent: ${entry.name} v${existingVer}→v${bundledVer}`)
        }
      } catch (error) {
        console.error(`[配置] 同步默认 Agent 失败: ${entry.name}`, error)
      }
    }
  } catch (error) {
    console.error('[配置] 同步默认 Agents 异常:', error)
  }
}

/**
 * 从 app bundle 同步默认 Skills 到 ~/.proma/default-skills/
 *
 * 打包模式下从 process.resourcesPath/default-skills 复制。
 * 开发模式下从源码 default-skills/ 目录复制。
 *
 * - 缺失的 Skill：直接复制
 * - 已存在的 Skill：比较 SKILL.md 中的 version，bundled 更新时才覆盖
 *   （避免每次启动同步 4MB+ 文件阻塞主进程）
 */
export function seedDefaultSkills(): void {
  const { app } = require('electron')
  const bundledDir = app.isPackaged
    ? join(process.resourcesPath, 'default-skills')
    : join(__dirname, '../default-skills')

  if (!existsSync(bundledDir)) {
    console.log('[配置] 未找到内置 default-skills 目录，跳过')
    return
  }

  const userDir = getDefaultSkillsDir()

  try {
    const entries = readdirSync(bundledDir, { withFileTypes: true })

    for (const entry of entries) {
      if (!entry.isDirectory()) continue

      const source = join(bundledDir, entry.name)
      const target = join(userDir, entry.name)

      try {
        if (!existsSync(target)) {
          cpSync(source, target, { recursive: true, filter: defaultSkillCopyFilter })
          console.log(`[配置] 已同步默认 Skill: ${entry.name}`)
          continue
        }

        const bundledVer = parseSkillVersion(source)
        const existingVer = parseSkillVersion(target)

        if (compareSemver(bundledVer, existingVer) > 0) {
          // rm-then-cp：rmSync 不依赖目标文件写权限（只读 .git/objects/ 等
          // 0444 文件用 cpSync({ force: true }) 无法覆盖会 EACCES，但
          // rmSync({ force: true }) 只需父目录可写就能 unlink）。
          rmSync(target, { recursive: true, force: true })
          cpSync(source, target, { recursive: true, filter: defaultSkillCopyFilter })
          console.log(`[配置] 已升级默认 Skill: ${entry.name} (${existingVer} → ${bundledVer})`)
        }
      } catch (err) {
        // 单 skill 失败不影响其他 skill 同步。这里吞错是为了防止启动期 bootstrap
        // 链路被任意一个 skill 的同步异常掀翻——窗口和托盘必须先出来。
        console.warn(`[配置] 同步默认 Skill 失败 (${entry.name})，跳过:`, err)
      }
    }
  } catch (err) {
    console.warn('[配置] 同步默认 Skills 失败:', err)
  }
}

/**
 * 从 app bundle 同步营销 Skills 到 ~/.proma-mit/marketing-skills/
 *
 * 打包模式下从 process.resourcesPath/marketing-skills 复制；
 * 开发模式下从源码 marketing-skills/ 目录复制。
 * 同步策略与 seedDefaultSkills 一致：缺失复制、版本比对覆盖（rm-then-cp）。
 */
export function seedNewMediaSkills(): void {
  const { app } = require('electron')
  const bundledDir = app.isPackaged
    ? join(process.resourcesPath, 'new-media-skills')
    : join(__dirname, '../new-media-skills')

  if (!existsSync(bundledDir)) {
    console.log('[配置] 未找到内置 new-media-skills 目录，跳过')
    return
  }

  const userDir = getNewMediaSkillsDir()
  try {
    const entries = readdirSync(bundledDir, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const source = join(bundledDir, entry.name)
      const target = join(userDir, entry.name)
      try {
        if (!existsSync(target)) {
          cpSync(source, target, { recursive: true, filter: defaultSkillCopyFilter })
          console.log(`[配置] 已同步新媒体 Skill: ${entry.name}`)
          continue
        }
        const bundledVer = parseSkillVersion(source)
        const existingVer = parseSkillVersion(target)
        if (compareSemver(bundledVer, existingVer) > 0) {
          rmSync(target, { recursive: true, force: true })
          cpSync(source, target, { recursive: true, filter: defaultSkillCopyFilter })
          console.log(`[配置] 已升级新媒体 Skill: ${entry.name} (${existingVer} → ${bundledVer})`)
        }
      } catch (err) {
        console.warn(`[配置] 同步新媒体 Skill 失败 (${entry.name})，跳过:`, err)
      }
    }
  } catch (err) {
    console.warn('[配置] 同步新媒体 Skills 失败:', err)
  }
}

export function seedMarketingSkills(): void {
  const { app } = require('electron')
  const bundledDir = app.isPackaged
    ? join(process.resourcesPath, 'marketing-skills')
    : join(__dirname, '../marketing-skills')

  if (!existsSync(bundledDir)) {
    console.log('[配置] 未找到内置 marketing-skills 目录，跳过')
    return
  }

  const userDir = getMarketingSkillsDir()

  try {
    const entries = readdirSync(bundledDir, { withFileTypes: true })

    for (const entry of entries) {
      if (!entry.isDirectory()) continue

      const source = join(bundledDir, entry.name)
      const target = join(userDir, entry.name)

      try {
        if (!existsSync(target)) {
          cpSync(source, target, { recursive: true, filter: defaultSkillCopyFilter })
          console.log(`[配置] 已同步营销 Skill: ${entry.name}`)
          continue
        }

        const bundledVer = parseSkillVersion(source)
        const existingVer = parseSkillVersion(target)

        if (compareSemver(bundledVer, existingVer) > 0) {
          rmSync(target, { recursive: true, force: true })
          cpSync(source, target, { recursive: true, filter: defaultSkillCopyFilter })
          console.log(`[配置] 已升级营销 Skill: ${entry.name} (${existingVer} → ${bundledVer})`)
        }
      } catch (err) {
        // 单 skill 失败不影响其他 skill 同步，防止启动期 bootstrap 链路被掀翻。
        console.warn(`[配置] 同步营销 Skill 失败 (${entry.name})，跳过:`, err)
      }
    }
  } catch (err) {
    console.warn('[配置] 同步营销 Skills 失败:', err)
  }
}

/**
 * 获取配置变更审计目录路径
 *
 * @returns ~/.proma-mit/config-audit/
 */
export function getConfigAuditDir(): string {
  const dir = join(getConfigDir(), 'config-audit')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建配置审计目录: ${dir}`)
  }
  return dir
}

/**
 * 获取配置变更审计文件路径
 *
 * @returns ~/.proma-mit/config-audit/events.jsonl
 */
export function getConfigAuditPath(): string {
  return join(getConfigAuditDir(), 'events.jsonl')
}

/**
 * 获取微信配置文件路径
 *
 * @returns ~/.proma/wechat.json
 */
export function getWeChatConfigPath(): string {
  return join(getConfigDir(), 'wechat.json')
}

/**
 * 获取微信长轮询同步游标路径
 *
 * @returns ~/.proma/wechat-sync.json
 */
export function getWeChatSyncPath(): string {
  return join(getConfigDir(), 'wechat-sync.json')
}

/**
 * 获取钉钉配置文件路径
 *
 * @returns ~/.proma/dingtalk.json
 */
export function getDingTalkConfigPath(): string {
  return join(getConfigDir(), 'dingtalk.json')
}

/**
 * 获取飞书配置文件路径
 *
 * @returns ~/.proma/feishu.json
 */
export function getFeishuConfigPath(): string {
  return join(getConfigDir(), 'feishu.json')
}

/**
 * 获取飞书聊天绑定持久化路径
 *
 * @returns ~/.proma/feishu-bindings.json
 */
export function getFeishuBindingsPath(): string {
  return join(getConfigDir(), 'feishu-bindings.json')
}

/**
 * 获取某个飞书 Bot 的聊天绑定持久化路径
 *
 * @returns ~/.proma/feishu-bindings-{botId}.json
 */
export function getFeishuBotBindingsPath(botId: string): string {
  return join(getConfigDir(), `feishu-bindings-${botId}.json`)
}

/** 获取工作区配置快照目录路径 */
export function getWorkspaceSnapshotsDir(slug: string): string {
  const dir = join(getAgentWorkspacePath(slug), 'snapshots')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  return dir
}

/** 获取指定快照文件路径 */
export function getWorkspaceSnapshotPath(slug: string, snapshotId: string): string {
  return join(getWorkspaceSnapshotsDir(slug), `${snapshotId}.json`)
}

/**
 * 获取指定 Agent 工作区中某会话的隔离工作目录
 *
 * 如果目录不存在则自动创建。
 *
 * @param workspaceSlug 工作区 slug
 * @param sessionId 会话 ID
 * @returns ~/.proma/agent-workspaces/{slug}/{sessionId}/
 */
export function getAgentSessionWorkspacePath(workspaceSlug: string, sessionId: string): string {
  const dir = join(getAgentWorkspacePath(workspaceSlug), sessionId)

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建 Agent 会话工作目录: ${dir}`)
  }

  return dir
}

/**
 * 获取 SDK 隔离配置目录路径
 *
 * 用于设置 CLAUDE_CONFIG_DIR 环境变量，让 SDK 读取独立的配置文件，
 * 而不是用户的 ~/.claude.json，实现 Proma 与 Claude Code CLI 的配置隔离。
 *
 * 如果目录不存在则自动创建。
 *
 * @returns ~/.proma/sdk-config/
 */
export function getSdkConfigDir(): string {
  const dir = join(getConfigDir(), 'sdk-config')

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建 SDK 配置目录: ${dir}`)
  }

  return dir
}

/**
 * 获取 Scratch Pad 文件路径
 *
 * @returns ~/.proma/scratch-pad.md
 */
export function getScratchPadPath(): string {
  return join(getConfigDir(), 'scratch-pad.md')
}

/** 灵动岛扩展配置目录（开关/项目静音等，刻意不写入 settings.json）。 */
export function getDynamicIslandDir(): string {
  const dir = join(getConfigDir(), 'dynamic-island')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  return dir
}

/** 灵动岛配置文件路径。 */
export function getDynamicIslandConfigPath(): string {
  return join(getDynamicIslandDir(), 'config.json')
}

// ===== 工具即目录（default-tools）=====

/** 内置工具目录不受复制污染限制的防御性基名集合。 */
const _DEFAULT_TOOL_COPY_BLOCKLIST = DEFAULT_SKILL_COPY_BLOCKLIST

/** 用户可写的 default-tools 根目录。
 * @returns ~/.proma/default-tools/
 */
export function getDefaultToolsUserDir(): string {
  const dir = join(getConfigDir(), 'default-tools')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * 某个插件工具的用户目录（工具即目录）。
 * @returns ~/.proma/default-tools/<plugin-id>/
 */
export function getPluginToolsDir(pluginId: string): string {
  const dir = join(getDefaultToolsUserDir(), pluginId)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * 读取插件工具目录的 version（system_config.json 的整数字段，缺省 1）。
 */
export function parseToolDirVersion(toolDir: string): number {
  const cfgPath = join(toolDir, 'system_config.json')
  if (!existsSync(cfgPath)) return 1
  try {
    const raw = readFileSync(cfgPath, 'utf-8')
    const cfg = JSON.parse(raw) as { version?: unknown }
    const v = typeof cfg.version === 'number' ? cfg.version : Number(cfg.version)
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : 1
  } catch {
    return 1
  }
}

/**
 * 从 app bundle 同步默认 Tools 到用户目录（镜像 seedDefaultSkills/seedDefaultAgents）。
 * - 缺失的插件工具目录：直接复制
 * - 已存在的：比较 system_config.version，bundled 更新时才覆盖
 */
export function seedDefaultTools(): void {
  const { app } = require('electron')
  const bundledDir = app.isPackaged
    ? join(process.resourcesPath, 'default-tools')
    : join(__dirname, '../default-tools')

  if (!existsSync(bundledDir)) {
    console.log('[配置] 未找到内置 default-tools 目录，跳过')
    return
  }

  const userDir = getDefaultToolsUserDir()
  try {
    const entries = readdirSync(bundledDir, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory()) continue

      const source = join(bundledDir, entry.name)
      const target = join(userDir, entry.name)

      try {
        if (!existsSync(target)) {
          cpSync(source, target, { recursive: true, filter: defaultSkillCopyFilter })
          console.log(`[配置] 已同步默认 Tools: ${entry.name}`)
          continue
        }
        const bundledVer = parseToolDirVersion(source)
        const existingVer = parseToolDirVersion(target)
        if (bundledVer > existingVer) {
          rmSync(target, { recursive: true, force: true })
          cpSync(source, target, { recursive: true, filter: defaultSkillCopyFilter })
          console.log(`[配置] 已升级默认 Tools: ${entry.name} v${existingVer}→v${bundledVer}`)
        }
      } catch (error) {
        console.error(`[配置] 同步默认 Tools 失败: ${entry.name}`, error)
      }
    }
  } catch (error) {
    console.error('[配置] 同步默认 Tools 异常:', error)
  }
}


/** 打包内领域包所携带的 Workflow 模板最小元数据。 */
interface BundledWorkflowTemplateMeta {
  id: string
  version: string
  definition: unknown
}

function compareTemplateVersions(left: string, right: string): number {
  const parse = (value: string): number[] => value.split('.').map((part) => {
    const parsed = Number.parseInt(part, 10)
    return Number.isFinite(parsed) ? parsed : 0
  })
  const a = parse(left)
  const b = parse(right)
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index++) {
    const delta = (a[index] ?? 0) - (b[index] ?? 0)
    if (delta !== 0) return delta
  }
  return 0
}

/**
 * 从每个 default-tools 领域包发现并同步 Workflow 模板。
 *
 * 模板只包含可移植的 DSL Definition；安装时仍由 workflow-template-service
 * 重新绑定目标 workspace，并完成能力与权限预检。用户已有更高版本不会被覆盖。
 */
export function seedBundledWorkflowTemplates(): void {
  const { app } = require('electron') as { app: { isPackaged: boolean } }
  const bundledToolsDir = app.isPackaged
    ? join(process.resourcesPath, 'default-tools')
    : join(__dirname, '../default-tools')

  if (!existsSync(bundledToolsDir)) return

  try {
    for (const pluginEntry of readdirSync(bundledToolsDir, { withFileTypes: true })) {
      if (!pluginEntry.isDirectory()) continue
      const workflowsDir = join(bundledToolsDir, pluginEntry.name, 'workflows')
      if (!existsSync(workflowsDir)) continue

      for (const entry of readdirSync(workflowsDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue
        const source = join(workflowsDir, entry.name)
        const template = readJsonFileSafe<BundledWorkflowTemplateMeta>(source)
        if (!template || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(template.id) || !template.version || !template.definition) {
          console.warn(`[配置] 跳过无效的领域 Workflow 模板: ${pluginEntry.name}/${entry.name}`)
          continue
        }

        const target = getWorkflowTemplatePath(template.id)
        const existing = readJsonFileSafe<BundledWorkflowTemplateMeta>(target)
        if (existing && compareTemplateVersions(template.version, existing.version) <= 0) continue

        cpSync(source, target)
        console.log(`[配置] 已同步领域 Workflow 模板: ${pluginEntry.name}/${template.id} v${template.version}`)
      }
    }
  } catch (error) {
    console.error('[配置] 同步领域 Workflow 模板异常:', error)
  }
}

/**
 * 获取日程事件文件路径
 *
 * @returns ~/.proma-mit/calendar/events.jsonl
 */
export function getCalendarEventsPath(): string {
  return join(getConfigDir(), 'calendar', 'events.jsonl')
}

/**
 * 获取日程事件目录路径
 *
 * @returns ~/.proma-mit/calendar/
 */
export function getCalendarDir(): string {
  const dir = join(getConfigDir(), 'calendar')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  return dir
}

/**
 * 获取日程任务文件路径
 *
 * @returns ~/.proma-mit/calendar/tasks.jsonl
 */
export function getTasksPath(): string {
  return join(getConfigDir(), 'calendar', 'tasks.jsonl')
}

/**
 * 获取项目管理目录路径
 *
 * @returns ~/.proma-mit/projects/
 */
export function getProjectsDir(): string {
  const dir = join(getConfigDir(), 'projects')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建项目管理目录: ${dir}`)
  }
  return dir
}

/**
 * 获取营销能力目录（领域包数据 / 订阅状态）
 *
 * @returns ~/.proma-mit/marketing/
 */
export function getMarketingDir(): string {
  const dir = join(getConfigDir(), 'marketing')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建营销能力目录: ${dir}`)
  }
  return dir
}

/** 获取新媒体运营本地数据目录。 */
export function getNewMediaDir(): string {
  const dir = join(getConfigDir(), 'new-media')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建新媒体运营目录: ${dir}`)
  }
  return dir
}

/**
 * 获取知识库索引目录
 *
 * @returns ~/.proma-mit/knowledge/
 */
export function getKnowledgeDir(): string {
  const dir = join(getConfigDir(), 'knowledge')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建知识库目录: ${dir}`)
  }
  return dir
}

/**
 * 获取知识库 Vault 配置路径
 *
 * @returns ~/.proma-mit/knowledge/vaults.json
 */
export function getKnowledgeVaultsPath(): string {
  return join(getKnowledgeDir(), 'vaults.json')
}

/**
 * 获取知识库笔记索引路径
 *
 * @returns ~/.proma-mit/knowledge/notes.json
 */
export function getKnowledgeNotesPath(): string {
  return join(getKnowledgeDir(), 'notes.json')
}

/**
 * 获取知识库图谱路径
 *
 * @returns ~/.proma-mit/knowledge/graph.json
 */
export function getKnowledgeGraphPath(): string {
  return join(getKnowledgeDir(), 'graph.json')
}

/**
 * 获取分析引擎目录
 *
 * @returns ~/.proma-mit/analysis/
 */
export function getAnalysisDir(): string {
  const dir = join(getConfigDir(), 'analysis')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建分析引擎目录: ${dir}`)
  }
  return dir
}

/**
 * 获取分析报告存储路径
 *
 * @returns ~/.proma-mit/analysis/reports.json
 */
export function getAnalysisReportsPath(): string {
  return join(getAnalysisDir(), 'reports.json')
}

/**
 * 获取学术助手目录
 *
 * 学术助手是 Pro 插件能力，数据与免费版目录分开存放。
 *
 * @returns ~/.proma-mit/academic/
 */
export function getAcademicDir(): string {
  const dir = join(getConfigDir(), 'academic')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    console.log(`[配置] 已创建学术助手目录: ${dir}`)
  }
  return dir
}

/**
 * 获取论文项目索引路径
 *
 * @returns ~/.proma-mit/academic/papers.json
 */
export function getAcademicPapersPath(): string {
  return join(getAcademicDir(), 'papers.json')
}

/**
 * 获取学术阶段产出物目录（完整性报告 / 评审报告 / 修订追踪）
 *
 * @returns ~/.proma-mit/academic/artifacts/
 */
export function getAcademicArtifactsDir(): string {
  const dir = join(getAcademicDir(), 'artifacts')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  return dir
}

/**
 * 获取行为采集目录
 *
 * 存放被动采集的普通事件（知识 / 节律 / 协作）。敏感事件（情绪打卡）
 * 单独存放在 getTelemetryMoodDir()，与普通事件物理隔离，便于单独删除
 * 与审计。
 *
 * @returns ~/.gravita/telemetry/
 */
export function getTelemetryDir(): string {
  const dir = join(getConfigDir(), 'telemetry')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  return dir
}

/**
 * 获取普通采集事件文件路径（JSONL 追加写入）
 *
 * @returns ~/.gravita/telemetry/events.jsonl
 */
export function getTelemetryEventsPath(): string {
  return join(getTelemetryDir(), 'events.jsonl')
}

/**
 * 获取敏感采集数据目录（情绪打卡）
 *
 * 与普通事件分开存放：一是让「只删敏感数据」能精确执行，二是避免
 * 备份或导出普通数据时意外带出情绪记录。
 *
 * @returns ~/.gravita/telemetry-mood/
 */
export function getTelemetryMoodDir(): string {
  const dir = join(getConfigDir(), 'telemetry-mood')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  return dir
}

/**
 * 获取情绪打卡事件文件路径
 *
 * @returns ~/.gravita/telemetry-mood/events.jsonl
 */
export function getTelemetryMoodPath(): string {
  return join(getTelemetryMoodDir(), 'events.jsonl')
}

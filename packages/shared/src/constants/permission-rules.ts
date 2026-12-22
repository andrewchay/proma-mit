/**
 * 工具分类规则 — Agent 权限系统
 *
 * 定义安全工具白名单、安全 Bash 命令模式和危险命令列表。
 * 用于智能模式下的自动允许/询问判断。
 */

/** 始终安全的工具（免询问） */
export const SAFE_TOOLS: readonly string[] = [
  'Read',            // 文件读取
  'Glob',            // 文件名搜索
  'Grep',            // 内容搜索
  'WebSearch',       // 网络搜索
  'WebFetch',        // 网页获取
  'RecallMemory',    // 跨会话云端记忆检索（只读，个人全局范围）
  'SearchProjectMemory', // 本地长期记忆限域检索（只读，范围由会话元数据与实时绑定决定）
  'ReadProjectMemory', // 本地长期记忆单条读取（只读，逐次经范围校验）
  'SearchKnowledge', // 知识库限域检索（只读，范围由会话元数据决定）
  'ListEditorialVideoOptions', // 本机视频渠道与模型目录
  'ReadKnowledgeSource', // 知识库文档读取（只读，逐次经范围校验）
  'WebBridgeSnapshot', // 受管浏览器页面读取
  'WebBridgeScreenshot', // 受管浏览器截图
  'WebBridgeScroll', // 受管浏览器滚动
  'WebBridgeChromeTargets', // 列出用户明确开放的 Chrome 调试页面
  'WebBridgeStatus', // 仅读取当前 Web Bridge 连接状态
  'WebBridgeObserve', // 读取受管浏览器工作标签的结构化 AX 元素列表
  'WebBridgeListTabs', // 列出受管浏览器标签（只读）
  'ComputerUseStatus', // 仅读取 Computer Use 授权状态
  'ComputerUseCapabilities', // 仅读取当前平台能力
  'ComputerUseFrontmostApplication', // 仅读取当前前台应用元数据
  'ComputerUseFrontmostWindow', // 仅读取当前聚焦窗口元数据
  'ComputerUseDisplays', // 仅读取显示器坐标信息
  'TodoRead',        // Todo 列表读取
  'TodoWrite',       // Todo 列表写入（无安全风险）
  'TaskOutput',      // 后台任务输出
  'ReadSkill',       // Skill 文件读取（只读，内置路径逃逸防护）
  // 注意：AskUserQuestion 不在此列表 — 由 canUseTool 拦截并展示交互式 UI
]

/** 安全的 Bash 命令模式（只读操作） */
export const SAFE_BASH_PATTERNS: readonly RegExp[] = [
  /^git\s+(status|log|diff|show|branch|remote|tag)\b/,
  /^ls\b/,
  /^head\b/,
  /^tail\b/,
  /^grep\b/,
  /^rg\b/,
  /^which\b/,
  /^pwd$/,
  /^env$/,
  /^whoami$/,
  /^uname\b/,
  /^tree\b/,
  /^wc\b/,
  /^file\b/,
  /^stat\b/,
  /^du\b/,
  /^df\b/,
  /^node\s+--version$/,
  /^bun\s+--version$/,
  /^npm\s+(list|ls|view|info|outdated)\b/,
  /^bun\s+(pm\s+ls)\b/,
  // 注意：cat/echo/find 不在此列表中
  // - cat 可读取敏感文件（~/.ssh/id_rsa 等）
  // - echo 可通过重定向写入文件
  // - find 的 -exec/-delete 可执行任意命令/删除文件
]

/** 危险命令前缀（需特别标记⚠️） */
export const DANGEROUS_COMMANDS: readonly string[] = [
  'rm', 'rmdir',
  'sudo', 'su',
  'chmod', 'chown',
  'mv',
  'dd',
  'kill', 'killall', 'pkill',
  'git push', 'git reset', 'git rebase', 'git checkout',
  'git clean', 'git branch -D', 'git branch -d',
  'npm publish',
  'curl', 'wget',
  'ssh', 'scp',
]

/**
 * 检测 Bash 命令是否包含危险结构
 *
 * 检测管道、输出重定向、exec 子命令等危险模式。
 * MVP 阶段使用简单字符串检测，后续可升级为 shell AST 解析。
 */
export function hasDangerousStructure(command: string): boolean {
  // 管道操作
  if (/[|]/.test(command)) return true
  // 输出重定向
  if (/>{1,2}/.test(command)) return true
  // find -exec / -delete（可执行任意命令/删除文件）
  if (/\b-exec\b/.test(command) || /\b-delete\b/.test(command)) return true
  // 命令链接操作符（&&、;）
  if (/[;&]/.test(command)) return true
  // 子 shell / 命令替换（$(...) 和反引号）
  if (/\$\(/.test(command) || /`/.test(command)) return true
  return false
}

/**
 * 判断 Bash 命令是否匹配安全模式
 */
export function isSafeBashCommand(command: string): boolean {
  const trimmed = command.trim()
  if (hasDangerousStructure(trimmed)) return false
  return SAFE_BASH_PATTERNS.some((pattern) => pattern.test(trimmed))
}

/**
 * 判断命令是否为危险命令
 */
export function isDangerousCommand(command: string): boolean {
  const trimmed = command.trim().toLowerCase()
  return DANGEROUS_COMMANDS.some((dc) => trimmed.startsWith(dc.toLowerCase()))
}

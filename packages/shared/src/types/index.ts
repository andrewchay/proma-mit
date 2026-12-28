/**
 * Shared type definitions for proma
 */

// Placeholder types - will be expanded as needed
export interface Workspace {
  id: string
  name: string
  path: string
}

// 运行时相关类型
export * from './runtime'

// 运行档案（Runtime Span）类型
export * from './runtime-span'

// 渠道（AI 供应商）相关类型
export * from './channel'
export * from './reasoning-profile'

// 代理配置相关类型
export * from './proxy'

// Chat 相关类型
export * from './chat'

// Agent 相关类型
export * from './agent'

// 技术验证回执：只描述结构，不授予信任或业务验收。
export * from './verification'
export * from './harness-policy'

// 统一任务事件契约（消费端统一消费）
export * from './app-event'

// 主进程系统通知类型
export * from './system-notification'

// 运行记录（Context Hub 起点）
export * from './run-record'

// Token 消耗统计类型
export * from './token-usage'

// Goal（目标）状态层类型
export * from './goal'
export * from './goal-verification'

// 扩展（Extension）Manifest 与生命周期类型
export * from './plugin'

// Agent Provider 适配器接口
export * from './agent-provider'

// 嵌入式终端跨进程契约
export * from './terminal'

// 环境检测相关类型
export * from './environment'

// 第三方安装包（Git、Node.js 等）相关类型
export * from './installer'

// GitHub Release 相关类型
export * from './github'

// 系统提示词相关类型
export * from './system-prompt'

// macOS 灵动岛通知相关类型
export * from './dynamic-island'

// Chat 工具（function calling）相关类型
export * from './chat-tool'

// 飞书集成相关类型
export * from './feishu'

// 钉钉集成相关类型
export * from './dingtalk'

// 微信集成相关类型
export * from './wechat'

// 主动协作与本地调度相关类型
export * from './proactive'

// Workflow 模式相关类型
export * from './workflow'

// 工作模块（项目管理 / 日程管家 / 日历同步）IPC 通道与类型
export * from './work-module'

// 项目外网扫描监控源类型与 Agent-Reach 渠道模板
export * from './web-watch'

// 营销 Campaign / KOL 类型（ma-tools 迁移用）
export * from './campaign-types'

// Agent Card 统一身份模型（身份层种子，兼容 AI 员工档案与通用 Agent）
export * from './agent-card'

// Execution Contract 统一执行契约（契约层种子，任务无关的状态机）
export * from './execution-contract'

// G43 信息工作台来源、视图、证据与镜头关联契约
export * from './source-contract'
// G44 工作台浏览器宿主与标签契约
export * from './workbench-browser'
// G48 跨格式文件证据定位与覆盖校验
export * from './file-evidence'
// G49 显式版本的跨源比较与同源去重
export * from './source-comparison'

// 配置版本化类型
export * from './config-version'
export * from './project-studio'
export * from './project-insights'
export * from './project-chain'
export * from './project-pilot'
export * from './project-owner'
export * from './project-owner-management'
export * from './project-owner-workbench'
export * from './project-owner-employee-interaction'
export * from './project-web-change'

// 研发任务委派与人工 Review（冻结快照 / 受限交付）
export * from './development-review'

// 订阅与权益领域模型
export * from './subscription'
export * from './outbound-mail'
export * from './knowledge'
export * from './academic'
export * from './academic-research'
export * from './telemetry'
export * from './typesafe-judgment'

// Typed Context Compiler 的可持久化状态、投影与子任务结果契约
export * from '../context/index'
export * from './workbench-numbers'

export * from './workspace-room'

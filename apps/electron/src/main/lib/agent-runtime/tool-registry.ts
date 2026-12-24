/**
 * Agent Runtime 工具注册表
 *
 * 阶段 1 仅提供 5 个核心内置工具：Read、Write、Edit、Bash、Grep。
 * 未来可在此扩展 MCP 工具、Memory 工具、Feishu 工具等。
 */

import type { RuntimeToolDefinition } from './types.ts'
import { bindCoreToolEffects } from './tool-effects'
import {
  READ_TOOL_NAME,
  createReadToolDefinition,
  executeReadTool,
} from './tool-impls/read-tool.ts'
import {
  WRITE_TOOL_NAME,
  createWriteToolDefinition,
  executeWriteTool,
} from './tool-impls/write-tool.ts'
import {
  EDIT_TOOL_NAME,
  createEditToolDefinition,
  executeEditTool,
} from './tool-impls/edit-tool.ts'
import {
  BASH_TOOL_NAME,
  createBashToolDefinition,
  executeBashTool,
} from './tool-impls/bash-tool.ts'
import {
  GREP_TOOL_NAME,
  createGrepToolDefinition,
  executeGrepTool,
} from './tool-impls/grep-tool.ts'
import {
  ENTER_PLAN_MODE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
  createEnterPlanModeToolDefinition,
  createExitPlanModeToolDefinition,
} from './tool-impls/plan-mode-tools.ts'
import {
  ASK_USER_QUESTION_TOOL_NAME,
  createAskUserQuestionToolDefinition,
  executeAskUserQuestionTool,
} from './tool-impls/ask-user-tool.ts'
import {
  TODO_CONTEXT_TOOL_NAME,
  createTodoContextToolDefinition,
  executeTodoContextTool,
} from './tool-impls/todo-context-tool.ts'
import {
  COST_AUDIT_TOOL_NAME,
  createCostAuditToolDefinition,
  executeCostAuditTool,
} from './tool-impls/cost-audit-tool.ts'
import {
  PROPOSE_ASSET_TOOL_NAME,
  createProposeAssetToolDefinition,
  executeProposeAssetTool,
} from './tool-impls/asset-proposal-tool.ts'
import {
  EXPLORE_CONTEXT_TOOL_NAME,
  createExploreContextToolDefinition,
  executeExploreContextTool,
} from './tool-impls/context-graph-tool.ts'
import {
  INVOKE_AGENT_TOOL_NAME,
  createInvokeAgentToolDefinition,
  executeInvokeAgentTool,
} from './tool-impls/agent-invoke-tool.ts'
import {
  AGENT_TOOL_NAME,
  createAgentToolDefinition,
  executeAgentTool,
} from './tool-impls/agent-tool.ts'
import {
  LIST_MCP_RESOURCES_TOOL_NAME,
  READ_MCP_RESOURCE_TOOL_NAME,
  createListMcpResourcesToolDefinition,
  createReadMcpResourceToolDefinition,
} from './tool-impls/mcp-resource-tools.ts'
import {
  WEB_BRIDGE_NAVIGATE_TOOL_NAME,
  WEB_BRIDGE_SNAPSHOT_TOOL_NAME,
  WEB_BRIDGE_SCREENSHOT_TOOL_NAME,
  WEB_BRIDGE_CLICK_TOOL_NAME,
  WEB_BRIDGE_TYPE_TOOL_NAME,
  WEB_BRIDGE_SCROLL_TOOL_NAME,
  WEB_BRIDGE_CHROME_TARGETS_TOOL_NAME,
  WEB_BRIDGE_CONNECT_CHROME_TOOL_NAME,
  WEB_BRIDGE_DOWNLOAD_TOOL_NAME,
  WEB_BRIDGE_UPLOAD_TOOL_NAME,
  WEB_BRIDGE_STATUS_TOOL_NAME,
  WEB_BRIDGE_STOP_TOOL_NAME,
  WEB_BRIDGE_OBSERVE_TOOL_NAME,
  WEB_BRIDGE_NEW_TAB_TOOL_NAME,
  WEB_BRIDGE_LIST_TABS_TOOL_NAME,
  WEB_BRIDGE_SELECT_TAB_TOOL_NAME,
  WEB_BRIDGE_CLOSE_TAB_TOOL_NAME,
  createWebBridgeNavigateToolDefinition,
  createWebBridgeSnapshotToolDefinition,
  createWebBridgeScreenshotToolDefinition,
  createWebBridgeClickToolDefinition,
  createWebBridgeTypeToolDefinition,
  createWebBridgeScrollToolDefinition,
  createWebBridgeChromeTargetsToolDefinition,
  createWebBridgeConnectChromeToolDefinition,
  createWebBridgeDownloadToolDefinition,
  createWebBridgeUploadToolDefinition,
  createWebBridgeStatusToolDefinition,
  createWebBridgeStopToolDefinition,
  createWebBridgeObserveToolDefinition,
  createWebBridgeNewTabToolDefinition,
  createWebBridgeListTabsToolDefinition,
  createWebBridgeSelectTabToolDefinition,
  createWebBridgeCloseTabToolDefinition,
  executeWebBridgeNavigateTool,
  executeWebBridgeSnapshotTool,
  executeWebBridgeScreenshotTool,
  executeWebBridgeClickTool,
  executeWebBridgeTypeTool,
  executeWebBridgeScrollTool,
  executeWebBridgeChromeTargetsTool,
  executeWebBridgeConnectChromeTool,
  executeWebBridgeDownloadTool,
  executeWebBridgeUploadTool,
  executeWebBridgeStatusTool,
  executeWebBridgeStopTool,
  executeWebBridgeObserveTool,
  executeWebBridgeNewTabTool,
  executeWebBridgeListTabsTool,
  executeWebBridgeSelectTabTool,
  executeWebBridgeCloseTabTool,
} from './tool-impls/web-bridge-tools.ts'
import {
  COMPUTER_USE_STATUS_TOOL_NAME,
  COMPUTER_USE_CAPABILITIES_TOOL_NAME,
  COMPUTER_USE_FRONTMOST_APPLICATION_TOOL_NAME,
  COMPUTER_USE_FRONTMOST_WINDOW_TOOL_NAME,
  COMPUTER_USE_DISPLAYS_TOOL_NAME,
  COMPUTER_USE_REQUEST_PERMISSIONS_TOOL_NAME,
  COMPUTER_USE_SCREENSHOT_TOOL_NAME,
  COMPUTER_USE_CLICK_TOOL_NAME,
  COMPUTER_USE_MOVE_TOOL_NAME,
  COMPUTER_USE_DOUBLE_CLICK_TOOL_NAME,
  COMPUTER_USE_TYPE_TOOL_NAME,
  COMPUTER_USE_SCROLL_TOOL_NAME,
  COMPUTER_USE_DRAG_TOOL_NAME,
  COMPUTER_USE_KEY_COMBO_TOOL_NAME,
  COMPUTER_USE_REQUEST_TAKEOVER_TOOL_NAME,
} from './tool-impls/computer-use-tools.ts'
import {
  LIST_UNKNOWN_ACTIONS_TOOL_NAME,
  RESOLVE_UNKNOWN_ACTION_TOOL_NAME,
  createListUnknownActionsToolDefinition,
  createResolveUnknownActionToolDefinition,
  executeListUnknownActionsTool,
  executeResolveUnknownActionTool,
} from './tool-impls/unknown-action-tools.ts'
import { WEB_SEARCH_TOOL_NAME, createWebSearchToolDefinition, executeWebSearchTool } from './tool-impls/web-search-tool.ts'
import { WEB_FETCH_TOOL_NAME, createWebFetchToolDefinition, executeWebFetchTool } from './tool-impls/web-fetch-tool.ts'
import { RECALL_MEMORY_TOOL_NAME, ADD_MEMORY_TOOL_NAME, createRecallMemoryToolDefinition, createAddMemoryToolDefinition, executeRecallMemoryTool, executeAddMemoryTool } from './tool-impls/memory-tool.ts'
import { SEARCH_PROJECT_MEMORY_TOOL_NAME, READ_PROJECT_MEMORY_TOOL_NAME, createSearchProjectMemoryToolDefinition, createReadProjectMemoryToolDefinition, executeSearchProjectMemoryTool, executeReadProjectMemoryTool } from './tool-impls/project-memory-tool.ts'
import { SEARCH_KNOWLEDGE_TOOL_NAME, READ_KNOWLEDGE_SOURCE_TOOL_NAME, createSearchKnowledgeToolDefinition, createReadKnowledgeSourceToolDefinition, executeSearchKnowledgeTool, executeReadKnowledgeSourceTool } from './tool-impls/knowledge-tool.ts'
import { VIDEO_CATALOG_TOOL_NAME, videoCatalogTool } from './tool-impls/video-catalog-tool'
import { EDITORIAL_SEEDANCE_TOOL_NAME, editorialSeedanceTool } from './tool-impls/editorial-seedance-tool'
import { COMPACT_CONTEXT_TOOL_NAME, createCompactContextToolDefinition } from './context-compaction'
import { GOAL_CHECKPOINT_TOOL_NAME, createGoalCheckpointToolDefinition } from './tool-impls/goal-checkpoint-tool.ts'
import { READ_SKILL_TOOL_NAME, createSkillToolDefinition, executeSkillTool } from './tool-impls/skill-tool.ts'
export { ENTER_PLAN_MODE_TOOL_NAME, EXIT_PLAN_MODE_TOOL_NAME, ASK_USER_QUESTION_TOOL_NAME, AGENT_TOOL_NAME, GOAL_CHECKPOINT_TOOL_NAME, READ_SKILL_TOOL_NAME, TODO_CONTEXT_TOOL_NAME, COST_AUDIT_TOOL_NAME, PROPOSE_ASSET_TOOL_NAME, EXPLORE_CONTEXT_TOOL_NAME, INVOKE_AGENT_TOOL_NAME }
export { LIST_MCP_RESOURCES_TOOL_NAME, READ_MCP_RESOURCE_TOOL_NAME }

/** 核心工具注册选项 */
export interface CreateCoreToolsOptions {
  /** 当前工作区 slug；有工作区时才注册 ReadSkill 工具 */
  workspaceSlug?: string
}

/** 阶段 1 核心工具列表 */
export function createCoreTools(options?: CreateCoreToolsOptions): RuntimeToolDefinition[] {
  const tools: RuntimeToolDefinition[] = [
    bindCoreToolEffects({ ...createReadToolDefinition(), execute: executeReadTool }),
    bindCoreToolEffects({ ...createWriteToolDefinition(), execute: executeWriteTool }),
    bindCoreToolEffects({ ...createEditToolDefinition(), execute: executeEditTool }),
    { ...createBashToolDefinition(), execute: executeBashTool },
    { ...createGrepToolDefinition(), execute: executeGrepTool },
    { ...createWebSearchToolDefinition(), execute: executeWebSearchTool },
    { ...createWebFetchToolDefinition(), execute: executeWebFetchTool },
    { ...createRecallMemoryToolDefinition(), execute: executeRecallMemoryTool },
    { ...createAddMemoryToolDefinition(), execute: executeAddMemoryTool },
    // 本地长期记忆限域检索：项目/工作空间范围由主进程按会话实时解析
    { ...createSearchProjectMemoryToolDefinition(), execute: executeSearchProjectMemoryTool },
    { ...createReadProjectMemoryToolDefinition(), execute: executeReadProjectMemoryTool },
    // 知识库限域检索：范围由主进程按会话解析，工具参数不带授权字段
    { ...createSearchKnowledgeToolDefinition(), execute: executeSearchKnowledgeTool },
    { ...createReadKnowledgeSourceToolDefinition(), execute: executeReadKnowledgeSourceTool },
    videoCatalogTool,
    editorialSeedanceTool,
    createCompactContextToolDefinition(),
    createEnterPlanModeToolDefinition(),
    createExitPlanModeToolDefinition(),
    { ...createAskUserQuestionToolDefinition(), execute: executeAskUserQuestionTool },
    { ...createAgentToolDefinition(), execute: executeAgentTool },
    createListMcpResourcesToolDefinition(),
    createReadMcpResourceToolDefinition(),
    createGoalCheckpointToolDefinition(),
    { ...createWebBridgeNavigateToolDefinition(), execute: executeWebBridgeNavigateTool },
    { ...createWebBridgeSnapshotToolDefinition(), execute: executeWebBridgeSnapshotTool },
    { ...createWebBridgeScreenshotToolDefinition(), execute: executeWebBridgeScreenshotTool },
    { ...createWebBridgeClickToolDefinition(), execute: executeWebBridgeClickTool },
    { ...createWebBridgeTypeToolDefinition(), execute: executeWebBridgeTypeTool },
    { ...createWebBridgeScrollToolDefinition(), execute: executeWebBridgeScrollTool },
    { ...createWebBridgeChromeTargetsToolDefinition(), execute: executeWebBridgeChromeTargetsTool },
    { ...createWebBridgeConnectChromeToolDefinition(), execute: executeWebBridgeConnectChromeTool },
    { ...createWebBridgeDownloadToolDefinition(), execute: executeWebBridgeDownloadTool },
    { ...createWebBridgeUploadToolDefinition(), execute: executeWebBridgeUploadTool },
    { ...createWebBridgeStatusToolDefinition(), execute: executeWebBridgeStatusTool },
    { ...createWebBridgeStopToolDefinition(), execute: executeWebBridgeStopTool },
    { ...createWebBridgeObserveToolDefinition(), execute: executeWebBridgeObserveTool },
    { ...createWebBridgeNewTabToolDefinition(), execute: executeWebBridgeNewTabTool },
    { ...createWebBridgeListTabsToolDefinition(), execute: executeWebBridgeListTabsTool },
    { ...createWebBridgeSelectTabToolDefinition(), execute: executeWebBridgeSelectTabTool },
    { ...createWebBridgeCloseTabToolDefinition(), execute: executeWebBridgeCloseTabTool },
    // 未知动作的查看与解除：解除必须经用户确认，模型不能自行放行
    { ...createListUnknownActionsToolDefinition(), execute: executeListUnknownActionsTool },
    { ...createResolveUnknownActionToolDefinition(), execute: executeResolveUnknownActionTool },
  ]

  // 有工作区时才注册 ReadSkill：无工作区会话没有可读的 Skill，避免暴露无用工具
  if (options?.workspaceSlug) {
    tools.push({ ...createSkillToolDefinition(), execute: executeSkillTool })
  }

  // PH2-A：Todo 解压缩工具（Agent 可解释队友的待办）
  tools.push({ ...createTodoContextToolDefinition(), execute: executeTodoContextTool })

  // PH2-C：费用审计工具（Agent 可自动/按需审计费用）
  tools.push({ ...createCostAuditToolDefinition(), execute: executeCostAuditTool })

  // PH2-D：成功输出转可复用资产提案
  tools.push({ ...createProposeAssetToolDefinition(), execute: executeProposeAssetTool })

  // PH2-D：Context Hub 工作图探索
  tools.push({ ...createExploreContextToolDefinition(), execute: executeExploreContextTool })

  // PH2-F：Agent 互调（他人可调用你的 Agent 做确认/小任务）
  tools.push({ ...createInvokeAgentToolDefinition(), execute: executeInvokeAgentTool })

  // 插件贡献的 agent-tools（如 Computer Use 插件）：已启用 + 平台支持才被收集；
  // 以 name 去重，避免与核心工具重名冲突。默认启用时保持 historical 行为（在 darwin 上贡献全部 Computer Use 工具）。
  appendPluginTools(tools)

  return tools
}

/** 把插件贡献的工具并入核心工具集（name 去重，保留先注册者）。 */
function appendPluginTools(tools: RuntimeToolDefinition[]): void {
  const existing = new Set(tools.map((tool) => tool.name))
  // 延迟 require 避免与 plugin-manager / computer-use-plugin 形成初始化阶段循环依赖
  const { collectContributingTools } = require('../plugin-manager') as { collectContributingTools: () => RuntimeToolDefinition[] }
  const contributed = collectContributingTools()
  for (const tool of contributed) {
    if (existing.has(tool.name)) continue
    existing.add(tool.name)
    tools.push(tool)
  }
}

/** 工具名称集合（用于白名单校验） */
export const CORE_TOOL_NAMES: readonly string[] = [
  READ_TOOL_NAME,
  WRITE_TOOL_NAME,
  EDIT_TOOL_NAME,
  BASH_TOOL_NAME,
  GREP_TOOL_NAME,
  WEB_SEARCH_TOOL_NAME,
  WEB_FETCH_TOOL_NAME,
  RECALL_MEMORY_TOOL_NAME,
  ADD_MEMORY_TOOL_NAME,
  SEARCH_PROJECT_MEMORY_TOOL_NAME,
  READ_PROJECT_MEMORY_TOOL_NAME,
  SEARCH_KNOWLEDGE_TOOL_NAME,
  READ_KNOWLEDGE_SOURCE_TOOL_NAME,
  VIDEO_CATALOG_TOOL_NAME,
  EDITORIAL_SEEDANCE_TOOL_NAME,
  COMPACT_CONTEXT_TOOL_NAME,
  READ_SKILL_TOOL_NAME,
  ENTER_PLAN_MODE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
  ASK_USER_QUESTION_TOOL_NAME,
  AGENT_TOOL_NAME,
  LIST_MCP_RESOURCES_TOOL_NAME,
  READ_MCP_RESOURCE_TOOL_NAME,
  GOAL_CHECKPOINT_TOOL_NAME,
  TODO_CONTEXT_TOOL_NAME,
  COST_AUDIT_TOOL_NAME,
  PROPOSE_ASSET_TOOL_NAME,
  EXPLORE_CONTEXT_TOOL_NAME,
  INVOKE_AGENT_TOOL_NAME,
  WEB_BRIDGE_NAVIGATE_TOOL_NAME,
  WEB_BRIDGE_SNAPSHOT_TOOL_NAME,
  WEB_BRIDGE_SCREENSHOT_TOOL_NAME,
  WEB_BRIDGE_CLICK_TOOL_NAME,
  WEB_BRIDGE_TYPE_TOOL_NAME,
  WEB_BRIDGE_SCROLL_TOOL_NAME,
  WEB_BRIDGE_CHROME_TARGETS_TOOL_NAME,
  WEB_BRIDGE_CONNECT_CHROME_TOOL_NAME,
  WEB_BRIDGE_DOWNLOAD_TOOL_NAME,
  WEB_BRIDGE_STATUS_TOOL_NAME,
  WEB_BRIDGE_STOP_TOOL_NAME,
  WEB_BRIDGE_OBSERVE_TOOL_NAME,
  WEB_BRIDGE_NEW_TAB_TOOL_NAME,
  WEB_BRIDGE_LIST_TABS_TOOL_NAME,
  WEB_BRIDGE_SELECT_TAB_TOOL_NAME,
  WEB_BRIDGE_CLOSE_TAB_TOOL_NAME,
  COMPUTER_USE_STATUS_TOOL_NAME,
  COMPUTER_USE_CAPABILITIES_TOOL_NAME,
  COMPUTER_USE_FRONTMOST_APPLICATION_TOOL_NAME,
  COMPUTER_USE_FRONTMOST_WINDOW_TOOL_NAME,
  COMPUTER_USE_DISPLAYS_TOOL_NAME,
  COMPUTER_USE_REQUEST_PERMISSIONS_TOOL_NAME,
  COMPUTER_USE_SCREENSHOT_TOOL_NAME,
  COMPUTER_USE_CLICK_TOOL_NAME,
  COMPUTER_USE_MOVE_TOOL_NAME,
  COMPUTER_USE_DOUBLE_CLICK_TOOL_NAME,
  COMPUTER_USE_TYPE_TOOL_NAME,
  COMPUTER_USE_SCROLL_TOOL_NAME,
  COMPUTER_USE_DRAG_TOOL_NAME,
  COMPUTER_USE_KEY_COMBO_TOOL_NAME,
  COMPUTER_USE_REQUEST_TAKEOVER_TOOL_NAME,
]

/**
 * 判断是否为阶段 1 支持的核心工具
 */
export function isCoreTool(name: string): boolean {
  return CORE_TOOL_NAMES.includes(name)
}

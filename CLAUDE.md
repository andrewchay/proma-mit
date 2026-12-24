# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**重要提示：**
- 当功能发生变化时，请保持此文件和 `README.md` 同步更新。请更新文档以反映当前状态，但是需要经过我的允许后再修改。
- 所有的注释和日志优先采用中文，保留必要的专业术语部分。
- 所有的依赖包的安装都要先进行搜索，综合判断依赖采用的版本，而不是默认采用某个版本。
- 状态管理上我们全部采用 Jotai 来实现。
- 这是个开源项目，本地存储优先，善用配置文件优于大部分默认采用 localstorage，不采用本地数据库方案。
- 保证充分的组件化以及人类的可读性，每次完成改动后都要思考这一点，运行@code-simplifier 来简化优化代码，保持简单直接不过渡设计的风格。
- 在 UI 设计上采用更现代的方案，UI 组件推荐采用 ShadcnUI，在合适的情况下，用卡片和阴影取代边框，用符合主题的饱满色彩，设置界面要设置背景，为未来做不同主题留下空间。
- 采用 BDD 行为驱动开发的方案。

## Dev / Stable 运行隔离

- 源码运行与 Dev 安装包使用 Gravitas Dev / `.gravitas-dev`；生产保留 Gravitas / `.gravitas` 与原 userData。安装包渠道从自身 package.json 的 `gravitasChannel` 读取，不从环境变量读取。
- 配置路径复用 `config-paths.ts`；预览/安装缓存复用 `app-temp-paths.ts`，不能硬编码共享临时目录。
- Dev 不恢复后台自动任务、不使用正式更新；新自动启动入口必须核对渠道策略。手动操作仍走原权限规则。
- `dist:dev` 输出 out-dev；`dist:stable` 输出 out。`--dev-unlock` 必须生成 Dev 身份，不可发布。完整验收见 `docs/dev-stable-release.md`。

## 项目概述

Gravitas 是单机优先的**团队 Agent 协作操作系统（AgentIC OS）**：多模型 Chat、通用 Agent、可视化 Workflow、项目管理与 AI 员工、团队协作（成员同步 / 收件箱 / Run Center）、领域能力包（营销 / 出海 sourcing / 学术）、订阅商业化与多租户 Web 运行时，数据和配置尽量留在本地。

> 能力全景速览（2026-10-08 盘点）见 [.context/gravitas-core-capabilities-2026-10.md](.context/gravitas-core-capabilities-2026-10.md)。

Gravitas 是开源 AI 桌面应用 **Proma**（github.com/ErlichLiu/Proma）的改造衍生版本，采用 Electron 桌面架构 + 可选多租户 Web 服务端（apps/server）。

## Monorepo 结构

Bun workspace monorepo：

```
gravitas/
├── packages/
│   ├── shared/         # 共享类型、IPC 常量、配置、工具函数 (v0.2.160)
│   ├── core/           # Provider 适配器、SSE、代码高亮 (v0.2.24)
│   ├── ui/             # 共享 React UI 组件 (v0.1.4)
│   └── context-store/  # 本地上下文图存储：实体-边-事实 + 全文检索 (v0.1.3)
└── apps/
    ├── electron/              # Electron 桌面应用（主形态）(v0.13.562)
    │   └── src/
    │       ├── main/          # 主进程 + 服务层 (main/lib/)
    │       ├── preload/       # IPC 上下文桥接
    │       └── renderer/      # React UI (Vite + Tailwind + Radix UI)
    ├── server/                # Web Agent 运行时（多租户）(v0.1.41)
    ├── web/                   # Web 前端 (v0.1.8)
    ├── executor/              # 隔离执行 worker（高危命令边界）(v0.1.2)
    └── subscription-service/  # 订阅与权益服务 (v0.1.0)
```

**包命名规范**：全仓库统一 `@gravitas/*` 作用域（shared / core / ui / context-store / electron / server / web / executor / subscription-service）；历史资料中的 `@proma/*` 为旧命名

**依赖管理**：package.json 中使用 `workspace:*` 引用内部包

### 包职责详解

#### @gravitas/shared (v0.2.160)
- **导出模块**：`./types`、`./config`、`./utils`、`./constants/permission-rules`
- **关键类型**：`AgentMessage`、`ChatMessage`、`Channel`、`PermissionRequest`、`PluginManifest`（types/ 下按域拆分：agent.ts 2000+ 行、plugin.ts、settings 等）
- **依赖**：无运行时依赖（仅 TypeScript）

#### @gravitas/core (v0.2.24)
- **导出模块**：`./providers`、`./highlight`、`./types`、`./utils`
- **关键功能**：Provider 适配器注册表、SSE 流读取（含空闲看门狗）、代码高亮（Shiki）
- **依赖**：`@gravitas/shared`、`shiki`
- **Peer 依赖**：`@anthropic-ai/claude-agent-sdk`、`@anthropic-ai/sdk`、`@modelcontextprotocol/sdk`

#### @gravitas/ui (v0.1.4)
- **关键组件**：共享 React UI 组件库（CodeBlock、MermaidBlock）
- **依赖**：`@gravitas/core`、`beautiful-mermaid`、`shiki`、Radix UI
- **Peer 依赖**：`react@^18.3.0`、`react-dom@^18.3.0`

#### @gravitas/context-store (v0.1.3)
- **职责**：本地上下文图存储（实体-边-事实 + CJK bigram 检索），详见下文「context-store 设计规范」

#### @gravitas/electron (v0.13.562)
- **职责**：Electron 桌面应用主体（主形态），集成所有包
- **关键依赖**：
  - `@larksuiteoapi/node-sdk` - 飞书集成
  - Radix UI、TipTap、Tailwind CSS
  - 文件解析：`pdf-parse`、`officeparser`、`word-extractor`

### 服务端 Web Agent 运行时（apps/server，@gravitas/server）

与桌面端并行的多租户 Web 运行时（P0–P5 基础能力已落地，详见 README「企业版与私有化部署」）：

- **运行时与隔离**：`runtime.ts` / `run-profile.ts` / `isolated-executor.ts`——高危命令经隔离执行边界（`apps/executor`），API 进程不直接起 Shell
- **MCP 服务端执行器**：`server-mcp-client.ts`（streamable HTTP / SSE 客户端，OAuth 刷新、结果截断）+ `server-mcp-tools.ts`（桥接为 AI SDK 工具）+ OAuth 流程 `server-mcp-oauth.ts`
- **认证体系**：JWT / OIDC / local-admin / none 多策略 + 会话存储（`jwt-auth.ts`、`oidc-*`、`auth-routes/`）
- **可观测**：`spans.ts` / `signals.ts` / `signal-scan.ts`——RuntimeSpan 存储适配为只读查询工具；`billing.ts` / `metrics.ts` / `recovery.ts` / `operations.ts` 负责计费、指标、崩溃恢复与运维
- **审计合规**：`audit.ts` / `audit-compliance.ts` / `audit-hashchain.ts`——追加式审计 + 哈希链防篡改
- **团队与调度**：`team-collaboration.ts` / `agent-registry(-api).ts`（成员互调与 Agent 注册表）、`server-scheduler.ts`（持久化调度）
- **微信开放平台**：`wechat-platform/`（authorization-service、component-token-service、callback、capability）
- **连接池 + 工具目录缓存**：`packages/shared/src/utils/agent-runtime-server-mcp-manager.ts`
  - 连接级复用（按 tenant/user/workspace/server，refCount 归零才 close）。
  - **工具目录缓存**（借鉴 OpenAI Codex #37970）：同「连接身份 + 条目指纹」命中时跳过 `listTools` 网络往返，TTL 默认 60s。
  - **指纹规则**：`none`/`bearer`（静态 token 入指纹）可缓存；**OAuth（authorization code / client credentials）返回 null、不缓存**，避免动态凭证/过期 token 泄漏。
  - `catalogCacheTtlMs=0` 可关闭目录缓存；`clearToolCatalogs()` 清目录（不动连接）。
- **重度懒连接**（`acquireServerMcpTools`）：任务不预先建连接；工具定义从目录缓存拿（命中 → 零连接），连接仅在真正调用工具时懒建（`ensureConnected` Map+Promise 缓存并发去重），同任务内复用，任务结束 `release()` 统一释放。
- **Egress 边界**：每次任务遍历所有启用的 HTTP MCP；stdio 只在隔离 worker（`executor`）运行。

## 常用命令

```bash
# 开发模式（推荐 - 自动启动 Vite + Electron + 热重载）
bun run dev

# 手动开发模式（调试时更稳定）
# 终端 1: cd apps/electron && bun run dev:vite
# 终端 2: cd apps/electron && bun run dev:electron

# 构建并运行
bun run electron:start

# 仅构建
bun run electron:build

# 类型检查（所有包）
bun run typecheck

# 单包类型检查
cd packages/core && bun run typecheck

# 测试（每文件独立进程，隔离 mock/全局环境）
bun run test

# 跨 worktree 本地验证（临时副本合并最新基线后验证，不改动当前工作区）
gravitas-verify --dir <worktree路径> --json

# 打包分发
cd apps/electron
bun run dist:mac      # macOS
bun run dist:win      # Windows
bun run dist:linux    # Linux
bun run dist:fast     # 当前架构快速打包
```

### Electron 构建脚本（`apps/electron/` 目录下）

```bash
bun run build:main        # esbuild → dist/main.cjs
bun run build:preload     # esbuild → dist/preload.cjs
bun run build:renderer    # Vite → dist/renderer/
bun run build:resources   # 复制 resources/ 到 dist/
bun run generate:icons    # 生成应用图标
```

## 运行时环境

使用 Bun 代替 Node.js/npm/pnpm：

- `bun install` 安装依赖，`bun run <script>` 运行脚本
- `bun test` 是 Bun 内置测试运行器（`import { test, expect } from "bun:test"`），本仓库只用于跑**单个测试文件**；全量必须用 `bun run test`（逐文件独立进程），裸跑全量会因跨文件 mock 污染出现 `Export named 'xxx' not found` 之类假失败
- 跨 worktree / 多 agent 本地验证统一工具 `gravitas-verify`（绝对路径 `/Users/chaihao/.local/bin/gravitas-verify`，PATH 中也可直接调用）：在 detached 临时 worktree 中合并基线（默认最新 `origin/main`，断网回退本地 main；`--base local` 纯用本地 main `/Users/chaihao/.codex/worktrees/main-synced/project`）后运行 lint、docs:check、typecheck 与自动挑选的相关测试（`--full-tests` 跑 CI 等价全量），不修改当前工作区与分支，支持本地未 push 提交并自动避开宿主包装 node 对 Electron 子进程的影响。默认纯验证；仅在明确允许本地合入时加 `--promote-local`（文件锁下 `--ff-only` 合入本地 main，main 已前进则拒绝），加 `--push` 才推远端；`--autofix-docs` 可在临时副本重生成文档事实并列出需补提交文件。`--json` 输出结构化结果，退出码 `0` 通过、`1` 检查/测试失败、`2` 冲突、`3` 验证过但合并/推送未完成、`64` 参数错误。
- Bun 自动加载 .env 文件（无需 dotenv）
- 优先使用 Bun 原生 API：`Bun.file` > `node:fs`，`Bun.$\`command\`` > `execa`

## 技术栈

| 层级 | 技术 | 版本 |
|------|------|------|
| **运行时** | Bun | 1.2.5+ |
| **语言** | TypeScript | 5.0.0+ |
| **桌面框架** | Electron | 39.5.1 |
| **前端框架** | React | 18.3.1 |
| **状态管理** | Jotai | 2.17.1 |
| **UI 组件** | Radix UI | 最新 |
| **样式** | Tailwind CSS | 3.4.17 |
| **富文本编辑器** | TipTap | 3.19.0 |
| **代码高亮** | Shiki | 3.22.0 |
| **Markdown** | React Markdown | 10.1.0 |
| **图表** | Beautiful Mermaid | 最新 |
| **数学公式** | KaTeX | 0.16+ |
| **构建工具** | Vite | 6.0.3 |
| **打包工具** | esbuild | 0.24.0+ |
| **分发工具** | Electron Builder | 25.1.8 |
| **Agent SDK** | @anthropic-ai/claude-agent-sdk | 0.3.143 |
| **飞书 SDK** | @larksuiteoapi/node-sdk | 最新 |

## 核心架构

### IPC 通信模式（最重要的架构模式）

类型定义 → 主进程处理 → Preload 桥接 → 渲染进程调用：

1. **类型 & 常量**：`@gravitas/shared` 定义 IPC 通道名称常量和请求/响应类型
2. **主进程处理**：`main/ipc.ts`（57KB）注册 `ipcMain.handle()` 处理器，调用 `main/lib/` 服务
3. **Preload 桥接**：`preload/index.ts` 通过 `contextBridge.exposeInMainWorld` 暴露类型安全的 API
4. **渲染进程**：通过 `window.electronAPI.*` 调用，Jotai atoms 中封装调用逻辑

添加新 IPC 通道时，需要同步修改这四个位置。

#### 主要 IPC 通道组

- `IPC_CHANNELS` - 基础通道（运行时、Git、环境）
- `CHANNEL_IPC_CHANNELS` - 渠道管理
- `CHAT_IPC_CHANNELS` - Chat 功能
- `AGENT_IPC_CHANNELS` - Agent 功能
- `ENVIRONMENT_IPC_CHANNELS` - 环境检查
- `PROXY_IPC_CHANNELS` - 代理设置
- `SYSTEM_PROMPT_IPC_CHANNELS` - 系统提示词
- `MEMORY_IPC_CHANNELS` - 记忆功能
- `CHAT_TOOL_IPC_CHANNELS` - Chat 工具
- `FEISHU_IPC_CHANNELS` - 飞书集成
- `GITHUB_RELEASE_IPC_CHANNELS` - GitHub 发布

### 主进程服务层（`main/lib/`）

#### 核心服务

| 服务 | 职责 |
|------|------|
| `agent-orchestrator.ts` | Agent 核心编排层（71KB）：并发守卫、渠道查找、环境变量构建、SDK 路径解析、消息持久化、事件流处理、错误处理、自动标题生成 |
| `agent-session-manager.ts` | Agent 会话管理：SDK 消息持久化、会话元数据 CRUD、JSONL 存储 |
| `agent-prompt-builder.ts` | Agent 系统提示词构建（18KB）：动态上下文构建、内置 Agent 构建、工作区上下文注入 |
| `agent-permission-service.ts` | Agent 权限管理：工具权限检查、权限模式管理 |
| `plugin-manager.ts` | 插件管理器：内置/第三方插件启停、`collectContributingTools()` 收集贡献给 Agent 的工具 |
| `plugins/computer-use-plugin.ts` | Computer Use 插件（`com.gravitas.computer-use`）：把桌面控制工具族以 `agent-tools` surface 贡献；`isSupported()=darwin`，`contributeTools()` 按宿主 `AppSettings.computerUse.{enabled,readOnlyOnly}` 分档裁剪；`isEnabled/setEnabled` 委托宿主配置 |
| `tool-registry.ts` | 核心工具注册：`createCoreTools()` 已不再硬编码 Computer Use，改由 `appendPluginTools()` 从插件收集（name 去重） |
| `agent-ask-user-service.ts` | Agent 用户交互：AskUser 请求处理 |
| `agent-exit-plan-service.ts` | Agent 退出计划服务 |
| `agent-workspace-manager.ts` | 工作区管理（16KB）：MCP Server 配置、Skills 配置、工作区 CRUD |
| `chat-service.ts` | Chat 流式调用编排（20KB）：Provider 适配器集成、消息持久化、AbortController |
| `conversation-manager.ts` | 对话管理（13KB）：对话 CRUD、JSONL 消息存储、置顶、上下文分割 |
| `channel-manager.ts` | 渠道管理（16KB）：渠道 CRUD、API Key AES-256-GCM 加密（safeStorage）、连接测试、模型获取 |

#### 集成服务

| 服务 | 职责 |
|------|------|
| `feishu-bridge.ts` | 飞书集成（68KB）：消息同步、任务通知、OAuth 认证 |
| `memory-service.ts` | 记忆管理：跨会话记忆存储与检索 |
| `memos-client.ts` | Memos 客户端：笔记服务集成 |

#### 工具与文件

| 服务 | 职责 |
|------|------|
| `chat-tools/` | Chat 工具实现目录：内置工具函数 |
| `workspace-watcher.ts` | 工作区文件监听：文件系统变化监控 |
| `chat-tools-watcher.ts` | Chat 工具监听：工具配置变化监控 |
| `attachment-service.ts` | 附件管理：存储/读取/删除、文件对话框 |
| `document-parser.ts` | 文档解析：PDF/Office/文本文件提取 |

#### Goal / 统计服务（借鉴 LoopX 控制平面）

| 服务 | 职责 |
|------|------|
| `goal-service.ts` | Goal 状态层：Goal CRUD、todos（所有权/声明）、用户门控、证据、配额（shouldRun/spendBudget）、会话绑定（惰性依赖 session-manager） |
| `turn-decision-service.ts` | Turn 前置路由决策：ready/wait_user_action/blocked/quota_exhausted/goal_terminated/replan/repair/no_goal；支持会话级配额 |
| `token-usage-service.ts` | Token 统计：按会话/轮/工具/Skill/MCP/模型聚合，`~/.gravitas/token-usage/` |
| `evidence-service.ts` | 从 token 记录解析结构化证据（decisions/validation/writeback/evidence），语义化摘要 |
| `handoff-budget.ts` | SubAgent 交接预算（16 行 / 1800 字符） |
| `chat-tools/goal-mcp.ts` | 注入 Goal 工具到 Agent（status/claim/complete/evidence/should_run） |

#### 系统服务

| 服务 | 职责 |
|------|------|
| `runtime-init.ts` | 运行时初始化：Shell 环境、Bun、Git 检测（`bun-finder.ts`、`git-detector.ts`、`shell-env.ts`） |
| `config-paths.ts` | 配置路径管理：`~/.gravitas/` 目录结构 |
| `user-profile-service.ts` | 用户档案持久化 |
| `settings-service.ts` | 应用设置持久化（主题等） |
| `updater/` | 自动更新：Electron Updater 集成 |

### AI Provider 适配器（`packages/core/src/providers/`）

基于适配器模式的多 Provider 支持，通过注册表统一管理：

#### 核心架构
- `ProviderAdapter` 接口：定义统一的 `sendMessage()` 流式方法
- `provider-registry.ts`：Provider 注册表，按 `providerId` 查找适配器
- `sse-reader.ts`：通用 SSE 流读取器（fetch + ReadableStream）

#### 支持的 Provider

| Provider | 适配器 | API 协议 | 特性 |
|----------|--------|----------|------|
| **Anthropic** | `anthropic-adapter.ts` | Messages API | extended_thinking、多模态 |
| **OpenAI** | `openai-adapter.ts` | Chat Completions | 标准 OpenAI 协议 |
| **DeepSeek** | `anthropic-adapter.ts` | Messages API | Anthropic 兼容 |
| **智谱 AI** | `openai-adapter.ts` | Chat Completions | OpenAI 兼容 |
| **MiniMax** | `anthropic-adapter.ts` | Messages API | Anthropic 兼容 |
| **豆包** | `openai-adapter.ts` | Chat Completions | OpenAI 兼容 |
| **通义千问** | `openai-adapter.ts` | Chat Completions | OpenAI 兼容 |
| **Google** | `google-adapter.ts` | Generative Language API | Gemini 系列 |
| **Custom** | `openai-adapter.ts` | Chat Completions | 自定义 OpenAI 兼容端点 |

#### 多模态支持
- **图片**：各 Provider 格式不同，适配器自动转换
- **文档**：提取文本后注入 `<file>` XML 标签

### Jotai 状态管理（`renderer/atoms/`）

| Atom 文件 | 管理的状态 |
|-----------|-----------|
| `chat-atoms.ts` | 对话列表、当前消息、流式状态（Map 结构支持多对话并行）、模型选择、上下文设置、并排模式、思考模式、待上传附件 |
| `agent-atoms.ts` | Agent 会话列表、当前会话、流式状态（`AgentStreamState`）、工作区选择、渠道选择、权限/AskUser 请求队列（按 sessionId Map） |
| `project-atoms.ts` | 项目管理：任务表 / 状态定义（按 projectId 隔离 Map）、看板列派生 atom、拖拽乐观移动与回滚 |
| 会话指示状态（`agent-atoms.ts` + `LeftSidebar`） | `SessionIndicatorStatus` = `idle/running/blocked/completed`。优先级 blocked>running>completed。侧边栏呼吸灯：running=蓝、blocked=橙、**completed=绿（会话完成且用户未查看）**。`unviewedCompletedSessionIdsAtom` 存"完成未查看"集合，点击/打开会话时由 `useOpenSession`/`useSyncActiveTabSideEffects` 清除，绿点随之消失。修改呼吸灯渲染时务必同时覆盖 completed，勿只看 running/blocked |
| `active-view.ts` | 主面板视图切换（'conversations' / 'settings'） |
| `app-mode.ts` | 应用模式（Chat / Agent） |
| `settings-tab.ts` | 设置面板当前标签页 |
| `theme.ts` | 主题模式（light / dark / system） |
| `user-profile.ts` | 用户档案（姓名 + 头像） |
| `updater.ts` | 自动更新状态（检查/下载/安装），优雅降级（updater 不可用时保持 idle） |

### 渲染进程组件架构（`renderer/components/`）

- **`app-shell/`**：三面板布局（LeftSidebar | NavigatorPanel | MainContentPanel），侧边栏含模式切换、置顶对话、日期分组列表、流式指示器
- **`chat/`**：聊天核心 — ChatView（消息加载/流式订阅）、ChatHeader（模型选择/上下文设置）、ChatInput（Tiptap 富文本编辑器）、ChatMessages（消息列表/自动滚动）、ParallelChatMessages（并排模式）
- **`agent/`**：Agent 模式 — AgentView（纯展示 + 交互，IPC 监听已提升到全局）、AgentHeader（渠道/模型选择）、AgentMessages（消息列表 + 工具活动）、ToolActivityItem（工具调用展示）、WorkspaceSelector（工作区切换）、PermissionBanner/AskUserBanner（权限/问答请求 UI）
- **`settings/`**：设置面板 — GeneralSettings（用户档案）、AppearanceSettings（主题）、ChannelSettings（渠道管理）、ChannelForm（Provider 配置）、AgentSettings（Agent 渠道/工作区/MCP）、McpServerForm（MCP 服务器配置）、AboutSettings（版本/更新）、FeishuSettings（飞书集成）；含 `primitives/` 可复用表单组件
- **`projects/kanban/`**：拖拽看板 — KanbanBoard（DndContext 编排+乐观更新+失败回滚）、KanbanColumn（WIP 展示）、TaskCard、KanbanColumnSettings（状态 CRUD）
- **`file-browser/`**：文件浏览器 — FileBrowser（工作区文件树浏览）
- **`ai-elements/`**：AI 展示组件 — Markdown 渲染、代码块、Mermaid 图、推理折叠、上下文分割线、富文本输入
- **`ui/`**：Radix UI 组件（现代化设计，CSS 变量主题）

### 全局 Hooks（`renderer/hooks/`）

| Hook | 职责 |
|------|------|
| `useGlobalAgentListeners` | 全局 Agent IPC 监听器，在 `main.tsx` 顶层挂载，使用 `useStore()` 直接操作 atoms。处理流式事件、完成/错误、标题更新、权限请求、AskUser 请求，永不随组件卸载销毁 |
| `useBackgroundTasks` | 后台任务管理（Agent/Shell 任务的增删改查），按 sessionId 隔离 |

### 渲染进程初始化组件（`renderer/main.tsx`）

| 组件 | 职责 |
|------|------|
| `ThemeInitializer` | 从主进程加载主题设置、监听系统主题变化、同步到 DOM |
| `AgentSettingsInitializer` | 加载 Agent 渠道/模型/工作区设置、订阅 MCP/文件变化事件 |
| `AgentListenersInitializer` | 挂载 `useGlobalAgentListeners`，全局 Agent IPC 监听 |
| `UpdaterInitializer` | 订阅主进程推送的自动更新状态变化事件 |

### 本地文件存储（`~/.gravitas/`）

```
~/.gravitas/
├── channels.json           # 渠道配置（API Key 经 safeStorage 加密）
├── conversations.json      # 对话索引（元数据，轻量）
├── conversations/          # 消息存储
│   └── {uuid}.jsonl        # 每对话一个 JSONL 文件，追加写入
├── agent-sessions.json     # Agent 会话索引
├── agent-sessions/         # Agent 会话消息存储
│   └── {uuid}.jsonl        # 每会话一个 JSONL 文件
├── agent-workspaces/       # Agent 工作区目录
│   └── {workspace-slug}/
│       ├── {session-id}/   # 会话工作目录
│       ├── workspace-files/# 工作区持久文件
│       ├── mcp.json        # MCP Server 配置
│       └── skills/         # Skills 配置目录
├── attachments/            # 附件文件
│   └── {conversationId}/
│       └── {uuid}.ext
├── user-profile.json       # 用户档案 { userName, avatar }
├── settings.json           # 应用设置 { themeMode }
└── sdk-config/             # Agent SDK 配置目录
    └── projects/           # SDK 项目配置
```

**关键设计**：
- JSON 配置 + JSONL 追加日志，无本地数据库，文件可移植
- Agent 工作区按 slug 隔离，每个会话独立目录
- MCP 配置和 Skills 按工作区管理

### 营销工作流资产（MAPro 提取）

从 ma-proma 提取的社交营销 Campaign 工作流（14 步）已落地为 PAA 可导入资产，**入口索引**见：
`project/.context/notes/ma-marketing-workflow-assets.md`

关键落地物：
- PAA 可导入模板：`~/.proma-mit/workflows/templates/template-ma-marketing.json`（16 节点，已过 DSL 校验）
- 提取包与流程定义：`~/.proma-mit/workflows/ma-marketing-workflow/`
- 工作区 `skills/` 现有 24 个 `ma-*` skill（含补建的 `ma-market-analysis`、`ma-creative-pilot`）

若修改模板/流程，注意 Definition 内严禁写入凭证，skill 引用以工作区名称为主。

## 构建工具

- **主进程/Preload**：esbuild (`--bundle --platform=node --format=cjs --external:electron --external:@anthropic-ai/claude-agent-sdk`)
- **渲染进程**：Vite + React 插件 + Tailwind CSS + HMR
- **开发热重载**：渲染进程 Vite HMR 即时生效；主进程/Preload 通过 electronmon 监听 dist 文件变化自动重启
- **打包分发**：electron-builder（配置见 `electron-builder.yml`）

### 重要：打包配置注意事项

**Agent SDK 打包要求（必须遵守）：**
- `@anthropic-ai/claude-agent-sdk` 必须使用 `--external` 参数排除在 esbuild 打包之外
- **0.2.113+ 架构变化**：SDK 主包已不再携带 JS CLI 入口（`cli.js`）和 `vendor/ripgrep/`，改为按平台分发 native binary（`claude` / `claude.exe`，单文件 214-252 MB），通过 `optionalDependencies` 安装到 `@anthropic-ai/claude-agent-sdk-{platform}-{arch}/` 子包
- `apps/electron/package.json` 必须显式声明当前 CI 矩阵覆盖的平台子包为 `optionalDependencies`（darwin-arm64 / darwin-x64 / win32-x64），否则 bun workspace 不会把它们链接到 `apps/electron/node_modules/`
- `electron-builder.yml` 的 `files` 配置要同时包含主包和所有平台子包：
  ```yaml
  files:
    - dist/**/*
    - package.json
    - node_modules/@anthropic-ai/claude-agent-sdk/**/*
    - node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/**/*
    - node_modules/@anthropic-ai/claude-agent-sdk-darwin-x64/**/*
    - node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/**/*
    - "!node_modules/@gravitas/**"
  ```
- SDK 主包和同级平台子包会被复制到 `app/node_modules/@anthropic-ai/`，Node.js 的模块解析能从 `app/dist/main.cjs` 找到
- `agent-orchestrator.ts` 中 `resolveSDKCliPath()` 解析到 SDK 主包入口后，沿 `..` 到 `@anthropic-ai/` 同级目录，再拼 `claude-agent-sdk-${platform}-${arch}/{claude|claude.exe}` 得到 binary 路径

**跨平台打包限制：**
- optionalDependencies 的平台子包由包管理器按 `os`/`cpu` 字段筛选：Apple Silicon runner 只会装 darwin-arm64，不会装 darwin-x64（cpu 不匹配）
- 因此当前 CI（macos-latest + windows-latest）**不支持在单个 macOS runner 上同时打 arm64 + x64 DMG**
- 若要发布 darwin-x64 版本，需要在 macos-13（x64 runner）单独跑一次构建
- Windows runner 默认 x64，打 win32-x64 正常

**不使用 extraResources 放 binary 的原因：**
- `extraResources` 会将文件复制到 `Contents/Resources/` 目录，路径与 node_modules 解析不一致
- 直接使用 `files` 配置让 Node.js 的模块解析能正确找到 SDK

**修改打包配置时的检查清单：**
1. ✅ 确认 SDK 在 esbuild 中使用 `--external` 参数
2. ✅ 确认 SDK 主包 + 所有目标平台子包都在 `files` 配置中
3. ✅ 确认 `apps/electron/package.json` 的 `optionalDependencies` 列出了所有目标平台子包
4. ✅ `bun install` 后验证 `apps/electron/node_modules/@anthropic-ai/claude-agent-sdk-{platform}-{arch}/` symlink 存在且 binary 可执行
5. ✅ 本地测试打包后的应用 Agent 功能（`CSC_IDENTITY_AUTO_DISCOVERY=false bun run dist:fast`）

**其他依赖的打包策略：**
- **原则**：只有 `electron` 和 `@anthropic-ai/claude-agent-sdk` 需要标记为 `--external`
- `electron`：由 Electron 运行时提供，必须 external
- `@anthropic-ai/claude-agent-sdk`：有特殊打包要求（含 214 MB native binary），必须 external + 在 files 中包含主包和平台子包
- **所有其他依赖**（如 `electron-updater`、`undici`、`chokidar` 等）：应该让 esbuild 打包进 `main.cjs`
  - ✅ 优点：避免遗漏子依赖，简化 electron-builder 配置
  - ❌ 如果标记为 external：必须在 `electron-builder.yml` 的 `files` 中手动列出所有子依赖
- **常见错误**：将普通 npm 包标记为 external 但忘记在 `files` 中包含，导致打包后找不到模块（如 `Cannot find module 'universalify'`）

## 代码风格

- 永远不要使用 `any` 类型 — 创建合适的 interface
- 对象类型优先使用 interface 而不是 type
- 尽可能使用 `import type` 进行仅类型导入
- 注释和日志采用中文，保留专业术语
- **路径别名**：`@/` → `apps/electron/src/renderer/`

## TypeScript 配置

- Module: `"Preserve"` + `"moduleResolution": "bundler"`
- JSX: `"react-jsx"`，严格模式启用，Target: ESNext
- 所有包 `"type": "module"`，导入时使用 `.ts` 扩展名

## 版本管理

提交代码时始终递增受影响包的 patch 版本（如 `0.1.18` → `0.1.19`），影响多个包则都要递增。

### 默认 Skills 版本契约（`apps/electron/default-skills/`）

修改任何 `default-skills/<skill>/` 内容时，**必须同步递增该 Skill `SKILL.md` frontmatter 的 `version` 字段**（patch +1）。

**为什么**：`seedDefaultSkills()` 与 `upgradeDefaultSkillsInWorkspaces()` 通过 semver 比较决定是否将 bundle 中的 Skill 同步到老用户的 `~/.gravitas/default-skills/` 与各工作区。**version 不变 = 老用户拿不到新内容**。

**早期实现曾用"无条件 cpSync"绕开这个约束**，但每次启动同步 4MB+ 文件会阻塞主进程导致启动卡顿，已恢复为 semver 比较（见 `config-paths.ts:seedDefaultSkills`、`agent-workspace-manager.ts:upgradeDefaultSkillsInWorkspaces`）。

**新增 Skill 不需要先注入 default-skills 目录的旧版本**——`upgradeDefaultSkillsInWorkspaces` 会通过"目标缺失即注入"路径让所有老工作区自动获得。

## Agent SDK 集成架构

基于 `@anthropic-ai/claude-agent-sdk@0.3.143` 实现 Agent 模式，与 Chat 模式并行。

### 核心流程

```
用户输入 → agent-orchestrator.ts (SDK 编排)
  ↓
SDK query() → SDKMessage 流
  ↓
convertSDKMessage() → AgentEvent[]
  ↓
webContents.send() → IPC 推送
  ↓
useGlobalAgentListeners (全局监听) → store.set(atoms)
  ↓
React UI 更新
```

### 关键组件

#### agent-orchestrator.ts（核心编排层，71KB）
- **并发守卫**：同一会话不允许并行请求
- **渠道管理**：查找渠道 + API Key 解密
- **环境构建**：环境变量 + SDK 路径解析
- **消息持久化**：SDK 消息存储到 JSONL
- **事件流处理**：文本累积 + 工具调用解析
- **错误处理**：SDK 错误映射 + 重试逻辑
- **自动标题**：首次对话自动生成标题

#### agent-prompt-builder.ts（提示词构建，18KB）
- **系统提示词生成**：基于工作区配置
- **动态上下文构建**：注入工作区信息
- **内置 Agent 构建**：预定义 Agent 配置

#### agent-permission-service.ts（权限管理）
- **工具权限检查**：基于权限规则
- **权限模式管理**：safe / ask / allow-all

### 关键设计

- **SDK 调用**：`sdk.query({ prompt, options: { apiKey, model, permissionMode, cwd, abortController } })`
- **事件转换**：`convertSDKMessage()`（`@gravitas/shared`）将 SDK 原始消息转为统一的 `AgentEvent` 类型
- **工具匹配**：`packages/shared/src/agent/tool-matching.ts` — 无状态 `ToolIndex` + `extractToolStarts` / `extractToolResults` 解析工具调用
- **状态管理**：`applyAgentEvent()` 纯函数更新 `AgentStreamState`，支持流式增量更新
- **全局 IPC 监听**：`useGlobalAgentListeners`（`renderer/hooks/`）在 `main.tsx` 顶层挂载，通过 `useStore()` 直接操作 atoms，永不销毁。确保页面切换（如设置页）时流式输出、权限请求不丢失
- **权限请求排队**：权限/AskUser 请求按 sessionId 入队到 Map atoms（`allPendingPermissionRequestsAtom` / `allPendingAskUserRequestsAtom`），不区分当前/后台会话，SDK Promise 等待用户回来响应
- **工作区隔离**：每个工作区独立的 MCP Server 配置和 cwd，Agent 会话按工作区过滤

### Agent 消息时间戳（`_createdAt`）持久化约定

- UI 通过 `SDKMessageRenderer.extractMeta()` 读取消息的 `_createdAt` 字段显示"对话发生时间"；该字段缺失则 `time` 为 `undefined`，头部时间不显示。
- Pi Runtime 产出的消息（user + assistant/tool）不携带时间，必须在持久化时补 `_createdAt`。缺这条会导致**历史消息不显示时间，仅最新一轮有时间**。
- 关键点：
  - `agent-orchestrator.ts` 的 **Pi Runtime 分支**（`accumulatedMessages` 循环）在 `emit`/`append` 前给每条消息补 `_createdAt = Date.now()`；**Pi 分支不经过 `persistSDKMessages`**（后者只在 claude/ai-sdk 分支/resume fallback 调用），这是历史缺时间的根因。
  - 用户消息（Pi 分支 `sendMessage` 前端）立即 `appendSDKMessages` 持久化时也需带 `_createdAt`。
  - claude/ai-sdk 分支及各类错误消息已带 `_createdAt`，无需改。
  - 渲染层 `useGlobalAgentListeners` 对实时 `sdk_message` 只在 `_createdAt` 缺失时补 `Date.now()`，若持久化端已补真实值则不会被覆盖。
- **历史存量（磁盘 JSONL 中无 `_createdAt` 的旧消息）不在持久化时回填**（用户决策：仅新消息带真实时间，存量暂不显示）。

### Stream 静默挂起看门狗（流空闲超时）

**问题背景**：Gravitas(Pi Runtime) 的「经常断」主因是**静默挂起**——SSE 流中途既无数据也不报错、连接未断，`reader.read()`/`session.prompt()` 永久 pending，日志只表现为「会话开始后长时间无完成」，无 error、无断流重试。旧代码只有「抛出异常才触发」的断流重试，对挂起无效。

**修复（两处，2016-08-24）**：
1. `packages/core/src/providers/sse-reader.ts` 的 `streamSSE` 新增 `idleTimeoutMs` 选项（默认 120s，0=禁用）。对每次 `reader.read()` 用 `readWithIdleGuard` + Promise.race 单独计时；超时抛 `SSE 流空闲超时...stream ended without data`（AbortError，命中 `isTransientNetworkError`）→ 上层 `withRetry` 重试。覆盖所有 streamSSE 调用方（provider-agnostic / chat-service / vision-relay / context-compaction）。外部 abort（用户中断）用 `idleTimedOut` 标志区分并原样抛出。
2. `apps/electron/src/main/lib/adapters/pi-agent-adapter.ts`：`session.prompt()` 用 `promptWithIdleWatchdog` 轮询 `lastActivityAt`（subscribe 事件刷新），120s 无活动 → `session.abort()` + 抛同款可重试错误，交 `retryablePromptChain`(3 次) 重试。

**要点**：
- 时间戳消息若是 AbortError 且由看门狗超时触发才吞并统一抛；外部 abort 必须原样传给上层处理「操作已中止」。
- 看门狗在新一轮 prompt/read 开始时重置时钟，避免沿用旧时间戳立即误判。
- 改这两处需跑 `packages/core` 的 `sse-reader.test.ts`（含挂起/正常/禁用用例）且 `apps/electron` typecheck。

### SDK 版本升级注意事项

**`@anthropic-ai/claude-agent-sdk` 0.2.113+ `options.env` 语义为"替换"**

- SDK 将 `options.env` **替换** 传递给子进程（0.2.111/0.2.112 短暂改为叠加，0.2.113 恢复替换）
- 如果传 `env` 时只给 `ANTHROPIC_*` 相关变量，子进程会丢失 `PATH` / `HOME` / `SHELL` 等关键变量，导致 SDK 调用 `npx` / `git` 等命令失败
- **正确做法**：`agent-orchestrator.ts` 的 `buildSdkEnv()` 末尾显式 `{ ...cleanEnv, ...customEnv }` 合并 `process.env`，再剥离不希望泄漏的 `ANTHROPIC_*` 变量
- **修改 `buildSdkEnv()` 时的检查清单**：
  1. ✅ 基于 `process.env` 合并，保证 PATH / HOME / SHELL 等继承到子进程
  2. ✅ 过滤掉不希望泄漏的 `ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_CUSTOM_HEADERS`、`ANTHROPIC_MODEL` 等
  3. ✅ 新增的 SDK 识别的环境变量必须显式加入 `sdkEnv`
- 若未来升级到后续大版本导致语义再次变化，需重新评估本加固逻辑

**关键 Breaking Changes（升级参考）**：
- `0.2.91`: `sandbox.failIfUnavailable` 默认从 `false` 变为 `true`（目前项目未使用 sandbox 选项）
- `0.2.111`: `options.env` 从"替换"变为"叠加"
- `0.2.113`:
  - `options.env` 回退为"替换"
  - **SDK 包结构重构**：删除 `cli.js`，改为平台 native binary（通过 `@anthropic-ai/claude-agent-sdk-{platform}-{arch}` optionalDependency 分发），ripgrep 编译进 binary
  - 详见上方"打包配置注意事项"段落
- `0.2.120`: `query()` 省略 `settingSources` 时默认加载所有来源（Proma 已显式传 `['user', 'project']`，不受影响）
- `0.3.142`: SDK/headless 默认使用 Task 工具（`TaskCreate` / `TaskUpdate` / `TaskGet` / `TaskList`）替代已废弃的 `TodoWrite`；MCP server 默认后台连接，慢连接会在 `init` 中呈现 `pending`
- `0.3.143`: `@anthropic-ai/sdk` 与 `@modelcontextprotocol/sdk` 改为 peerDependencies；bun/npm/pnpm 会自动安装

### 共享类型（`@gravitas/shared`）

- `AgentEvent`：Agent 事件（text / tool_start / tool_result / done / error）
- `AgentSessionMeta`：会话元数据（id / title / channelId / workspaceId）
- `AgentMessage`：持久化消息（role + content blocks）
- `AgentSendInput`：发送请求输入
- `AGENT_IPC_CHANNELS`：Agent 相关 IPC 通道常量
- `WorkspaceCapabilities`：工作区能力（MCP Server 列表 + Skills 列表）

## 创作参考

遵循 [craft-agents-oss](https://github.com/craftship/craft-agents-oss) 的模式：

- **会话管理**：收件箱/归档工作流
- **权限模式**：safe / ask / allow-all
- **Agent SDK**：@anthropic-ai/claude-agent-sdk（[v1 文档](https://platform.claude.com/docs/en/agent-sdk/typescript)、[v2 文档](https://platform.claude.com/docs/en/agent-sdk/typescript-v2-preview)）
- **MCP 集成**：Model Context Protocol 用于外部数据源
- **凭证存储**：AES-256-GCM 加密
- **配置位置**：`~/.gravitas/`

## 核心特性

### 已实现功能

- ✅ **多 Provider 支持**：Anthropic、OpenAI、DeepSeek、Kimi、智谱、MiniMax、豆包、通义千问、Google、自定义端点
- ✅ **Agent SDK 集成**：基于 Claude Agent SDK 的完整 Agent 模式
- ✅ **飞书集成**：消息同步、任务通知、OAuth 认证（68KB 核心服务）
- ✅ **工作区管理**：多工作区隔离、MCP Server 配置、Skills 管理
- ✅ **权限系统**：工具权限检查、用户确认流程
- ✅ **记忆系统**：跨会话记忆存储与检索
- ✅ **自动更新**：Electron Updater 集成
- ✅ **代理支持**：系统代理检测与配置
- ✅ **文档解析**：PDF、Office、文本文件提取
- ✅ **多模态支持**：图片、文档附件
- ✅ **Chat 工具**：内置工具系统 + 动态加载
- ✅ **Goal 状态层（借鉴 LoopX）**：长生命周期目标跨会话追踪，含 todos（所有权/声明）、用户门控（gate）、证据、配额；Goal 可绑定会话，会话完成自动沉淀证据
- ✅ **Token 统计**：按会话/轮次/工具/Skill/MCP/模型维度统计 token 消耗（`~/.gravitas/token-usage/`）
- ✅ **项目状态分组与拖拽看板（借鉴 Plane）**：每项目独立 task_statuses 表（预置六态沿用旧字符串 id，历史数据零迁移，存量项目打开时幂等补种），跨状态逻辑只认六个语义组；@dnd-kit 拖拽一次落库改状态+顺序（中点法+重编号兜底），失败回滚提示；飞书/钉钉按语义组双向映射，回声抑制+排序不推外部
- ✅ **Turn 决策层**：Agent 每轮前置路由判断（ready/wait/blocked/quota/goal_terminated/replan/repair），自动化不可推进时硬阻断
- ✅ **SubAgent 交接预算**：SubAgent 交接文本限 16 行/1800 字符，超限自动压缩
- ✅ **运行记录**：Agent/Workflow/Automation 统一运行记录（Run Center，支持按成员归属过滤与导出）
- ✅ **Pi Runtime 为主力**：默认 runtime（模型注册 `pi-model-registry`、请求预算门 `pi-request-budget-gate`、工具桥 `pi-tool-bridge`、流控 `pi-streaming-control`）；**Claude/Gravitas Runtime 已软下线**（停止新建与切入，保留历史会话）
- ✅ **AgentIC OS 团队协作（v0.11.x 主线）**：飞书/钉钉成员同步（真人↔AI 员工↔Bot 双向映射）、统一成员视图、团队收件箱 Mailbox、团队 Skills 目录与 Profile、Todo 事件流化、Context Hub / Work Graph、成功输出转资产提案、凭据统一治理 + 审批门、Bridge 远程触发（/workflow、/proactive）、成员互调协议与多租户精细化
- ✅ **Project Pilot 执行控制面**：授权 grant（预检 + 影响面预览 + 发行指纹）、预算台账与 per-request 停止阈值、暂停/恢复/恢复重放、终局门禁、不可变运行回执、未验证停止升级人工对账（详见 docs/plans/2026-09-26-project-pilot/ledger.md）
- ✅ **AI 员工能力体系**：能力账本（ledger / transfer / migration / conflict / alerts）、评测门（evaluation-gate）、canary 灰度、observation、sample-scan
- ✅ **评测与自演化（eval）**：eval-service / runner / scheduler / builder / judge / self-evolver / benchmark-store / trace-writer；生成→评测→held-out→基准库闭环，接真实渠道与 sub-agent
- ✅ **插件体系**：内置插件（dynamic-island、computer-use、marketing、new-media、academic、outbound-sourcing）+ 多种贡献面（agent-tools / agent-skills / contribute-prompts / overlay / settings）；Marketplace 走 Claude plugin marketplace 规范（known_marketplaces + installed_plugins）
- ✅ **日历管家 / 主动式 Agent**：calendar（events/tasks JSONL）、proactive 动作可回放与自动审计

### 架构亮点

- **并发守卫**：同一会话防止并行请求冲突
- **全局监听**：Agent IPC 监听器永不销毁，确保后台会话不丢失
- **权限排队**：按 sessionId 隔离权限请求，支持多会话并行
- **文件监听**：工作区文件、MCP 配置、Chat 工具实时监控
- **事件流处理**：SDK 消息流式转换与累积
- **错误映射**：SDK 错误统一转换为应用错误

### 协作子会话（collaboration delegation）关键踩坑

- **工具注入判定**（`pi-agent-adapter.ts` / `agent-orchestrator.ts`）：
  `collaborationAvailable = !!collabWs && !!input.channelId && !isDelegationSession`。
  三个条件任意不满足则 collaboration 工具不注入，模型永远看不到 `mcp__collaboration__*`。
- **`runPiAgent` 必须把 `channelId` 传给 PiAgentQueryOptions**——构建 queryOptions 时遗漏
  channelId 会导致 `input.channelId` 恒为 undefined，collaborationAvailable=false 且委派子会话
  无 channelId，子会话 headless Pi runtime 无法初始化模型，表现为"子任务创建成功但一直 running 无输出"（git `70319ed`）。
- **modelId 兜底链**：`startDelegation` 的 `effectiveModelId` 依次取 `args.modelId → ctx.modelId → parent?.modelId`，
  再取不到会显式 throw（不静默创建无模型子会话）。配合 `createAgentSession` 内部兜底
  `getSettings().agentModelId` + orchestrator 运行时把解析出的 modelId 回写会话元数据（git `eab9ab1`/`2c7239b`）。
  会话元数据 modelId 缺失会导致协作子会话无法运行。
- **子会话只有 1 行 JSONL + status 卡 running = headless 未真正启动模型**；排查顺序：
  是否 `input.channelId` undefined（→ 注入失败）、模型是否可注册、provider 是否兼容 Pi runtime。
- **委派配额只能有一个占用点，严禁"外层收口 + 内层开始"双重 assert 计数**（回归坑）：
  `startDelegation` 内 `assertCanCreateDelegation(ctx,1)`（`rootDelegationCount` 逐条 +1）已是唯一配额闸；
  各入口（`delegate_agent`/`delegate_agents`/前端 `createCollaborationDelegations`）若在调用
  `startDelegation` 前**又各自** `assertCanCreateDelegation(ctx[,N])`，会导致每个委派被计入 2 次，
  `MAX_TOTAL_DELEGATIONS_PER_ROOT=16` 实际只建约 8 个，且批量(外层先占 N)会因越界整批失败、
  配额占满后该根会话**后续再也无法委派（功能锁死）**。修复：外层改成只解析父会话的
  `resolveParentForDelegation(ctx)`（校验层级、不占配额），配额统一由 `startDelegation` 内单点累加。
  排查「某根会话委派到一定数量就抛上限」时先查是否多入口重复 `assertCanCreateDelegation`。
- **`agent_executions` 表签名坑：主键 `id` 是 executionId，任务关联字段是 `entityId`，二者不是一回事**。
  `store.getAgentExecution(id)` 按主键 `id`(executionId) 查；若以任务 id 传入会查不到（静默 null）。
  `updateTodoStatus`/`queryTodoStatus` 等按任务语义查询执行时，应改用
  `store.listAgentExecutionsByEntity('task', taskId)` 取最近一条非终态，而非 `getAgentExecution(taskId)`。
  凡看到「按 task 查 execution 却恒 null / 取消执行无效」，先确认是否把 taskId 当 executionId 用了。

### context-store（packages/context-store）设计规范

**定位**：本地优先的上下文图存储，为 Agent 运行时提供实体-关系-事实三元组 + 全文检索能力。

**借鉴 mycontext 的核心设计**：
- **双判据迁移校验**：`schemaChecksum`（剥注释/规范化空白）+ `rawChecksum`（原文）。
  三级判据：`current` → `legacy` → `mismatch`（报错）。注释/缩进变更不再导致迁移失败。
- **词法扫描剥注释**：状态机处理 `'...'`、`"..."`、`[...]` 三种引号上下文，避免字符串字面量内的 `--` 被误删。
- **显式事务**：`withTransaction<T>(db, fn)` 统一原子性写入。
- **Repository 模式**：按领域拆分 Entity/Edge/Fact/Search Repository，store.ts 委托给 Repository，同时保持顶层 API 向后兼容。
- **两档词元召回**（Phase 2）：
  - CJK bigram 分词：「沙箱环境」→ `沙 沙箱 箱 环境 境`
  - 严格档：全部 token AND（含 bigram）
  - 放宽档：去掉 CJK bigram，只留单字 + ASCII 词
  - 策略：严格档优先，0 结果时才跑放宽档 —— 解决换词序搜不到的问题
- **RRF 多路融合**：`fuseRrf(lists)` 用排名代替分数，天然偏好多路认可的结果。
- **存储引擎**：sql.js（零 native 依赖，WASM/内存+文件导出模式）

**接入 Proma 运行时**：
- **ContextStoreService**（`apps/electron/src/main/lib/context-store-service.ts`）：
  - 按工作区管理 store 实例（`~/.gravitas/context-store/{key}/context-store.db`）
  - 自动索引：Pi Runtime 的 `accumulatedMessages` 持久化后自动写入 context-store
  - DynamicContext 注入：每条用户消息前自动召回相关上下文，格式化为 `<recalled_context>` 注入 prompt
  - `local_context_recall` MCP 工具（`local_context` server）：Agent 可主动召回当前工作区历史（仿 injectMemoryTools，受 enabled + 工作区限制）
  - 设置面板 UI：`LocalContextStoreSettings.tsx`（位于 ToolSettings，云端记忆下方）提供开关
- **配置**：`settings.ts` 新增 `localContextStore?: { enabled: boolean }`，默认启用

**API 契约**：
- `openContextStore(options?) → Promise<ContextStoreHandle>`
- 顶层 API：`upsertEntity`/`getEntity`/`listEntities`/`link`/`unlink`/`getRelated`/`upsertFact`/`getFacts`/`searchFullText`/`recall`/`deleteEntity`
- Repository 访问点：`handle.entities` / `handle.edges` / `handle.facts` / `handle.search`
- Retrieval：`tokenize(text)` / `toQueryTokenTiers(query)` / `fuseRrf(lists)`

**关键文件**：
- `src/migration-checksum.ts`：双判据 checksum
- `src/migrations.ts`：迁移执行 + 三级校验
- `src/tx.ts`：事务包装
- `src/repositories/*.ts`：领域 Repository
- `src/retrieval/tokenizer.ts`：CJK bigram 分词 + 两档词元
- `src/retrieval/fuse.ts`：RRF 多路融合
- `apps/electron/src/main/lib/context-store-service.ts`：Proma 运行时接入层

### AI 员工执行护栏（Agent 闭环第二批）

- **任务级 token 配额**：tasks.token_budget（可选，NULL 不限）；心跳扫描每轮对 running 执行查 token-usage（按 execution.sessionId 聚合），超限 → stopRegisteredAgent 中止 + execution failed + 任务 paused【AI 配额超限】。
- **卡点即elicitation**：agent 摘要命中 detectAgentBlocker（无法完成/卡在/需要您确认/权限不足等）→ execution stale + 任务 paused【AI 卡点待决策】+ 活动流 agent_blocked——待人决策而非失败。
- **乐观锁**：updateTask 支持 expectedUpdatedAt（不传则不启用，兼容既有调用方）；看板 MCP project_move_task 的 expectedUpdatedAt 参数走同语义，agent 基于旧版本操作会被拒绝并引导重看看板。
- **护栏外推通知**：卡点待决策/配额超限经 notifyAgentGuardrail 推钉钉群机器人（未配置 webhook 静默跳过，通知失败不影响护栏主流程）。
- **AI 成本面板**：GET_PROJECT_AI_COST 按项目聚合 agent 执行的 token/费用（按员工分组 + 超限任务清单），ProjectDetail「AI 成本」tab 60s 轮询；GET_TASK_TOKEN_USAGE 按任务聚合（区分进行中会话）。

### 项目状态分组与拖拽排序关键约定（第一批改造）

- **task_statuses 表**：每项目一组状态定义（预置六态沿用旧字符串 id：draft/pending/in_progress/paused/completed/cancelled，历史数据零迁移）；跨状态逻辑（完成判断/WIP/燃尽/外部同步）只认语义组，抽在 `task-status-logic.ts` 纯函数，同步层经 `task-status-store-bridge.ts` 取用。
- **tasks.sort_order**：REAL 列，回填 -created_at（保持"最新在前"）；拖拽用 `reorderTask(taskId, { afterTaskId?, beforeTaskId?, newStatusId? })`，中点法一次只写一行，间隙耗尽整列重编号（`task-reorder-logic.ts`）。跨列移动内部走 updateTask，DoD/完成语义自动生效。
- **sql.js 循环写入陷阱**：bun test 分支 SqlJsStmt 每次 run 后 free 语句，循环内必须逐次 prepare，否则抛 "Statement closed"（生产 better-sqlite3 无此问题）。见 skill `sqljs-statement-closed`。
- **外部同步语义**：推方向 provider 只收 `isCompleted: boolean`（组语义二值）；`onTaskChange` 第三参携带 `{ changedFields, source }`——source=external-sync 不回推（回声抑制）、仅 sortOrder/externalSync.* 变化不推外部（拖拽降噪）；拉方向外部"未完成"仅在本地已处完成组时回退默认状态，绝不覆盖 in_progress/paused。轮询变化经 `POLL_STATUS_CHANGED` 推前端（main.tsx 全局监听写入 `pollStatusChangedAtom`，ProjectDetail 按 projectId 消费刷新）。
- **draft 组进出规则**：updateTask 禁止普通路径进出 draft 组（草稿只能经 confirmTaskDraft/rejectTaskDraft 流转，防止绕过确认闭环）；confirmTaskDraft 内部直写 SQL 不走 updateTask 校验。拖拽邻居契约：after/before 两个邻居分别定位（任一命中即采用，全缺失回退列尾），前端按指针相对悬停卡片中线决定插前/插后。
- **AI 员工交付闸门（Agent 闭环第一批）**：Agent 完成任务一律落 draft 组待人确认（writebackExecutionResult 统一走此闸门，headless 与 Workflow 两路都覆盖），不得直接 completed；confirmTaskDraft 后才进工作流。派发闸门只收 pending/in_progress，draft 交付不会触发再派发死循环。
- **看板 MCP 工具（proma_project_board）**：AI 员工执行会话注入 project_board_view / project_move_task / project_deliver_task 三工具；授权范围 = execution.sessionId 反查任务的 projectId（非执行会话不可用）；写入与人工走同一 updateTask/reorderTask 路径，draft 规则/DoD/活动流自动生效。TaskCard 对 agent 指派任务展示 AgentExecutionBadge（15s 心跳轮询兜底）。
- **甘特图与流动指标同口径**：跨状态逻辑全部按语义组（GanttView 超期/条色经 `ganttBarColor()` 纯函数，flow-metrics WIP/完成同源）；查询索引 `idx_tasks_project_sort(project_id, sort_order)` 必须保留。

### 飞书 Task v2 同步 Todo 关键踩坑

- **创建任务的执行者字段是 `members`，不是 `assignee`**。Task v2 创建任务 `POST /open-apis/task/v2/tasks`
  请求体用 `members: [{ id, role: 'assignee' }]` 设置负责人。若误用顶级 `assignee:{id,type}`，
  飞书静默忽略 → 任务创建成功（返回 task.guid）但**无执行者**，不出现在任何人的飞书 Todo「我的任务」里
  （git `17c1ee5`）。
- **open_id 需配 `?user_id_type=open_id`**：用户映射的 `feishuUserId` 是 open_id（`ou_` 开头），
  创建任务路径需带 `user_id_type=open_id`，否则飞书按默认 user_id 解析可能无法匹配成员。
- **实现位置**：`feishu-todo-provider.ts` 的 `createTodo`；同步链路 `project-sync-service.ts` 的
  `syncTaskToExternal` 会先查用户映射（`paaUserId → feishuUserId`），缺映射或缺 assignee 会返回失败。
- **Task v2 更新状态**：PATCH 需用 `{ task: {...}, update_fields: [...] }` 包裹（防 1470400 `Invalid Param 'task'`）；
  `completed` 走 `POST .../complete`；恢复未完成用 `{ task: {}, update_fields: ['completed_at'] }`。

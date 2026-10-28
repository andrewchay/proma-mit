# AGENTS.md

This file provides guidance to Codex (Codex.ai/code) when working with code in this repository.

**重要提示：**
- 当功能发生变化时，请保持此文件和 `README.md` 同步更新。请更新文档以反映当前状态，但是需要经过我的允许后再修改。
- 所有的注释和日志优先采用中文，保留必要的专业术语部分。
- 所有的依赖包的安装都要先进行搜索，综合判断依赖采用的版本，而不是默认采用某个版本。
- 状态管理上我们全部采用 Jotai 来实现。
- 这是个开源项目，本地存储优先，善用配置文件优于大部分默认采用 localstorage，新增配置优先 JSON/JSONL；已有项目、营销与 Campaign 的 SQLite 数据继续兼容维护，Context Store 为可重建索引。不得无迁移方案替换权威数据。
- 保证充分的组件化以及人类的可读性，每次完成改动后都要思考这一点，运行@code-simplifier 来简化优化代码，保持简单直接不过渡设计的风格。
- 在 UI 设计上采用更现代的方案，UI 组件推荐采用 ShadcnUI，在合适的情况下，用卡片和阴影取代边框，用符合主题的饱满色彩，设置界面要设置背景，为未来做不同主题留下空间。
- 采用 BDD 行为驱动开发的方案。

## 项目概况

- 项目根目录：`/Users/chaihao/.proma/agent-workspaces/proma-mit/project`
- 应用身份：**Gravitas**（Bundle ID `com.gravitas.app`，配置目录 `~/.gravitas/`；2026-08 由 `proma-mit`/`com.proma.mit`/`~/.proma-mit/` 全面更名而来）
- 包名 scope：`@gravitas/*`（由 `@proma/*` 更名）
- 本地官方上游参考：`~/LLM/Proma`（可借鉴其灵动岛/额度/规划等成熟实现）
- 本机不应同时安装多个 Gravitas 版本（避免数据/实例冲突）
- **开源协议：BSL 1.1**（Business Source License 1.1，见根目录 `LICENSE`）。不再使用 Apache-2.0 OR MIT 双许可。品牌名为 **Gravitas**（前称 Proma）。Change Date = 2030-06-22，Change License = Apache-2.0（转换参考见 `LICENSE-APACHE`）。**Licensor = Andrew Chai**（© 2026 Andrew Chai）；Additional Use Grant 生产规模阈值 = **10 最终用户**。**衍生声明**：本项目 fork 自上游 Proma 的 Apache-2.0 OR MIT 双许可阶段（2026-01，v0.10.x），原始上游 MIT 版权与许可完整保留于根目录 `LICENSE-PROMA-MIT`（© Erlich Liu / 2024-2026）。勿把衍生关系写成“纯 MIT”；上游 2026-05-25 后转 AGPL，AGPL 时期同步资产需单独核验来源。各 package.json license 字段统一为 `BUSL-1.1`。

## 硬规则

### 测试隔离（必须遵守）
- 任何会创建 Agent 工作区/会话/写配置的测试**必须**隔离，二选一：
  1. `process.env.PROMA_TEST_CONFIG_DIR = 临时目录`（推荐，config-paths 已支持）
  2. `mock.module('os', () => ({ homedir: () => 临时目录 }))`
- 禁止测试写入 `~/.gravitas/`（真实配置目录）
- 测试后务必 `rmSync(临时目录)` 并 `delete process.env.PROMA_TEST_CONFIG_DIR`
- 全量测试后检查：`~/.gravitas/agent-workspaces/` 不应出现新目录

### 原生模块
- `island.node` / `computer_use.node` 是编译产物，**不提交 git**（源码 .mm 才跟踪）
- 原生模块构建：`bun run build:dynamic-island` / `build:computer-use-helper`
- 修改 .mm 后必须重编译，且确认 `dist/resources/...` 与打包产物同步（此前因 dist 旧产物导致「测试没反应」）

### 打包
- 打包前必须完整 `bun run build`（含 renderer），避免旧 UI 产物
- 灵动岛资源在 `Resources/dynamic-island/`（electron-builder extraResources）

### Agent 网页工具路由（硬约束）
- 绝大多数网页信息需求（天气、新闻、资料、价格等）默认走 `WebSearch` / `WebFetch`，**不要为查询信息开启 Web Bridge**
- `WebBridge*` 仅用于用户明确要求爬取特定网站或代为操作浏览器（点击/填表/下单/登录等有状态操作），且必须先征求用户同意（导航/点击/输入触发权限确认）
- Agent runtime 的网页工具注册在 `createCoreTools()`（tool-registry.ts）：`WebSearch`/`WebFetch` 与 `WebBridge*`/`ComputerUse*` 并存；Pi runtime 经 `pi-tool-bridge.ts` 显式注册 WebSearch/WebFetch
- `WebSearch` 支持双后端（web-search-tool.ts）：Tavily（默认，key=`apiKey`）与 MetaSo（`metasoApiKey`，Bearer 认证，POST https://metaso.cn/api/v1/search）；`provider: 'metaso'` 可显式切换，只配 metasoApiKey 时自动用 MetaSo；凭据复用 `~/.proma/chat-tools.json` 的 `web-search`
- Pi 的 `systemPromptOverride`（pi-agent-adapter.ts）与 AI SDK 的 `AUTOMATION_TOOL_GUIDE`（agent-runtime/prompt-builder.ts）必须保持同一路由语义；只改提示词不够，工具必须在列表中
- Agent 记忆工具：`RecallMemory`（只读，SAFE_TOOLS 免审批）与 `AddMemory`（写，走审批）已注册进 `createCoreTools()`，Pi 经 `pi-tool-bridge.ts`（`memory: true`）；凭据复用 `~/.proma/memory.json`；所有 runtime 的 system prompt 均含记忆指引（AUTOMATION_TOOL_GUIDE / Pi systemPromptOverride 同步维护）
- 网络请求统一走代理：WebSearch/WebFetch/memos-client 用 `getFetchFn(getEffectiveProxyUrl())`；Pi 模型经 `pi-model-registry.ts` 的 `ModelRuntime.create({ env: { HTTPS_PROXY, HTTP_PROXY } })` 跟随代理设置

### 记忆维护方案
- 长期协作记忆目录：`/Users/chaihao/.proma/agent-workspaces/proma-mit/memory`；必需索引：`memory/MEMORY.md`
- 全局用户画像（跨项目共享）：`/Users/chaihao/.proma/memory/user_profile.md`
- 项目级偏好覆盖：`memory/project-preferences.md`（仅当前项目覆盖全局偏好）
- 只有稳定、会复用的偏好、纠错与决策理由才写入；每条标注来源、scope、verifiedAt，阶段性状态另标 validUntil 并在到期后复查；被替代条目保留替代关系与可恢复历史，不直接删除
- 记忆是可修订的用户资料，不覆盖本轮明确指令与安全规则

## 项目概述

Gravitas 是基于 Proma 演进的通用 AI Agent 工作台，采用 Electron 桌面应用架构。

## Monorepo 结构

Bun workspace monorepo：

```
gravitas/
├── packages/
│   ├── shared/     # 共享类型、IPC 通道常量、配置、工具函数 (v0.2.19)
│   ├── core/       # AI Provider 适配器、代码高亮服务 (v0.2.24)
│   └── ui/         # 共享 UI 组件 (CodeBlock, MermaidBlock) (v0.1.4)
└── apps/
    └── electron/   # Electron 桌面应用 (v0.12.93)
        └── src/
            ├── main/       # 主进程 + 服务层 (main/lib/)
            ├── preload/    # IPC 上下文桥接
            └── renderer/   # React UI (Vite + Tailwind + Radix UI)
```

**包命名规范**：`@gravitas/*` 作用域（`@gravitas/core`、`@gravitas/shared`、`@gravitas/ui`、`@gravitas/electron`）

**依赖管理**：package.json 中使用 `workspace:*` 引用内部包

### 包职责详解

#### @gravitas/shared (v0.2.19)
- **导出模块**：`./types`、`./config`、`./utils`、`./constants/permission-rules`
- **关键类型**：`AgentMessage`、`ChatMessage`、`Channel`、`PermissionRequest`、`FeishuConfig`
- **依赖**：无运行时依赖（仅 TypeScript）

#### @gravitas/core (v0.2.24)
- **导出模块**：`./providers`、`./highlight`、`./types`、`./utils`
- **关键功能**：Provider 适配器注册表、代码高亮（Shiki）
- **依赖**：`@gravitas/shared`、`shiki`
- **Peer 依赖**：`@anthropic-ai/claude-agent-sdk`、`@anthropic-ai/sdk`、`@modelcontextprotocol/sdk`

#### @gravitas/ui (v0.1.4)
- **关键组件**：共享 React UI 组件库
- **依赖**：`@gravitas/core`、`beautiful-mermaid`、`shiki`、Radix UI
- **Peer 依赖**：`react@^18.3.0`、`react-dom@^18.3.0`

#### @gravitas/electron (v0.12.93)
- **职责**：Electron 桌面应用主体，集成所有包
- **关键依赖**：
  - `@anthropic-ai/claude-agent-sdk@0.3.143` - Agent SDK
  - `@larksuiteoapi/node-sdk` - 飞书集成
  - Radix UI、TipTap、Tailwind CSS
  - 文件解析：`pdf-parse`、`officeparser`、`word-extractor`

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

# 打包分发
cd apps/electron
bun run dist:mac      # macOS
bun run dist:mac-dev  # macOS 开发并存包（com.gravitas.app）
bun run dist:mac-dev-zip # macOS 开发并存 ZIP（避免 DMG 工具链）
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
- `bun test` 是 Bun 内置测试运行器，本仓库只用于跑**单个测试文件**；全量必须用 `bun run test`（逐文件独立进程），裸跑全量会因跨文件 mock 污染出现 `Export named 'xxx' not found` 之类假失败
- Bun 自动加载 .env 文件（无需 dotenv）
- 优先使用 Bun 原生 API：`Bun.file` > `node:fs`，`Bun.$\`command\`` > `execa`

## 技术栈

| 层级 | 技术 | 版本 |
|------|------|------|
| **运行时** | Bun | 1.2.5+ |
| **语言** | TypeScript | 5.0.0+ |
| **桌面框架** | Electron | 39.8.10 |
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
| `agent-ask-user-service.ts` | Agent 用户交互：AskUser 请求处理 |
| `agent-exit-plan-service.ts` | Agent 退出计划服务 |
| `agent-workspace-manager.ts` | 工作区管理（16KB）：MCP Server 配置、Skills 配置、隔离工作区 / 本地项目工作区 CRUD |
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
| `web-bridge-service.ts` | Web Bridge P0：每会话独立、可见、隔离的受管浏览器；仅允许受限 DOM 操作 |
| `computer-use-service.ts` | macOS Computer Use：权限状态、显示器枚举、指定屏幕截图及系统鼠标/键盘/滚动；输入事件由加载进 Electron 主进程的 N-API 模块发送 |
| `chat-tools-watcher.ts` | Chat 工具监听：工具配置变化监控 |
| `attachment-service.ts` | 附件管理：存储/读取/删除、文件对话框 |
| `document-parser.ts` | 文档解析：PDF/Office/文本文件提取 |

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

#### OpenAI 兼容适配器注意事项

- `openai-adapter.ts` 被 OpenAI、智谱、豆包、通义千问、Custom 等多个 provider 复用。
- `stream_options.include_usage` 仅在确认支持的 `openai`、`deepseek` 上发送，避免其他 OpenAI 兼容端点因未知参数报错。

#### 多模态支持
- **图片**：各 Provider 格式不同，适配器自动转换
- **文档**：提取文本后注入 `<file>` XML 标签

### Jotai 状态管理（`renderer/atoms/`）

| Atom 文件 | 管理的状态 |
|-----------|-----------|
| `chat-atoms.ts` | 对话列表、当前消息、流式状态（Map 结构支持多对话并行）、模型选择、上下文设置、并排模式、思考模式、待上传附件 |
| `agent-atoms.ts` | Agent 会话列表、当前会话、流式状态（`AgentStreamState`）、工作区选择、渠道选择、权限/AskUser 请求队列（按 sessionId Map） |
| `knowledge-atoms.ts` | 知识库列表与笔记、阅读历史、标题锚点及搜索/索引状态 |
| `project-atoms.ts` | 项目管理：任务表 / 状态定义（按 projectId 隔离 Map）、看板列派生 atom、拖拽乐观移动与回滚 |
| `active-view.ts` | 主面板视图切换（'conversations' / 'settings'） |
| `app-mode.ts` | 应用模式（Chat / Agent） |
| `settings-tab.ts` | 设置面板当前标签页 |
| `theme.ts` | 主题模式（light / dark / system / special）、特殊风格缓存与 DOM 类名切换 |
| `user-profile.ts` | 用户档案（姓名 + 头像） |
| `updater.ts` | 自动更新状态（检查/下载/安装），优雅降级（updater 不可用时保持 idle） |

新增特殊风格时，同步 `types/settings.ts` 的 `ThemeStyle`、`atoms/theme.ts` 的缓存与类名清单、`renderer/index.html` 的首屏明暗类名、`AppearanceSettings.tsx` 的选项和 `styles/globals.css` 的色值；用 `theme-contrast.test.ts` 检查主题文字、按钮与聚焦色的基础对比度。

### 渲染进程组件架构（`renderer/components/`）

- **`app-shell/`**：三面板布局（LeftSidebar | NavigatorPanel | MainContentPanel），侧边栏含模式切换、置顶对话、日期分组列表、流式指示器
- **`chat/`**：聊天核心 — ChatView（消息加载/流式订阅）、ChatHeader（模型选择/上下文设置）、ChatInput（Tiptap 富文本编辑器）、ChatMessages（消息列表/自动滚动）、ParallelChatMessages（并排模式）
- **`agent/`**：Agent 模式 — AgentView（纯展示 + 交互，IPC 监听已提升到全局）、AgentHeader（渠道/模型选择）、AgentMessages（消息列表 + 工具活动）、ToolActivityItem（工具调用展示）、WorkspaceSelector（工作区切换）、PermissionBanner/AskUserBanner（权限/问答请求 UI）
- **`settings/`**：设置面板 — GeneralSettings（用户档案）、AppearanceSettings（主题模式、日间与夜间艺术风格）、ChannelSettings（渠道管理）、ChannelForm（Provider 配置）、AgentSettings（Agent 渠道/工作区/MCP）、McpServerForm（MCP 服务器配置）、AboutSettings（版本/更新）、FeishuSettings（飞书集成）；含 `primitives/` 可复用表单组件
- **`file-browser/`**：文件浏览器 — FileBrowser（工作区文件树浏览）
- **`ai-elements/`**：AI 展示组件 — Markdown 渲染、代码块、Mermaid 图、推理折叠、上下文分割线、富文本输入
- **`knowledge/`**：本地 Markdown / HTML 笔记阅读；同库双链、相对 Markdown 链接、标题锚点及返回上一笔记。Markdown 正文支持 `$…$`、`$$…$$`、`\(...\)`、`\[...\]`，经 KaTeX 渲染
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
├── agent-workspaces/       # Agent 工作区配置与隔离会话私有目录
│   └── {workspace-slug}/
│       ├── {session-id}/   # 隔离工作区的会话工作目录与私有运行状态
│       ├── workspace-files/# 工作区持久文件
│       ├── mcp.json        # MCP Server 配置
│       └── skills/         # Skills 配置目录
├── attachments/            # 附件文件
│   └── {conversationId}/
│       └── {uuid}.ext
├── user-profile.json       # 用户档案 { userName, avatar }
├── settings.json           # 应用设置 { themeMode, themeStyle }
├── projects/               # 项目管理：paa.db（SQLite；生产 better-sqlite3 直写 WAL，bun test 用 sql.js）
└── sdk-config/             # Agent SDK 配置目录
    └── projects/           # SDK 项目配置
```

**关键设计**：
- JSON 配置 + JSONL 追加日志；业务 SQLite 与 Context Store 索引的备份边界见 docs/storage-contract.md
- 默认 Agent 工作区按 slug 隔离，每个会话独立目录；选择已有本地项目时，`AgentWorkspace.rootPath` 保存项目根目录，Agent 的 cwd、文件浏览、`@` 文件引用和变更检测直接使用该目录
- 本地项目工作区的会话记录、MCP、Skills 和私有运行状态仍保留在 `~/.gravitas/`；删除工作区索引不会删除用户项目目录
- MCP 配置和 Skills 按工作区管理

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
- **原则**：external 列表以 apps/electron/package.json 的 build:main 为准；当前包含 Electron、Claude SDK、Pi SDK 和 playwright-core，均需对应打包资源闭包
- `electron`：由 Electron 运行时提供，必须 external
- `@anthropic-ai/claude-agent-sdk`：有特殊打包要求（含 214 MB native binary），必须 external + 在 files 中包含主包和平台子包
- **未显式 external 的普通依赖**（如 `electron-updater`、`undici`、`chokidar` 等）：应该让 esbuild 打包进 `main.cjs`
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

**为什么**：`seedDefaultSkills()` 通过 semver 比较决定是否将 bundle 中的 Skill 同步到老用户的 `~/.gravitas/default-skills/`；`upgradeDefaultSkillsInWorkspaces()` 只把核心默认集合的缺失项注入工作区，并按 semver 更新工作区里已经安装的内置 Skill。**version 不变 = 老用户拿不到新内容**。

**早期实现曾用"无条件 cpSync"绕开这个约束**，但每次启动同步 4MB+ 文件会阻塞主进程导致启动卡顿，已恢复为 semver 比较（见 `config-paths.ts:seedDefaultSkills`、`agent-workspace-manager.ts:upgradeDefaultSkillsInWorkspaces`）。

新工作区默认只启用 `DEFAULT_WORKSPACE_SKILL_SLUGS` 中的 `find-skills`、`proma-coach`、`skill-creator`；其他内置 Skill 只进入全局集市，不自动注入新老工作区。若新增能力确实需要默认启用，必须显式加入该集合并补充新建与升级工作区测试。

Skill Set 的展示分组不是稳定的文件名前缀契约。批量开关必须从渲染进程传递该组的明确 slug 列表，经 preload、IPC 到 `toggleSkillSet(workspaceSlug, skillSlugs, enabled)`；禁止用空前缀或字符串前缀推断成员。

`proma-memory` 是 `plugins/proma-memory/` 下的 Proactive Memory 能力，不是具有 `SKILL.md` 的 Agent Skill，不能计入工作区默认 Skills 集合。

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
- **工作区隔离 / 本地项目**：每个工作区独立管理 MCP Server、Skills 和会话；默认 cwd 为私有会话目录，`rootPath` 工作区则直接以用户选择的项目目录为 cwd
- **Web Bridge**：Proma / AI SDK runtime 的核心工具包含受管浏览器导航、结构化 DOM/交互元素快照、截图、点击、输入、滚动、受控下载/上传、状态查询和紧急停止，以及 Chrome CDP Bridge。只读快照/截图/滚动/状态和已显式开放端口的页面列表可自动放行；导航、连接 Chrome、点击、输入需经权限流程，但用户可以选择"本次会话始终允许"加入会话白名单（对齐 kimi-cli 的 approve_for_session 机制）；下载和上传涉及本地文件系统，必须逐次确认，不能选择"本次会话始终允许"。上传只能经系统文件选择器由用户选取，Agent 不能传入或读取本地路径；单次最多 10 个文件、总计 50MB，绝对路径不会进入工具结果或审计。Web Bridge 操作摘要追加到本地 JSONL；页面正文、截图和下载内容不写入审计。只要当前 Web Bridge 有可用的结构化页面元素，同一会话的 Computer Use 会被拒绝，只有结构化元素不可用时才能降级。受管浏览器每会话使用独立 Electron partition，禁止网页自行弹出未受管窗口，并拒绝非 HTTP(S) 导航；CDP 仅连接用户主动启动的 `127.0.0.1` 调试端口，绝不启动或关闭 Chrome。
- **操作审计 UI**：设置 > 操作审计可读取本机 `web-bridge-audit/events.jsonl` 与 `computer-use-audit/events.jsonl`，按来源、精确会话 ID 与精确操作类型筛选，默认最多显示 300 条；导出当前筛选结果时由用户选择位置，最多导出 1,000 条 JSONL。不会上传审计数据，也不会显示或导出页面正文、截图、敏感输入、上传文件内容和本地绝对路径。
- **Computer Use（macOS P0）**：Proma / AI SDK runtime 正式支持权限状态、能力查询、显示器枚举、前台应用/窗口识别、授权请求、截图、点击、移动、双击、拖拽、受限快捷键、输入和滚动；Claude / Pi runtime 仅兼容性验证。截图最大边长 1600px，并返回 `coordinateScale`；操作工具带回该值后自动换算截图像素坐标。高风险操作逐次确认，`ComputerUseRequestTakeover` 会进入带明确提示的专用用户接管状态，暂停 Agent，用户选择完成后才恢复。审计以本地 JSONL 保存操作摘要，不保存截图与敏感输入正文。Windows/Linux 当前以能力查询明确降级，待对应真机实现原生控制与权限验证。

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
- **配置位置**：`~/.gravitas/`（类似 `~/.craft-agent/`）

## 核心特性

### 已实现功能

- ✅ **多 Provider 支持**：Anthropic、OpenAI、DeepSeek、Kimi、智谱、MiniMax、豆包、通义千问、Google、自定义端点
- ✅ **Agent SDK 集成**：基于 Claude Agent SDK 的完整 Agent 模式
- ✅ **服务端 Web 路线（P0–P5 基础能力）**：独立 Bun server、Postgres 多租户 store、WebCrypto secret codec、Redis Stream replay、S3-compatible workspace 文件、跨 worker task lease、优雅关停、本地双实例 E2E、AI SDK usage/cost ledger、预算/限速、追加式审计、运行指标和僵尸任务诊断；OIDC/JWT、KMS 和管理员审计已有实现与离线测试；生产联通、完整 Web 业务体验与真实 Provider 仍需验收
- ✅ **Provider-Agnostic Runtime**：不依赖 Claude Agent SDK 的 Agent 运行路径，当前支持 deepseek，具备 MCP 工具（含 OAuth 2.1 授权码/客户端凭证模式、client_secret 加密存储、资源发现/读取、跨会话连接缓存）、Plan mode、AskUserQuestion、Sub Agent（内置 code-reviewer / explorer / researcher）与 fork/rewind 等能力
- ✅ **飞书集成**：消息同步、任务通知、OAuth 认证（68KB 核心服务）
- ✅ **工作区管理**：多工作区隔离或直接打开本地项目、MCP Server 配置、Skills 管理
- ✅ **权限系统**：工具权限检查、用户确认流程
- ✅ **记忆系统**：跨会话记忆存储与检索
- ✅ **自动更新**：Electron Updater 集成
- ✅ **代理支持**：系统代理检测与配置
- ✅ **文档解析**：PDF、Office、文本文件提取
- ✅ **多模态支持**：图片、文档附件
- ✅ **Chat 工具**：内置工具系统 + 动态加载
- ✅ **项目状态分组与拖拽看板（借鉴 Plane）**：每项目独立 `task_statuses` 表（预置五态沿用旧字符串 id，历史数据零迁移），跨状态逻辑只认 backlog/unstarted/started/completed/cancelled/triage 六个语义组；看板 @dnd-kit 拖拽，一次落库同时改状态与顺序（中点法 + 间隙耗尽整列重编号），乐观更新失败回滚并提示原因；飞书/钉钉同步按语义组双向映射，推方向仅推二值完成态且排序变更不打外部 API，拉方向外部"未完成"仅在本地处于完成组时回退（不覆盖 in_progress/paused），轮询变化经 `POLL_STATUS_CHANGED` 全局监听（main.tsx → pollStatusChangedAtom）推送前端刷新；draft 组只能经确认/拒绝链路进出（updateTask 拒绝普通路径）；甘特图与流动指标同按语义组着色/计算

- ✅ **Project Pilot 受控准备切片**：项目概览读取权威任务、依赖、执行及决策/交付状态；携带任务身份的项目服务事件和已提交的项目链修订会立即唤醒后台权威对账，主进程每 30 秒扫描继续补偿删除等缺身份事件，任务及协作线索可回到权威入口。项目链通知在 microtask 中按 revision/payload 回读确认已提交，外层事务回滚不触发。项目经理可在概览配置始终 `paused` 的版本化草案，只列安全研发员工，要求不同执行/评审角色、共同 Git 工作区、同渠道/模型以及明确预算、次数、返工和有效期。活动 grant 采用“重新预检—冻结影响面—显式确认—幂等写入”，在策略文件锁内提交 SQLite；后台仅对当前 `ready_candidate` 重读权威任务并复核授权、readiness、策略指纹、角色、工作区和预算，再以确定性命令/执行 ID 原子排队并复用既有启动门禁。活动 Pilot 项目的普通员工派发和普通排队启动 fail-closed，不能绕过命令账本。暂停先展示影响面，确认后撤权、释放预留、取消未启动执行，运行中逐项选择。命令预算预留、原子排队和启动核验均重新校验当前策略、员工绑定及发行指纹；预留金额由账本按剩余授权费用和剩余次数派生，调用方不能低报。派生预留额已接入调用级 Runtime 预算字段，并与应用级阈值取更严格值；Runtime capability 明确声明是否支持费用超额停止阈值，不支持时在创建会话及调用 Provider 前 fail-closed。SDK 阈值只保证超额后停止，不保证最终费用绝不超过预留，超额结果仍撤权并进入对账。当前安全研发白名单内的 `proma` / `ai-sdk` 均不支持该能力，Claude 虽支持 `maxBudgetUsd` 但尚未纳入首版白名单，因此生产 Pilot 仍会在受控派发前被 readiness 阻塞。Runtime 调用前 command/execution 在同一 SQLite 事务认领为 running；失败回滚，不留下半启动状态。queued Pilot 取消时也在同一事务取消 execution 并释放 command 的费用和次数预留。应用重启发现遗留 running Pilot 时转为 stale，以 unknown 保留预算并暂停 grant，不自动续跑。headless 完成回调现会把 Runtime 原始终态 result 以不可覆盖记录保存，并绑定 execution/session/channel/model、Runtime、原文哈希、token 与费用；带 `total_cost_usd` 的结果按 `runtime_reported` 结算，无费用的 token 结果保持 `unknown`，不会使用本地估价冒充实际费用。该证据不宣称具有 Provider 请求 ID，Provider 直接回执与版本化价格快照仍未接入。确定性测试已覆盖受控派发和旧入口阻断，但还没有通过 readiness 的真实 Runtime、Provider 启动证据或真实停止证明；`request_stop` 仅持久记录，技术评审返工与审批续跑未完成，不得据此宣称自主闭环或 G0–G3 通过。进度以 `docs/plans/2026-09-26-project-pilot/ledger.md` 为准。

### 架构亮点

- **并发守卫**：同一会话防止并行请求冲突
- **全局监听**：Agent IPC 监听器永不销毁，确保后台会话不丢失
- **权限排队**：按 sessionId 隔离权限请求，支持多会话并行
- **文件监听**：工作区文件、MCP 配置、Chat 工具实时监控
- **事件流处理**：SDK 消息流式转换与累积
- **错误映射**：SDK 错误统一转换为应用错误
- **Provider-Agnostic Runtime**：基于 `@gravitas/core` Provider 适配器的多轮工具循环；MCP 工具名按 OpenAI function name 规则清洗为 `mcp__${server}__${tool}`，避免非法字符导致请求失败；MCP client_secret 使用 safeStorage 加密单独存放，OAuth token 加密存储，连接按工作区缓存复用
- **Pi 自动上下文压缩**：恢复历史会话前根据模型窗口与 `lastContextUsage` 判断预算；`kimi-for-coding` 明确使用 256K 窗口。压缩成功后持久化 `compact_boundary` 和最近 20 条历史，并记录 `pi/automatic` 审计；中止、报错或没有结果的 Pi 原生压缩不得伪造成功边界或审计。

## 诊断修复验收约定

- 项目决策与协作链路：`project-chain.ts` 管理版本化决策、通用交付物与状态转换；`project-chain-service.ts` 在项目 SQLite 的 `project_chain_revisions` 中追加快照，在同一事务内校验项目归属、任务责任和 `expectedRevision`。`ProjectCollaborationTasks` 复用权威任务、负责人、依赖及阻塞数据，不从名称推断关系。状态使用 Jotai。
  - **责任与身份**：`ProjectDeliverable.responsibilities` 保存 `ownerId`、`reviewerId`、`recipientId`。保存时负责人必须匹配当前任务，各身份必须存在于 `workflow-identity-service.ts` 的已启用用户目录；流转时重新检查任务负责人和身份启用状态。主进程固定 actor 为 `local-user`，禁止接受客户端传入的 actor 冒充验收人或接收人。本地目录不是远端身份认证；允许一人承担多个职责，不得声称已强制职责分离。
  - **验收与交接**：负责人提交 `draft → submitted`；验收人填写意见，通过还必须提供依据，转为 `accepted`，退回转为 `changes_requested`。负责人通过 `request_handoff` 填写交接说明后转为 `handoff_pending`；只有接收人可通过 `handoff` 确认到 `handed_off`，或通过 `reject_handoff` 填写原因退回。禁止从已验收直接跳到已接收；退回后不能原版本重提，必须修订。Agent 执行完成不等于业务验收，验收依据与成果引用不自动读取或验证真实性。
  - **变更与历史**：决策修订必须由原决策责任人操作，决策和交付物修订均要求 `changeReason`。交付物不能换绑其他任务；新版本重置为 `draft` 并绑定当前决策版本。决策更新使直接关联交付物进入 `needs_review`；任务改派或责任人停用在后续流转时拒绝继续，须重新确认责任并保存新版本。历史事件绑定具体版本，禁止把旧验收沿用到新版本。保留 `drafts`、`draftHistory` 和 `draft` 命令键兼容首版数据；旧记录不静默补造责任，旧交接回执展示为历史本机登记，不得冒充新规则下的接收确认。
  - **验证边界**：行为测试见 `project-chain.test.ts`、`project-chain-rules.test.ts`、`project-chain-service.test.ts` 和 `project-flow-metrics.test.ts`，身份目录回归见 `workflow-identity-service.test.ts`。`ProjectChainOverview` 只用显式 ID 展示决策链与协作链，`ProjectFlowHealth` 基于权威任务时间戳计算流动指标。结构化来源定位和低风险确定性自动验收已接入本地治理闭环；远端多人身份认证、外部证据自动对账、语义质量自动验收、交接消息发送、跨项目依赖与 Proactive 自动升级告警尚未接入。源码测试、构建和本地打包启动不等于生产多人协作与外部结果已经验收。
  - **DACI、ADR、DoD、依赖与执行关联**：关键 `decision` 带 DACI 时先以 `candidate` 保存，`driverId` 必须是主进程 actor，`approverId` 负责 `approve_decision`；所有 DACI 身份必须在本地目录启用，必须有未来 deadline，且影响任务归属当前项目。候选决策不能驱动交付；无 DACI 的旧/低风险决策兼容为 `decided`。关键决策的 `sourceRefs` 必须结构化保存 `sourceType`、`sourceId`、`locator` 和可选 `checksum`；旧字符串加载为 `legacy`，不能作为新关键决策拍板依据。决策修订用 `supersedes`／`supersededBy` 显式关联。`projectDefinitionOfDone` 与 `taskDefinitionOfDone` 在保存交付物时冻结为 `definitionOfDone`，人工验收必须用 `completedCriteria` 覆盖全部条目。`taskDodAutoAcceptance` 只允许本机管理员为低风险任务逐项配置 `artifact_reference_present` 或 `completed_execution`；提交时保存 `dodCheckResults`，全部通过才由 `system:dod-verifier` 追加 `auto_accept` 审计并转为 `accepted`，任一失败保持 `submitted`。这些验证器只证明引用或权威 Run 状态存在，不证明成果内容质量。`project-sqlite-store.updateTask()` 将任务置为 `completed` 前以 `assertTaskCompletionAllowed()` 再检查。`dependencyHandoffs` 只能绑定权威 `TaskDependency` 的上游／下游和负责人，经历 `planned → offered → accepted` 或 `returned`；接收时必须逐项确认标准，契约状态直接控制 `listTaskBlockers()` 的阻塞原因与解除。交付物的 `executionId` 必须精确指向同项目、同任务、已完成的 Agent execution，并冻结 `agentId`、`sessionId` 与 `completedAt`；Agent 负责人任务不允许省略。`serviceLevelDays` 配置 SLE，指标含 WIP、等待、30 天吞吐、平均周期、最老工作项与超时数。不要以成果引用、来源校验值、Agent Run 或本机记录宣称外部产物已真实验证。

- 完整 PR 门禁：typecheck、bun run test、lint、docs:check；真实 Provider 默认显式跳过，不能把 skip 记为通过。
- 打包必须包含 default-tools、default-skills 与工作流模板；`scripts/package-smoke.ts` 验证实际 Electron 的发现、执行、数据库重开、新工作区核心 Skills 和分组停用。真实 Kimi 压缩烟测只能在显式设置 `GRAVITAS_PACKAGE_SMOKE_KIMI_CHANNEL_ID` 与 `GRAVITAS_PACKAGE_SMOKE_CHANNELS_PATH` 时运行，并必须验证持久化历史、`compact_boundary`、最近 20 条保留、`pi/automatic` 审计及当前回合继续完成。原生 helper 构建失败必须向上传播。
- 服务端 Executor 只允许 Linux bubblewrap，采用 apps/executor/seccomp.json；无 namespace 能力时拒绝执行。CI 会在托管 runner 无法创建内层 namespace 时仅运行契约测试并明确警告，完整隔离验收必须在支持该能力的 Linux runner 执行。配置与恶意代码测试见 apps/executor/SECURITY.md。
- 存储职责、备份与恢复见 docs/storage-contract.md。新共享 Node 工具需从 packages/shared/src/utils/node.ts 导出；通用工具仍需对应 utils/index.ts 导出。

## 知识索引

- `.context/plan/habi-borrowing-roadmap.md` — habi 借鉴实施规划（P0/P1/P2 路线）
- `.context/notes/habi-proma-borrowing.md` — habi 设计分析 + 灵动岛参考实现逆向
- `.context/notes/proma-agent-island.md` — 官方 Proma 灵动岛调研
- `docs/habi-产品设计全景.md` — habi 官方全景资料
- `.context/notes/penguin-hermes-borrowing.md` — penguin/hermes 调研 + 可借鉴点
- `.context/notes/newmax-cola-borrowing.md` — 竞品 NewMax（企业版分层/用量/AI 洞察）与 Cola（Awareness/Imprints/Auto model/Credits）调研 + 借鉴点
- `.context/notes/self-evolution-eval-system.md` — 评测/自演化/agent 即目录 实现路线（权威参考）
- `.context/plan/self-evolution-design.md` — 评测+自演化闭环 设计（M0–M8 已落地）
- `.context/plan/agent-as-directory-design.md` — Agent 即目录 设计（D1–D4 已落地）
- `docs/plans/2026-09-26-project-pilot/ledger.md` — Project Pilot 受控派发进度权威来源
- `docs/plans/2026-10-07-ai-project-owner/ledger.md` — AI Project Owner 设计与进度账本

<!-- proma:memory:start -->
## 记忆维护

- 项目记忆索引：[MEMORY.md](</Users/chaihao/.proma/agent-workspaces/proma-mit/memory/MEMORY.md>)；详细主题按索引按需读取，新增、移动、归档主题时同步索引。
- 全局用户画像：[user_profile.md](</Users/chaihao/.proma/memory/user_profile.md>)，跨项目共享；本项目补充偏好存入 /Users/chaihao/.proma/agent-workspaces/proma-mit/memory/project-preferences.md 并加入项目索引，仅在本项目覆盖全局偏好。
- 在任务中及时修订已确认的偏好、经验和决策，保留来源、适用范围和核验日期；不把临时任务进度写成永久偏好。超过一周的阶段性要求结合本轮证据复查；到期或被替代的内容移出有效入口并可恢复地归档。读取不等于核验，不编造用户事实。
<!-- proma:memory:end -->

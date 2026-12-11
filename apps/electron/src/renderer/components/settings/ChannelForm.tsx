/**
 * ChannelForm - 模型配置编辑表单
 *
 * 支持创建和编辑模型配置，包含：
 * - 基本信息（名称、供应商、Base URL、API Key）
 * - 模型列表：已启用模型置顶 + 可用模型搜索
 * - 连接测试
 *
 * 编辑模式下修改即时保存（auto-save），创建模式仍需手动提交。
 */

import { ModelContextWindowField } from './ModelContextWindowField'
import * as React from 'react'
import {
  ArrowLeft,
  Eye,
  EyeOff,
  Plus,
  X,
  Loader2,
  CheckCircle2,
  XCircle,
  Zap,
  Download,
  Search,
} from 'lucide-react'
import { toast } from 'sonner'
import { useSetAtom } from 'jotai'
import { channelFormDirtyAtom } from '@/atoms/settings-tab'
import { cn } from '@/lib/utils'
import { suggestChannelName } from './channel-name'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  allowsKeylessChannel,
  PROVIDER_DEFAULT_URLS,
  PROVIDER_LABELS,
  isAgentCompatibleProvider,
} from '@gravitas/shared'
import type {
  Channel,
  ChannelCreateInput,
  ChannelModel,
  ChannelPlanQuotaResult,
  ChannelTestResult,
  FetchModelsResult,
  ProviderType,
} from '@gravitas/shared'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  SettingsSection,
  SettingsCard,
  SettingsInput,
  SettingsSelect,
  SettingsToggle,
} from './primitives'

interface ChannelFormProps {
  /** 编辑模式下传入已有渠道，创建模式传 null */
  channel: Channel | null
  onSaved: (channel?: Channel) => void
  onAgentEligibilityChange?: (channel: Channel, eligible: boolean) => void | Promise<void>
  onCancel: () => void
}

/** 供应商入口与接入方式；选项值沿用渠道持久化的 provider。 */
const PROVIDER_GROUPS = [
  { label: 'Anthropic', providers: ['anthropic'] },
  { label: 'OpenAI', providers: ['openai', 'openai-responses', 'openai-codex'] },
  { label: 'DeepSeek', providers: ['deepseek', 'deepseek-openai'] },
  { label: 'Google Gemini', providers: ['google'] },
  { label: 'Kimi', providers: ['kimi-api', 'kimi-coding'] },
  { label: '智谱 AI', providers: ['zhipu', 'zhipu-coding', 'zhipu-coding-team'] },
  { label: 'MiniMax', providers: ['minimax', 'minimax-video'] },
  { label: '火山方舟（豆包）', providers: ['doubao', 'ark-coding-plan'] },
  { label: '通义千问', providers: ['qwen', 'qwen-anthropic', 'qwen-token-plan'] },
  { label: '小米 MiMo', providers: ['xiaomi'] },
  { label: 'xAI (Grok)', providers: ['xai'] },
  { label: 'GitHub Copilot 订阅', providers: ['github-copilot'] },
  { label: 'OpenRouter', providers: ['openrouter'] },
  { label: '硅基流动', providers: ['siliconflow'] },
  { label: 'Ollama（本地）', providers: ['ollama'] },
  { label: 'LM Studio（本地）', providers: ['lm-studio'] },
  { label: '自定义 OpenAI 兼容渠道', providers: ['custom'] },
] satisfies { label: string; providers: [ProviderType, ...ProviderType[]] }[]

const PROVIDER_SELECT_OPTIONS = PROVIDER_GROUPS.map(({ label, providers }) => ({ value: providers[0], label }))

const ACCESS_LABELS: Partial<Record<ProviderType, string>> = {
  openai: 'API Key · Chat Completions',
  'openai-responses': 'API Key · Responses',
  'openai-codex': 'ChatGPT 订阅（Codex）',
  deepseek: 'Anthropic 兼容协议',
  'deepseek-openai': 'OpenAI 兼容协议',
  'kimi-api': 'API Key · Anthropic 协议',
  'kimi-coding': 'Coding Plan',
  zhipu: '按量 API',
  'zhipu-coding': 'Coding Plan（个人版）',
  'zhipu-coding-team': 'Coding Plan（团队版）',
  minimax: '语言模型 · API 与编程包',
  'minimax-video': '视频生成 · H3 按量 API',
  doubao: '按量 API',
  'ark-coding-plan': 'Agent Plan',
  qwen: '按量 API · OpenAI 协议',
  'qwen-anthropic': '按量 API · Anthropic 协议',
  'qwen-token-plan': 'Token Plan',
}

/** 各供应商的 Chat 端点路径，用于 Base URL 预览 */
const PROVIDER_CHAT_PATHS: Record<ProviderType, string> = {
  anthropic: '/v1/messages',
  openai: '/chat/completions',
  'openai-responses': '/responses',
  deepseek: '/messages',
  'deepseek-openai': '/chat/completions',
  google: '/v1beta/models/{model}:generateContent',
  'kimi-api': '/messages',
  'kimi-coding': '/messages',
  zhipu: '/chat/completions',
  'zhipu-coding': '/messages',
  'zhipu-coding-team': '/messages',
  minimax: '/v1/messages',
  'minimax-video': '/v2/video_generation',
  doubao: '/chat/completions',
  'ark-coding-plan': '/messages',
  qwen: '/chat/completions',
  'qwen-anthropic': '/messages',
  'qwen-token-plan': '/messages',
  xiaomi: '/messages',
  xai: '/chat/completions',
  openrouter: '/chat/completions',
  siliconflow: '/chat/completions',
  ollama: '/chat/completions',
  'lm-studio': '/chat/completions',
  'github-copilot': '(OAuth 订阅)',
  'openai-codex': '(OAuth 订阅)',
  custom: '/chat/completions',
}

/**
 * 生成 API 端点预览 URL
 *
 * Anthropic 特殊处理：如果 baseUrl 已包含 /v1，则不重复添加。
 */
function buildPreviewUrl(baseUrl: string, provider: ProviderType): string {
  let trimmed = baseUrl.trim().replace(/\/+$/, '')

  // MiniMax 视频 V2：baseUrl 填裸域（api.minimax.cn），API 位于 /v2/video_generation。
  if (provider === 'minimax-video') {
    const bare = trimmed.replace(/\/(v\d+|anthropic)$/, '')
    return `${bare}/v2/video_generation`
  }
  if (provider === 'qwen-token-plan' && trimmed.endsWith('/messages')) return trimmed
  if (provider === 'anthropic' || provider === 'deepseek' || provider === 'kimi-api' || provider === 'kimi-coding' || provider === 'minimax') {
    // 去除用户误填的 /messages 后缀，与 normalizeAnthropicBaseUrl 保持一致
    trimmed = trimmed.replace(/\/messages$/, '')
    // MiniMax 的 Anthropic 协议根路径为 /anthropic，实际 API 位于 /v1/messages
    if (provider === 'minimax') {
      if (trimmed.match(/\/v\d+$/)) {
        return `${trimmed}/messages`
      }
      return `${trimmed}/v1/messages`
    }
    // DeepSeek / Kimi 的 baseUrl 已带非版本路径（/anthropic、/coding/v1），直接拼 /messages
    if (provider === 'deepseek' || provider === 'kimi-api' || provider === 'kimi-coding') {
      return `${trimmed}/messages`
    }
    if (trimmed.match(/\/v\d+$/)) {
      return `${trimmed}/messages`
    }
    // 已有非根路径时不追加 /v1
    try {
      const pathname = new URL(trimmed).pathname
      if (pathname !== '/' && pathname !== '') {
        return `${trimmed}/messages`
      }
    } catch {}
    return `${trimmed}/v1/messages`
  }

  return `${trimmed}${PROVIDER_CHAT_PATHS[provider]}`
}

/** auto-save 防抖延迟 */
const AUTO_SAVE_DELAY = 600

function isAgentEligibleChannel(channel: Pick<Channel, 'provider' | 'enabled'>): boolean {
  return channel.enabled && isAgentCompatibleProvider(channel.provider, 'claude')
}

export function ChannelForm({ channel, onSaved, onAgentEligibilityChange, onCancel }: ChannelFormProps): React.ReactElement {
  const isEdit = channel !== null

  // 表单状态
  const [name, setName] = React.useState(channel?.name ?? suggestChannelName('anthropic', PROVIDER_DEFAULT_URLS.anthropic))
  const nameManuallyEditedRef = React.useRef(false)
  const [provider, setProvider] = React.useState<ProviderType>(channel?.provider ?? 'anthropic')
  const [baseUrl, setBaseUrl] = React.useState(channel?.baseUrl ?? PROVIDER_DEFAULT_URLS.anthropic)
  const [apiKey, setApiKey] = React.useState('')
  const [showApiKey, setShowApiKey] = React.useState(false)
  const [models, setModels] = React.useState<ChannelModel[]>(channel?.models ?? [])
  const [enabled, setEnabled] = React.useState(channel?.enabled ?? true)

  // 新模型输入
  const [newModelId, setNewModelId] = React.useState('')
  const [newModelName, setNewModelName] = React.useState('')

  // 模型搜索过滤
  const [modelFilter, setModelFilter] = React.useState('')

  // UI 状态
  const [saving, setSaving] = React.useState(false)
  const [testing, setTesting] = React.useState(false)
  const [testResult, setTestResult] = React.useState<ChannelTestResult | null>(null)
  const [fetchingModels, setFetchingModels] = React.useState(false)
  const [fetchResult, setFetchResult] = React.useState<FetchModelsResult | null>(null)
  const [apiKeyLoaded, setApiKeyLoaded] = React.useState(false)
  const [apiKeyLoadFailed, setApiKeyLoadFailed] = React.useState(false)
  const [showExitDialog, setShowExitDialog] = React.useState(false)
  const providerGroup = PROVIDER_GROUPS.find(({ providers }) => providers.some((value) => value === provider))
  const keyOptional = allowsKeylessChannel(provider, baseUrl)
  const hasCredentials = !!apiKey.trim() || (keyOptional && (!isEdit || (apiKeyLoaded && !apiKeyLoadFailed)))

  const setChannelFormDirty = useSetAtom(channelFormDirtyAtom)
  const lastAgentEligibleRef = React.useRef(channel ? isAgentEligibleChannel(channel) : false)

  React.useEffect(() => {
    lastAgentEligibleRef.current = channel ? isAgentEligibleChannel(channel) : false
  }, [channel])

  /** 编辑模式下加载明文 API Key */
  React.useEffect(() => {
    if (isEdit && channel && !apiKeyLoaded) {
      window.electronAPI.decryptApiKey(channel.id).then((key) => {
        setApiKey(key)
        setApiKeyLoaded(true)
      }).catch((error) => {
        console.error('[模型配置表单] 解密 API Key 失败:', error)
        setApiKeyLoadFailed(true)
        setApiKeyLoaded(true)
      })
    }
  }, [isEdit, channel, apiKeyLoaded])

  // ===== Auto-save（仅编辑模式） =====
  const autoSaveTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 初始化完成标志，避免加载时触发 auto-save */
  const initializedRef = React.useRef(false)

  /** 执行 auto-save */
  const doAutoSave = React.useCallback(async (
    currentModels: ChannelModel[],
    currentName: string,
    currentProvider: ProviderType,
    currentBaseUrl: string,
    currentApiKey: string,
    currentEnabled: boolean,
  ) => {
    if (!isEdit || !channel) return
    try {
      const savedChannel = await window.electronAPI.updateChannel(channel.id, {
        name: currentName,
        provider: currentProvider,
        baseUrl: currentBaseUrl,
        apiKey: currentApiKey.trim() || (!apiKeyLoadFailed && allowsKeylessChannel(currentProvider, currentBaseUrl) ? '' : undefined),
        models: currentModels,
        enabled: currentEnabled,
      })
      const eligible = isAgentEligibleChannel(savedChannel)
      if (eligible !== lastAgentEligibleRef.current) {
        lastAgentEligibleRef.current = eligible
        await onAgentEligibilityChange?.(savedChannel, eligible)
      }
      toast.success('已保存', { id: 'auto-save-success' })
    } catch (error) {
      console.error('[模型配置表单] auto-save 失败:', error)
      toast.error('自动保存失败，请检查后手动重试', { id: 'auto-save-error' })
    }
  }, [isEdit, channel, apiKeyLoadFailed, onAgentEligibilityChange])

  /** 触发防抖 auto-save */
  const scheduleAutoSave = React.useCallback((
    nextModels: ChannelModel[],
    nextName: string,
    nextProvider: ProviderType,
    nextBaseUrl: string,
    nextApiKey: string,
    nextEnabled: boolean,
  ) => {
    if (!isEdit || !initializedRef.current) return
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current)
    autoSaveTimerRef.current = setTimeout(() => {
      autoSaveTimerRef.current = null
      doAutoSave(nextModels, nextName, nextProvider, nextBaseUrl, nextApiKey, nextEnabled)
    }, AUTO_SAVE_DELAY)
  }, [isEdit, doAutoSave])

  // API Key 加载完成后标记初始化
  React.useEffect(() => {
    if (isEdit && apiKeyLoaded) {
      // 延迟标记，避免加载时触发
      const t = setTimeout(() => { initializedRef.current = true }, 100)
      return () => clearTimeout(t)
    }
    if (!isEdit) {
      initializedRef.current = true
    }
  }, [isEdit, apiKeyLoaded])

  // 监听字段变化触发 auto-save
  React.useEffect(() => {
    scheduleAutoSave(models, name, provider, baseUrl, apiKey, enabled)
    return () => { if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current) }
  }, [models, name, provider, baseUrl, apiKey, enabled, scheduleAutoSave])

  // 创建时按供应商 / 端点建议配置名称；用户手动编辑后不再覆盖。
  React.useEffect(() => {
    if (!isEdit && !nameManuallyEditedRef.current) setName(suggestChannelName(provider, baseUrl))
  }, [isEdit, provider, baseUrl])

  // 切换供应商时自动更新 Base URL，Anthropic 兼容渠道自动添加预设模型
  const handleProviderChange = (newProvider: string): void => {
    const p = newProvider as ProviderType
    if (p === provider) return
    setProvider(p)
    setModels((previous) => previous.map(({ contextWindow, contextWindowSource, contextWindowEndpoint, ...model }) => model))
    setBaseUrl(PROVIDER_DEFAULT_URLS[p])
    setTestResult(null)
    // 预设模型：首次切换到对应 provider 且无模型时自动填充
    if (models.length === 0) {
      if (p === 'deepseek' || p === 'deepseek-openai') {
        setModels([
          { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', enabled: true },
          { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', enabled: true },
        ])
      } else if (p === 'kimi-api') {
        setModels([
          { id: 'kimi-k2.6', name: 'Kimi K2.6', enabled: true },
        ])
      } else if (p === 'kimi-coding') {
        setModels([
          { id: 'kimi-for-coding', name: 'Kimi for Coding', enabled: true },
        ])
      } else if (p === 'minimax') {
        setModels([
          { id: 'MiniMax-M2.7', name: 'MiniMax-M2.7', enabled: true },
        ])
      } else if (p === 'minimax-video') {
        setModels([
          { id: 'MiniMax-H3', name: 'MiniMax H3', enabled: true },
          { id: 'MiniMax-H3-Max', name: 'MiniMax H3 Max (极速)', enabled: false },
        ])
      }
    }
  }

  /** 添加模型 */
  const handleAddModel = (): void => {
    if (!newModelId.trim()) return

    const model: ChannelModel = {
      id: newModelId.trim(),
      name: newModelName.trim() || newModelId.trim(),
      enabled: true,
    }

    setModels((prev) => [...prev, model])
    setNewModelId('')
    setNewModelName('')
  }

  /** 删除模型 */
  const handleRemoveModel = (modelId: string): void => {
    setModels((prev) => prev.filter((m) => m.id !== modelId))
  }

  /** 切换模型启用状态（点击可用模型 → 启用，点击已启用模型 → 禁用） */
  const handleToggleModel = (modelId: string): void => {
    setModels((prev) =>
      prev.map((m) => (m.id === modelId ? { ...m, enabled: !m.enabled } : m))
    )
  }

  /** 从供应商 API 拉取可用模型列表 */
  const handleFetchModels = async (): Promise<void> => {
    if (!hasCredentials || !baseUrl.trim()) return

    setFetchingModels(true)
    setFetchResult(null)

    try {
      const result = await window.electronAPI.fetchModels({
        provider,
        baseUrl,
        apiKey: apiKey.trim(),
      })

      setFetchResult(result)

      if (result.success && result.models.length > 0) {
        // 刷新已有模型的 API 元数据，同时保留启用状态和手动窗口。
        setModels((previous) => {
          const fetched = new Map(result.models.map((model) => [model.id, model]))
          const existingIds = new Set(previous.map((model) => model.id))
          return [
            ...previous.map((model) => {
              const fresh = fetched.get(model.id)
              return fresh ? { ...fresh, name: model.name, enabled: model.enabled, contextWindowOverride: model.contextWindowOverride } : model
            }),
            ...result.models.filter((model) => !existingIds.has(model.id)).map((model) => ({ ...model, enabled: false })),
          ]
        })
      }
    } catch {
      setFetchResult({ success: false, message: '拉取模型请求失败', models: [] })
    } finally {
      setFetchingModels(false)
    }
  }

  /**
   * 测试连接成功后立即保存当前凭证。
   *
   * 测试请求直接使用表单明文；若只依赖 600ms 防抖保存，用户测试后立即返回会
   * 取消保存，使 Proactive 继续读取旧密文并在解密阶段失败。
   */
  const handleTest = async (): Promise<void> => {
    if (!hasCredentials || !baseUrl.trim()) return

    setTesting(true)
    setTestResult(null)

    try {
      const result = await window.electronAPI.testChannelDirect({
        provider,
        baseUrl,
        apiKey: apiKey.trim(),
      })
      setTestResult(result)
      if (result.success && isEdit && channel) {
        if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current)
        const savedChannel = await window.electronAPI.updateChannel(channel.id, {
          name,
          provider,
          baseUrl,
          apiKey: apiKey.trim(),
          models,
          enabled,
        })
        const eligible = isAgentEligibleChannel(savedChannel)
        if (eligible !== lastAgentEligibleRef.current) {
          lastAgentEligibleRef.current = eligible
          await onAgentEligibilityChange?.(savedChannel, eligible)
        }
        toast.success('测试成功，渠道配置已保存')
      }
    } catch (error) {
      console.error('[模型配置表单] 测试或保存失败:', error)
      setTestResult({ success: false, message: '测试或保存 API Key 失败' })
    } finally {
      setTesting(false)
    }
  }

  // ===== GitHub Copilot 设备流 OAuth 登录闭环 =====
  const [copilotLoggingIn, setCopilotLoggingIn] = React.useState(false)
  const [copilotDeviceCode, setCopilotDeviceCode] = React.useState<{ userCode: string; verificationUri: string } | null>(null)
  const [copilotQuota, setCopilotQuota] = React.useState<ChannelPlanQuotaResult | null>(null)

  /** 是否 OAuth 订阅渠道（登录按钮 + 凭据 JSON 自动写入） */
  const isOAuthProvider = provider === 'github-copilot' || provider === 'openai-codex'

  /** 订阅设备码推送（主进程 webContents.send，contextBridge 不允许传函数） */
  React.useEffect(() => {
    const unsubscribeCopilot = window.electronAPI.onGithubCopilotDeviceCode?.((deviceCode) => {
      setCopilotDeviceCode(deviceCode)
    })
    const unsubscribeCodex = window.electronAPI.onOpenAICodexLoginEvent?.((event) => {
      if (event.type === 'device_code') {
        setCopilotDeviceCode(event.deviceCode)
      }
    })
    return () => {
      unsubscribeCopilot?.()
      unsubscribeCodex?.()
    }
  }, [])

  /** OAuth 订阅登录（GitHub Copilot / ChatGPT Codex）：凭据 JSON 自动写入 apiKey → 模型列表 → 额度查询 */
  const handleCopilotLogin = async (): Promise<void> => {
    setCopilotLoggingIn(true)
    setCopilotDeviceCode(null)
    setTestResult(null)
    try {
      const secret = provider === 'openai-codex'
        ? await window.electronAPI.loginOpenAICodex()
        : await window.electronAPI.loginGithubCopilot()
      // 凭据 JSON 写入表单 apiKey（创建模式随提交保存；编辑模式 auto-save）
      setApiKey(secret)
      setCopilotDeviceCode(null)
      // 自动拉取订阅允许的模型列表
      let loggedInModels = models
      try {
        const fetched = await window.electronAPI.fetchModels({
          provider,
          baseUrl: '',
          apiKey: secret,
        })
        if (fetched.success && fetched.models.length > 0) {
          const enabledById = new Map(models.map((model) => [model.id, model.enabled]))
          loggedInModels = fetched.models.map((model) => ({
            ...model,
            enabled: enabledById.get(model.id) ?? model.enabled,
          }))
          setModels(loggedInModels)
        }
      } catch (error) {
        console.error('[模型配置表单] OAuth 订阅模型列表拉取失败:', error)
      }
      toast.success(provider === 'openai-codex' ? 'ChatGPT 登录成功' : 'GitHub Copilot 登录成功')
      // 保存凭据并查询额度
      if (isEdit && channel) {
        try {
          const savedChannel = await window.electronAPI.updateChannel(channel.id, {
            name, provider, baseUrl, apiKey: secret, models: loggedInModels, enabled,
          })
          setCopilotQuota(await window.electronAPI.getChannelPlanQuota(savedChannel.id))
        } catch (error) {
          console.error('[模型配置表单] OAuth 凭据保存/额度查询失败:', error)
        }
      }
    } catch (error) {
      console.error('[模型配置表单] OAuth 订阅登录失败:', error)
      const message = error instanceof Error ? error.message : String(error)
      setTestResult({ success: false, message: `登录失败: ${message}` })
    } finally {
      setCopilotLoggingIn(false)
    }
  }

  /** 执行创建渠道 */
  const doCreate = React.useCallback(async (): Promise<Channel | null> => {
    if (!name.trim() || !hasCredentials) return null

    setSaving(true)
    try {
      const input: ChannelCreateInput = {
        name,
        provider,
        baseUrl,
        apiKey: apiKey.trim(),
        models,
        enabled,
      }
      const savedChannel = await window.electronAPI.createChannel(input)
      if (isAgentEligibleChannel(savedChannel)) {
        await onAgentEligibilityChange?.(savedChannel, true)
      }
      toast.success('渠道创建成功')
      return savedChannel
    } catch (error) {
      console.error('[模型配置表单] 创建失败:', error)
      toast.error('渠道创建失败，请检查配置后重试')
      return null
    } finally {
      setSaving(false)
    }
  }, [name, provider, baseUrl, apiKey, hasCredentials, models, enabled, onAgentEligibilityChange])

  /** 创建渠道（仅新建模式） */
  const handleCreate = async (): Promise<void> => {
    if (models.length === 0) {
      toast.warning('尚未配置模型，建议先从供应商获取或手动添加', { id: 'no-models-warn' })
      return
    }
    const savedChannel = await doCreate()
    if (savedChannel) onSaved(savedChannel)
  }

  /** 检测表单是否有未保存内容 */
  const isDirty = !isEdit && (nameManuallyEditedRef.current || apiKey.trim() !== '' || models.length > 0 || provider !== 'anthropic' || baseUrl !== PROVIDER_DEFAULT_URLS.anthropic)
  const hasNoModels = !isEdit && models.length === 0

  /** 返回按钮：创建模式下有未保存内容时拦截 */
  const handleBack = async (): Promise<void> => {
    if (!isEdit && isDirty) {
      setShowExitDialog(true)
      return
    }
    if (isEdit) {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
        await doAutoSave(models, name, provider, baseUrl, apiKey, enabled)
      }
      onSaved()
    } else {
      onCancel()
    }
  }

  /** 放弃编辑 */
  const handleDiscard = (): void => {
    setShowExitDialog(false)
    onCancel()
  }

  /** 保存并关闭（从弹窗触发） */
  const handleSaveAndClose = async (): Promise<void> => {
    const savedChannel = await doCreate()
    if (savedChannel) {
      setShowExitDialog(false)
      onSaved(savedChannel)
    }
  }

  // 同步表单 dirty 状态到全局 atom（供 SettingsPanel 拦截侧边栏导航）
  React.useEffect(() => {
    setChannelFormDirty(isDirty)
    return () => { setChannelFormDirty(false) }
  }, [isDirty, setChannelFormDirty])

  // 拦截窗口关闭（Cmd+W / Alt+F4 / 点击窗口 X）
  React.useEffect(() => {
    if (!isDirty) return
    const handler = (e: BeforeUnloadEvent): void => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [isDirty])

  // ===== 模型分区 =====
  const enabledModels = models.filter((m) => m.enabled)
  const availableModels = React.useMemo(() => {
    const disabled = models.filter((m) => !m.enabled)
    if (!modelFilter.trim()) return disabled
    const keyword = modelFilter.trim().toLowerCase()
    return disabled.filter(
      (m) => m.id.toLowerCase().includes(keyword) || m.name.toLowerCase().includes(keyword)
    )
  }, [models, modelFilter])

  return (
    <div className="space-y-6">
      {/* 标题栏 */}
      <div className="flex items-center gap-3">
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          onClick={handleBack}
        >
          <ArrowLeft size={18} />
        </Button>
        <h3 className="text-lg font-medium text-foreground flex-1">
          {isEdit ? '编辑模型配置' : '添加模型配置'}
        </h3>
        {/* 新建模式：创建按钮 */}
        {!isEdit && (
          <Button
            size="sm"
            onClick={handleCreate}
            disabled={saving || !name.trim() || !hasCredentials}
          >
            {saving && <Loader2 size={14} className="animate-spin" />}
            <span>创建</span>
          </Button>
        )}
      </div>

      {/* 基本信息卡片 */}
      <SettingsSection title="基本信息">
        <SettingsCard>
          <SettingsInput
            label="配置名称"
            value={name}
            onChange={(value) => {
              nameManuallyEditedRef.current = true
              setName(value)
            }}
            placeholder="根据供应商自动命名，也可自定义"
            required
          />
          <SettingsSelect
            label="供应商类型"
            value={providerGroup?.providers[0] ?? provider}
            onValueChange={handleProviderChange}
            options={PROVIDER_SELECT_OPTIONS}
            placeholder="选择供应商"
          />
          {providerGroup && providerGroup.providers.length > 1 && (
            <SettingsSelect
              label="接入方式"
              value={provider}
              onValueChange={handleProviderChange}
              options={providerGroup.providers.map((value) => ({ value, label: ACCESS_LABELS[value] ?? PROVIDER_LABELS[value] }))}
            />
          )}
          <SettingsInput
            label="Base URL"
            value={baseUrl}
            onChange={(value) => {
              setBaseUrl(value)
              setModels((previous) => previous.map(({ contextWindow, contextWindowSource, contextWindowEndpoint, ...model }) => model))
            }}
            placeholder="https://api.example.com"
            description={baseUrl.trim() ? `预览：${buildPreviewUrl(baseUrl, provider)}` : undefined}
          />
          {/* API Key + 测试连接同行 */}
          <div className="px-4 py-3 space-y-2">
            <div className="flex items-center justify-between">
              <div className="text-sm font-medium text-foreground">API Key</div>
              <div className="flex items-center gap-2">
                {isOAuthProvider && (
                  <Button
                    variant="default"
                    size="sm"
                    type="button"
                    onClick={handleCopilotLogin}
                    disabled={copilotLoggingIn}
                    className="h-7 text-xs"
                  >
                    {copilotLoggingIn ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Zap size={12} />
                    )}
                    <span>{copilotLoggingIn ? '等待授权…' : (provider === 'openai-codex' ? '登录 ChatGPT 订阅' : '登录 GitHub Copilot')}</span>
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={handleTest}
                  disabled={testing || !hasCredentials || !baseUrl.trim()}
                  className="h-7 text-xs"
                >
                  {testing ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Zap size={12} />
                  )}
                  <span>测试连接</span>
                </Button>
              </div>
            </div>
            {isOAuthProvider && (
              <p className="text-xs text-muted-foreground">
                通过 OAuth 授权登录订阅（GitHub 设备流 / ChatGPT 浏览器回调）；凭据自动加密保存，无需手动填写 API Key。
              </p>
            )}
            {copilotDeviceCode && (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <p className="font-medium">请在浏览器中完成 GitHub 授权</p>
                <p className="mt-1">设备码：<span className="font-mono font-semibold">{copilotDeviceCode.userCode}</span></p>
                <p className="mt-1">
                  授权页面：<span className="font-mono">{copilotDeviceCode.verificationUri}</span>
                  （已自动打开）
                </p>
              </div>
            )}
            <div className="relative">
              <Input
                type={showApiKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={keyOptional ? '本地服务未启用认证时可留空' : isEdit ? '留空则不更新' : '输入 API Key'}
                required={!isEdit && !keyOptional}
                className="pr-10"
              />
              <button
                type="button"
                onClick={() => setShowApiKey(!showApiKey)}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground transition-colors"
                tabIndex={-1}
              >
                {showApiKey ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            {apiKeyLoadFailed && (
              <p role="alert" className="text-xs text-destructive">无法解密已保存的密钥，原密文仍在。请检查系统钥匙串权限，或重新输入密钥。</p>
            )}
            {testResult && (
              <div className={cn(
                'flex items-center gap-1.5 text-xs',
                testResult.success ? 'text-emerald-600' : 'text-destructive'
              )}>
                {testResult.success ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
                <span>{testResult.message}</span>
              </div>
            )}
            {copilotQuota?.supported && (
              <div className="rounded-md border bg-muted/40 p-3 text-xs">
                <p className="font-medium text-foreground">订阅额度{copilotQuota.planName ? ` · ${copilotQuota.planName}` : ''}</p>
                <div className="mt-2 space-y-2">
                  {copilotQuota.windows.map((window) => (
                    <div key={window.label}>
                      <div className="flex items-center justify-between text-muted-foreground">
                        <span>{window.label}{window.remainingLabel ? `（${window.remainingLabel}）` : ''}</span>
                        {window.resetAt && <span>重置 {new Date(window.resetAt).toLocaleDateString()}</span>}
                      </div>
                      {window.showProgress !== false && (
                        <div className="mt-1 h-1.5 rounded-full bg-muted overflow-hidden">
                          <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${window.remainingPercent}%` }} />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          <SettingsToggle
            label="启用此配置"
            description="关闭后该配置的模型不会在选择列表中出现"
            checked={enabled}
            onCheckedChange={setEnabled}
          />
        </SettingsCard>
      </SettingsSection>

      {/* 已启用模型 */}
      <SettingsSection
        title="已启用模型"
        description={enabledModels.length > 0 ? `${enabledModels.length} 个模型。窗口设置用于 Gravitas、Pi 和 AI SDK 的预算；Claude SDK 的自动压缩由 SDK 管理。` : undefined}
      >
        <SettingsCard divided={false}>
          {enabledModels.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-muted-foreground">
              还没有启用任何模型，从下方可用模型中选择
            </div>
          ) : (
            <div className="divide-y divide-border/50">
              {enabledModels.map((model) => (
                <div
                  key={model.id}
                  className="flex flex-wrap items-center gap-2 px-4 py-2.5 group"
                >
                  <CheckCircle2 size={14} className="text-emerald-500 flex-shrink-0" />
                  <span className="text-sm text-foreground flex-1">
                    {model.name}
                    {model.name !== model.id && (
                      <span className="text-muted-foreground ml-1">({model.id})</span>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleToggleModel(model.id)}
                    className="p-0.5 text-muted-foreground hover:text-destructive transition-colors opacity-0 group-hover:opacity-100"
                    title="取消启用"
                  >
                    <X size={14} />
                  </button>
                  <ModelContextWindowField model={model} provider={provider} onChange={(contextWindowOverride) => {
                    setModels((previous) => previous.map((item) => item.id === model.id ? { ...item, contextWindowOverride } : item))
                  }} />
                </div>
              ))}
            </div>
          )}
        </SettingsCard>
      </SettingsSection>

      {/* 可用模型 */}
      <SettingsSection
        title="可用模型"
        action={
          <Button
            variant="outline"
            size="sm"
            type="button"
            onClick={handleFetchModels}
            disabled={fetchingModels || !hasCredentials || !baseUrl.trim()}
            className="h-7 text-xs"
          >
            {fetchingModels ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Download size={12} />
            )}
            <span>从供应商获取</span>
          </Button>
        }
      >
        {/* 拉取结果提示 */}
        {fetchResult && (
          <div className={cn(
            'flex items-center gap-1.5 text-xs px-1',
            fetchResult.success ? 'text-emerald-600' : 'text-destructive'
          )}>
            {fetchResult.success ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
            <span>{fetchResult.message}</span>
          </div>
        )}

        <SettingsCard divided={false}>
          {/* 模型搜索过滤 */}
          {models.filter((m) => !m.enabled).length > 5 && (
            <div className="px-4 pt-3 pb-1">
              <div className="relative">
                <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={modelFilter}
                  onChange={(e) => setModelFilter(e.target.value)}
                  placeholder="搜索可用模型..."
                  className="h-8 text-sm pl-8"
                />
              </div>
            </div>
          )}

          {/* 可用模型计数 */}
          {models.filter((m) => !m.enabled).length > 0 && (
            <div className="px-4 pt-2 pb-1 text-xs text-muted-foreground">
              {modelFilter.trim()
                ? `${availableModels.length} / ${models.filter((m) => !m.enabled).length} 个可用模型`
                : `${models.filter((m) => !m.enabled).length} 个可用模型`}
            </div>
          )}

          <ScrollArea className={availableModels.length > 8 ? 'h-[280px]' : undefined}>
            <div className="divide-y divide-border/50">
              {availableModels.map((model) => (
                <div
                  key={model.id}
                  className="flex items-center gap-2 px-4 py-2.5 group cursor-pointer hover:bg-muted/30 transition-colors"
                  onClick={() => handleToggleModel(model.id)}
                >
                  <Plus size={14} className="text-muted-foreground flex-shrink-0" />
                  <span className="text-sm text-foreground flex-1">
                    {model.name}
                    {model.name !== model.id && (
                      <span className="text-muted-foreground ml-1">({model.id})</span>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); handleRemoveModel(model.id) }}
                    className="p-0.5 text-muted-foreground hover:text-destructive transition-colors opacity-0 group-hover:opacity-100"
                    title="删除"
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}

              {/* 搜索无结果提示 */}
              {modelFilter.trim() && availableModels.length === 0 && (
                <div className="px-4 py-6 text-center text-sm text-muted-foreground">
                  未找到匹配的模型
                </div>
              )}

              {/* 无可用模型提示 */}
              {!modelFilter.trim() && models.filter((m) => !m.enabled).length === 0 && models.length > 0 && (
                <div className="px-4 py-6 text-center text-sm text-muted-foreground">
                  所有模型已启用
                </div>
              )}
            </div>
          </ScrollArea>

          {/* 手动添加模型 */}
          <div className="flex items-center gap-2 px-4 py-2.5 border-t border-border/50">
            <Input
              value={newModelId}
              onChange={(e) => setNewModelId(e.target.value)}
              placeholder="模型 ID（如 claude-opus-4-6）"
              className="flex-1 h-8 text-sm"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  handleAddModel()
                }
              }}
            />
            <Input
              value={newModelName}
              onChange={(e) => setNewModelName(e.target.value)}
              placeholder="显示名称（可选）"
              className="flex-1 h-8 text-sm"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  handleAddModel()
                }
              }}
            />
            <Button
              variant="ghost"
              size="icon"
              type="button"
              onClick={handleAddModel}
              disabled={!newModelId.trim()}
              className="h-8 w-8 flex-shrink-0"
            >
              <Plus size={18} />
            </Button>
          </div>
        </SettingsCard>
      </SettingsSection>

      {/* 退出拦截弹窗 */}
      <AlertDialog open={showExitDialog} onOpenChange={setShowExitDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>放弃未保存的更改？</AlertDialogTitle>
            <AlertDialogDescription>
              {hasNoModels
                ? '当前尚未配置模型，建议先配置模型再保存。'
                : '您填写的内容尚未保存，确定要放弃编辑吗？'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={handleDiscard}>放弃编辑</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleSaveAndClose}
              disabled={saving || !name.trim() || !hasCredentials}
            >
              {saving ? <><Loader2 size={14} className="animate-spin" /> 保存中...</> : '保存并关闭'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

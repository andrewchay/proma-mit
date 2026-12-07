/**
 * VisionRelaySettings — 视觉助手（Vision Relay）设置
 *
 * 为兼容的 Pi 文本模型配置图片中转。
 */

import * as React from 'react'
import { atom, useAtom, useAtomValue } from 'jotai'
import { ChevronRight } from 'lucide-react'
import { toast } from 'sonner'
import { channelsAtom } from '@/atoms/chat-atoms'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { SettingsCard, SettingsRow } from './primitives'
import type { VisionRelayConfig } from '@/types/settings'
import { isVisionRelayEligibleForModel, resolveDeepSeekImageSupport } from '@/types/vision-relay'

/** 已知支持图片输入的供应商（用于过滤可选渠道） */
const VISION_CAPABLE_PROVIDERS = new Set([
  'anthropic',
  'openai',
  'google',
  'zhipu',
  'doubao',
  'qwen',
  'custom',
])

const visionRelayConfigAtom = atom<VisionRelayConfig | undefined>(undefined)
const visionRelaySavingAtom = atom(false)

export function VisionRelaySettings(): React.ReactElement | null {
  const channels = useAtomValue(channelsAtom).filter((channel) => channel.enabled)
  const [config, setConfig] = useAtom(visionRelayConfigAtom)
  const [saving, setSaving] = useAtom(visionRelaySavingAtom)

  // 加载渠道与当前配置
  React.useEffect(() => {
    let cancelled = false
    window.electronAPI.getSettings()
      .then((settings) => {
        if (!cancelled) setConfig(settings.visionRelay)
      })
      .catch(console.error)
    return () => { cancelled = true }
  }, [setConfig])

  const hasRelaySource = channels.some((channel) => channel.models.some((model) => (
    model.enabled && isVisionRelayEligibleForModel(channel.baseUrl, model.id)
  )))
  const visionChannels = channels.map((channel) => ({
    ...channel,
    models: channel.models.filter((model) => {
      if (!model.enabled) return false
      const supportsImages = resolveDeepSeekImageSupport(channel.baseUrl, model.id)
      return supportsImages ?? VISION_CAPABLE_PROVIDERS.has(channel.provider)
    }),
  })).filter((channel) => channel.models.length > 0)
  const selectedChannel = visionChannels.find((channel) => channel.id === config?.channelId)
  const selectedChannelModels = selectedChannel?.models ?? []

  /** 保存配置 */
  const saveConfig = async (next: VisionRelayConfig): Promise<void> => {
    setSaving(true)
    try {
      const settings = await window.electronAPI.updateSettings({ visionRelay: next })
      setConfig(settings.visionRelay)
    } catch (error) {
      console.error('[图片中转] 保存配置失败:', error)
      toast.error('保存图片中转配置失败')
    } finally {
      setSaving(false)
    }
  }

  const handleEnabledChange = async (enabled: boolean): Promise<void> => {
    if (!enabled) {
      await saveConfig({ enabled: false, channelId: config?.channelId ?? '', modelId: config?.modelId ?? '' })
      return
    }
    // 启用时要求已选渠道+模型
    if (!config?.channelId || !selectedChannelModels.some((model) => model.id === config.modelId)) {
      toast.error('请先选择视觉渠道与模型')
      return
    }
    await saveConfig({ enabled: true, channelId: config.channelId, modelId: config.modelId })
  }

  if (!hasRelaySource && !config?.channelId && !config?.enabled) return null

  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center gap-2 py-2 text-sm font-medium text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground group-open:rotate-90" />
        图片中转（高级）
        {config?.enabled && <span className="text-xs font-normal text-muted-foreground">已启用</span>}
      </summary>
      <SettingsCard>
        <SettingsRow
          label="启用图片中转"
          description="使用 DeepSeek V4 Pro 等兼容文本模型分析图片时，将图片和当前问题发送给所选视觉模型。"
        >
          <Switch
            checked={config?.enabled ?? false}
            disabled={saving}
            onCheckedChange={(value) => { void handleEnabledChange(value) }}
          />
        </SettingsRow>

        <div className="space-y-4 px-4 py-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">视觉渠道</label>
            <Select
              value={config?.channelId || undefined}
              disabled={saving}
              onValueChange={(channelId) => {
                const channel = visionChannels.find((item) => item.id === channelId)
                void saveConfig({
                  enabled: config?.enabled ?? false,
                  channelId,
                  modelId: channel?.models[0]?.id ?? '',
                })
              }}
            >
              <SelectTrigger className="w-full">
                <SelectValue placeholder="选择支持图片的渠道" />
              </SelectTrigger>
              <SelectContent>
                {visionChannels.length === 0 ? (
                  <div className="px-2 py-1.5 text-xs text-muted-foreground">请先添加并启用支持图片的模型。</div>
                ) : visionChannels.map((channel) => (
                  <SelectItem key={channel.id} value={channel.id}>
                    {channel.name} · {channel.provider}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">视觉模型</label>
            <Select
              value={config?.modelId || undefined}
              onValueChange={(modelId) => {
                void saveConfig({ enabled: config?.enabled ?? false, channelId: config?.channelId ?? '', modelId })
              }}
              disabled={saving || selectedChannelModels.length === 0}
            >
              <SelectTrigger className="w-full">
                <SelectValue placeholder={config?.channelId ? '选择模型' : '请先选择渠道'} />
              </SelectTrigger>
              <SelectContent>
                {selectedChannelModels.map((model) => (
                  <SelectItem key={model.id} value={model.id}>
                    {model.name ?? model.id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </SettingsCard>
    </details>
  )
}

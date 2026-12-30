/**
 * 语音输入设置服务
 *
 * 独立处理豆包 ASR 凭证，避免通过通用 settings IPC 暴露加密细节。
 */

import { openSecret, sealSecret } from './strong-storage'
import { safeStorage } from 'electron'
import type { VoiceDictationSettings, VoiceDictationSettingsUpdate } from '../../types'
import { getSettings, updateSettings } from './settings-service'

const DEFAULT_VOICE_DICTATION_SETTINGS: VoiceDictationSettings = {
  enabled: false,
  provider: 'doubao',
  appId: '',
  accessToken: '',
  resourceId: 'volc.seedasr.sauc.duration',
  language: '',
  endpointMode: 'async',
  outputMode: 'auto',
  customHotwords: '',
}

const TOKEN_MASK = '••••••••'

/** 浮窗只需要启用状态，不能获取账号、热词或密钥。 */
export function getVoiceOverlaySettings(): VoiceDictationSettings {
  return { ...DEFAULT_VOICE_DICTATION_SETTINGS, enabled: getSettings().voiceDictation?.enabled === true }
}

/** 设置页只显示是否配置。系统密钥库不可用时仍允许替换旧凭据。 */
export function getPublicVoiceSettings(): VoiceDictationSettings {
  const raw = getSettings().voiceDictation
  return readVoiceSettings((raw?.accessToken ?? raw?.accessKey) ? TOKEN_MASK : '')
}

/** 获取解密后的语音输入设置 */
function readVoiceSettings(replacement?: string): VoiceDictationSettings {
  const raw = getSettings().voiceDictation ?? {}
  const encryptedAccessToken = raw.accessToken ?? raw.accessKey ?? ''
  const settings = {
    ...DEFAULT_VOICE_DICTATION_SETTINGS,
    ...raw,
    accessKey: undefined,
    appId: raw.appId ?? raw.appKey ?? '',
    accessToken: replacement ?? openSecret(safeStorage, encryptedAccessToken),
    customHotwords: typeof raw.customHotwords === 'string' ? raw.customHotwords : '',
  }
  return settings
}

export function getVoiceDictationSettings(updates: VoiceDictationSettingsUpdate = {}): VoiceDictationSettings {
  const token = updates.accessToken === TOKEN_MASK ? undefined : updates.accessToken
  const current = readVoiceSettings(token)
  return { ...current, ...updates, accessToken: current.accessToken, provider: 'doubao' }
}

/** 保存语音输入设置，Access Token 加密后落盘 */
export function updateVoiceDictationSettings(
  updates: VoiceDictationSettingsUpdate,
): VoiceDictationSettings {
  const next = getVoiceDictationSettings(updates)
  // 旧版字段不得随展开操作再次落盘。
  Reflect.deleteProperty(next, 'accessKey')
  updateSettings({
    voiceDictation: {
      ...next,
      accessKey: undefined,
      accessToken: sealSecret(safeStorage, next.accessToken),
    },
  })

  return getPublicVoiceSettings()
}

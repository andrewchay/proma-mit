import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PluginManifest } from '@gravitas/shared'
import { writeFileAtomic } from '@gravitas/shared/utils/node'
import { getConfigDir } from './config-paths'

interface Preferences { version: 1; disabled: string[]; manifests: PluginManifest[] }
const path = () => join(getConfigDir(), 'plugin-preferences.json')
export function pluginPreferences(): Preferences {
  const file = path()
  if (!existsSync(file)) return { version: 1, disabled: [], manifests: [] }
  const data = JSON.parse(readFileSync(file, 'utf8'))
  if (data?.version !== 1 || !Array.isArray(data.disabled) || !data.disabled.every((id: unknown) => typeof id === 'string')
    || !Array.isArray(data.manifests)) throw new Error('插件配置损坏或版本不受支持')
  return data
}

export function changePluginPreferences(change: (data: Preferences) => void) {
  const data = pluginPreferences()
  change(data)
  writeFileAtomic(path(), JSON.stringify(data))
}

// 用户开关只能收窄权限，重新打开时仍需有效权益。
export function pluginSwitch(id: string, entitled: () => boolean) {
  return {
    isEnabled: () => entitled() && !pluginPreferences().disabled.includes(id),
    setEnabled: async (enabled: boolean) => {
      if (enabled && !entitled()) return false
      changePluginPreferences(data => {
        data.disabled = data.disabled.filter(key => key !== id)
        if (!enabled) data.disabled.push(id)
      })
      return true
    },
  }
}

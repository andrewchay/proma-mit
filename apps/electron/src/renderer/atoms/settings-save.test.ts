import { expect, test } from 'bun:test'
import { updateTheme } from './theme'
import { updateMarkdownFontSize } from './markdown-font-size'
import { updateStickyUserMessageEnabled } from './ui-preferences'
import { updateNotificationsEnabled, updateNotificationSound, updateNotificationSoundEnabled } from './notifications'
import { directory, searchSettings } from './settings-directory'

test('按全名可定位每一页，按颜色和字号也能找到外观', () => {
  for (const [id,,name] of directory) expect(searchSettings(name)[0]?.[0]).toBe(id)
  for (const query of ['图标颜色','颜色','外观 字号','跟随系统','配色','缩放']) {
    expect(searchSettings(query)[0]?.[0]).toBe('appearance')
  }
})

test('写入失败时通知调用方，主题缓存与预览字号保持原值', async () => {
  const previous = ['window', 'document', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  const writes: string[] = []
  const stub = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, value })
  try {
    stub('window', { electronAPI: { updateSettings: async () => { throw new Error('只读') } } })
    stub('document', { documentElement: { style: { setProperty: (key: string) => writes.push(key) } } })
    stub('localStorage', { setItem: (key: string) => writes.push(key) })
    for (const save of [
      () => updateTheme('special', 'peach'), () => updateMarkdownFontSize('large'),
      () => updateStickyUserMessageEnabled(true), () => updateNotificationsEnabled(false),
      () => updateNotificationSoundEnabled(false), () => updateNotificationSound('taskComplete', 'none', {}),
    ]) await expect(save()).rejects.toThrow('只读')
    expect(writes).toEqual([])
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

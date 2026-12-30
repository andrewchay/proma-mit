import { expect, mock, test } from 'bun:test'
import { buildElectronMock } from './testing/electron-mock'
import type { VoiceDictationPersistedSettings } from '../../types/settings'

let saved: VoiceDictationPersistedSettings = {}
const storage = buildElectronMock().safeStorage as typeof import('electron').safeStorage
let locked = false
mock.module('electron', () => ({ ...buildElectronMock(), safeStorage: { ...storage, isEncryptionAvailable: () => !locked } }))
mock.module('./settings-service', () => ({
  getSettings: () => ({ voiceDictation: saved }),
  updateSettings: ({ voiceDictation }: { voiceDictation: VoiceDictationPersistedSettings }) => {
    saved = { ...saved, ...voiceDictation }
  },
}))
const { getVoiceDictationSettings, getPublicVoiceSettings, getVoiceOverlaySettings, updateVoiceDictationSettings } =
  await import('./voice-dictation-settings-service')

test('语音浮窗只读取开关，设置页往返掩码不会覆盖凭据', () => {
  saved = {}
  const view = updateVoiceDictationSettings({ enabled: true, appId: 'test-app', accessToken: 'test-only', customHotwords: 'private-word' })
  expect(view.accessToken).toBe('••••••••')
  expect(JSON.stringify(saved)).not.toContain('test-only')
  expect(getVoiceOverlaySettings()).toMatchObject({ enabled: true, accessToken: '', appId: '', customHotwords: '' })
  expect(getVoiceDictationSettings(view).accessToken).toBe('test-only')
  updateVoiceDictationSettings({ ...view, language: 'en-US' })
  expect(getVoiceDictationSettings()).toMatchObject({ accessToken: 'test-only', language: 'en-US' })
  updateVoiceDictationSettings({ accessToken: '' })
  expect(getPublicVoiceSettings().accessToken).toBe('')
})

test('旧语音密钥无法解密时保留原值并允许用户显式替换', () => {
  saved = { accessKey: 'old-unreadable', enabled: true }
  expect(getPublicVoiceSettings()).toMatchObject({ accessToken: '••••••••', accessKey: undefined })
  expect(() => updateVoiceDictationSettings({ language: 'en-US' })).toThrow('解密失败')
  locked = true
  try {
    expect(() => updateVoiceDictationSettings({ accessToken: 'replacement' })).toThrow('未保存')
    expect(saved).toEqual({ accessKey: 'old-unreadable', enabled: true })
  } finally {
    locked = false
  }
  updateVoiceDictationSettings({ accessToken: 'replacement' })
  expect(saved.accessKey).toBeUndefined()
  expect(getVoiceDictationSettings().accessToken).toBe('replacement')
})

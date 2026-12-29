import { MAX_ATTACHMENT_SIZE } from '@gravitas/shared'
import type { QuickTaskOpenSessionData, QuickTaskSubmitInput, TrayOpenAgentSessionData, TrayCreateSessionData } from './settings'

function record(data: unknown): data is Record<string, unknown> {
  return !!data && typeof data === 'object' && !Array.isArray(data)
}

export function isTrayCreate(data: unknown): data is TrayCreateSessionData {
  return record(data) && (data.mode === 'chat' || data.mode === 'agent')
}

export function isTrayOpen(data: unknown): data is TrayOpenAgentSessionData {
  return record(data) && typeof data.sessionId === 'string' && !!data.sessionId.trim() && typeof data.title === 'string'
}

export function isQuickTask(data: unknown): data is QuickTaskSubmitInput {
  if (!record(data) || !isTrayCreate(data) || typeof data.text !== 'string') return false
  const files = data.files === undefined ? [] : data.files
  if (!Array.isArray(files) || (!data.text.trim() && !files.length)) return false
  for (const file of files) {
    if (!record(file) || typeof file.filename !== 'string' || !file.filename.trim() ||
      /[/\\\0]/.test(file.filename) || ['.', '..'].includes(file.filename) ||
      typeof file.mediaType !== 'string' || !file.mediaType.trim() ||
      typeof file.size !== 'number' || !Number.isSafeInteger(file.size) || file.size < 0) return false
    if (file.sourcePath !== undefined) {
      if (data.mode !== 'agent' || file.base64 !== undefined || typeof file.sourcePath !== 'string' ||
        !/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(file.sourcePath) || file.sourcePath.includes('\0')) return false
    } else {
      const b64 = file.base64
      if (typeof b64 !== 'string' || file.size > MAX_ATTACHMENT_SIZE || b64.length !== Math.ceil(file.size / 3) * 4 ||
        /[^A-Za-z0-9+/=]/.test(b64)) return false
      const padding = (3 - file.size % 3) % 3
      if (b64.indexOf('=') !== (padding ? b64.length - padding : -1) || !b64.endsWith('='.repeat(padding))) return false
    }
  }
  return true
}

type Listener = (event: unknown, data: unknown) => void
interface Receiver {
  on(channel: string, listener: Listener): unknown
  removeListener(channel: string, listener: Listener): unknown
}

export function subscribeWindowEvent<T>(ipc: Receiver, channel: string, valid: (data: unknown) => data is T,
  callback: (data: T) => void): () => void {
  let active = true
  const listener: Listener = (_, data) => { if (active && valid(data)) callback(data) }
  ipc.on(channel, listener)
  return () => {
    if (!active) return
    active = false
    ipc.removeListener(channel, listener)
  }
}

export function isQuickCommand(data: unknown, allowEmpty = false): data is QuickTaskOpenSessionData {
  if (!record(data) || typeof data.commandId !== 'string' ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(data.commandId)) return false
  return isQuickTask(data) || (allowEmpty && isTrayCreate(data) && typeof data.text === 'string' &&
    (data.files === undefined || (Array.isArray(data.files) && !data.files.length)))
}

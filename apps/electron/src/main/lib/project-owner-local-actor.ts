import { readFileSync } from 'node:fs'
import { getWorkflowIdentityDirectoryPath } from './config-paths'

export function assertLocalActorEnabled(): void {
  let input: unknown
  try { input = JSON.parse(readFileSync(getWorkflowIdentityDirectoryPath(), 'utf8')) }
  catch (cause) {
    if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') return
    throw new Error('本机身份目录不可读，请核查后重试')
  }
  if (!input || typeof input !== 'object' || !('users' in input) || !Array.isArray(input.users)) throw new Error('本机身份目录格式无效')
  const ids = new Set<string>()
  let enabled = false
  for (const user of input.users) {
    if (!user || typeof user !== 'object' || typeof user.id !== 'string' || !user.id.trim()
      || typeof user.enabled !== 'boolean' || ids.has(user.id)) throw new Error('本机身份目录格式无效')
    ids.add(user.id)
    if (user.id === 'local-user') enabled = user.enabled
  }
  if (!enabled) throw new Error('本机操作人未启用')
}

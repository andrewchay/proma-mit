import { test, expect } from 'bun:test'
import { delegationPolicy } from './official-delegation'
import { guardTool, registeredHandler } from '../capability-lease'

test('官方文本角色只收窄权限，模型建议不改变普通委派和显式选择', () => {
  const policy = (name: string) => delegationPolicy(name, 'bypassPermissions', 'zhipu', 'glm-5.3-flash', () => undefined)
  expect(policy('new-media-designer')).toEqual({ permissionMode: 'safe', disableTools: true, systemPromptMode: 'direct', thinkingLevel: 'low' })
  expect(policy('new-media-copywriter').thinkingLevel).toBeUndefined()
  expect(policy('review')).toEqual({ permissionMode: 'bypassPermissions', disableTools: false, systemPromptMode: 'standard' })
  expect(delegationPolicy('new-media-designer', 'safe', 'zhipu', 'glm-5.3-flash', () => 'high').thinkingLevel).toBe('high')
})

test('权限包装保留执行身份，冒用同名工具不能冒充原函数，撤权仍拒绝执行', async () => {
  const execute = async () => ({ content: 'ok', isError: false, toolCallId: '' })
  const guarded = guardTool({ name: 'nm_director_delegate', description: 'qa', parameters: { type: 'object', properties: {} }, execute },
    'qa-guard', () => false)
  expect(registeredHandler(guarded.execute)).toBe(execute)
  expect(registeredHandler(async () => execute())).not.toBe(execute)
  expect((await guarded.execute({}, { sessionId: 's', cwd: '/tmp' })).isError).toBe(true)
})

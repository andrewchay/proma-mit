import { expect, test } from 'bun:test'
import { directory, groups, preferences, searchSettings } from '../../atoms/settings-directory'
import { boundedRead, mcpInventory, probeService, settingsWorkspaceId } from './settings-scope'

test('七组偏好、应用与健康都有落点，旧设置入口不丢失', () => {
  expect(preferences.length).toBe(7)
  expect(new Set(directory.map(row => row[0])).size).toBe(directory.length)
  for (const name of groups) expect(directory.some(row => row[1] === name)).toBe(true)
  for (const id of ['general','shortcuts','about','channels','agent','tools','automation','verifier','bots','calendar','data','privacy','account']) {
    expect(directory.some(row => row[0] === id)).toBe(true)
  }
})

test('旧名称、混合大小写、全角和多词检索均可直达相应设置，不搜索凭证', () => {
  for (const [name, target] of Object.entries({
    '工作空间设置': 'agent', '快捷键管理': 'shortcuts', 'API KEY': 'channels', 'vision relay': 'vision',
    'Skill 集市': 'agent', 'Ｍｃｐ': 'mcp', '飞书': 'feishu', DingTalk: 'dingtalk', '内观': 'eval',
    '数据与用量': 'usage', '提示词管理': 'prompts', '配置快照': 'snapshots', '操作审计': 'privacy',
    '手机远程': 'companion', 'Computer Use': 'automation', '卡顿': 'performance', '验证器': 'verifier',
  } as const)) expect(searchSettings(name)[0]?.[0]).toBe(target)
  expect(searchSettings('  ')).toEqual([])
  expect(searchSettings('用户的机密字符串')).toEqual([])
})

test('项目内没有明确匹配的执行环境时不读全局会话工作区', () => {
  const a = { projectId: 'a', workspaceId: 'one' }
  expect(settingsWorkspaceId(true, 'a', a, 'two')).toBe('one')
  expect(settingsWorkspaceId(true, 'b', a, 'two')).toBeNull()
  expect(settingsWorkspaceId(true, 'a', null, 'two')).toBeNull()
  expect(settingsWorkspaceId(false, 'a', a, 'two')).toBe('two')
})

test('服务摘要不包含地址、参数、命令、环境变量、认证或上次失败原文', () => {
  const sensitive = 'sample-private-value'
  const list = mcpInventory({ servers: { ledger: {
    type: 'http', enabled: true, url: sensitive, headers: { Authorization: sensitive }, args: [sensitive],
    command: sensitive, env: { TOKEN: sensitive }, lastTestResult: { success: false, timestamp: 1, message: sensitive },
  } } })
  expect(list).toEqual([{ name: 'ledger', type: 'http', enabled: true }])
  expect(JSON.stringify(list)).not.toContain(sensitive)
})

test('单个来源挂起和同步抛错时，其他来源仍可读取', async () => {
  const outcomes = await Promise.allSettled([
    boundedRead(() => new Promise(() => {}), 5),
    boundedRead(() => { throw Error('不可用') }),
    boundedRead(async () => '已读取'),
  ])
  expect(outcomes.map(s => s.status)).toEqual(['rejected', 'rejected', 'fulfilled'])
})

test('诊断只检测指定命令，不传递参数或转发服务异常，停用和换类型后拒绝重试', async () => {
  const local = { type: 'stdio', enabled: true, command: 'test-command', args: ['private'] } as const
  const calls: unknown[] = []
  let enabled = true
  const api: Parameters<typeof probeService>[2] = {
    getWorkspaceMcpConfig: async () => ({ servers: { sheet: { ...local, args: [...local.args], enabled } } }),
    testMcpServer: async (...args) => { calls.push(args); return {success:true,message:'private'} },
    connectMcpServer: async () => { calls.push('unexpected'); throw Error('private') },
  }
  const server = { name:'sheet', type:'stdio', enabled:true } as const
  const result = await probeService('one',server,api)
  expect(result.ok).toBe(true)
  expect(result.text).not.toContain('private')
  expect((await probeService('one',{...server,type:'http'},api)).ok).toBe(false)
  enabled = false
  expect((await probeService('one',server,api)).ok).toBe(false)
  expect(calls).toEqual([['sheet',{ enabled:true,type:'stdio',command:'test-command' }]])
})

test('远程诊断只连接当前环境的单个服务，失败信息脱敏', async () => {
  const calls: unknown[] = []
  const result = await probeService('room',{ name:'remote',type:'http',enabled:true },{
    getWorkspaceMcpConfig: async () => ({servers:{remote:{type:'http',enabled:true,url:'private'}}}),
    testMcpServer: async () => { calls.push('unexpected'); throw Error('private') },
    connectMcpServer: async (...args) => { calls.push(args); throw Error('private') },
  })
  expect(calls).toEqual([['room','remote']])
  expect(result.ok).toBe(false)
  expect(result.text).not.toContain('private')
})

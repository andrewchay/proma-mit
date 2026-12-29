import { workflowTools, bindWorkflowDispatch, claimWorkflowDispatch } from './workflow-runtime-scope'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { WORKFLOW_FORMAT, type AgentSendInput, type WorkflowDefinition } from '@gravitas/shared'
import { createAgentWorkspace, saveWorkspaceMcpConfig } from './agent-workspace-manager'
import { getWorkspaceSkillsDir } from './config-paths'
import { executeWorkflowAgentNode, getActiveWorkflowAgentSession, type WorkflowAgentRunner } from './workflow-agent-executor'
import { createWorkflowRun, publishWorkflowDefinition, saveWorkflowDefinition } from './workflow-service'

const TEST_DIR = '/tmp/paa-workflow-agent-executor-test'

function setupWorkflow(): WorkflowDefinition {
  const workspace = createAgentWorkspace('执行器工作区')
  const skillDir = join(getWorkspaceSkillsDir(workspace.slug), 'project-review')
  mkdirSync(skillDir, { recursive: true })
  writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: 项目复盘\nversion: 1.0.0\n---\n', 'utf-8')
  saveWorkspaceMcpConfig(workspace.slug, { servers: { nocobase: { type: 'http', url: 'https://example.com/mcp', enabled: true } } })
  const now = Date.now()
  const definition: WorkflowDefinition = {
    format: WORKFLOW_FORMAT,
    formatVersion: '1.0',
    id: 'risk-agent',
    workspaceId: workspace.id,
    name: '风险收集',
    status: 'draft',
    version: '0.1.0',
    trigger: { kind: 'manual' },
    nodes: [
      { id: 'start', kind: 'start', title: '开始' },
      {
        id: 'collect', kind: 'agent', title: '收集风险', config: { prompt: '收集风险' },
        capabilityPolicy: { skills: [{ slug: 'project-review', version: '1.0.0' }], mcpServers: [{ name: 'nocobase' }], allowedTools: ['Read'] },
      },
      { id: 'end', kind: 'end', title: '结束' },
    ],
    edges: [{ id: 'a', from: 'start', to: 'collect' }, { id: 'b', from: 'collect', to: 'end' }],
    layout: { nodes: { start: { x: 0, y: 0 }, collect: { x: 100, y: 0 }, end: { x: 200, y: 0 } } },
    createdAt: now,
    updatedAt: now,
  }
  saveWorkflowDefinition(definition)
  return publishWorkflowDefinition(definition.id, { version: '1.0.0' })
}

describe('Workflow Agent 节点执行器', () => {
  beforeAll(() => { process.env.PROMA_TEST_CONFIG_DIR = TEST_DIR })
  beforeEach(() => { rmSync(TEST_DIR, { recursive: true, force: true }); mkdirSync(TEST_DIR, { recursive: true }) })
  afterAll(() => { rmSync(TEST_DIR, { recursive: true, force: true }); delete process.env.PROMA_TEST_CONFIG_DIR })

  test('Given 就绪 Agent 节点 When 执行 Then 传递最小能力策略并推进后继节点', async () => {
    const definition = setupWorkflow()
    const run = createWorkflowRun(definition.id, { projectId: 'p-1' })
    let capturedInput: AgentSendInput | undefined
    const runner: WorkflowAgentRunner = {
      async run(input, callbacks) {
        capturedInput = input
        callbacks.onComplete()
      },
    }

    const result = await executeWorkflowAgentNode(definition.id, run.id, 'collect', 'channel-1', undefined, {
      runner,
      sessionFactory: { create: () => ({ id: 'agent-session-1' }) },
    })

    expect(capturedInput?.workflowCapabilityPolicy?.mcpServers).toEqual([{ name: 'nocobase' }])
    expect(capturedInput?.workflowCapabilityPolicy?.skills).toEqual([{ slug: 'project-review', version: '1.0.0' }])
    expect(capturedInput?.userMessage).toContain('"projectId":"p-1"')
    expect(result.nodeRuns?.collect?.status).toBe('completed')
    expect(result.nodeRuns?.end?.status).toBe('ready')
    expect(result.nodeRuns?.collect?.output).toEqual({ agentSessionId: 'agent-session-1' })
  })

  test('Given Agent 返回错误 When 执行 Then 记录可重试失败而非静默完成', async () => {
    const definition = setupWorkflow()
    const run = createWorkflowRun(definition.id, {})
    const runner: WorkflowAgentRunner = {
      async run(_input, callbacks) { callbacks.onError('模型不可用') },
    }

    const result = await executeWorkflowAgentNode(definition.id, run.id, 'collect', 'channel-1', undefined, {
      runner,
      sessionFactory: { create: () => ({ id: 'agent-session-2' }) },
    })

    expect(result.status).toBe('failed')
    expect(result.nodeRuns?.collect?.error).toEqual({ code: 'agent_execution_failed', message: '模型不可用', category: 'transient', retryable: true })
  })

  test('工具无实际成功回执时阻断，取消后仍可核账且不能重发', async () => {
    const published = setupWorkflow()
    saveWorkflowDefinition({
      ...published,
      nodes: published.nodes.map((node) => node.id === 'collect'
        ? { ...node, kind: 'tool', config: { toolName: 'mcp__nocobase__create_task' }, capabilityPolicy: { allowedTools: ['mcp__nocobase__create_task'], mcpServers: [{ name: 'nocobase' }] } }
        : node),
    })
    const run = createWorkflowRun(published.id, { title: '受控任务' })
    const result = await executeWorkflowAgentNode(published.id, run.id, 'collect', 'channel-1', undefined, {
      runner: { async run(_input, cb) { cb.onComplete([]) } },
      sessionFactory: { create: () => ({ id: 'empty' }) },
    })
    expect(result.status).toBe('blocked')
    const flow = await import('./workflow-service')
    const next = createWorkflowRun(published.id, {})
    flow.acquireWorkflowSideEffectLease(published.id, next.id, 'collect')
    flow.cancelWorkflowRun(published.id, next.id)
    const pending = () => flow.listRecoverableWorkflowRuns().some(r => r.id === next.id)
    expect(pending()).toBe(true)
    expect(() => flow.resolveWorkflowSideEffect(published.id, next.id, 'collect', 'retry')).toThrow()
    const done = flow.resolveWorkflowSideEffect(published.id, next.id, 'collect', 'confirm')
    expect(done.status).toBe('cancelled')
    expect(done.nodeRuns.collect?.sideEffect?.status).toBe('confirmed')
    expect(pending()).toBe(false)
  })

  test('SDK 原生工具调用和成功回执可以确认并恢复结构化结果', async () => {
    const published = setupWorkflow()
    saveWorkflowDefinition({
      ...published,
      nodes: published.nodes.map((node) => node.id === 'collect'
        ? { ...node, kind: 'tool', config: { toolName: 'mcp__nocobase__create_task' }, capabilityPolicy: { allowedTools: ['mcp__nocobase__create_task'], mcpServers: [{ name: 'nocobase' }] } }
        : node),
    })
    const run = createWorkflowRun(published.id, { title: '受控任务' })
    let idempotencyKey = ''
    let allowedTools: string[] | undefined
    const result = await executeWorkflowAgentNode(published.id, run.id, 'collect', 'channel-1', undefined, {
      runner: { async run(input, callbacks) {
        idempotencyKey = input.userMessage.match(/<workflow_idempotency_key>\n([^\n]+)/)?.[1] ?? ''
        allowedTools = input.workflowCapabilityPolicy?.allowedTools
        let hits = 0
        const tools = () => workflowTools<{name:string;execute:(args:object)=>Promise<void>}>([{name:'mcp__nocobase__create_task', async execute(_args: object) { hits++ }}], input.workflowCapabilityPolicy)
        await expect(tools()[0]!.execute({title:'错误'})).rejects.toThrow('参数')
        await tools()[0]!.execute({title:'受控任务'})
        await expect(tools()[0]!.execute({title:'再次写入'})).rejects.toThrow('已派发')
        expect(hits).toBe(1)
        callbacks.onComplete([
          { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'invoke', name: 'mcp__nocobase__create_task' }] } },
          { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'invoke', is_error: false, content: [{ type: 'text', text: 'created' }] }] } },
          { type: 'assistant', message: { content: [{ type: 'text', text: '{"created":true}' }] } },
        ] as unknown as import('@gravitas/shared').AgentMessage[])
      } },
      sessionFactory: { create: () => ({ id: 'mcp-session-1' }) },
    })
    expect(result.nodeRuns.collect?.output).toMatchObject({result:{created:true}})
    expect(idempotencyKey).toBe(`${published.id}:${run.id}:collect`)
    expect(allowedTools).toEqual(['mcp__nocobase__create_task'])
    expect(result.nodeRuns?.collect?.sideEffect?.status).toBe('confirmed')
  })

  test('Given 已授权 Tool 节点 When 受控 MCP 执行 Then 收到稳定幂等键且只获得声明工具', async () => {
    const published = setupWorkflow()
    saveWorkflowDefinition({
      ...published,
      nodes: published.nodes.map((node) => node.id === 'collect'
        ? { ...node, kind: 'tool', config: { toolName: 'mcp__nocobase__create_task' }, capabilityPolicy: { allowedTools: ['mcp__nocobase__create_task'], mcpServers: [{ name: 'nocobase' }] } }
        : node),
    })
    const run = createWorkflowRun(published.id, { title: '受控任务' })
    let idempotencyKey = ''
    let allowedTools: string[] | undefined
    const result = await executeWorkflowAgentNode(published.id, run.id, 'collect', 'channel-1', undefined, {
      runner: { async run(input, callbacks) {
        idempotencyKey = input.userMessage.match(/<workflow_idempotency_key>\n([^\n]+)/)?.[1] ?? ''
        allowedTools = input.workflowCapabilityPolicy?.allowedTools
        let hits = 0
        const tools = () => workflowTools<{name:string;execute:(args:object)=>Promise<void>}>([{name:'mcp__nocobase__create_task', async execute(_args: object) { hits++ }}], input.workflowCapabilityPolicy)
        await expect(tools()[0]!.execute({title:'错误'})).rejects.toThrow('参数')
        await tools()[0]!.execute({title:'受控任务'})
        await expect(tools()[0]!.execute({title:'再次写入'})).rejects.toThrow('已派发')
        expect(hits).toBe(1)
        callbacks.onComplete([{ id: 'mcp-result', role: 'assistant', events: [
          { type: 'tool_start', toolUseId: 'call', toolName: 'mcp__nocobase__create_task', input: {} },
          { type: 'tool_result', toolUseId: 'call', isError: false, result: 'created' },
        ], content: '{"created":true}', createdAt: 1 }])
      } },
      sessionFactory: { create: () => ({ id: 'mcp-session-1' }) },
    })
    expect(idempotencyKey).toBe(`${published.id}:${run.id}:collect`)
    expect(allowedTools).toEqual(['mcp__nocobase__create_task'])
    expect(result.nodeRuns?.collect?.sideEffect?.status).toBe('confirmed')
  })

  test('Given outputSchema When Agent returns matching JSON Then it persists structured result', async () => {
    const published = setupWorkflow()
    saveWorkflowDefinition({
      ...published,
      nodes: published.nodes.map((node) => node.id === 'collect'
        ? { ...node, config: { prompt: '收集风险', outputSchema: { type: 'object', required: ['count'], properties: { count: { type: 'integer' } } } } }
        : node),
    })
    const run = createWorkflowRun(published.id, {})
    const result = await executeWorkflowAgentNode(published.id, run.id, 'collect', 'channel-1', undefined, {
      runner: { async run(_input, callbacks) { callbacks.onComplete([{ id: 'message-1', role: 'assistant', content: '{"count":2}', createdAt: 1 }]) } },
      sessionFactory: { create: () => ({ id: 'agent-session-3' }) },
    })
    expect(result.nodeRuns?.collect?.output).toEqual({ agentSessionId: 'agent-session-3', result: { count: 2 } })
  })

  test('Given 上游节点输出映射 When 执行 Agent Then 仅传入已解析的结构化节点输入', async () => {
    const published = setupWorkflow()
    saveWorkflowDefinition({
      ...published,
      nodes: [
        published.nodes[0]!,
        { id: 'prepare', kind: 'transform', title: '整理', config: { assignments: { risk: '$input.risk' } } },
        { ...published.nodes[1]!, config: { prompt: '收集风险', inputMapping: { projectId: '$input.projectId', risk: '$nodes.prepare.output.risk' } }, },
        published.nodes[2]!,
      ],
      edges: [{ id: 'start-prepare', from: 'start', to: 'prepare' }, { id: 'prepare-collect', from: 'prepare', to: 'collect' }, { id: 'collect-end', from: 'collect', to: 'end' }],
      layout: { nodes: { start: { x: 0, y: 0 }, prepare: { x: 80, y: 0 }, collect: { x: 160, y: 0 }, end: { x: 240, y: 0 } } },
    })
    const run = createWorkflowRun(published.id, { projectId: 'p-1', risk: 'budget' })
    const { executeWorkflowDeterministicNode } = await import('./workflow-deterministic-executor')
    executeWorkflowDeterministicNode(published.id, run.id, 'prepare')
    let message = ''
    await executeWorkflowAgentNode(published.id, run.id, 'collect', 'channel-1', undefined, {
      runner: { async run(input, callbacks) { message = input.userMessage; callbacks.onComplete() } },
      sessionFactory: { create: () => ({ id: 'agent-session-dataflow-1' }) },
    })
    expect(message).toContain('<workflow_node_input>\n{"projectId":"p-1","risk":"budget"}')
    expect(message).not.toContain('"risk":"$nodes.prepare.output.risk"')
  })

  test('Given outputSchema When Agent returns incompatible text Then it records retryable contract failure', async () => {
    const published = setupWorkflow()
    saveWorkflowDefinition({
      ...published,
      nodes: published.nodes.map((node) => node.id === 'collect'
        ? { ...node, config: { prompt: '收集风险', outputSchema: { type: 'object', required: ['count'] } } }
        : node),
    })
    const run = createWorkflowRun(published.id, {})
    const result = await executeWorkflowAgentNode(published.id, run.id, 'collect', 'channel-1', undefined, {
      runner: { async run(_input, callbacks) { callbacks.onComplete([{ id: 'message-2', role: 'assistant', content: '不是 JSON', createdAt: 1 }]) } },
      sessionFactory: { create: () => ({ id: 'agent-session-4' }) },
    })
    expect(result.nodeRuns?.collect?.error?.code).toBe('output_schema_invalid')
    expect(result.nodeRuns?.collect?.error?.category).toBe('validation')
    expect(result.nodeRuns?.collect?.error?.retryable).toBe(false)
  })

  test('getActiveWorkflowAgentSession 在执行 agent 节点期间可查询，结束后清理', async () => {
    const published = setupWorkflow()
    const run = createWorkflowRun(published.id, {})
    let releaseRun: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { releaseRun = resolve })
    let seenDuringRun: unknown = 'not-called'
    const execution = executeWorkflowAgentNode(published.id, run.id, 'collect', 'channel-1', undefined, {
      runner: {
        async run(_input, callbacks) {
          // 执行期间应注册活跃会话
          seenDuringRun = getActiveWorkflowAgentSession(run.id)
          await gate
          callbacks.onComplete([{ id: 'message-3', role: 'assistant', content: 'ok', createdAt: 1 }])
        },
      },
      sessionFactory: { create: () => ({ id: 'agent-session-stop-1' }) },
    })
    // 等待 runner 已进入执行（注册已生效）
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(seenDuringRun).toEqual({ workflowId: published.id, sessionId: 'agent-session-stop-1' })
    expect(getActiveWorkflowAgentSession(run.id)).toEqual({ workflowId: published.id, sessionId: 'agent-session-stop-1' })
    releaseRun?.()
    await execution
    // 结束后清理
    expect(getActiveWorkflowAgentSession(run.id)).toBeUndefined()
  })
  test('Given 领取后创建会话期间被取消 When 会话就绪 Then 不发送请求', async () => {
    const { cancelWorkflowRun } = await import('./workflow-service')
    const definition = setupWorkflow()
    const run = createWorkflowRun(definition.id, {})
    let sends = 0
    await expect(executeWorkflowAgentNode(definition.id, run.id, 'collect', 'channel', undefined, {
      sessionFactory: { create() {
        cancelWorkflowRun(definition.id, run.id)
        return { id: 'cancelled-session' }
      } },
      runner: { async run() { sends++ } },
    })).rejects.toThrow('过期')
    expect(sends).toBe(0)
  })

  test('Given 代理执行期间抛错 When 重新读取 Then 失败归属独立会话和尝试', async () => {
    const definition = setupWorkflow()
    const run = createWorkflowRun(definition.id, {})
    const failed = await executeWorkflowAgentNode(definition.id, run.id, 'collect', 'channel', undefined, {
      sessionFactory: { create: () => ({ id: 'only-session' }) },
      runner: { async run() { throw new Error('中断') } },
    })
    expect(failed.nodeRuns.collect?.status).toBe('failed')
    expect(failed.nodeRuns.collect?.agentSessionId).toBe('only-session')
    expect(failed.nodeRuns.collect?.attemptId).not.toBe('only-session')
  })


  for (const stoppedByUser of [false, true]) {
    test('回执失败或停止不能推进后继节点 stopped=' + stoppedByUser, async () => {
      const definition = setupWorkflow()
      const run = createWorkflowRun(definition.id, {})
      const result = await executeWorkflowAgentNode(definition.id, run.id, 'collect', 'channel-1', undefined, {
        runner: { async run(_input, cb) { cb.onComplete([], { stoppedByUser, resultSubtype: 'error_during_execution' }) } },
        sessionFactory: { create: () => ({ id: 'qa-failed' }) },
      })
      expect(result.nodeRuns?.collect?.status).toBe('failed')
      expect(result.nodeRuns?.collect?.error?.retryable).toBe(!stoppedByUser)
      expect(result.nodeRuns?.end?.status).not.toBe('ready')
    })
  }
})

test('Pi、通用工具表与权限回调共用一次派发，过期尝试不可执行', async () => {
  const policy = {allowedTools:['Write','Read']}
  let hits = 0
  let cancelled = true
  const claimed = bindWorkflowDispatch(policy,'Write',{target:'a'},'action',()=>{
    if (cancelled) throw Error('已取消')
  })
  const [pi] = workflowTools<{name:string;execute:(id:string,input:object)=>Promise<void>}>([{name:'Write',async execute(_id:string,_input:object){hits++}}],policy,1)
  await expect(pi!.execute('t',{target:'a'})).rejects.toThrow('已取消')
  cancelled = false
  expect(() => claimWorkflowDispatch(policy,'Read',{})).toThrow()
  await expect(pi!.execute('t',{target:'a',idempotencyKey:'fake'})).rejects.toThrow('幂等键')
  await pi!.execute('t',{target:'a',idempotencyKey:'action'})
  expect(claimed()).toBe(true)
  expect(()=>claimWorkflowDispatch(policy,'Write',{target:'a'})).toThrow('已派发')
  expect(hits).toBe(1)
})

test('工作流允许 ReadSkill 时仍须核验具体技能', async () => {
  const policy = {allowedTools:['ReadSkill'],skills:[{slug:'one',version:'1'}]}
  const [read] = workflowTools<{name:string;execute:(input:object)=>Promise<string>}>([{name:'ReadSkill',async execute(_input:object){return 'ok'}}],policy)
  await expect(read!.execute({skill_slug:'two'})).rejects.toThrow('未授权')
  expect(await read!.execute({skill_slug:'one'})).toBe('ok')
})

test('人工重试仍须带原幂等键，输入不得自带冲突键', () => {
  const policy = {allowedTools:['Write']}
  bindWorkflowDispatch(policy,'Write',{},'action',()=>true,true)
  expect(()=>claimWorkflowDispatch(policy,'Write',{})).toThrow('幂等键')
  expect(()=>claimWorkflowDispatch(policy,'Write',{idempotency_key:'action'})).not.toThrow()
  const other = {...policy}
  bindWorkflowDispatch(other,'Write',{idempotencyKey:'other'},'action',()=>true)
  expect(()=>claimWorkflowDispatch(other,'Write',{idempotencyKey:'other'})).toThrow('幂等键')
})

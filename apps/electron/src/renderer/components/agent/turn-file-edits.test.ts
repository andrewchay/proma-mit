import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { collectFileChanges } from './turn-file-edits'
import type { SDKMessage, SDKAssistantMessage, SDKUserMessage } from '@gravitas/shared'
import { AgentMessages } from './AgentMessages'
import { TooltipProvider } from '@/components/ui/tooltip'

function assistantWithToolUses(...toolUses: Array<{ id: string; name: string; input: Record<string, unknown> }>): SDKAssistantMessage {
  return {
    type: 'assistant',
    message: { content: toolUses.map((tu) => ({ type: 'tool_use', id: tu.id, name: tu.name, input: tu.input })) },
  } as unknown as SDKAssistantMessage
}

function userWithToolResults(...results: Array<{ toolUseId: string; isError: boolean }>): SDKUserMessage {
  return {
    type: 'user',
    message: { content: results.map((r) => ({ type: 'tool_result', tool_use_id: r.toolUseId, is_error: r.isError })) },
  } as unknown as SDKUserMessage
}

describe('Turn 级文件改动收集', () => {
  test('Edit 工具收集 old/new 片段并按文件归组', () => {
    const messages = [
      assistantWithToolUses(
        { id: 't1', name: 'Edit', input: { file_path: '/a.ts', old_string: 'foo', new_string: 'bar' } },
        { id: 't2', name: 'Edit', input: { file_path: '/a.ts', old_string: 'baz', new_string: 'qux' } },
        { id: 't3', name: 'Edit', input: { file_path: '/b.ts', old_string: 'x', new_string: 'y' } },
      ),
    ] as SDKMessage[]
    const changes = collectFileChanges(messages)
    expect(changes.map((c) => c.path)).toEqual(['/a.ts', '/b.ts'])
    expect(changes[0]?.ops).toEqual([
      { oldStr: 'foo', newStr: 'bar' },
      { oldStr: 'baz', newStr: 'qux' },
    ])
  })

  test('MultiEdit 展开为多段操作', () => {
    const messages = [
      assistantWithToolUses({
        id: 't1',
        name: 'MultiEdit',
        input: {
          file_path: '/a.ts',
          edits: [
            { old_string: 'a', new_string: 'b' },
            { old_string: 'c', new_string: 'd' },
          ],
        },
      }),
    ] as SDKMessage[]
    const changes = collectFileChanges(messages)
    expect(changes[0]?.ops).toHaveLength(2)
  })

  test('Write 工具计入文件列表但无 diff 片段', () => {
    const messages = [
      assistantWithToolUses({ id: 't1', name: 'Write', input: { file_path: '/new.ts', content: 'full' } }),
    ] as SDKMessage[]
    const changes = collectFileChanges(messages)
    expect(changes).toEqual([{ path: '/new.ts', ops: [] }])
  })

  test('失败的工具调用被排除', () => {
    const messages = [
      assistantWithToolUses(
        { id: 't1', name: 'Edit', input: { file_path: '/ok.ts', old_string: 'a', new_string: 'b' } },
        { id: 't2', name: 'Edit', input: { file_path: '/fail.ts', old_string: 'a', new_string: 'b' } },
      ),
      userWithToolResults({ toolUseId: 't2', isError: true }),
    ] as SDKMessage[]
    const changes = collectFileChanges(messages)
    expect(changes.map((c) => c.path)).toEqual(['/ok.ts'])
  })

  test('非修改类工具被忽略', () => {
    const messages = [
      assistantWithToolUses({ id: 't1', name: 'Read', input: { file_path: '/a.ts' } }),
    ] as SDKMessage[]
    expect(collectFileChanges(messages)).toEqual([])
  })

  test('Given 本轮包含旧版写工具和脚本产物链接 When 汇总 Then 两者都可从回复底部访问且同一文件不重复', () => {
    const messages = [
      assistantWithToolUses({ id: 'w1', name: 'write', input: { path: './brief.md' } }),
      userWithToolResults({ toolUseId: 'w1', isError: false }),
      {
        type: 'assistant',
        message: { content: [{ type: 'text', text: '[简报](/workspace/brief.md) 和 [报告](<file:///workspace/研究 报告.pdf>)' }] },
      } as SDKMessage,
    ]
    expect(collectFileChanges(messages, '/workspace')).toEqual([
      { path: './brief.md', ops: [] },
      { path: '/workspace/研究 报告.pdf', ops: [] },
    ])
  })

  test('Given 最终消息还在实时缓存中 When 流式结束 Then 立即显示回复底部文件入口', () => {
    const liveMessages = [{
      type: 'assistant', uuid: 'finished-assistant',
      message: { content: [{ type: 'text', text: '[打开分析报告](/workspace/generated.pdf)' }] },
    } as SDKMessage]
    const render = (streaming: boolean) => renderToStaticMarkup(createElement(
      TooltipProvider, null, createElement(AgentMessages, {
        sessionId: 'collaboration-child', sessionPath: '/workspace', liveMessages, streaming,
      }),
    ))
    expect(render(true)).toContain('>打开分析报告<')
    expect(render(true)).not.toContain('>generated.pdf<')
    expect(render(false)).toContain('>generated.pdf<')
  })
})

test('已迁移历史只允许内联差异，旧写入与正文链接不能跳到同名文件', () => {
  const root = '/home/user/.proma/agent-workspaces/old/project'
  const recorded = [
    assistantWithToolUses({ id: 'e1', name: 'Edit', input: { file_path: root + '/a.ts', old_string: 'a', new_string: 'b' } }),
    userWithToolResults({ toolUseId: 'e1', isError: false }),
    { type: 'assistant', uuid: 'end', message: { content: [{ type: 'text', text: '[报告](' + root + '/report.pdf)' }] } },
  ] as SDKMessage[]
  const render = (sessionPath: string) => renderToStaticMarkup(createElement(
    TooltipProvider, null, createElement(AgentMessages, {
      sessionId: 'qa', sessionPath, persistedSDKMessages: recorded, messagesLoaded: true, streaming: false,
    }),
  ))
  const migrated = render('/other/project')
  expect(migrated).toContain('历史差异')
  expect(migrated).toContain('历史记录')
  expect(migrated).not.toContain('在右侧预览 ' + root)
  expect(render(root)).toContain('在右侧预览 ' + root)
})

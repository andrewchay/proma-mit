import { expect, test } from 'bun:test'
import { createStore, Provider } from 'jotai'
import { renderToStaticMarkup } from 'react-dom/server'
import type { OwnerManagementMessage, OwnerManagementView } from '@gravitas/shared'
import { getOwnerManagementEditor, ownerManagementEditorsAtom } from '../../atoms/project-owner-management-atoms'
import { OwnerConversationUpdates } from './OwnerConversationUpdates'

test('项目列表只把当前请求放入待决列表，隐藏历史和资料正文', () => {
  const store = createStore()
  const makeMessage = (id: string, eventId: string, taskId?: string): OwnerManagementMessage => ({
    id, eventId, projectId: 'project-1', conversationId: 'conversation-1', taskId,
    role: 'assistant', kind: 'attention', content: '私有项目正文', createdAt: 1,
  })
  const view: OwnerManagementView = {
    manager: { schemaVersion: 1, projectId: 'project-1', ownerId: 'owner-1', conversationId: 'conversation-1', revision: 1, status: 'active', createdAt: 1, updatedAt: 1 },
    messages: [
      makeMessage('old-source', 'owner-source-wait:old'),
      makeMessage('budget', 'owner-budget:active'),
      makeMessage('tool', 'owner-tool-wait:active', 'task-1'),
      makeMessage('scope', 'owner-delivery-scope:active'),
    ],
    pendingEvents: 0, questions: [], budgetCheckpointMessageIds: ['budget'], scopePromptMessageIds: ['scope'], toolPromptMessageIds: ['tool'],
  }
  const initial = getOwnerManagementEditor(new Map(), 'project-1')
  const render = () => renderToStaticMarkup(<Provider store={store}>
    <OwnerConversationUpdates projects={[{ id: 'project-1', title: '测试项目' }]} onOpen={() => {}} />
  </Provider>)
  store.set(ownerManagementEditorsAtom, new Map([['project-1', { ...initial, view }]]))
  const markup = render()
  expect(markup).toContain('待你决定')
  expect(markup).toContain('确认是否继续使用项目预算')
  expect(markup).toContain('决定受阻任务的执行方式')
  expect(markup).toContain('确认新的交付范围')
  expect(markup).not.toContain('原文')
  expect(markup).not.toContain('私有项目正文')
  store.set(ownerManagementEditorsAtom, new Map([['project-1', { ...initial, view: {
    ...view, budgetCheckpointMessageIds: [], scopePromptMessageIds: [], toolPromptMessageIds: [],
  } }]]))
  expect(render()).toBe('')
})

import { createHash } from 'node:crypto'
import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildElectronMock } from './testing/electron-mock'

const directory = mkdtempSync(join(tmpdir(), 'owner-publication-'))
process.env.PROMA_TEST_CONFIG_DIR = directory
mock.module('electron', () => buildElectronMock())
let planRevision = 1
mock.module('./project-owner-plan-service', () => ({
  getProjectOwnerPlanDraft: () => ({ state: 'confirmed', revision: planRevision, goalRevision: 1, planVersion: 1 }),
}))
mock.module('./project-owner-management-questions', () => ({ getOwnerManagementDeliveryDetails: () => ({ deliveryValidations: [] }) }))
const store = await import('./project-sqlite-store')
const goals = await import('./project-owner-goal-service')
const management = await import('./project-owner-management-store')
const publication = await import('./project-owner-publication')

beforeAll(() => store.initProjectDb())
afterAll(() => { store.closeProjectDb(); rmSync(directory, { recursive: true, force: true }) })

function fixture() {
  const project = store.createProject({ title: '汇率兑换器', description: '发布经核验的兑换说明' })
  goals.saveProjectOwnerGoalDraft(project.id, 0, { objective: '交付汇率兑换器', constraints: [], acceptanceCriteria: [] })
  const content = '10 USD 按冻结汇率换算后为 70 CNY。'
  const artifactHash = createHash('sha256').update(content).digest('hex')
  const message = management.appendOwnerManagementMessage({ projectId: project.id, eventId: 'delivery-' + project.id, role: 'assistant',
    kind: 'delivery', content: '成果已交付', delivery: { schemaVersion: 1, planVersion: 1, items: [{ stepKey: 'converter', title: '换算结果', artifactHash, content,
      ownerDecision: '核验通过', reviewerSummary: '已复算', acceptanceCriteria: ['10 USD = 70 CNY'] }] } })
  const destinationId = 'target-' + project.id
  store.getProjectDb().prepare("INSERT INTO project_owner_external_sources(id,project_id,platform,bot_id,kind,target,sender_id) VALUES (?,?,'feishu','bot','chat',?,'sender')")
    .run(destinationId, project.id, 'chat-' + project.id)
  return { projectId: project.id, destinationId, reference: { messageId: message.id, artifactHash, stepKey: 'converter' }, content }
}

test('Given待发布的汇率交付 When审批期间方案变化 Then旧批准失效且无外部调用', async () => {
  const f = fixture()
  const pending = publication.prepareOwnerPublication(f.projectId, f.reference, f.destinationId)
  expect(pending.state).toBe('awaiting_approval')
  expect(store.listAgentExecutionsByProject(f.projectId)).toHaveLength(0)
  planRevision = 2
  const send = mock(async () => 'om_receipt')
  try {
    await expect(publication.approveOwnerPublication(f.projectId, pending.id, pending.approvalHash, send)).rejects.toThrow('已变化')
    expect(send).not.toHaveBeenCalled()
    const updated = publication.prepareOwnerPublication(f.projectId, f.reference, f.destinationId)
    expect(updated.approvalHash).not.toBe(pending.approvalHash)
    const receipt = await publication.approveOwnerPublication(f.projectId, updated.id, updated.approvalHash, send)
    expect(receipt).toMatchObject({ state: 'sent', receipt: 'om_receipt' })
    await publication.approveOwnerPublication(f.projectId, updated.id, updated.approvalHash, send)
    expect(send).toHaveBeenCalledTimes(1)
  } finally { planRevision = 1 }
})

test('Given外部成功后回执未落盘 When重启并重复确认 Then标为待确认且不重发', async () => {
  const f = fixture()
  const pending = publication.prepareOwnerPublication(f.projectId, f.reference, f.destinationId)
  const provider = new Set<string>()
  const send = mock(async (_target: unknown, key: string, content: string) => {
    expect(content).toBe(f.content)
    provider.add(key)
    // 模拟外部已提交而本地提交前进程退出。测试在重开数据库后执行真实恢复。
    store.closeProjectDb()
    await store.initProjectDb()
    publication.recoverOwnerPublications()
    throw new Error('未收到回执')
  })
  await expect(publication.approveOwnerPublication(f.projectId, pending.id, pending.approvalHash, send)).rejects.toThrow()
  expect(publication.listOwnerPublications(f.projectId, f.reference).publications[0]?.state).toBe('needs_confirmation')
  const duplicate = await publication.approveOwnerPublication(f.projectId, pending.id, pending.approvalHash, send)
  expect(duplicate.state).toBe('needs_confirmation')
  expect(send).toHaveBeenCalledTimes(1)
  expect(provider.size).toBe(1)
})


test('Given同方案版本后来产生新交付 When提交旧成果审批 Then明确要求核对最新成果', async () => {
  const f = fixture()
  const pending = publication.prepareOwnerPublication(f.projectId, f.reference, f.destinationId)
  const original = management.getOwnerManagementMessage(f.projectId, f.reference.messageId)!
  management.appendOwnerManagementMessage({ projectId: f.projectId, eventId: 'new-delivery', role: 'assistant',
    kind: 'delivery', content: '同一方案的新版结果', delivery: original.delivery })
  const send = mock(async () => 'om_wrong')
  await expect(publication.approveOwnerPublication(f.projectId, pending.id, pending.approvalHash, send)).rejects.toThrow('成果已更新')
  expect(send).not.toHaveBeenCalled()
})

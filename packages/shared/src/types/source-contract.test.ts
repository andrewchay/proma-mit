import { describe, expect, test } from 'bun:test'
import { parseSourceContractChain } from './source-contract'

const digest = (value: string) => value.repeat(64)

function validChain() {
  return {
    source: {
      sourceId: 'source-1', kind: 'webpage', workspaceId: 'workspace-1', projectId: 'project-1',
      accountRef: 'account-a', capabilities: ['describe', 'capture', 'read', 'locate'], policyRevision: 'policy-1',
    },
    view: {
      viewId: 'view-1', tabId: 'tab-1', sessionId: 'session-1', sourceId: 'source-1', navigationEpoch: 2, sampleSequence: 3,
    },
    snapshot: {
      snapshotId: 'snapshot-1', sourceId: 'source-1', capturedAt: 1000, version: 'v1', filterDigest: digest('a'),
      contentDigest: digest('b'), coverage: 'partial', missingReasons: ['图表没有文字层'],
    },
    evidence: {
      evidenceId: 'evidence-1', snapshotId: 'snapshot-1', locator: { kind: 'html', value: 'main/table/row[2]' },
      quoteDigest: digest('c'), context: '当前筛选', sourceRoot: 'source-1', version: 'v1',
    },
    shotRevision: {
      briefVersion: 1, shotId: 'shot-2', revision: 3, timeRange: { startMs: 10_000, endMs: 20_000 },
      evidenceRefs: ['evidence-1'], assetRefs: ['asset-1'], lockedFields: ['subtitle'],
    },
  }
}

describe('G43 来源、视图、证据与镜头契约', () => {
  test('Given 同版完整来源链 When 解析契约 Then 保留各层身份与引用', () => {
    const result = parseSourceContractChain(validChain())
    expect(result.source.sourceId).toBe('source-1')
    expect(result.view?.navigationEpoch).toBe(2)
    expect(result.snapshot?.version).toBe('v1')
    expect(result.evidence?.snapshotId).toBe('snapshot-1')
    expect(result.shotRevision?.evidenceRefs).toEqual(['evidence-1'])
  })

  test('Given 视图或快照指向其他来源 When 解析契约 Then 拒绝跨来源拼接', () => {
    const wrongView = validChain()
    wrongView.view.sourceId = 'source-2'
    expect(() => parseSourceContractChain(wrongView)).toThrow('视图与来源不一致')

    const wrongSnapshot = validChain()
    wrongSnapshot.snapshot.sourceId = 'source-2'
    expect(() => parseSourceContractChain(wrongSnapshot)).toThrow('快照与来源不一致')
  })

  test('Given 证据指向其他快照或版本 When 解析契约 Then 拒绝使用错版证据', () => {
    const wrongSnapshot = validChain()
    wrongSnapshot.evidence.snapshotId = 'snapshot-2'
    expect(() => parseSourceContractChain(wrongSnapshot)).toThrow('证据与快照不一致')

    const wrongVersion = validChain()
    wrongVersion.evidence.version = 'v0'
    expect(() => parseSourceContractChain(wrongVersion)).toThrow('证据版本与快照不一致')

    const missingSnapshot = validChain() as Partial<ReturnType<typeof validChain>>
    delete missingSnapshot.snapshot
    expect(() => parseSourceContractChain(missingSnapshot)).toThrow('证据必须关联已解析快照')
  })

  test('Given 镜头未引用当前证据或时间范围无效 When 解析契约 Then 拒绝建立镜头版本', () => {
    const missingEvidence = validChain()
    missingEvidence.shotRevision.evidenceRefs = ['evidence-other']
    expect(() => parseSourceContractChain(missingEvidence)).toThrow('镜头必须关联当前证据')

    const invalidRange = validChain()
    invalidRange.shotRevision.timeRange = { startMs: 20_000, endMs: 10_000 }
    expect(() => parseSourceContractChain(invalidRange)).toThrow('镜头时间范围无效')

    const missingEvidenceChain = validChain() as Partial<ReturnType<typeof validChain>>
    delete missingEvidenceChain.evidence
    expect(() => parseSourceContractChain(missingEvidenceChain)).toThrow('镜头必须关联已解析证据')
  })

  test('Given 未声明字段、重复能力或非法摘要 When 解析契约 Then 拒绝含混输入', () => {
    const withUrl = validChain() as ReturnType<typeof validChain> & { source: { url?: string } }
    withUrl.source.url = 'https://example.internal/?token=secret'
    expect(() => parseSourceContractChain(withUrl)).toThrow('来源包含未声明字段')

    const duplicateCapabilities = validChain()
    duplicateCapabilities.source.capabilities.push('read')
    expect(() => parseSourceContractChain(duplicateCapabilities)).toThrow('来源能力不得重复')

    const invalidDigest = validChain()
    invalidDigest.snapshot.contentDigest = 'not-a-sha256'
    expect(() => parseSourceContractChain(invalidDigest)).toThrow('内容摘要无效')
  })
})

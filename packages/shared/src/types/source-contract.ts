/**
 * G43 信息工作台的来源、视图、证据与镜头关联契约。
 *
 * 这里只定义可跨进程传递的脱敏引用，不包含 URL、文件路径、Cookie 或凭据。
 * 地址仍由原业务服务在主进程内解析；本模块不成为第二套业务事实来源。
 */

export const SOURCE_KINDS = ['webpage', 'file', 'connector', 'artifact'] as const
export type SourceKind = (typeof SOURCE_KINDS)[number]

/** B0 仅声明只读链路能力；订阅与操作必须走后续独立授权。 */
export const SOURCE_CAPABILITIES = ['describe', 'capture', 'read', 'locate'] as const
export type SourceCapability = (typeof SOURCE_CAPABILITIES)[number]

export interface SourceRef {
  sourceId: string
  kind: SourceKind
  workspaceId: string
  projectId?: string
  /** 脱敏账户引用，不是账号、令牌或 Cookie。 */
  accountRef?: string
  capabilities: SourceCapability[]
  policyRevision: string
}

export interface ViewBinding {
  viewId: string
  tabId: string
  sessionId: string
  sourceId: string
  navigationEpoch: number
  sampleSequence: number
}

export type SourceCoverage = 'complete' | 'partial' | 'none'

export interface Snapshot {
  snapshotId: string
  sourceId: string
  capturedAt: number
  version: string
  filterDigest?: string
  contentDigest: string
  coverage: SourceCoverage
  missingReasons: string[]
}

export const SOURCE_LOCATOR_KINDS = ['text', 'html', 'pdf', 'xlsx', 'csv', 'document', 'ppt', 'media'] as const
export type SourceLocatorKind = (typeof SOURCE_LOCATOR_KINDS)[number]

/** G48 再扩展各格式的结构化坐标；B0 只固定类型与不透明定位值。 */
export interface SourceEvidenceLocator {
  kind: SourceLocatorKind
  value: string
}

export interface EvidenceRef {
  evidenceId: string
  snapshotId: string
  locator: SourceEvidenceLocator
  quoteDigest: string
  context?: string
  sourceRoot: string
  version: string
}

export interface ShotTimeRange {
  startMs: number
  endMs: number
}

export interface ShotRevision {
  briefVersion: number
  shotId: string
  revision: number
  timeRange: ShotTimeRange
  evidenceRefs: string[]
  assetRefs: string[]
  lockedFields: string[]
}

/** 一次解析所涉及的链路；各段可选，但下游不能脱离上游单独出现。 */
export interface SourceContractChain {
  source: SourceRef
  view?: ViewBinding
  snapshot?: Snapshot
  evidence?: EvidenceRef
  shotRevision?: ShotRevision
}

type UnknownRecord = Record<string, unknown>

function readRecord(value: unknown, label: string, allowedKeys: readonly string[]): UnknownRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}格式无效`)
  const record = value as UnknownRecord
  const unknown = Object.keys(record).filter(key => !allowedKeys.includes(key))
  if (unknown.length) throw new Error(`${label}包含未声明字段: ${unknown.join(', ')}`)
  return record
}

function readString(value: unknown, label: string, maxLength = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) throw new Error(`${label}无效`)
  return value
}

function readOptionalString(record: UnknownRecord, key: string, label: string, maxLength = 256): string | undefined {
  return record[key] === undefined ? undefined : readString(record[key], label, maxLength)
}

function readInteger(value: unknown, label: string, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) throw new Error(`${label}无效`)
  return value
}

function readUnion<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) throw new Error(`${label}无效`)
  return value as T
}

function readDigest(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error(`${label}无效`)
  return value
}

function readStringArray(value: unknown, label: string, allowEmpty = true): string[] {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) throw new Error(`${label}无效`)
  const result = value.map(item => readString(item, label))
  if (new Set(result).size !== result.length) throw new Error(`${label}不得重复`)
  return result
}

function parseSource(value: unknown): SourceRef {
  const record = readRecord(value, '来源', ['sourceId', 'kind', 'workspaceId', 'projectId', 'accountRef', 'capabilities', 'policyRevision'])
  if (!Array.isArray(record.capabilities)) throw new Error('来源能力无效')
  const capabilities = record.capabilities.map(item => readUnion(item, SOURCE_CAPABILITIES, '来源能力'))
  if (new Set(capabilities).size !== capabilities.length) throw new Error('来源能力不得重复')
  return {
    sourceId: readString(record.sourceId, '来源 ID'),
    kind: readUnion(record.kind, SOURCE_KINDS, '来源类型'),
    workspaceId: readString(record.workspaceId, '工作区 ID'),
    projectId: readOptionalString(record, 'projectId', '项目 ID'),
    accountRef: readOptionalString(record, 'accountRef', '账户引用'),
    capabilities,
    policyRevision: readString(record.policyRevision, '来源策略版本'),
  }
}

function parseView(value: unknown): ViewBinding {
  const record = readRecord(value, '视图', ['viewId', 'tabId', 'sessionId', 'sourceId', 'navigationEpoch', 'sampleSequence'])
  return {
    viewId: readString(record.viewId, '视图 ID'),
    tabId: readString(record.tabId, '标签 ID'),
    sessionId: readString(record.sessionId, '会话 ID'),
    sourceId: readString(record.sourceId, '视图来源 ID'),
    navigationEpoch: readInteger(record.navigationEpoch, '导航代次'),
    sampleSequence: readInteger(record.sampleSequence, '采样序号'),
  }
}

function parseSnapshot(value: unknown): Snapshot {
  const record = readRecord(value, '快照', ['snapshotId', 'sourceId', 'capturedAt', 'version', 'filterDigest', 'contentDigest', 'coverage', 'missingReasons'])
  const coverage = readUnion(record.coverage, ['complete', 'partial', 'none'] as const, '覆盖范围')
  const missingReasons = readStringArray(record.missingReasons, '缺失原因')
  if (coverage === 'complete' && missingReasons.length) throw new Error('完整快照不得包含缺失原因')
  if (coverage !== 'complete' && !missingReasons.length) throw new Error('不完整快照必须说明缺失原因')
  return {
    snapshotId: readString(record.snapshotId, '快照 ID'),
    sourceId: readString(record.sourceId, '快照来源 ID'),
    capturedAt: readInteger(record.capturedAt, '采集时间'),
    version: readString(record.version, '快照版本'),
    filterDigest: record.filterDigest === undefined ? undefined : readDigest(record.filterDigest, '筛选摘要'),
    contentDigest: readDigest(record.contentDigest, '内容摘要'),
    coverage,
    missingReasons,
  }
}

function parseEvidence(value: unknown): EvidenceRef {
  const record = readRecord(value, '证据', ['evidenceId', 'snapshotId', 'locator', 'quoteDigest', 'context', 'sourceRoot', 'version'])
  const locator = readRecord(record.locator, '证据定位', ['kind', 'value'])
  return {
    evidenceId: readString(record.evidenceId, '证据 ID'),
    snapshotId: readString(record.snapshotId, '证据快照 ID'),
    locator: {
      kind: readUnion(locator.kind, SOURCE_LOCATOR_KINDS, '证据定位类型'),
      value: readString(locator.value, '证据定位值', 4096),
    },
    quoteDigest: readDigest(record.quoteDigest, '引文摘要'),
    context: readOptionalString(record, 'context', '证据上下文', 4096),
    sourceRoot: readString(record.sourceRoot, '证据来源根'),
    version: readString(record.version, '证据版本'),
  }
}

function parseShotRevision(value: unknown): ShotRevision {
  const record = readRecord(value, '镜头版本', ['briefVersion', 'shotId', 'revision', 'timeRange', 'evidenceRefs', 'assetRefs', 'lockedFields'])
  const timeRange = readRecord(record.timeRange, '镜头时间范围', ['startMs', 'endMs'])
  const startMs = readInteger(timeRange.startMs, '镜头开始时间')
  const endMs = readInteger(timeRange.endMs, '镜头结束时间')
  if (endMs <= startMs) throw new Error('镜头时间范围无效')
  return {
    briefVersion: readInteger(record.briefVersion, '简报版本', 1),
    shotId: readString(record.shotId, '镜头 ID'),
    revision: readInteger(record.revision, '镜头修订号', 1),
    timeRange: { startMs, endMs },
    evidenceRefs: readStringArray(record.evidenceRefs, '镜头证据引用', false),
    assetRefs: readStringArray(record.assetRefs, '镜头素材引用'),
    lockedFields: readStringArray(record.lockedFields, '镜头锁定字段'),
  }
}

/** 只校验数据结构和链内关系；实时权限与当前版本由主进程另行核对。 */
export function parseSourceContractChain(value: unknown): SourceContractChain {
  const record = readRecord(value, '来源契约', ['source', 'view', 'snapshot', 'evidence', 'shotRevision'])
  const source = parseSource(record.source)
  const view = record.view === undefined ? undefined : parseView(record.view)
  const snapshot = record.snapshot === undefined ? undefined : parseSnapshot(record.snapshot)
  const evidence = record.evidence === undefined ? undefined : parseEvidence(record.evidence)
  const shotRevision = record.shotRevision === undefined ? undefined : parseShotRevision(record.shotRevision)

  if (view && view.sourceId !== source.sourceId) throw new Error('视图与来源不一致')
  if (snapshot && snapshot.sourceId !== source.sourceId) throw new Error('快照与来源不一致')
  if (evidence && !snapshot) throw new Error('证据必须关联已解析快照')
  if (evidence && snapshot) {
    if (evidence.snapshotId !== snapshot.snapshotId) throw new Error('证据与快照不一致')
    if (evidence.version !== snapshot.version) throw new Error('证据版本与快照不一致')
    if (evidence.sourceRoot !== source.sourceId) throw new Error('证据来源根与来源不一致')
  }
  if (shotRevision && !evidence) throw new Error('镜头必须关联已解析证据')
  if (shotRevision && evidence && !shotRevision.evidenceRefs.includes(evidence.evidenceId)) {
    throw new Error('镜头必须关联当前证据')
  }

  return { source, view, snapshot, evidence, shotRevision }
}

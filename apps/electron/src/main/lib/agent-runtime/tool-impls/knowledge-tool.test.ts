import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolContext } from '../types.ts'
import { bindTestToolContext } from '../../testing/bound-tool-context'
import { buildElectronMock } from '../../testing/electron-mock'

// agent-session-manager 传递依赖 agent-workspace-manager / electron；统一使用完整 mock，避免单测进程加载真实 electron。
mock.module('electron', () => buildElectronMock())

/**
 * 知识工具测试（K1-04）。
 *
 * 覆盖权限边界的主要负例：
 * - 未配置范围时不检索、提示明确
 * - 范围外文档读取被拒
 * - 伪造 documentId / chunkIndex 被拒
 * - 检索结果携带可定位的引用信息
 *
 * 会话元数据通过 PROMA_TEST_CONFIG_DIR 内的临时 agent-sessions.json 隔离。
 */

let tempDir: string
let vaultDir: string
const originalEnv = { ...process.env }

async function loadSessionManager() {
  return import(`../../agent-session-manager?t=${Math.random()}`)
}

async function loadCatalog() {
  return import(`../../knowledge-catalog-service?t=${Math.random()}`)
}

async function loadIndex() {
  return import(`../../knowledge-index-service?t=${Math.random()}`)
}

async function loadTools() {
  return import(`./knowledge-tool?t=${Math.random()}`)
}

function makeCtx(sessionId: string): ToolContext {
  return bindTestToolContext({ cwd: tempDir, sessionId })
}

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), 'knowledge-tool-'))
  process.env.PROMA_TEST_CONFIG_DIR = tempDir
  vaultDir = join(tempDir, 'vault')
  await (await import('../../project-sqlite-store')).initProjectDb()
  mkdirSync(vaultDir, { recursive: true })
  writeFileSync(join(vaultDir, '产品.md'), '# 产品\n\n本地优先的存储设计。\n', 'utf-8')
})

afterEach(async () => {
  (await import('../../project-sqlite-store')).closeProjectDb()
  process.env = { ...originalEnv }
  rmSync(tempDir, { recursive: true, force: true })
})

/** 注册知识库并完成一次索引 */
async function setupIndexedKnowledgeBase() {
  const catalog = await loadCatalog()
  const source = catalog.createSource({ type: 'vault', name: '来源', locator: vaultDir })
  const kb = catalog.createKnowledgeBase({ name: '产品资料', sourceIds: [source.id] })
  const index = await loadIndex()
  await index.indexAllEnabledSources()
  return { catalog, kbId: kb.id as string, sourceId: source.id as string }
}

/** 建立一个显式指定知识库的会话 */
async function setupSession(kbIds: string[]) {
  const sessions = await loadSessionManager()
  const meta = sessions.createAgentSession('知识测试会话')
  sessions.updateAgentSessionMeta(meta.id, {
    knowledgeScopeMode: kbIds.length ? 'explicit' : 'none',
    explicitKnowledgeBaseIds: kbIds,
  })
  return meta.id as string
}

describe('SearchKnowledge 范围与提示', () => {
  test('未配置范围的会话返回未配置提示', async () => {
    await setupIndexedKnowledgeBase()
    const sessionId = await setupSession([])
    const tools = await loadTools()

    const result = await tools.executeSearchKnowledgeTool({ query: '存储' }, makeCtx(sessionId))
    expect(result.isError).toBe(true)
    expect(result.content).toContain('未配置知识范围')
  })

  test('正常检索返回片段与引用信息', async () => {
    const { kbId } = await setupIndexedKnowledgeBase()
    const sessionId = await setupSession([kbId])
    const tools = await loadTools()

    const result = await tools.executeSearchKnowledgeTool({ query: '本地优先' }, makeCtx(sessionId))
    expect(result.isError ?? false).toBe(false)
    expect(result.content).toContain('documentId')
    expect(result.content).toContain('产品.md')
    expect(result.content).toContain('字符')
  })

  test('删除共享原件后，首次搜索清理各知识库索引并保留其他原件', async () => {
    writeFileSync(join(vaultDir, '保留.md'), '# 保留\n\n仍可检索的存储资料。')
    const { catalog, kbId, sourceId } = await setupIndexedKnowledgeBase()
    const second = catalog.createKnowledgeBase({ name: '另一个知识库', sourceIds: [sourceId] })
    const index = await loadIndex()
    await index.indexAllEnabledSources()
    const firstSession = await setupSession([kbId])
    const secondSession = await setupSession([second.id])
    const tools = await loadTools()
    const search = (sessionId: string, query: string, limit?: number) =>
      tools.executeSearchKnowledgeTool({ query, limit }, makeCtx(sessionId))
    const first = await search(firstSession, '本地优先')
    const secondResult = await search(secondSession, '本地优先')
    const oldIds = [first, secondResult].map((result) => /documentId: (\S+)/.exec(result.content)![1]!)
    expect(new Set(oldIds).size).toBe(2)

    rmSync(join(vaultDir, '产品.md'))
    expect((await search(firstSession, '存储', 1)).content).toContain('保留.md')
    expect((await search(secondSession, '本地优先')).content).not.toContain('产品.md')
    for (const [i, id] of oldIds.entries()) {
      const result = await tools.executeReadKnowledgeSourceTool({ documentId: id }, makeCtx(i === 0 ? firstSession : secondSession))
      expect(result.isError).toBe(true)
      expect(result.content).not.toContain('存储设计')
    }
  })

  test('离线来源不会占用限量搜索的名额', async () => {
    const { catalog, kbId, sourceId } = await setupIndexedKnowledgeBase()
    const otherDir = join(tempDir, 'other')
    mkdirSync(otherDir)
    writeFileSync(join(otherDir, '在线.md'), '# 在线\n\n仍可访问的存储设计。')
    const other = catalog.createSource({ type: 'vault', name: '在线来源', locator: otherDir })
    catalog.updateKnowledgeBase(kbId, { sourceIds: [sourceId, other.id] })
    const index = await loadIndex()
    await index.indexAllEnabledSources()
    const sessionId = await setupSession([kbId])
    const tools = await loadTools()

    const offline = join(tempDir, 'offline')
    renameSync(vaultDir, offline)
    const result = await tools.executeSearchKnowledgeTool({ query: '存储设计', limit: 1 }, makeCtx(sessionId))
    expect(result.content).toContain('在线.md')
    renameSync(offline, vaultDir)
    const restored = await tools.executeSearchKnowledgeTool({ query: '本地优先', limit: 1 }, makeCtx(sessionId))
    expect(restored.content).toContain('产品.md')
  })

  test('Given 检索期间会话知识授权撤销 When 索引打开后继续 Then 不返回旧范围内容', async () => {
    const { kbId } = await setupIndexedKnowledgeBase()
    const sessionId = await setupSession([kbId])
    const tools = await loadTools()
    const sessions = await loadSessionManager()
    const pending = tools.executeSearchKnowledgeTool({ query: '本地优先' }, makeCtx(sessionId))
    sessions.updateAgentSessionMeta(sessionId, { knowledgeScopeMode: 'none', explicitKnowledgeBaseIds: [] })
    const result = await pending
    expect(result.isError).toBe(true)
    expect(result.content).not.toContain('产品.md')
  })

  test('无索引内容时说明现状而不是伪称不存在', async () => {
    const { catalog } = await setupIndexedKnowledgeBase()
    // 新建一个从未索引过的空知识库，会话只允许它：countDocuments 为 0
    const emptySource = catalog.createSource({ type: 'vault', name: '空来源', locator: join(tempDir, 'empty-vault') })
    mkdirSync(join(tempDir, 'empty-vault'), { recursive: true })
    const emptyKb = catalog.createKnowledgeBase({ name: '空库', sourceIds: [emptySource.id] })

    const sessionId = await setupSession([emptyKb.id])
    const tools = await loadTools()
    const result = await tools.executeSearchKnowledgeTool({ query: '任何' }, makeCtx(sessionId))
    expect(result.isError).toBe(true)
    expect(result.content).toContain('尚未建立索引')
  })

  test('来源已索引后被停用，旧索引立即不可检索', async () => {
    const { catalog, kbId, sourceId } = await setupIndexedKnowledgeBase()
    const sessionId = await setupSession([kbId])
    const tools = await loadTools()

    const before = await tools.executeSearchKnowledgeTool({ query: '本地优先' }, makeCtx(sessionId))
    expect(before.content).toContain('documentId')

    catalog.updateSource(sourceId, { enabled: false })
    const after = await tools.executeSearchKnowledgeTool({ query: '本地优先' }, makeCtx(sessionId))
    expect(after.isError).toBe(true)
    expect(after.content).not.toContain('documentId')
  })

  test('多来源知识库撤掉一个来源后只保留仍授权来源', async () => {
    const catalog = await loadCatalog()
    const activeVault = join(tempDir, 'active-vault')
    const revokedVault = join(tempDir, 'revoked-vault')
    mkdirSync(activeVault, { recursive: true })
    mkdirSync(revokedVault, { recursive: true })
    writeFileSync(join(activeVault, '公开.md'), '# 公开\n\n仍可访问的晨星资料。\n', 'utf-8')
    writeFileSync(join(revokedVault, '撤权.md'), '# 撤权\n\n已经撤权的夜莺机密。\n', 'utf-8')
    const activeSource = catalog.createSource({ type: 'vault', name: '公开来源', locator: activeVault })
    const revokedSource = catalog.createSource({ type: 'vault', name: '撤权来源', locator: revokedVault })
    const kb = catalog.createKnowledgeBase({
      name: '混合资料',
      sourceIds: [activeSource.id, revokedSource.id],
    })
    const index = await loadIndex()
    await index.indexAllEnabledSources()
    const sessionId = await setupSession([kb.id])
    const tools = await loadTools()

    catalog.updateSource(revokedSource.id, { enabled: false })

    const allowed = await tools.executeSearchKnowledgeTool({ query: '晨星资料' }, makeCtx(sessionId))
    expect(allowed.content).toContain('公开.md')
    const denied = await tools.executeSearchKnowledgeTool({ query: '夜莺机密' }, makeCtx(sessionId))
    expect(denied.content).toContain('没有找到')
    expect(denied.content).not.toContain('撤权.md')
  })

  test('空查询参数被拒绝', async () => {
    const { kbId } = await setupIndexedKnowledgeBase()
    const sessionId = await setupSession([kbId])
    const tools = await loadTools()

    const result = await tools.executeSearchKnowledgeTool({ query: '  ' }, makeCtx(sessionId))
    expect(result.isError).toBe(true)
    expect(result.content).toContain('query')
  })
})

describe('ReadKnowledgeSource 范围校验', () => {
  test('Given 读取期间会话授权撤销 When 索引打开后继续 Then 不返回旧文档正文', async () => {
    const { kbId } = await setupIndexedKnowledgeBase()
    const sessionId = await setupSession([kbId])
    const tools = await loadTools()
    const sessions = await loadSessionManager()
    const search = await tools.executeSearchKnowledgeTool({ query: '本地优先' }, makeCtx(sessionId))
    const documentId = /documentId: (\S+)/.exec(search.content)![1]!
    const pending = tools.executeReadKnowledgeSourceTool({ documentId }, makeCtx(sessionId))
    sessions.updateAgentSessionMeta(sessionId, { knowledgeScopeMode: 'none', explicitKnowledgeBaseIds: [] })
    const result = await pending
    expect(result.isError).toBe(true)
    expect(result.content).not.toContain('本地优先的存储设计')
  })

  test('读取范围内文档返回全文与版本信息', async () => {
    const { kbId } = await setupIndexedKnowledgeBase()
    const sessionId = await setupSession([kbId])
    const tools = await loadTools()

    const search = await tools.executeSearchKnowledgeTool({ query: '本地优先' }, makeCtx(sessionId))
    const documentId = /documentId: (\S+)/.exec(search.content)![1]!

    const result = await tools.executeReadKnowledgeSourceTool({ documentId }, makeCtx(sessionId))
    expect(result.isError ?? false).toBe(false)
    expect(result.content).toContain('# 产品')
    expect(result.content).toContain('本地优先的存储设计')
    expect(result.content).toContain('版本 ')
  })

  test('旧 documentId 遇到离线来源时拒绝，恢复后可读，原件删除后拒绝', async () => {
    const { kbId } = await setupIndexedKnowledgeBase()
    const sessionId = await setupSession([kbId])
    const tools = await loadTools()
    const search = await tools.executeSearchKnowledgeTool({ query: '本地优先' }, makeCtx(sessionId))
    const documentId = /documentId: (\S+)/.exec(search.content)![1]!
    const read = () => tools.executeReadKnowledgeSourceTool({ documentId }, makeCtx(sessionId))

    const offline = join(tempDir, 'offline')
    renameSync(vaultDir, offline)
    expect((await read()).isError).toBe(true)
    renameSync(offline, vaultDir)
    expect((await read()).content).toContain('存储设计')
    rmSync(join(vaultDir, '产品.md'))
    expect((await read()).isError).toBe(true)
  })

  test('搜索后、读取前来源被撤权时拒绝旧 documentId', async () => {
    const { catalog, kbId, sourceId } = await setupIndexedKnowledgeBase()
    const sessionId = await setupSession([kbId])
    const tools = await loadTools()

    const search = await tools.executeSearchKnowledgeTool({ query: '本地优先' }, makeCtx(sessionId))
    const documentId = /documentId: (\S+)/.exec(search.content)![1]!
    catalog.updateSource(sourceId, { enabled: false })

    const result = await tools.executeReadKnowledgeSourceTool({ documentId }, makeCtx(sessionId))
    expect(result.isError).toBe(true)
    expect(result.content).toContain('不在当前会话的知识范围内')
    expect(result.content).not.toContain('本地优先的存储设计')
  })

  test('读取范围外文档被拒绝', async () => {
    const { catalog } = await setupIndexedKnowledgeBase()
    const otherVault = join(tempDir, 'other-vault')
    mkdirSync(otherVault, { recursive: true })
    writeFileSync(join(otherVault, 'secret.md'), '# 机密\n\n不应被读取的内容。\n', 'utf-8')
    const otherSource = catalog.createSource({ type: 'vault', name: '其他来源', locator: otherVault })
    const otherKb = catalog.createKnowledgeBase({ name: '机密库', sourceIds: [otherSource.id] })
    const index = await loadIndex()
    await index.indexAllEnabledSources()

    // 会话只允许第一个库
    const firstKb = (catalog.listKnowledgeBases() as Array<{ id: string }>).find((kb) => kb.id !== otherKb.id)!
    const sessionId = await setupSession([firstKb.id])
    const tools = await loadTools()

    // 从索引直接拿越权文档的 id（模拟模型拿到别处泄露的 ID）
    const store = await index.openKnowledgeIndexStore()
    const forbidden = store.knowledge.listDocuments([otherKb.id])[0]!

    const result = await tools.executeReadKnowledgeSourceTool({ documentId: forbidden.id }, makeCtx(sessionId))
    expect(result.isError).toBe(true)
    expect(result.content).toContain('不在当前会话的知识范围内')
    store.close()
  })

  test('伪造 documentId 被拒绝', async () => {
    const { kbId } = await setupIndexedKnowledgeBase()
    const sessionId = await setupSession([kbId])
    const tools = await loadTools()

    const result = await tools.executeReadKnowledgeSourceTool({ documentId: '伪造-ID' }, makeCtx(sessionId))
    expect(result.isError).toBe(true)
  })

  test('越界的 chunkIndex 被拒绝', async () => {
    const { kbId } = await setupIndexedKnowledgeBase()
    const sessionId = await setupSession([kbId])
    const tools = await loadTools()

    const search = await tools.executeSearchKnowledgeTool({ query: '本地优先' }, makeCtx(sessionId))
    const documentId = /documentId: (\S+)/.exec(search.content)![1]!

    const result = await tools.executeReadKnowledgeSourceTool({ documentId, chunkIndex: 99 }, makeCtx(sessionId))
    expect(result.isError).toBe(true)
    expect(result.content).toContain('片段不存在')
  })
})

test('同名同长原件换版后，重建索引前拒绝旧命中及旧编号，保留未变资料', async () => {
  const path = join(vaultDir, '月报.md')
  writeFileSync(path, '# 月报\n\n本地优先 成功 51/75')
  const {kbId} = await setupIndexedKnowledgeBase()
  const ctx = makeCtx(await setupSession([kbId]))
  const tools = await loadTools()
  const search = () => tools.executeSearchKnowledgeTool({query:'本地优先'},ctx)
  const hit = await tools.executeSearchKnowledgeTool({query:'月报'},ctx)
  const documentId = /documentId: (\S+)/.exec(hit.content)![1]!
  expect((await search()).content).toContain('51/75')
  writeFileSync(path, '# 月报\n\n本地优先 成功 51/79')
  const result = await search()
  expect(result.content).not.toContain('51/75')
  expect(result.content).toContain('存储设计')
  expect(result.content).toContain('重新索引')
  const old = await tools.executeReadKnowledgeSourceTool({documentId},ctx)
  expect(old.isError).toBe(true)
  expect(old.content).not.toContain('51/75')
  await (await import("../../knowledge-index-service")).indexAllEnabledSources()
  expect((await search()).content).toContain('51/79')
})

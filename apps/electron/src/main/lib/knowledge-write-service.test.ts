import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, readFileSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync, createSign } from 'node:crypto'
import { buildEntitlementSigningPayload } from './subscription/entitlement-signature'
import type { EntitlementSnapshot } from '@gravitas/shared'
import { stableNoteId } from '@gravitas/core/services/knowledge'

/**
 * 知识库写盘安全测试。
 *
 * 写操作会修改用户磁盘上的 Markdown，因此路径校验是最关键的一环。
 * 这里重点验证路径逃逸被阻断 —— 这是"删除用户其他文件"类事故的唯一防线。
 *
 * 测试全部在临时目录内进行。
 */

let tempDir: string
let vaultDir: string
const originalEnv = { ...process.env }

/**
 * 写盘测试需要 knowledge-pro 权益：写用户 Markdown 属于付费能力。
 * 这里用临时密钥对签发一份合法快照，而不是放宽生产验签逻辑。
 */
const keyPair = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
})

function writeEntitlement(root: string, capabilities: string[]): void {
  const base: EntitlementSnapshot = {
    accountId: 'test',
    planId: 'pro',
    capabilities: capabilities as EntitlementSnapshot['capabilities'],
    status: 'active',
    lastVerifiedAt: new Date().toISOString(),
    validUntil: new Date(Date.now() + 86_400_000).toISOString(),
    signature: '',
    keyId: 'test-1',
  }
  const signature = createSign('RSA-SHA256')
    .update(buildEntitlementSigningPayload(base), 'utf8')
    .sign(keyPair.privateKey, 'base64url')

  const dir = join(root, 'subscription')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'entitlement-cache.json'),
    JSON.stringify({ snapshot: { ...base, signature }, cachedAt: Date.now() }),
  )
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'knowledge-write-'))
  process.env.PROMA_TEST_CONFIG_DIR = tempDir
  process.env.GRAVITAS_SUBSCRIPTION_ENTITLEMENT_PUBLIC_KEY_PEM = keyPair.publicKey
  vaultDir = join(tempDir, 'vault')
  mkdirSync(vaultDir, { recursive: true })
  // 默认授予 knowledge-pro，使既有用例聚焦于写盘与安全校验本身
  writeEntitlement(tempDir, ['knowledge-pro'])
})

afterEach(() => {
  process.env = { ...originalEnv }
  rmSync(tempDir, { recursive: true, force: true })
})

/** 载入一个已注册好 Vault 的服务实例 */
async function loadWithVault() {
  const svc = await import(`./knowledge-service?t=${Math.random()}`) as typeof import('./knowledge-service')
  const vault = svc.createKnowledgeVault({
    name: 'test',
    path: vaultDir,
    type: 'folder',
    enabled: true,
  })
  return { svc, vaultId: vault.id as string }
}

async function loadWriteService() {
  return import(`./knowledge-write-service?t=${Math.random()}`)
}

describe('路径逃逸防护', () => {
  test('拒绝上级目录引用', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    const svc = await import(`./knowledge-service?t=${Math.random()}`)
    const vault = svc.getKnowledgeVault(vaultId)!

    expect(() => write.resolveSafePath(vault, '../../../etc/passwd')).toThrow('上级目录')
    expect(() => write.resolveSafePath(vault, 'a/../../outside.md')).toThrow('上级目录')
    expect(() => write.resolveSafePath(vault, '..')).toThrow('上级目录')
  })

  test('绝对路径被当作 vault 内相对路径，不逃逸到系统目录', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    const svc = await import(`./knowledge-service?t=${Math.random()}`)
    const vault = svc.getKnowledgeVault(vaultId)!

    // 前导斜杠被剔除后拼到 vault 根下，因此得到 <vault>/etc/passwd，
    // 而不是系统 /etc/passwd。这是刻意的：绝对路径不应成为逃逸通道。
    const resolved = write.resolveSafePath(vault, '/etc/passwd')
    expect(resolved).toBe(join(vaultDir, 'etc', 'passwd'))
    expect(resolved.startsWith(vaultDir)).toBe(true)
  })

  test('带盘符的 Windows 绝对路径被拒绝', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    const svc = await import(`./knowledge-service?t=${Math.random()}`)
    const vault = svc.getKnowledgeVault(vaultId)!

    // Windows 上 path.resolve(vault, 'C:\\...') 会返回 C:\... 而逃逸，
    // 因此在解析前直接拒绝盘符
    expect(() => write.resolveSafePath(vault, 'C:\\Windows\\system32')).toThrow('盘符')
    expect(() => write.resolveSafePath(vault, 'c:/Windows')).toThrow('盘符')
  })

  test('拒绝空路径', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    const svc = await import(`./knowledge-service?t=${Math.random()}`)
    const vault = svc.getKnowledgeVault(vaultId)!
    expect(() => write.resolveSafePath(vault, '')).toThrow('不能为空')
  })

  test('允许 vault 内的多级子目录', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    const svc = await import(`./knowledge-service?t=${Math.random()}`)
    const vault = svc.getKnowledgeVault(vaultId)!

    const resolved = write.resolveSafePath(vault, 'a/b/c.md')
    expect(resolved.startsWith(vaultDir)).toBe(true)
  })

  test('前缀相同的兄弟目录不被误判为 vault 内', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    const svc = await import(`./knowledge-service?t=${Math.random()}`)
    const vault = svc.getKnowledgeVault(vaultId)!

    // 构造 /tmp/xxx/vault-evil，它以前缀 /tmp/xxx/vault 开头
    const evilDir = `${vaultDir}-evil`
    mkdirSync(evilDir, { recursive: true })
    const sneaky = join('..', `${'vault'}-evil`, 'x.md')
    expect(() => write.resolveSafePath(vault, sneaky)).toThrow('上级目录')
  })
})

describe('文件名净化', () => {
  test('移除非法字符', async () => {
    const write = await loadWriteService()
    expect(write.sanitizeFileName('a/b:c*d?e"f<g>h|i')).toBe('abcdefghi')
  })

  test('空标题被拒绝', async () => {
    const write = await loadWriteService()
    expect(() => write.sanitizeFileName('')).toThrow('不能为空')
    expect(() => write.sanitizeFileName('///')).toThrow('不能为空')
  })

  test('拒绝 . 与 ..', async () => {
    const write = await loadWriteService()
    expect(() => write.sanitizeFileName('.')).toThrow('不合法')
    expect(() => write.sanitizeFileName('..')).toThrow('不合法')
  })
})

describe('原子写入', () => {
  test('写入后内容正确', async () => {
    const write = await loadWriteService()
    const target = join(tempDir, 'atomic.md')
    write.atomicWrite(target, '内容')
    expect(readFileSync(target, 'utf-8')).toBe('内容')
  })

  test('不残留临时文件', async () => {
    const write = await loadWriteService()
    const dir = join(tempDir, 'atomic-dir')
    write.atomicWrite(join(dir, 'n.md'), 'x')
    const { readdirSync } = await import('node:fs')
    const files = readdirSync(dir)
    expect(files).toEqual(['n.md'])
  })

  test('覆盖已有文件', async () => {
    const write = await loadWriteService()
    const target = join(tempDir, 'overwrite.md')
    writeFileSync(target, 'old')
    write.atomicWrite(target, 'new')
    expect(readFileSync(target, 'utf-8')).toBe('new')
  })

  test('自动创建父目录', async () => {
    const write = await loadWriteService()
    const target = join(tempDir, 'deep', 'nested', 'n.md')
    write.atomicWrite(target, 'x')
    expect(existsSync(target)).toBe(true)
  })
})

describe('稳定笔记 id', () => {
  test('同路径产生同 id', () => {
    expect(stableNoteId('v1', 'a/b.md')).toBe(stableNoteId('v1', 'a/b.md'))
  })

  test('不同 vault 产生不同 id', () => {
    expect(stableNoteId('v1', 'a.md')).not.toBe(stableNoteId('v2', 'a.md'))
  })

  test('路径分隔符归一化（Windows 反斜杠）', () => {
    expect(stableNoteId('v1', 'a\\b.md')).toBe(stableNoteId('v1', 'a/b.md'))
  })

  test('前导斜杠被忽略', () => {
    expect(stableNoteId('v1', '/a.md')).toBe(stableNoteId('v1', 'a.md'))
  })

  test('id 长度固定 16 位十六进制', () => {
    expect(stableNoteId('v1', 'x.md')).toMatch(/^[0-9a-f]{16}$/)
  })
})

describe('knowledge-pro 门禁', () => {
  test('无权益时新建笔记被拒绝', async () => {
    // 清掉 beforeEach 写入的权益
    rmSync(join(tempDir, 'subscription'), { recursive: true, force: true })
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()

    expect(() => write.createNoteFile({ vaultId, title: 't', content: 'x' })).toThrow('knowledge-pro')
    // 磁盘上不应产生文件
    expect(existsSync(join(vaultDir, 't.md'))).toBe(false)
  })

  test('权益被篡改（无签名）时拒绝写入', async () => {
    const dir = join(tempDir, 'subscription')
    writeFileSync(
      join(dir, 'entitlement-cache.json'),
      JSON.stringify({
        snapshot: {
          accountId: 'test',
          planId: 'pro',
          capabilities: ['knowledge-pro'],
          status: 'active',
          lastVerifiedAt: new Date().toISOString(),
          signature: '',
          keyId: 'test-1',
        },
      }),
    )
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    expect(() => write.createNoteFile({ vaultId, title: 't' })).toThrow('knowledge-pro')
  })

  test('权益过期时拒绝写入', async () => {
    const base: EntitlementSnapshot = {
      accountId: 'test',
      planId: 'pro',
      capabilities: ['knowledge-pro'],
      status: 'active',
      lastVerifiedAt: new Date(Date.now() - 30 * 86_400_000).toISOString(),
      validUntil: new Date(Date.now() - 86_400_000).toISOString(),
      signature: '',
      keyId: 'test-1',
    }
    const signature = createSign('RSA-SHA256')
      .update(buildEntitlementSigningPayload(base), 'utf8')
      .sign(keyPair.privateKey, 'base64url')
    writeFileSync(
      join(tempDir, 'subscription', 'entitlement-cache.json'),
      JSON.stringify({ snapshot: { ...base, signature }, cachedAt: Date.now() }),
    )

    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    expect(() => write.createNoteFile({ vaultId, title: 't' })).toThrow('knowledge-pro')
  })

  test('只授予其他能力时不放行', async () => {
    writeEntitlement(tempDir, ['influencer', 'academic'])
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    expect(() => write.createNoteFile({ vaultId, title: 't' })).toThrow('knowledge-pro')
  })

  test('四个写操作都受门禁保护', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    // 先用有效权益建一个笔记
    write.createNoteFile({ vaultId, title: 'n', content: 'x' })

    // 撤销权益后逐一验证
    rmSync(join(tempDir, 'subscription'), { recursive: true, force: true })
    expect(() => write.createNoteFile({ vaultId, title: 't2' })).toThrow('knowledge-pro')
    expect(() => write.updateNoteFile({ vaultId, relativePath: 'n.md', content: 'y' })).toThrow('knowledge-pro')
    expect(() => write.renameNoteFile({ vaultId, relativePath: 'n.md', newTitle: 'm' })).toThrow('knowledge-pro')
    expect(() => write.deleteNoteFile(vaultId, 'n.md')).toThrow('knowledge-pro')

    // 原文件未被改动
    expect(readFileSync(join(vaultDir, 'n.md'), 'utf-8')).toContain('x')
  })

  test('只读操作不受门禁限制（免费版可索引）', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    write.createNoteFile({ vaultId, title: 'n', content: 'x' })

    rmSync(join(tempDir, 'subscription'), { recursive: true, force: true })
    // 读取原文与 stat 属于只读，应继续可用
    expect(write.readNoteFile(vaultId, 'n.md')).not.toBeNull()
    expect(write.statNoteFile(vaultId, 'n.md')).not.toBeNull()
  })
})

describe('笔记文件操作', () => {
  test('创建笔记写入标题与正文', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()

    const result = write.createNoteFile({
      vaultId,
      title: '我的笔记',
      content: '正文内容',
    })

    expect(result.relativePath).toBe('我的笔记.md')
    const content = readFileSync(result.absolutePath, 'utf-8')
    expect(content).toContain('# 我的笔记')
    expect(content).toContain('正文内容')
  })

  test('默认不覆盖已存在的笔记', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    const input = { vaultId, title: '重复', content: 'first' }
    write.createNoteFile(input)

    expect(() => write.createNoteFile(input)).toThrow('已存在')
    // 原内容未被改动
    expect(readFileSync(join(vaultDir, '重复.md'), 'utf-8')).toContain('first')
  })

  test('显式要求时可覆盖', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    write.createNoteFile({ vaultId, title: 'n', content: 'old' })
    write.createNoteFile({ vaultId, title: 'n', content: 'new', overwrite: true })
    expect(readFileSync(join(vaultDir, 'n.md'), 'utf-8')).toContain('new')
  })

  test('可创建到子目录', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    const result = write.createNoteFile({
      vaultId,
      title: '子目录笔记',
      directory: 'projects',
      content: 'x',
    })
    expect(result.relativePath).toBe('projects/子目录笔记.md')
    expect(existsSync(result.absolutePath)).toBe(true)
  })

  test('更新保留原标题', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    write.createNoteFile({ vaultId, title: '原标题', content: 'old' })

    write.updateNoteFile({ vaultId, relativePath: '原标题.md', content: 'new' })
    const content = readFileSync(join(vaultDir, '原标题.md'), 'utf-8')
    expect(content).toContain('# 原标题')
    expect(content).toContain('new')
    expect(content).not.toContain('old')
  })

  test('更新不存在的笔记报错', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    expect(() =>
      write.updateNoteFile({ vaultId, relativePath: 'nope.md', content: 'x' }),
    ).toThrow('不存在')
  })

  test('重命名同时改文件名与标题', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    write.createNoteFile({ vaultId, title: '旧名', content: '正文' })

    write.renameNoteFile({ vaultId, relativePath: '旧名.md', newTitle: '新名' })

    expect(existsSync(join(vaultDir, '旧名.md'))).toBe(false)
    const content = readFileSync(join(vaultDir, '新名.md'), 'utf-8')
    expect(content).toContain('# 新名')
    expect(content).toContain('正文')
  })

  test('重命名到已存在的笔记被拒绝', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    write.createNoteFile({ vaultId, title: 'a', content: 'x' })
    write.createNoteFile({ vaultId, title: 'b', content: 'y' })

    expect(() =>
      write.renameNoteFile({ vaultId, relativePath: 'a.md', newTitle: 'b' }),
    ).toThrow('已存在')
    // 两个文件都还在
    expect(existsSync(join(vaultDir, 'a.md'))).toBe(true)
    expect(existsSync(join(vaultDir, 'b.md'))).toBe(true)
  })

  test('删除笔记文件', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    write.createNoteFile({ vaultId, title: '待删', content: 'x' })

    write.deleteNoteFile(vaultId, '待删.md')
    expect(existsSync(join(vaultDir, '待删.md'))).toBe(false)
  })

  test('Given 同一原件进入两个项目知识库 When 桌面删除笔记 Then 旧索引与共享索引都自动移除', async () => {
    const { svc, vaultId } = await loadWithVault()
    const write = await loadWriteService()
    write.createNoteFile({ vaultId, title: '待同步', content: '删除同步线索' })
    await svc.indexKnowledgeVault(vaultId)
    expect(svc.listKnowledgeNotes(vaultId)).toHaveLength(1)

    const catalog = await import(`./knowledge-catalog-service?t=${Math.random()}`)
    const source = catalog.createSource({ type: 'vault', name: '共享来源', locator: vaultDir })
    const first = catalog.createKnowledgeBase({ name: '项目甲', sourceIds: [source.id] })
    const second = catalog.createKnowledgeBase({ name: '项目乙', sourceIds: [source.id] })
    // 与删除服务共享同一个索引模块实例，避免查询参数创建另一份内存句柄。
    const index = await import('./knowledge-index-service')
    await index.indexAllEnabledSources()
    const store = await index.openKnowledgeIndexStore()
    for (const kb of [first, second]) {
      expect(store.knowledge.search('删除同步线索', { allowedKnowledgeBaseIds: [kb.id] }).hits).toHaveLength(1)
    }

    const deletion = await import(`./knowledge-delete-service?t=${Math.random()}`)
    await deletion.deleteKnowledgeNoteAndSync(vaultId, '待同步.md')

    expect(existsSync(join(vaultDir, '待同步.md'))).toBe(false)
    expect(svc.listKnowledgeNotes(vaultId)).toHaveLength(0)
    for (const kb of [first, second]) {
      expect(store.knowledge.search('删除同步线索', { allowedKnowledgeBaseIds: [kb.id] }).hits).toHaveLength(0)
    }
    store.close()
  })

  test('原件从桌面移除后，搜索、列表与图谱同步移除旧记录', async () => {
    const { svc, vaultId } = await loadWithVault()
    writeFileSync(join(vaultDir, 'gone.md'), '# 待删资料\n\n删除探针 #旧标签')
    writeFileSync(join(vaultDir, 'keep.md'), '# 保留资料\n\n保留探针')
    await svc.indexKnowledgeVault(vaultId)
    const notes = svc.searchKnowledge('删除探针', vaultId)
    expect(notes).toHaveLength(1)
    const id = notes[0]!.note.id

    rmSync(join(vaultDir, 'gone.md'))
    const after = svc.searchKnowledgeWithAvailability('删除探针', vaultId)
    expect(after).toEqual({ results: [], noteIds: [stableNoteId(vaultId, 'keep.md')] })
    expect(svc.listKnowledgeNotes(vaultId).map((note) => note.filePath)).toEqual(['keep.md'])
    expect(svc.getKnowledgeNote(id)).toBeNull()
    expect(svc.getAllTags(vaultId)).toEqual([])
    expect(svc.getKnowledgeGraph(vaultId).nodes.some((node) => node.id === id)).toBe(false)
  })

  test('来源目录暂时离线时隐藏命中，恢复后无需重扫即可读取', async () => {
    const { svc, vaultId } = await loadWithVault()
    writeFileSync(join(vaultDir, 'keep.md'), '# 保留资料\n\n离线探针')
    await svc.indexKnowledgeVault(vaultId)
    expect(svc.searchKnowledge('离线探针', vaultId)).toHaveLength(1)

    const offline = join(tempDir, 'offline')
    renameSync(vaultDir, offline)
    expect(svc.searchKnowledge('离线探针', vaultId)).toEqual([])
    expect(svc.getKnowledgeGraph().nodes).toEqual([])
    renameSync(offline, vaultDir)
    expect(svc.searchKnowledge('离线探针', vaultId)).toHaveLength(1)
  })

  test('删除不存在的文件报错', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    expect(() => write.deleteNoteFile(vaultId, 'nope.md')).toThrow('不存在')
  })

  test('删除操作不触碰 vault 外的同名文件', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()

    // 在 vault 外放一个文件
    const outsideFile = join(tempDir, 'outside.md')
    writeFileSync(outsideFile, 'do not touch')

    expect(() => write.deleteNoteFile(vaultId, '../outside.md')).toThrow('上级目录')
    expect(existsSync(outsideFile)).toBe(true)
    expect(readFileSync(outsideFile, 'utf-8')).toBe('do not touch')
  })

  test('未知 vault 报错', async () => {
    const write = await loadWriteService()
    expect(() => write.createNoteFile({ vaultId: 'nope', title: 't' })).toThrow('Vault 不存在')
  })
})

describe('读取笔记原文', () => {
  test('返回原文与解析结果', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    write.createNoteFile({
      vaultId,
      title: '读取测试',
      content: '正文 [[链接]]',
      frontmatter: { tags: ['x'] },
    })

    const result = write.readNoteFile(vaultId, '读取测试.md')
    expect(result).not.toBeNull()
    expect(result!.rawContent).toContain('# 读取测试')
    expect(result!.parsed.title).toBe('读取测试')
  })

  test('文件不存在返回 null 而非抛错', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    expect(write.readNoteFile(vaultId, 'nope.md')).toBeNull()
  })

  test('stat 返回大小与修改时间', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()
    write.createNoteFile({ vaultId, title: 'stat', content: 'x' })

    const stat = write.statNoteFile(vaultId, 'stat.md')
    expect(stat).not.toBeNull()
    expect(stat!.size).toBeGreaterThan(0)
    expect(Number.isNaN(new Date(stat!.modifiedAt).getTime())).toBe(false)
  })
})

describe('保存后内容不漂移', () => {
  test('读取 → 保存 → 再读取，内容保持一致', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()

    write.createNoteFile({
      vaultId,
      title: '漂移测试',
      content: '第一段\n\n第二段 with [[链接]]',
      frontmatter: { tags: ['a', 'b'] },
    })

    const first = readFileSync(join(vaultDir, '漂移测试.md'), 'utf-8')
    const parsed = write.readNoteFile(vaultId, '漂移测试.md')!

    // 用解析结果重新保存（模拟 UI 的「打开 → 保存」）
    write.updateNoteFile({
      vaultId,
      relativePath: '漂移测试.md',
      content: parsed.parsed.content.replace(/^#\s+.+\n\n/, ''),
      frontmatter: { tags: ['a', 'b'] },
    })

    const second = readFileSync(join(vaultDir, '漂移测试.md'), 'utf-8')
    expect(second).toBe(first)
  })
})

/**
 * 并发编辑冲突检测（K0-02）。
 *
 * 渲染层的 mtime 检查不是安全边界：它只在 UI 路径生效，且 mtime 精度
 * 不足以区分同一秒内的两次写入。这里把冲突判定下沉到主进程，用内容
 * 哈希作为版本依据，任何调用方都无法绕过。
 */
describe('编辑冲突检测', () => {
  test('expectedVersion 与磁盘一致时保存成功', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()

    write.createNoteFile({ vaultId, title: '并发', content: '原始内容' })
    const version = write.noteFileVersion(vaultId, '并发.md')!
    expect(typeof version).toBe('string')
    expect(version.length).toBeGreaterThan(0)

    expect(() =>
      write.updateNoteFile({
        vaultId,
        relativePath: '并发.md',
        content: '新内容',
        expectedVersion: version,
      }),
    ).not.toThrow()
  })

  test('磁盘被外部修改后，携带旧版本保存被拒绝且不覆盖', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()

    write.createNoteFile({ vaultId, title: '外部改', content: '原始内容' })
    const staleVersion = write.noteFileVersion(vaultId, '外部改.md')!

    // 模拟 Obsidian 在外部改写该文件
    const externalContent = '# 外部改\n\n外部编辑器写入的内容\n'
    writeFileSync(join(vaultDir, '外部改.md'), externalContent, 'utf-8')

    expect(() =>
      write.updateNoteFile({
        vaultId,
        relativePath: '外部改.md',
        content: '来自 Gravitas 的覆盖',
        expectedVersion: staleVersion,
      }),
    ).toThrow('已被其他程序修改')

    // 关键：拒绝后磁盘必须保持外部写入的内容，不能被静默覆盖
    expect(readFileSync(join(vaultDir, '外部改.md'), 'utf-8')).toBe(externalContent)
  })

  test('同一毫秒内的外部改写也能被内容哈希识别', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()

    write.createNoteFile({ vaultId, title: '同秒', content: 'A' })
    const version = write.noteFileVersion(vaultId, '同秒.md')!

    // 立即改写，不等待：mtime 可能相同，内容哈希必然不同
    writeFileSync(join(vaultDir, '同秒.md'), '# 同秒\n\nB\n', 'utf-8')

    expect(() =>
      write.updateNoteFile({
        vaultId,
        relativePath: '同秒.md',
        content: 'C',
        expectedVersion: version,
      }),
    ).toThrow('已被其他程序修改')
  })

  test('显式 force 时才允许覆盖外部修改', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()

    write.createNoteFile({ vaultId, title: '强制', content: '原始' })
    const version = write.noteFileVersion(vaultId, '强制.md')!
    writeFileSync(join(vaultDir, '强制.md'), '# 强制\n\n外部\n', 'utf-8')

    expect(() =>
      write.updateNoteFile({
        vaultId,
        relativePath: '强制.md',
        content: '用户确认后的覆盖',
        expectedVersion: version,
        force: true,
      }),
    ).not.toThrow()
    expect(readFileSync(join(vaultDir, '强制.md'), 'utf-8')).toContain('用户确认后的覆盖')
  })

  test('不传 expectedVersion 时保持旧行为（编辑保存仍需经 UI 校验）', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()

    write.createNoteFile({ vaultId, title: '兼容', content: '原始' })
    writeFileSync(join(vaultDir, '兼容.md'), '# 兼容\n\n外部\n', 'utf-8')

    // 未声明版本视为调用方自担并发风险，不破坏既有调用
    expect(() =>
      write.updateNoteFile({ vaultId, relativePath: '兼容.md', content: '旧路径' }),
    ).not.toThrow()
  })

  test('笔记已不存在时返回可读错误而不是崩溃', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()

    write.createNoteFile({ vaultId, title: '消失', content: 'x' })
    expect(() => write.noteFileVersion(vaultId, '不存在.md')).not.toThrow()
    expect(write.noteFileVersion(vaultId, '不存在.md')).toBeNull()
  })

  test('重命名同样校验版本，外部改动后拒绝改名', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()

    write.createNoteFile({ vaultId, title: '旧名', content: '正文' })
    const version = write.noteFileVersion(vaultId, '旧名.md')!
    writeFileSync(join(vaultDir, '旧名.md'), '# 被改过\n\n外部内容\n', 'utf-8')

    expect(() =>
      write.renameNoteFile({
        vaultId,
        relativePath: '旧名.md',
        newTitle: '新名',
        expectedVersion: version,
      }),
    ).toThrow('已被其他程序修改')
    expect(existsSync(join(vaultDir, '新名.md'))).toBe(false)
  })

  test('预期版本正确时重命名成功，旧文件被清理', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()

    write.createNoteFile({ vaultId, title: '改名前', content: '正文' })
    const version = write.noteFileVersion(vaultId, '改名前.md')!

    write.renameNoteFile({
      vaultId,
      relativePath: '改名前.md',
      newTitle: '改名后',
      expectedVersion: version,
    })
    expect(existsSync(join(vaultDir, '改名后.md'))).toBe(true)
    expect(existsSync(join(vaultDir, '改名前.md'))).toBe(false)
  })

  test('外部修改不影响其他笔记的保存', async () => {
    const { vaultId } = await loadWithVault()
    const write = await loadWriteService()

    write.createNoteFile({ vaultId, title: '甲', content: 'A' })
    write.createNoteFile({ vaultId, title: '乙', content: 'B' })
    const versionB = write.noteFileVersion(vaultId, '乙.md')!
    writeFileSync(join(vaultDir, '甲.md'), '# 甲\n\n外部改动\n', 'utf-8')

    expect(() =>
      write.updateNoteFile({ vaultId, relativePath: '乙.md', content: 'B2', expectedVersion: versionB }),
    ).not.toThrow()
  })
})

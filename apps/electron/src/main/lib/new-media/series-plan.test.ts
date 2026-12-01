/**
 * 系列方案校验。
 *
 * 重点覆盖：AI 输出不可信——编造 id、重复引用、字数超限、标题过长
 * 都必须被拦住，不能静默流到发布环节。
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { ConceptUnit, NoteOutline } from '@gravitas/shared'
import {
  confirmSeriesPlan,
  countForPublish,
  createSeriesPlan,
  extractSeriesUnits,
  extractUnitsForPlanning,
  getSeriesPlan,
  listSeriesPlans,
  materializeSeriesDrafts,
  validateSeriesPlan,
} from './series-plan'
import { clearNewMediaRecordsForTests, closeNewMediaDb } from './new-media-sqlite-store'

// 持久化用例会写入新媒体数据库，必须指向临时目录，避免污染开发者的 ~/.gravitas-dev。
let testDir = ''
beforeAll(() => { testDir = mkdtempSync(join(tmpdir(), 'gravitas-nm-series-plan-')); process.env.PROMA_TEST_CONFIG_DIR = testDir })
afterEach(async () => { await clearNewMediaRecordsForTests() })
afterAll(() => { closeNewMediaDb(); delete process.env.PROMA_TEST_CONFIG_DIR; rmSync(testDir, { recursive: true, force: true }) })

function unit(id: string, text = '正文内容'): ConceptUnit {
  return {
    id,
    headingPath: ['第一章'],
    text,
    charCount: text.length,
    thesis: [],
    terms: [],
    sourceAnchor: id,
  }
}

function note(overrides: Partial<NoteOutline> = {}): NoteOutline {
  return {
    order: 1,
    title: '标题',
    hook: '钩子',
    unitIds: ['u1'],
    angle: '切口',
    ...overrides,
  }
}

const UNITS = [unit('u1'), unit('u2'), unit('u3')]

describe('validateSeriesPlan 错误', () => {
  test('编造的 unitId 被拦住', () => {
    const result = validateSeriesPlan(UNITS, [note({ unitIds: ['u1', '不存在'] })])
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toContain('不存在')
  })

  test('同一单元被多篇引用是错误', () => {
    const result = validateSeriesPlan(UNITS, [
      note({ order: 1, unitIds: ['u1'] }),
      note({ order: 2, unitIds: ['u1'] }),
    ])
    expect(result.errors.some((error) => error.includes('u1'))).toBe(true)
  })

  test('单篇引用同一单元两次是错误', () => {
    const result = validateSeriesPlan(UNITS, [note({ unitIds: ['u1', 'u1'] })])
    expect(result.errors.some((error) => error.includes('重复'))).toBe(true)
  })

  test('标题超 20 字是错误', () => {
    const result = validateSeriesPlan(UNITS, [note({ title: '一'.repeat(21) })])
    expect(result.errors.some((error) => error.includes('20'))).toBe(true)
  })

  test('正文超 1000 字是错误', () => {
    const long = unit('u1', '字'.repeat(1001))
    const result = validateSeriesPlan([long], [note({ unitIds: ['u1'] })])
    expect(result.errors.some((error) => error.includes('1000'))).toBe(true)
  })

  test('空大纲是错误', () => {
    const result = validateSeriesPlan(UNITS, [])
    expect(result.errors.some((error) => error.includes('至少'))).toBe(true)
  })

  test('order 必须从 1 连续递增', () => {
    const result = validateSeriesPlan(UNITS, [
      note({ order: 1, unitIds: ['u1'] }),
      note({ order: 3, unitIds: ['u2'] }),
    ])
    expect(result.errors.some((error) => error.includes('序号'))).toBe(true)
  })

  test('标题为空是错误', () => {
    const result = validateSeriesPlan(UNITS, [note({ title: '   ' })])
    expect(result.errors.some((error) => error.includes('标题'))).toBe(true)
  })
})

describe('validateSeriesPlan 警告', () => {
  test('未使用的单元被列出但不阻断', () => {
    const result = validateSeriesPlan(UNITS, [note({ unitIds: ['u1'] })])
    expect(result.errors).toEqual([])
    expect(result.unusedUnitIds.sort()).toEqual(['u2', 'u3'])
    expect(result.warnings.some((warning) => warning.includes('2'))).toBe(true)
  })

  test('全部单元用上时没有警告', () => {
    const result = validateSeriesPlan([unit('u1')], [note({ unitIds: ['u1'] })])
    expect(result.errors).toEqual([])
    expect(result.unusedUnitIds).toEqual([])
    expect(result.warnings).toEqual([])
  })

  test('标题正好 20 字不报错', () => {
    const result = validateSeriesPlan([unit('u1')], [note({ title: '一'.repeat(20) })])
    expect(result.errors).toEqual([])
  })
})

describe('SeriesPlan 持久化', () => {
  test('创建后能按 id 读回', async () => {
    await clearNewMediaRecordsForTests()
    const created = await createSeriesPlan({ sourceFingerprint: 'fp1', units: UNITS, notes: [note({ unitIds: ['u1', 'u2', 'u3'] })] })
    const found = await getSeriesPlan(created.id)
    expect(found?.sourceFingerprint).toBe('fp1')
    expect(found?.status).toBe('proposed')
  })

  test('校验失败时不落库', async () => {
    await clearNewMediaRecordsForTests()
    await expect(createSeriesPlan({ sourceFingerprint: 'fp1', units: UNITS, notes: [note({ unitIds: ['编造'] })] }))
      .rejects.toThrow('不存在')
    expect(await listSeriesPlans()).toEqual([])
  })

  test('确认后状态变为 confirmed', async () => {
    await clearNewMediaRecordsForTests()
    const created = await createSeriesPlan({ sourceFingerprint: 'fp1', units: UNITS, notes: [note({ unitIds: ['u1', 'u2', 'u3'] })] })
    const confirmed = await confirmSeriesPlan(created.id)
    expect(confirmed.status).toBe('confirmed')
    expect(confirmed.confirmedAt).toBeGreaterThan(0)
  })

  test('重复确认是幂等的', async () => {
    await clearNewMediaRecordsForTests()
    const created = await createSeriesPlan({ sourceFingerprint: 'fp1', units: UNITS, notes: [note({ unitIds: ['u1', 'u2', 'u3'] })] })
    const first = await confirmSeriesPlan(created.id)
    const second = await confirmSeriesPlan(created.id)
    expect(second.confirmedAt).toBe(first.confirmedAt)
  })

  test('读取不存在的方案返回 undefined', async () => {
    await clearNewMediaRecordsForTests()
    expect(await getSeriesPlan('不存在')).toBeUndefined()
  })

  test('源指纹随方案一起保存', async () => {
    await clearNewMediaRecordsForTests()
    const created = await createSeriesPlan({ sourceFingerprint: 'abc123', units: UNITS, notes: [note({ unitIds: ['u1', 'u2', 'u3'] })] })
    expect((await getSeriesPlan(created.id))?.sourceFingerprint).toBe('abc123')
  })
})

describe('materializeSeriesDrafts', () => {
  test('源文件在确认前变化时拒绝确认', async () => {
    const sourcePath = join(testDir, 'source.html')
    writeFileSync(sourcePath, '<h2>原文</h2><p>内容</p>')
    const { sourceFingerprint, units } = extractSeriesUnits('<h2>原文</h2><p>内容</p>')
    const created = await createSeriesPlan({ sourcePath, sourceFingerprint, units, notes: [note({ unitIds: [units[0]!.id] })] })
    writeFileSync(sourcePath, '<h2>改后</h2><p>内容</p>')
    await expect(confirmSeriesPlan(created.id)).rejects.toThrow('源文件已变化')
  })

  test('确认后源文件变化时拒绝生成草稿', async () => {
    const sourcePath = join(testDir, 'source.html')
    writeFileSync(sourcePath, '<h2>原文</h2><p>内容</p>')
    const { sourceFingerprint, units } = extractSeriesUnits('<h2>原文</h2><p>内容</p>')
    const created = await createSeriesPlan({ sourcePath, sourceFingerprint, units, notes: [note({ unitIds: [units[0]!.id] })] })
    await confirmSeriesPlan(created.id)
    writeFileSync(sourcePath, '<h2>改后</h2><p>内容</p>')
    await expect(materializeSeriesDrafts(created.id, { 1: { title: '标题', body: '正文' } })).rejects.toThrow('源文件已变化')
  })

  test('未确认的方案不能产出草稿', async () => {
    const created = await createSeriesPlan({ sourceFingerprint: 'fp1', units: UNITS, notes: [note({ unitIds: ['u1', 'u2', 'u3'] })] })
    await expect(materializeSeriesDrafts(created.id, {})).rejects.toThrow('确认')
  })

  test('缺少某篇正文时报错并指出是哪一篇', async () => {
    const created = await createSeriesPlan({
      sourceFingerprint: 'fp1',
      units: UNITS,
      notes: [note({ order: 1, unitIds: ['u1'] }), note({ order: 2, unitIds: ['u2', 'u3'] })],
    })
    await confirmSeriesPlan(created.id)
    // 只给了第二篇，第一篇缺失。
    const drafts = { 2: { title: '第二篇', body: '正文二' } }
    await expect(materializeSeriesDrafts(created.id, drafts)).rejects.toThrow('第 1 篇')
  })

  test('正文超 1000 字被拦住', async () => {
    const created = await createSeriesPlan({ sourceFingerprint: 'fp1', units: UNITS, notes: [note({ unitIds: ['u1', 'u2', 'u3'] })] })
    await confirmSeriesPlan(created.id)
    await expect(materializeSeriesDrafts(created.id, { 1: { title: '标题', body: '字'.repeat(1001) } }))
      .rejects.toThrow('1000')
  })

  test('标题超 20 字被拦住', async () => {
    const created = await createSeriesPlan({ sourceFingerprint: 'fp1', units: UNITS, notes: [note({ unitIds: ['u1', 'u2', 'u3'] })] })
    await confirmSeriesPlan(created.id)
    await expect(materializeSeriesDrafts(created.id, { 1: { title: '一'.repeat(21), body: '正文' } }))
      .rejects.toThrow('20')
  })

  test('全部就绪时按顺序产出草稿', async () => {
    const created = await createSeriesPlan({
      sourceFingerprint: 'fp1',
      units: UNITS,
      notes: [note({ order: 1, unitIds: ['u1'] }), note({ order: 2, unitIds: ['u2', 'u3'] })],
    })
    await confirmSeriesPlan(created.id)
    const result = await materializeSeriesDrafts(created.id, {
      1: { title: '第一篇', body: '正文一' },
      2: { title: '第二篇', body: '正文二' },
    })
    expect(result).toHaveLength(2)
    expect(result[0]?.platformCopies.xiaohongshu?.title).toBe('第一篇')
    expect(result[1]?.platformCopies.xiaohongshu?.title).toBe('第二篇')
  })

  test('校验失败时不写入任何草稿', async () => {
    const created = await createSeriesPlan({
      sourceFingerprint: 'fp1',
      units: UNITS,
      notes: [note({ order: 1, unitIds: ['u1'] }), note({ order: 2, unitIds: ['u2', 'u3'] })],
    })
    await confirmSeriesPlan(created.id)
    // 第一篇合法，第二篇超长——整体应该失败，不能写一半。
    await expect(materializeSeriesDrafts(created.id, {
      1: { title: '第一篇', body: '正文一' },
      2: { title: '第二篇', body: '字'.repeat(1001) },
    })).rejects.toThrow('1000')
    const { listNewMediaRecords } = await import('./new-media-sqlite-store')
    expect(await listNewMediaRecords('content-draft')).toEqual([])
  })
})

describe('extractUnitsForPlanning', () => {
  test('返回模型可用的单元摘要，含 id 与可读标签', async () => {
    const html = `<html><body>
      <h2 id="ch1"><span class="chn">第一章</span>引言</h2><p>${'字'.repeat(500)}</p>
      <h2 id="ch2">第二章</h2><p>${'文'.repeat(300)}</p>
    </body></html>`
    const result = extractUnitsForPlanning(html)
    expect(result.units).toHaveLength(2)
    // 模型必须能拿到 id，否则无法编排。
    expect(result.units[0]?.id).toBeTruthy()
    expect(result.units[0]?.label).toBe('第一章 / 引言')
    expect(result.units[0]?.charCount).toBe(500)
  })

  test('摘要里带正文开头，便于模型判断该放哪一篇', () => {
    const html = `<html><body><h2 id="ch1">第一章</h2><p>凌晨三时，居民用电处于全日的最低点。</p></body></html>`
    const result = extractUnitsForPlanning(html)
    expect(result.units[0]?.preview).toContain('凌晨三时')
  })

  test('预览被截断，不会把整篇正文塞给模型', () => {
    const html = `<html><body><h2 id="ch1">第一章</h2><p>${'字'.repeat(900)}</p></body></html>`
    const result = extractUnitsForPlanning(html)
    expect(result.units[0]!.preview.length).toBeLessThanOrEqual(80)
  })

  test('返回源指纹，供后续创建方案时复用', () => {
    const html = '<html><body><p>正文</p></body></html>'
    const result = extractUnitsForPlanning(html)
    expect(result.sourceFingerprint).toMatch(/^[0-9a-f]{16}$/)
  })

  test('空正文报错，不返回空列表', () => {
    expect(() => extractUnitsForPlanning('<html><body></body></html>')).toThrow('未找到可提取的正文结构')
  })
})

describe('提取入口一致性（回归）', () => {
  test('list_units 给出的 id 必须能被 plan_from_html 接受', () => {
    // 回归：两个工具曾用不同的提取选项，hardSplit 改变了 hash 与全局序号，
    // 导致列出的 id 全部被判为编造，模型陷入「列出→被拒→再列出」的死循环。
    const html = `<html><body>
      <h2 id="ch1">第一章</h2><p>${'甲'.repeat(950)}</p>
      <h2 id="ch2">第二章</h2><p>${'乙'.repeat(300)}</p>
    </body></html>`
    const listed = extractUnitsForPlanning(html).units.map((unit) => unit.id)
    const planned = extractSeriesUnits(html).units.map((unit) => unit.id)
    expect(listed).toEqual(planned)
  })

  test('同一份源文件重复提取得到相同 id', () => {
    const html = `<html><body><h2 id="ch1">第一章</h2><p>${'甲'.repeat(950)}</p></body></html>`
    expect(extractSeriesUnits(html).units.map((unit) => unit.id))
      .toEqual(extractSeriesUnits(html).units.map((unit) => unit.id))
  })
})

describe('草稿写入原子性', () => {
  test('多篇草稿一次性提交，不会写一半', async () => {
    const created = await createSeriesPlan({
      sourceFingerprint: 'fp-atomic',
      units: UNITS,
      notes: [note({ order: 1, unitIds: ['u1'] }), note({ order: 2, unitIds: ['u2', 'u3'] })],
    })
    await confirmSeriesPlan(created.id)
    const drafts = await materializeSeriesDrafts(created.id, {
      1: { title: '第一篇', body: '正文一' },
      2: { title: '第二篇', body: '正文二' },
    })
    expect(drafts).toHaveLength(2)
    const { listNewMediaRecords } = await import('./new-media-sqlite-store')
    expect(await listNewMediaRecords('content-draft')).toHaveLength(2)
  })
})

describe('字符计数口径与发布编辑器一致', () => {
  test('emoji 按 UTF-16 编码单元计数，与编辑器的 length 口径相同', () => {
    // 编辑器用的是 copy.body.length（UTF-16 编码单元），emoji 占 2 个。
    // 若这里按 code point 算（占 1 个），600 个 emoji 能过组稿但发布时超限。
    const emojiBody = '😀'.repeat(600)
    expect([...emojiBody].length).toBe(600)
    expect(emojiBody.length).toBe(1200)
    // 组稿层的判定必须和编辑器一致：1200 > 1000，应被拦住。
    expect(() => countForPublish(emojiBody)).toBeTruthy()
    expect(countForPublish(emojiBody)).toBe(1200)
  })

  test('中文按字符数计，与编辑器一致', () => {
    expect(countForPublish('中'.repeat(500))).toBe(500)
  })
})

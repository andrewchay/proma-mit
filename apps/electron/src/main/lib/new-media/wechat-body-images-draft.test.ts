/**
 * 公众号草稿的正文图片校验。
 *
 * 独立成文件的原因：director-workflow.test.ts 通过 director-design 间接 import 了
 * electron 的 BrowserWindow，在 bun test 下整个文件会 import 失败（既有环境问题）。
 * 这里只测纯校验逻辑，不引入渲染链路，保证能真正跑起来。
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clearNewMediaRecordsForTests, closeNewMediaDb } from './new-media-sqlite-store'
import { confirmDirectorPlan, createDirectorBrand, createDirectorPlan, createDirectorWechatDraft } from './director-workflow'

let testDir = ''
beforeAll(() => { testDir = mkdtempSync(join(tmpdir(), 'gravitas-nm-bodyimg-')); process.env.PROMA_TEST_CONFIG_DIR = testDir })
afterEach(async () => { await clearNewMediaRecordsForTests() })
afterAll(() => { closeNewMediaDb(); delete process.env.PROMA_TEST_CONFIG_DIR; rmSync(testDir, { recursive: true, force: true }) })

async function confirmedWechatPlan(): Promise<string> {
  const brand = await createDirectorBrand('品牌', '配图校验')
  const plan = await createDirectorPlan(brand.id, 'wechat-official-account', '多图文章')
  await confirmDirectorPlan(plan.id)
  return plan.id
}

describe('公众号草稿正文图片', () => {
  test('正文引用图片但清单缺失时拒绝', async () => {
    const planId = await confirmedWechatPlan()
    // 会在渲染时变成坏图，必须写库前拒绝。
    await expect(createDirectorWechatDraft({ planId, title: '标题', body: '![](nm-img:1)' }))
      .rejects.toThrow('未提供的图片')
  })

  test('清单有图但正文未引用时拒绝', async () => {
    const planId = await confirmedWechatPlan()
    await expect(createDirectorWechatDraft({
      planId,
      title: '标题',
      body: '纯文本',
      bodyImages: [{ index: 1, source: 'uploaded', alt: '', localPath: '/tmp/a.png' }],
    })).rejects.toThrow('未在正文中引用')
  })

  test('一一对应时保存清单', async () => {
    const planId = await confirmedWechatPlan()
    const draft = await createDirectorWechatDraft({
      planId,
      title: '标题',
      body: '前文\n\n![](nm-img:1)\n\n后文',
      bodyImages: [{ index: 1, source: 'uploaded', alt: '配图', localPath: '/tmp/a.png' }],
    })
    expect(draft.bodyImages).toHaveLength(1)
    expect(draft.bodyImages?.[0]?.index).toBe(1)
    expect(draft.bodyImages?.[0]?.alt).toBe('配图')
  })

  test('无图片时不写 bodyImages 字段', async () => {
    const planId = await confirmedWechatPlan()
    const draft = await createDirectorWechatDraft({ planId, title: '标题', body: '纯文本' })
    expect(draft.bodyImages).toBeUndefined()
  })

  test('序号必须从 1 开始', async () => {
    const planId = await confirmedWechatPlan()
    await expect(createDirectorWechatDraft({
      planId,
      title: '标题',
      body: '![](nm-img:1)',
      bodyImages: [{ index: 0, source: 'uploaded', alt: '', localPath: '/tmp/a.png' }],
    })).rejects.toThrow('从 1 开始')
  })

  test('序号重复时拒绝', async () => {
    const planId = await confirmedWechatPlan()
    await expect(createDirectorWechatDraft({
      planId,
      title: '标题',
      body: '![](nm-img:1)![](nm-img:1)',
      bodyImages: [
        { index: 1, source: 'uploaded', alt: '', localPath: '/tmp/a.png' },
        { index: 1, source: 'uploaded', alt: '', localPath: '/tmp/b.png' },
      ],
    })).rejects.toThrow('序号重复')
  })

  test('多图按序号排序保存', async () => {
    const planId = await confirmedWechatPlan()
    const draft = await createDirectorWechatDraft({
      planId,
      title: '标题',
      body: '![](nm-img:2)\n\n![](nm-img:1)',
      bodyImages: [
        { index: 2, source: 'generated', alt: 'B', generatedByModel: 'designer' },
        { index: 1, source: 'uploaded', alt: 'A', localPath: '/tmp/a.png' },
      ],
    })
    expect(draft.bodyImages?.map((image) => image.index)).toEqual([1, 2])
  })
})

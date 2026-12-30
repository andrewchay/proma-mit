import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from '@playwright/test'
import { build } from 'esbuild'

const browserTest = existsSync(chromium.executablePath()) ? test : test.skip

browserTest('旧抖音草稿共用渠道目录，历史成片按原版本加入 Owner 草稿', async () => {
  const root = resolve(import.meta.dir, '../../../../../..')
  const renderer = join(root, 'apps/electron/src/renderer')
  const dir = mkdtempSync(join(tmpdir(), 'gravitas-editorial-video-'))
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  try {
    const entry = join(dir, 'entry.tsx')
    const bundle = join(dir, 'entry.js')
    writeFileSync(entry, `
      import React from 'react'
      import { createRoot } from 'react-dom/client'
      import { Provider, createStore } from 'jotai'
      import { channelsAtom } from '${renderer}/atoms/chat-atoms'
      import { activeViewAtom } from '${renderer}/atoms/active-view'
      import { editOwnerMessageAtom, getOwnerMessageComposer, ownerConversationNavigationAtom, ownerMessageComposersAtom } from '${renderer}/atoms/project-owner-management-atoms'
      import { EditorialWorkbench } from '${renderer}/components/new-media/EditorialWorkbench'
      const store = createStore()
      const topic = { id: 'topic-1', title: '旧选题', brief: '旧材料' }
      const copy = { platform: 'douyin', title: '旧稿', draftId: 'draft-1', fingerprint: 'v1',
        shotEvidence: ['0-10s', '10-20s'].map((timeRange, i) => ({
          timeRange, label: '报告', version: 'v1', location: '行 ' + i, quote: '原文第 ' + i + ' 项', missingReasons: [], capturedAt: 100,
        })),
        videoAssetId: 'current', hasStoryboard: true, illustrationAssetIds: [], missing: [], videoShotCount: 2,
        videoVersions: [{ assetId: 'historical' }], videoRecovery: 'needs-reconciliation' }
      const miniMax = { engine: 'minimax-h3', channelId: 'h3', model: 'MiniMax-H3', label: 'MiniMax', channelUpdatedAt: 1 }
      const seedance = { engine: 'seedance', channelId: 'ark', model: 'seedance', label: 'Seedance', channelUpdatedAt: 2, operations: ['text', 'frames'] }
      let options = [miniMax, seedance, { ...seedance, model: 'seedance-alt' }]
      window.calls = []
      window.historyCalls = []
      window.narrationCalls = []
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.agentInstruction = text } } })
      window.revocationCalls = []
      let releaseSeedance
      window.disableMiniMax = () => { options = [seedance]; store.set(channelsAtom, [{ id: 'h3', enabled: false }]) }
      const project = { id: 'owner-1', title: '审阅项目' }
      const subject = { projectId: project.id }
      store.set(editOwnerMessageAtom, { subject, text: '已有草稿。' })
      window.reviewCalls = []
      window.ownerSendCalls = 0
      window.budgetCalls = []
      const budgets = new Map()
      window.ownerDraft = () => ({
        activeView: store.get(activeViewAtom),
        navigation: store.get(ownerConversationNavigationAtom),
        draft: getOwnerMessageComposer(store.get(ownerMessageComposersAtom), subject),
      })
      window.electronAPI = { paa: { project: {
        listProjects: async () => [project, { id: 'old', title: '已归档', archivedAt: 1 }],
        getProject: async () => project,
        sendOwnerManagementMessage: async () => { window.ownerSendCalls++; throw new Error('不应自动发送 Owner 消息') },
      }, newMedia: { editorial: {
        listTopics: async () => [topic],
        getTopic: async () => ({ topic, copies: [copy] }),
        listVideoOptions: async () => options,
        getSeedanceBudget: async (option, mode) => budgets.get(option.model + ':' + mode) ?? { status: 'missing' },
        saveSeedanceBudget: async (option, input, mode) => {
          window.budgetCalls.push({ channelId: option.channelId, ...input, ...(mode ? { mode } : {}) })
          const budget = { status: 'ready', ...input, expiresAt: Date.now() + 86400000 }
          budgets.set(option.model + ':' + mode, budget)
          return budget
        },
        generateVideo: async (...args) => {
          window.calls.push(args)
          if (args[1].engine === 'seedance') await new Promise(resolve => { releaseSeedance = resolve })
        },
        revokeSeedance: async (...args) => { window.revocationCalls.push(args); releaseSeedance() },
        assetUrl: async (...args) => { if (args[1] === 'historical') window.historyCalls.push(['preview', ...args]); return 'data:video/mp4;base64,' },
        replaceVideoNarration: async (...args) => { window.narrationCalls.push(args); return false },
        exportVideo: async (...args) => { window.historyCalls.push(['export', ...args]); return true },
        prepareVideoOwnerReview: async (...args) => {
          window.reviewCalls.push(args)
          return { filename: '视频审阅-' + args[1] + '.md', data: btoa(args[1]) }
        },
      } } } }
      createRoot(document.body).render(<Provider store={store}>
        <EditorialWorkbench accounts={[]} openingDirector={false} onDirector={async () => {}} onHandoff={() => {}} />
      </Provider>)
    `)
    await build({
      entryPoints: [entry], outfile: bundle, bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic',
      absWorkingDir: root, nodePaths: [join(root, 'node_modules')], alias: { '@': renderer },
      define: { 'process.env.NODE_ENV': '"test"' },
    })
    browser = await chromium.launch({ headless: true, args: process.platform === 'darwin' ? ['--single-process', '--no-zygote'] : [] })
    const page = await browser.newPage()
    page.setDefaultTimeout(6000)
    await page.route('http://localhost/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' }))
    await page.goto('http://localhost/')
    await page.addScriptTag({ path: bundle })
    await page.getByLabel('切换选题').selectOption('topic-1')
    await page.getByText('Seedance 提交结果待对账。请先在供应商后台核对任务。').waitFor()
    await page.getByText('逐镜核对字幕出处').click()
    await page.getByText('原文第 1 项', { exact: true }).waitFor()
    await page.getByRole('button', { name: '定位镜头 2 · 10-20s' }).click()
    expect(await page.evaluate<number>("document.querySelector('video[aria-label=抖音成片]').currentTime")).toBe(10)
    await page.getByLabel('每镜头估算（人民币元）').fill('1.25')
    await page.getByLabel('单作业预算上限（人民币元）').fill('4.00')
    await page.getByRole('button', { name: '保存 Seedance 费用配置' }).click()
    await page.getByText(/每镜头预留 ¥1.25/).waitFor()
    expect(await page.evaluate<unknown>('window.budgetCalls')).toEqual([{ channelId: 'ark', perShotFen: 125, operationLimitFen: 400 }])
    const budgets = page.getByLabel('Seedance 渠道', { exact: true })
    await budgets.selectOption({ label: 'Seedance · seedance-alt' })
    await page.getByLabel('每镜头估算（人民币元）').waitFor()
    expect(await page.getByLabel('每镜头估算（人民币元）').inputValue()).not.toBe('1.25')
    await budgets.selectOption({ label: 'Seedance · seedance' })
    await page.getByText(/每镜头预留 ¥1.25/).waitFor()
    await page.getByLabel('生成方式').selectOption('first-frame')
    await page.getByLabel('每镜头估算（人民币元）').fill('2.50')
    await page.getByLabel('单作业预算上限（人民币元）').fill('2.50')
    await page.getByRole('button', { name: '保存 Seedance 费用配置' }).click()
    await page.getByText(/每镜头预留 ¥2.50/).waitFor()
    expect(await page.evaluate<unknown>('window.budgetCalls.at(-1)')).toEqual({ channelId: 'ark', perShotFen: 250, operationLimitFen: 250, mode: 'first-frame' })
    await page.getByLabel('生成方式').selectOption('text')
    await page.getByText(/每镜头预留 ¥1.25/).waitFor()
    expect(await page.evaluate<number>('window.calls.length')).toBe(0)
    await page.getByRole('button', { name: '复制 Agent 制作指令' }).click()
    const instruction: unknown = await page.evaluate('window.agentInstruction')
    expect(instruction).toContain('GenerateEditorialSeedanceVideo')
    expect(instruction).toContain('"topicId":"topic-1","fingerprint":"v1"')
    const channel = page.getByLabel('视频渠道', { exact: true })
    await channel.selectOption({ label: 'MiniMax · MiniMax-H3' })
    await page.getByRole('button', { name: '重新生成成片' }).click()
    await page.getByText('只重做一个镜头').click()
    await page.getByLabel('要重做的镜头').selectOption('1')
    await page.getByLabel('镜头的新画面描述').fill('蓝色天空')
    await page.getByRole('button', { name: '复制 Agent 单镜返工指令' }).click()
    expect(await page.evaluate<string>('window.agentInstruction')).toContain('"baseAssetId":"current","shotNumber":2,"visual":"蓝色天空"')
    await page.getByLabel('要重做的镜头').selectOption('0')
    await page.getByLabel('镜头的新画面描述').fill('')
    const shotChannel = page.getByLabel('单镜头视频渠道')
    await shotChannel.selectOption({ label: 'MiniMax · MiniMax-H3' })
    await page.evaluate('window.disableMiniMax()')
    await shotChannel.getByText('MiniMax · MiniMax-H3').waitFor({ state: 'detached' })
    await shotChannel.getByText('Seedance · seedance').waitFor({ state: 'attached' })
    expect(await shotChannel.inputValue()).toBe('')
    await page.getByRole('button', { name: '重做选中镜头' }).click()
    expect(Number(await page.evaluate('window.calls.length'))).toBe(1)
    await shotChannel.selectOption({ label: 'Seedance · seedance' })
    await page.getByRole('checkbox', { name: '选择本地首帧图片' }).check()
    await page.getByRole('button', { name: '重做选中镜头' }).click()
    expect(await page.evaluate('JSON.parse(JSON.stringify(window.calls))')).toMatchObject([
      [{ topicId: 'topic-1', fingerprint: 'v1' }, { engine: 'minimax-h3', channelId: 'h3', channelUpdatedAt: 1 }, null, null],
      [{ topicId: 'topic-1', fingerprint: 'v1' }, { engine: 'seedance', channelId: 'ark', channelUpdatedAt: 2 }, { index: 0 }, true],
    ])
    await page.getByRole('button', { name: '撤销 Seedance 授权' }).click()
    const revocationCalls: unknown = await page.evaluate('window.revocationCalls')
    expect(revocationCalls).toEqual([
      [{ topicId: 'topic-1', platform: 'douyin', fingerprint: 'v1' }],
    ])
    await page.getByRole('button', { name: '撤销 Seedance 授权' }).waitFor({ state: 'hidden' })
    expect(Number(await page.evaluate('window.historyCalls.length'))).toBe(0)
    await page.getByText('旧版成片 · 未验收', { exact: true }).click()
    await page.getByLabel('历史成片 · 旧版成片').waitFor()
    await page.getByRole('button', { name: '导出此版本' }).click()
    expect(await page.evaluate('window.historyCalls')).toMatchObject([
      ['preview', { topicId: 'topic-1', fingerprint: 'v1' }, 'historical'],
      ['export', { topicId: 'topic-1', fingerprint: 'v1' }, 'historical'],
    ])
    const historicalReview = page.getByText('旧版成片 · 未验收', { exact: true }).locator('xpath=..')
    for (let attempt = 0; attempt < 2; attempt++) {
      await historicalReview.getByRole('button', { name: '交给 Owner 审阅' }).click()
      const project = historicalReview.getByLabel('Owner 审阅项目')
      await project.selectOption({ label: '审阅项目' })
      expect(await project.getByText('已归档').count()).toBe(0)
      await historicalReview.getByRole('button', { name: '加入 Owner 对话草稿' }).click()
      await project.waitFor({ state: 'hidden' })
    }
    const reviewCalls: unknown = await page.evaluate('window.reviewCalls')
    expect(reviewCalls).toEqual([
      [{ topicId: 'topic-1', platform: 'douyin', fingerprint: 'v1' }, 'historical', 'owner-1'],
      [{ topicId: 'topic-1', platform: 'douyin', fingerprint: 'v1' }, 'historical', 'owner-1'],
    ])
    expect(Number(await page.evaluate('window.ownerSendCalls'))).toBe(0)
    const owner: unknown = await page.evaluate('window.ownerDraft()')
    expect(owner).toMatchObject({
      activeView: 'projects', navigation: { projectId: 'owner-1', focus: 'discussion' },
      draft: { pending: null, sending: false, fileInputs: [{ filename: '视频审阅-historical.md', data: btoa('historical') }],
        text: '已有草稿。\n\n请按附件「视频审阅-historical.md」审阅该版抖音成片。请列出文件可核对的指标及需人工预览的项目。' },
    })
    await page.getByRole('button', { name: '选择本地配音' }).click()
    const narrationCalls: unknown = await page.evaluate('window.narrationCalls')
    expect(narrationCalls).toEqual([
      [{ topicId: 'topic-1', platform: 'douyin', fingerprint: 'v1' }],
    ])
  } finally {
    await browser?.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 20_000)

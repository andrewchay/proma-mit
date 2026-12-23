import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from '@playwright/test'
import { build } from 'esbuild'

const browserTest = existsSync(chromium.executablePath()) ? test : test.skip

browserTest('旧抖音草稿的成片与单镜重做共用渠道目录，渠道撤下后要求重新选择', async () => {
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
      import { EditorialWorkbench } from '${renderer}/components/new-media/EditorialWorkbench'
      const store = createStore()
      const topic = { id: 'topic-1', title: '旧选题', brief: '旧材料' }
      const copy = { platform: 'douyin', title: '旧稿', draftId: 'draft-1', fingerprint: 'v1',
        videoAssetId: 'current', hasStoryboard: true, illustrationAssetIds: [], missing: [], videoShotCount: 2,
        videoVersions: [{ assetId: 'historical' }], videoRecovery: 'needs-reconciliation' }
      const miniMax = { engine: 'minimax-h3', channelId: 'h3', model: 'MiniMax-H3', label: 'MiniMax', channelUpdatedAt: 1 }
      const seedance = { engine: 'seedance', channelId: 'ark', model: 'seedance', label: 'Seedance', channelUpdatedAt: 2 }
      let options = [miniMax, seedance]
      window.calls = []
      window.historyCalls = []
      window.narrationCalls = []
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.agentInstruction = text } } })
      window.revocationCalls = []
      let releaseSeedance
      window.disableMiniMax = () => { options = [seedance]; store.set(channelsAtom, [{ id: 'h3', enabled: false }]) }
      window.electronAPI = { paa: { newMedia: { editorial: {
        listTopics: async () => [topic],
        getTopic: async () => ({ topic, copies: [copy] }),
        listVideoOptions: async () => options,
        generateVideo: async (...args) => {
          window.calls.push(args)
          if (args[1].engine === 'seedance') await new Promise(resolve => { releaseSeedance = resolve })
        },
        revokeSeedance: async (...args) => { window.revocationCalls.push(args); releaseSeedance() },
        assetUrl: async (...args) => { if (args[1] === 'historical') window.historyCalls.push(['preview', ...args]); return 'data:video/mp4;base64,' },
        replaceVideoNarration: async (...args) => { window.narrationCalls.push(args); return false },
        exportVideo: async (...args) => { window.historyCalls.push(['export', ...args]); return true },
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
    await page.goto('about:blank')
    await page.addScriptTag({ path: bundle })
    await page.getByLabel('切换选题').selectOption('topic-1')
    await page.getByText('Seedance 提交结果待对账。请先在供应商后台核对任务。').waitFor()
    await page.getByRole('button', { name: '复制 Agent 制作指令' }).click()
    const instruction: unknown = await page.evaluate('window.agentInstruction')
    expect(instruction).toContain('GenerateEditorialSeedanceVideo')
    expect(instruction).toContain('"topicId":"topic-1","fingerprint":"v1"')
    const channel = page.getByLabel('视频渠道', { exact: true })
    await channel.selectOption({ label: 'MiniMax · MiniMax-H3' })
    await page.getByRole('button', { name: '重新生成成片' }).click()
    await page.getByText('只重做一个镜头').click()
    const shotChannel = page.getByLabel('单镜头视频渠道')
    await shotChannel.selectOption({ label: 'MiniMax · MiniMax-H3' })
    await page.evaluate('window.disableMiniMax()')
    await shotChannel.getByText('MiniMax · MiniMax-H3').waitFor({ state: 'detached' })
    await shotChannel.getByText('Seedance · seedance').waitFor({ state: 'attached' })
    expect(await shotChannel.inputValue()).toBe('')
    await page.getByRole('button', { name: '重做选中镜头' }).click()
    expect(Number(await page.evaluate('window.calls.length'))).toBe(1)
    await shotChannel.selectOption({ label: 'Seedance · seedance' })
    await page.getByRole('button', { name: '重做选中镜头' }).click()
    expect(await page.evaluate('JSON.parse(JSON.stringify(window.calls))')).toMatchObject([
      [{ topicId: 'topic-1', fingerprint: 'v1' }, { engine: 'minimax-h3', channelId: 'h3', channelUpdatedAt: 1 }, null],
      [{ topicId: 'topic-1', fingerprint: 'v1' }, { engine: 'seedance', channelId: 'ark', channelUpdatedAt: 2 }, { index: 0 }],
    ])
    await page.getByRole('button', { name: '撤销 Seedance 授权' }).click()
    const revocationCalls: unknown = await page.evaluate('window.revocationCalls')
    expect(revocationCalls).toEqual([
      [{ topicId: 'topic-1', platform: 'douyin', fingerprint: 'v1' }],
    ])
    await page.getByRole('button', { name: '撤销 Seedance 授权' }).waitFor({ state: 'hidden' })
    expect(Number(await page.evaluate('window.historyCalls.length'))).toBe(0)
    await page.getByText('旧版成片', { exact: true }).click()
    await page.getByLabel('历史成片 · 旧版成片').waitFor()
    await page.getByRole('button', { name: '导出此版本' }).click()
    expect(await page.evaluate('window.historyCalls')).toMatchObject([
      ['preview', { topicId: 'topic-1', fingerprint: 'v1' }, 'historical'],
      ['export', { topicId: 'topic-1', fingerprint: 'v1' }, 'historical'],
    ])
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

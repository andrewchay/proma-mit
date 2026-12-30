/**
 * 新媒体 IPC 处理器注册与入参校验的端到端单测。
 *
 * 通过 electron mock 捕获 ipcMain.handle 注册的处理器，直接调用它们，
 * 验证渲染进程传入畸形参数时在进入服务层之前就被拒绝。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mock } from 'bun:test'
import { buildElectronMock } from '../testing/electron-mock'

mock.module('electron', () => buildElectronMock())
const { setMainWindow } = await import('../../main-window')

const { NEW_MEDIA_IPC_CHANNELS } = await import('@gravitas/shared')
const { ipcMain } = await import('electron')
const { registerNewMediaIpcHandlers } = await import('./new-media-ipc-handlers')
const { closeNewMediaDb, putNewMediaRecord } = await import('./new-media-sqlite-store')

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>
const handlers = new Map<string, Handler>()

let testDir = ''
beforeAll(() => {
  testDir = mkdtempSync(join(tmpdir(), 'gravitas-nm-ipc-'))
  process.env.PROMA_TEST_CONFIG_DIR = testDir
  const original = ipcMain.handle.bind(ipcMain)
  // 捕获注册结果，避免真正把处理器塞进 mock 的内部表。
  ;(ipcMain as unknown as { handle: (channel: string, listener: Handler) => void }).handle = (channel, listener) => {
    handlers.set(channel, listener)
    original(channel, listener)
  }
  registerNewMediaIpcHandlers()
})
afterAll(() => { setMainWindow(null); closeNewMediaDb(); delete process.env.PROMA_TEST_CONFIG_DIR; rmSync(testDir, { recursive: true, force: true }) })

/**
 * 交接要求账号真实存在且是小红书账号。每个用例开始前都要有，
 * 否则 prepareXiaohongshuHandoff 会抛「发布账号不存在」。
 */
async function seedXhsAccount(): Promise<void> {
  await putNewMediaRecord('connected-account', {
    id: 'account-a',
    platform: 'xiaohongshu',
    displayName: '测试小红书号',
    status: 'connected',
    authorizationMethod: 'unavailable',
    grantedScopes: [],
    capabilities: { localDraft: true, publish: false },
    credentialProtection: 'none',
    createdAt: 1,
    updatedAt: 1,
  })
}
let primary: ReturnType<typeof mainEvent>
beforeEach(async () => { primary = mainEvent(); await seedXhsAccount() })

function mainEvent(sender = Object.assign(new EventEmitter(), { id: 7, isDestroyed: () => false })) {
  const frame = { detached: false }
  const webContents = Object.assign(sender, { mainFrame: frame })
  setMainWindow({ webContents, isDestroyed: () => false } as unknown as import('electron').BrowserWindow)
  return { sender: webContents, senderFrame: frame }
}
async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`未注册的通道: ${channel}`)
  return handler(primary, ...args)
}

const ALL_NEW_MEDIA_CHANNELS = Object.values(NEW_MEDIA_IPC_CHANNELS) as string[]

describe('新媒体 IPC 处理器', () => {
  test('新媒体通道在参数处理之前统一拒绝非主窗口及子框架', async () => {
    const event = mainEvent()
    for (const channel of ALL_NEW_MEDIA_CHANNELS) {
      const invoke = async (source: unknown) => handlers.get(channel)!(source)
      await expect(invoke({ ...event, senderFrame: {} })).rejects.toThrow('主窗口')
      await expect(invoke({ ...event, sender: { ...event.sender, id: 8 } })).rejects.toThrow('主窗口')
    }
  })
  test('所有新媒体通道均已注册', () => {
    const missing = ALL_NEW_MEDIA_CHANNELS.filter((channel) => !handlers.has(channel))
    expect(missing).toEqual([])
  })

  test('工作台 IPC 和受会话门禁保护的 Agent 工具读取同一份视频目录', async () => {
    const { createChannel } = await import('../channel-manager')
    const { createAgentSession } = await import('../agent-session-manager')
    const { bindRuntimeSessionIdentity, revokeRuntimeSessionIdentity } = await import('../agent-runtime/runtime-session-identity')
    const { initProjectDb, closeProjectDb } = await import('../project-sqlite-store')
    const { videoCatalogTool } = await import('../agent-runtime/tool-impls/video-catalog-tool')
    const channel = createChannel({
      name: '测试视频渠道', provider: 'minimax-video', baseUrl: 'https://example.invalid',
      apiKey: 'local-test-key', models: [], enabled: true,
    })
    const boundSession = {}
    const context = { cwd: testDir, sessionId: createAgentSession('视频目录测试').id, boundSession }
    await initProjectDb()
    bindRuntimeSessionIdentity(boundSession, { ...context, runtime: 'pi' })
    try {
      const workbench = await invoke(NEW_MEDIA_IPC_CHANNELS.LIST_EDITORIAL_VIDEO_OPTIONS)
      const result = await videoCatalogTool.execute({}, context)
      expect(result).toEqual({ toolCallId: '', content: JSON.stringify(workbench) })
      expect(workbench).toContainEqual(expect.objectContaining({ channelId: channel.id, model: 'MiniMax-H3' }))
      expect(JSON.stringify(workbench)).not.toMatch(/local-test-key|example.invalid/)
    } finally {
      revokeRuntimeSessionIdentity(boundSession)
      closeProjectDb()
    }
    expect((await videoCatalogTool.execute({}, context)).isError).toBe(true)
  })

  test('一镜样片只创建本地选题和分镜，刷新后可进入视频制作', async () => {
    const topic = await invoke(NEW_MEDIA_IPC_CHANNELS.CREATE_EDITORIAL_VIDEO_SAMPLE) as import('@gravitas/shared').EditorialTopic
    expect(topic.autoProduce).toBe(false)
    const view = await invoke(NEW_MEDIA_IPC_CHANNELS.GET_EDITORIAL_TOPIC, topic.id) as import('@gravitas/shared').EditorialTopicView
    expect(view.production).toBeUndefined()
    expect(view.copies.find(copy => copy.platform === 'douyin')).toMatchObject({
      hasStoryboard: true, fingerprint: expect.any(String), missing: expect.arrayContaining(['短视频成片']),
    })
  })

  test('旧成片回查唯一原任务，方舟用量持久化且独立于账单', async () => {
    const { createChannel, updateChannel } = await import('../channel-manager')
    const { resolveSeedanceConfig } = await import('../marketing/video/video-credential-resolver')
    const { editorialHash } = await import('./editorial-topics')
    const { editorialSeedanceChannelHash, editorialSeedanceReceiptId } = await import('./editorial-seedance-dispatch')
    const { getNewMediaRecord } = await import('./new-media-sqlite-store')
    const { LIST_EDITORIAL_VIDEO_TASKS, QUERY_EDITORIAL_VIDEO_TASK, CREATE_EDITORIAL_VIDEO_SAMPLE, GET_EDITORIAL_TOPIC } = NEW_MEDIA_IPC_CHANNELS
    const channel = createChannel({
      name: '方舟任务测试', provider: 'doubao', baseUrl: 'https://example.invalid/api/v3',
      apiKey: 'seedance-fixture-key', models: [], enabled: true,
    })
    const config = resolveSeedanceConfig(channel.id)
    const topic = await invoke(CREATE_EDITORIAL_VIDEO_SAMPLE) as import('@gravitas/shared').EditorialTopic
    const other = await invoke(CREATE_EDITORIAL_VIDEO_SAMPLE) as import('@gravitas/shared').EditorialTopic
    const view = await invoke(GET_EDITORIAL_TOPIC, topic.id) as import('@gravitas/shared').EditorialTopicView
    const copy = view.copies.find(item => item.platform === 'douyin')!
    const draftId = copy.draftId!
    const fingerprint = copy.fingerprint!
    const { storyboard } = (await getNewMediaRecord<import('./editorial-topics').EditorialStoryboardRecord>('editorial-storyboard', draftId))!
    const sourceHash = editorialHash(storyboard)
    const id = editorialSeedanceReceiptId({ draftId, fingerprint, operation: editorialHash([fingerprint, sourceHash, undefined]) }, '1')
    const receipt = { id, fingerprint, actionId: 'action', requestHash: 'prior-request-hash', taskId: 'cgt-fixture',
      channelHash: editorialSeedanceChannelHash(config), reservation: { estimatedFen: 756, actualFen: null, authorizedAt: 100 } }
    const asset = { id: topic.id + ':fixture-video', assetId: 'fixture-video', draftId, sourceHash, storyboard, createdAt: 200,
      shotHashes: ['shot-digest'], shotSources: [{ engine: 'seedance', model: config.model }], sha256: 'file-digest' }
    await putNewMediaRecord('editorial-video-version', asset)
    await putNewMediaRecord('editorial-video-version', { ...asset, id: topic.id + ':fixture-dubbed', assetId: 'fixture-dubbed',
      parentAssetId: asset.assetId, shotSources: [{ reusedFromAssetId: asset.assetId }] })
    await putNewMediaRecord('editorial-seedance-task', receipt)
    expect(await invoke(LIST_EDITORIAL_VIDEO_TASKS, topic.id)).toMatchObject([{
      id, taskId: 'cgt-fixture', model: config.model, estimatedFen: 756, canQuery: true,
      versions: expect.arrayContaining([
        { assetId: 'fixture-dubbed', association: 'reused' }, { assetId: 'fixture-video', association: 'historical' },
      ]),
    }])

    const calls: Array<{ url: string; method: string }> = []
    let responseId = 'wrong-task'
    const originalFetch = globalThis.fetch
    globalThis.fetch = Object.assign(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET' })
      return Response.json({
        id: responseId, model: config.model, status: 'succeeded', resolution: '720p', ratio: '9:16', duration: 5,
        framespersecond: 24, usage: { completion_tokens: 108000 },
        content: { video_url: 'https://example.invalid/video?signature=secret-signature' },
      })
    }, { preconnect: () => {} }) as typeof fetch
    try {
      await expect(invoke(QUERY_EDITORIAL_VIDEO_TASK, other.id, id)).rejects.toThrow('此选题没有可查询的原任务')
      expect(calls).toHaveLength(0)
      await expect(invoke(QUERY_EDITORIAL_VIDEO_TASK, topic.id, id)).rejects.toThrow('任务号或模型')
      responseId = 'cgt-fixture'
      const status = await invoke(QUERY_EDITORIAL_VIDEO_TASK, topic.id, id)
      expect(status).toMatchObject({ status: 'succeeded', duration: 5, resolution: '720p', ratio: '9:16', fps: 24, completionTokens: 108000 })
      expect(calls).toEqual(Array.from({ length: 2 }, () => ({ url: config.baseUrl + '/contents/generations/tasks/cgt-fixture', method: 'GET' })))
      closeNewMediaDb()
      const saved = await invoke(LIST_EDITORIAL_VIDEO_TASKS, topic.id)
      expect(saved).toMatchObject([{ provider: status, estimatedFen: 756 }])
      expect(JSON.stringify(saved)).not.toMatch(/actualFen|secret-signature|seedance-fixture-key/)
      updateChannel(channel.id, { apiKey: 'new-key' })
      await expect(invoke(QUERY_EDITORIAL_VIDEO_TASK, topic.id, id)).rejects.toThrow('恢复提交时的原渠道')
      expect(calls).toHaveLength(2)

      const alternativeFingerprint = 'other-frozen-draft'
      const alternativeId = editorialSeedanceReceiptId({ draftId, fingerprint: alternativeFingerprint,
        operation: editorialHash([alternativeFingerprint, sourceHash, undefined]) }, '1')
      await putNewMediaRecord('editorial-seedance-task', {
        ...receipt, id: alternativeId, fingerprint: alternativeFingerprint, taskId: 'cgt-other', actionId: 'other-action',
      })
      await putNewMediaRecord('editorial-video-version', { ...asset, id: topic.id + ':fixture-explicit', assetId: 'fixture-explicit',
        shotSources: [{ engine: 'seedance', seedanceReceiptId: id }] })
      const ambiguous = await invoke(LIST_EDITORIAL_VIDEO_TASKS, topic.id) as import('@gravitas/shared').EditorialVideoTask[]
      expect(ambiguous.find(item => item.id === id)?.versions).toEqual([{ assetId: 'fixture-explicit', association: 'recorded' }])
      expect(ambiguous.find(item => item.id === alternativeId)?.versions).toEqual([])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('工作台保存渠道费用配置后，生成仍需单独确认，其他渠道不继承该费用', async () => {
    const { createChannel } = await import('../channel-manager')
    const options = { provider: 'doubao' as const, baseUrl: 'https://example.invalid/api/v3', apiKey: 'seedance-fixture-key', models: [], enabled: true }
    const first = createChannel({ ...options, name: '方舟费用测试' })
    const second = createChannel({ ...options, name: '另一个方舟渠道' })
    const catalog = await invoke(NEW_MEDIA_IPC_CHANNELS.LIST_EDITORIAL_VIDEO_OPTIONS) as import('@gravitas/shared').EditorialVideoOption[]
    const selected = catalog.find(option => option.channelId === first.id)!
    const other = catalog.find(option => option.channelId === second.id)!
    expect(await invoke(NEW_MEDIA_IPC_CHANNELS.GET_EDITORIAL_SEEDANCE_BUDGET, selected)).toEqual({ status: 'missing' })
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.SAVE_EDITORIAL_SEEDANCE_BUDGET, selected, { perShotFen: 100, operationLimitFen: 50 })).rejects.toThrow('至少应覆盖一个镜头')
    const budget = await invoke(NEW_MEDIA_IPC_CHANNELS.SAVE_EDITORIAL_SEEDANCE_BUDGET, selected, { perShotFen: 125, operationLimitFen: 200 })
    expect(budget).toMatchObject({ status: 'ready', perShotFen: 125, operationLimitFen: 200 })
    expect(JSON.stringify(budget)).not.toMatch(/seedance-fixture-key|example.invalid/)
    expect(await invoke(NEW_MEDIA_IPC_CHANNELS.GET_EDITORIAL_SEEDANCE_BUDGET, selected)).toEqual(budget)
    expect(await invoke(NEW_MEDIA_IPC_CHANNELS.GET_EDITORIAL_SEEDANCE_BUDGET, other)).toEqual({ status: 'missing' })
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.GET_EDITORIAL_SEEDANCE_BUDGET, { ...selected, model: 'other-model' })).rejects.toThrow('已变更')
    const { resolveSelectedVideoEngine } = await import('../marketing/video/video-credential-resolver')
    const { approveSeedanceBudget } = await import('./editorial-seedance-budget')
    const confirm = mock(async () => false)
    await expect(approveSeedanceBudget(resolveSelectedVideoEngine(selected), 1, 0,
      { confirm, isRevoked: () => false }, async () => {})).rejects.toThrow('用户未确认')
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ additionalFen: 125, limitFen: 200 }))
  })

  const videoTest = Bun.which('ffmpeg') && Bun.which('ffprobe') ? test : test.skip
  const stages = ['创建', '轮询', '下载'] as const
  for (const [index, stage] of stages.entries()) {
    videoTest(`Seedance ${stage}在途撤权后停止制作，保留受理回执供手动对账`, async () => {
      const { BrowserWindow, dialog } = await import('electron')
      const { createChannel } = await import('../channel-manager')
      const ipc = NEW_MEDIA_IPC_CHANNELS
      const channel = createChannel({
        name: '撤权-' + stage, provider: 'doubao', baseUrl: 'https://receipt.invalid/api/v3',
        apiKey: 'fixture-only', models: [], enabled: true,
      })
      const options = await invoke(ipc.LIST_EDITORIAL_VIDEO_OPTIONS) as import('@gravitas/shared').EditorialVideoOption[]
      const selected = options.find(option => option.channelId === channel.id)!
      await invoke(ipc.SAVE_EDITORIAL_SEEDANCE_BUDGET, selected, { perShotFen: 100, operationLimitFen: 100 })
      const topic = await invoke(ipc.CREATE_EDITORIAL_VIDEO_SAMPLE) as import('@gravitas/shared').EditorialTopic
      const view = await invoke(ipc.GET_EDITORIAL_TOPIC, topic.id) as import('@gravitas/shared').EditorialTopicView
      const reference = { topicId: topic.id, platform: 'douyin', fingerprint: view.copies.find(copy => copy.platform === 'douyin')!.fingerprint }
      const sender = Object.assign(new EventEmitter(), { id: 101, isDestroyed: () => false })
      const source = primary = mainEvent(sender)
      const owner = spyOn(BrowserWindow, 'fromWebContents').mockReturnValue({ isDestroyed: () => false } as import('electron').BrowserWindow)
      const confirm = spyOn(dialog, 'showMessageBox').mockResolvedValue({ response: 1, checkboxChecked: false })
      const requests: string[] = []
      let aborted = false
      const savedFetch = globalThis.fetch
      globalThis.fetch = Object.assign(async (url: string | URL | Request, init?: RequestInit) => {
        const action = init?.method === 'POST' ? '创建' : String(url).endsWith('.mp4') ? '下载' : '轮询'
        requests.push(action)
        if (action === stage) await handlers.get(ipc.REVOKE_EDITORIAL_SEEDANCE)!(source, reference)
        if (action === '创建') return Response.json({ id: 'cgt-fixture' })
        if (action === '下载') {
          aborted = init?.signal?.aborted === true
          return new Response(new Uint8Array())
        }
        return Response.json({ id: 'cgt-fixture', model: selected.model, status: 'succeeded', video_url: 'https://receipt.invalid/clip.mp4' })
      }, { preconnect: () => {} }) as typeof fetch
      try {
        await expect(handlers.get(ipc.GENERATE_EDITORIAL_VIDEO)!(source, reference, selected)).rejects.toThrow('授权已撤销')
        expect(requests).toEqual(stages.slice(0, index + 1))
        if (stage === '下载') expect(aborted).toBe(true)
        expect(sender.listenerCount('destroyed')).toBe(0)
        const tasks = await invoke(ipc.LIST_EDITORIAL_VIDEO_TASKS, topic.id) as import('@gravitas/shared').EditorialVideoTask[]
        expect(tasks).toMatchObject([{ taskId: 'cgt-fixture', estimatedFen: 100, canQuery: true, versions: [] }])
        expect(await invoke(ipc.QUERY_EDITORIAL_VIDEO_TASK, topic.id, tasks[0]!.id)).toMatchObject({ status: 'succeeded' })
        expect(requests.filter(action => action === '创建')).toHaveLength(1)
      } finally {
        globalThis.fetch = savedFetch
        owner.mockRestore()
        confirm.mockRestore()
      }
    })
  }

  videoTest('首帧从本机选择并确认，模拟方舟生成可解码的竖屏成片，任务追溯到送出的图片', async () => {
    const { BrowserWindow, dialog, nativeImage } = await import('electron')
    const { createChannel } = await import('../channel-manager')
    const { requireEditorialVideoPath } = await import('./editorial-media')
    const captionRenderer = await import('./director-design-renderer')
    const { getVideoInfo } = await import('../marketing/video/video-composition-service')
    const { CREATE_EDITORIAL_VIDEO_SAMPLE, GET_EDITORIAL_TOPIC, LIST_EDITORIAL_VIDEO_OPTIONS, SAVE_EDITORIAL_SEEDANCE_BUDGET,
      GENERATE_EDITORIAL_VIDEO, LIST_EDITORIAL_VIDEO_TASKS } = NEW_MEDIA_IPC_CHANNELS
    const channel = createChannel({ name: '方舟首帧', provider: 'doubao', baseUrl: 'https://frames.invalid/api/v3', apiKey: 'test-key', models: [], enabled: true })
    const options = await invoke(LIST_EDITORIAL_VIDEO_OPTIONS) as import('@gravitas/shared').EditorialVideoOption[]
    const selected = options.find(option => option.channelId === channel.id)!
    await invoke(SAVE_EDITORIAL_SEEDANCE_BUDGET, selected, { perShotFen: 188, operationLimitFen: 188 }, 'first-frame')
    const topic = await invoke(CREATE_EDITORIAL_VIDEO_SAMPLE) as import('@gravitas/shared').EditorialTopic
    const readCopy = async () => ((await invoke(GET_EDITORIAL_TOPIC, topic.id)) as import('@gravitas/shared').EditorialTopicView).copies.find(copy => copy.platform === 'douyin')!
    const input = { topicId: topic.id, platform: 'douyin' as const, fingerprint: (await readCopy()).fingerprint! }
    const framePath = join(testDir, '合成首帧.png')
    const png = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=360x640', '-frames:v', '1', '-threads', '1', '-c:v', 'png', '-f', 'image2pipe', '-'])
    const mp4 = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=360x640:r=24:d=5', '-c:v', 'libx264', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', '-'])
    writeFileSync(framePath, png)
    const owner = { isDestroyed: () => false } as import('electron').BrowserWindow
    const restoreWindow = spyOn(BrowserWindow, 'fromWebContents').mockReturnValue(owner)
    const picker = spyOn(dialog, 'showOpenDialog').mockResolvedValue({ canceled: true, filePaths: [] })
    const confirm = spyOn(dialog, 'showMessageBox').mockResolvedValue({ response: 0, checkboxChecked: false })
    const decode = spyOn(nativeImage, 'createFromBuffer').mockReturnValue({ isEmpty: () => false, getSize: () => ({ width: 360, height: 640 }),
      toPNG: () => png } as import('electron').NativeImage)
    const renderCaption = spyOn(captionRenderer, 'renderDirectorSvg').mockResolvedValue(png)
    const requests: Array<{ method: string; url: string; body: unknown }> = []
    const beforeFetch = globalThis.fetch
    globalThis.fetch = Object.assign(async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ method: init?.method ?? 'GET', url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined })
      if (String(url) === 'https://frames.invalid/sample.mp4') return new Response(new Uint8Array(mp4))
      if (init?.method === 'POST') return Response.json({ id: 'fixture-frame-task' })
      return Response.json({ id: 'fixture-frame-task', model: selected.model, status: 'succeeded', content: { video_url: 'https://frames.invalid/sample.mp4' } })
    }, { preconnect: () => {} }) as typeof fetch
    const sender = Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false })
    const source = primary = mainEvent(sender)
    const generate = () => handlers.get(GENERATE_EDITORIAL_VIDEO)!(source, input, selected, undefined, true)
    try {
      await generate()
      expect(confirm).not.toHaveBeenCalled()
      picker.mockResolvedValue({ canceled: false, filePaths: [framePath] })
      const invalidPath = join(testDir, '假图片.png')
      writeFileSync(invalidPath, Buffer.alloc(64))
      picker.mockResolvedValueOnce({ canceled: false, filePaths: [invalidPath] })
      await expect(generate()).rejects.toThrow('仅支持 PNG 或 JPEG')
      await expect(generate()).rejects.toThrow('用户未确认外发')
      expect(confirm).toHaveBeenCalledWith(owner, expect.objectContaining({
        message: expect.stringContaining('镜头提示词和所选首帧图片'), detail: expect.stringContaining('合成首帧.png'),
      }))
      expect(requests).toHaveLength(0)
      confirm.mockResolvedValue({ response: 1, checkboxChecked: false })
      await generate()
      expect(requests.map(call => call.method)).toEqual(['POST', 'GET', 'GET'])
      expect(requests[0]?.body).toMatchObject({ model: selected.model, resolution: '720p', ratio: 'adaptive', duration: 5,
        content: [{ type: 'text' }, { type: 'image_url', role: 'first_frame', image_url: { url: 'data:image/png;base64,' + png.toString('base64') } }],
      })
      const copy = await readCopy()
      const path = await requireEditorialVideoPath({ ...input, fingerprint: copy.fingerprint! })
      const video = await getVideoInfo(path)
      expect(video.resolution).toBe('1080x1920')
      expect(video.duration).toBeCloseTo(5, 1)
      const tasks = await invoke(LIST_EDITORIAL_VIDEO_TASKS, topic.id)
      expect(tasks).toMatchObject([{ firstFrame: { width: 360, height: 640 }, estimatedFen: 188, taskId: 'fixture-frame-task', requested: { ratio: 'adaptive' },
        versions: [{ assetId: copy.videoAssetId, association: 'recorded' }],
      }])
      expect(JSON.stringify(tasks)).not.toMatch(/data:image|合成首帧\.png|test-key/)
    } finally {
      globalThis.fetch = beforeFetch
      picker.mockRestore()
      confirm.mockRestore()
      decode.mockRestore()
      renderCaption.mockRestore()
      restoreWindow.mockRestore()
    }
  }, 30_000)

  test('畸形参数在进入服务层前被稳定错误拒绝', async () => {
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.CREATE_DRAFT, 'x', ['weibo'])).rejects.toThrow('new_media:invalid_enum:平台')
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.CREATE_DRAFT, '', ['xiaohongshu'])).rejects.toThrow('new_media:invalid_text:sourceText')
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.CREATE_DRAFT, 'a'.repeat(20001), ['xiaohongshu'])).rejects.toThrow('new_media:text_too_long:sourceText')
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.SCHEDULE_PUBLICATION, { platform: 'xiaohongshu' })).rejects.toThrow('new_media:')
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.SCHEDULE_PUBLICATION, { draftId: 'd', platform: 'xiaohongshu', accountId: 'a', scheduledAt: Date.now() - 1 })).rejects.toThrow('new_media:invalid_timestamp:scheduledAt')
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.CREATE_LISTENING_QUERY, [])).rejects.toThrow('new_media:invalid_array:keywords')
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.INGEST_MENTION, { queryId: 'q', platform: 'xiaohongshu', sourceUrl: 'javascript:alert(1)', text: 'x' })).rejects.toThrow('new_media:invalid_url:sourceUrl')
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.GET_ACCOUNT_AUDIT, '')).rejects.toThrow('new_media:invalid_text:accountId')
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.GET_ADAPTER_INFO, 'weibo')).rejects.toThrow('new_media:invalid_enum:平台')
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.GET_SOCIAL_REPORT, 'not-a-number', Date.now())).rejects.toThrow('new_media:invalid_number:periodStart')
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.GET_EDITORIAL_VIDEO_OWNER_REVIEWS, { projectId: 'p' })).rejects.toThrow('new_media:invalid_text:Owner 消息')
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.DECIDE_EDITORIAL_VIDEO_OWNER_REVIEW, {
      projectId: 'p', messageId: 'm', assetId: 'v', verdict: 'published',
    })).rejects.toThrow('new_media:invalid_enum:成片验收结论')
  })

  test('手动登记绑定到准确文案、脚本与账号，改稿、换号和旧窗口均须重新核对', async () => {
    const c = NEW_MEDIA_IPC_CHANNELS
    const account = await invoke(c.CREATE_ACCOUNT, { platform: 'douyin', displayName: '测试工作室', douyinHandle: 'synthetic_1' }) as { id: string }
    const input = { title: '本地样本', script: '开场', caption: '说明', hashtags: [] }
    const draft = await invoke(c.SAVE_DOUYIN_DRAFT, input) as { id: string; douyinRevision: string }
    const plan = (draftRevision: string) => invoke(c.PLAN_DOUYIN_PUBLICATION, { draftId: draft.id, accountId: account.id, draftRevision }) as Promise<{ planDigest: string }>
    const record = (digest?: string) => invoke(c.RECORD_DOUYIN_PUBLICATION, draft.id, account.id, 'https://www.douyin.com/video/777', digest)
    const first = await plan(draft.douyinRevision)
    await expect(record()).rejects.toThrow('版本已变化')
    const edited = await invoke(c.SAVE_DOUYIN_DRAFT, { ...input, draftId: draft.id, script: '新版开场' }) as { douyinRevision: string }
    await expect(record(first.planDigest)).rejects.toThrow('版本已变化')
    await expect(plan(draft.douyinRevision)).rejects.toThrow('草稿版本')
    const second = await plan(edited.douyinRevision)
    await expect(record(first.planDigest)).rejects.toThrow('版本已变化')
    await invoke(c.UPDATE_DOUYIN_ACCOUNT, account.id, { displayName: '测试工作室', douyinHandle: 'synthetic_2' })
    await expect(record(second.planDigest)).rejects.toThrow('版本已变化')
    const latest = await plan(edited.douyinRevision)
    await expect(record(latest.planDigest)).resolves.toMatchObject({ id: draft.id, planDigest: latest.planDigest })
  })

  test('抖音账号可编排、登记发布并保留数据历史，通用外发不会接管抖音交接', async () => {
    const channel = NEW_MEDIA_IPC_CHANNELS
    await expect(invoke(channel.GET_ADAPTER_INFO, 'douyin')).resolves.toMatchObject({
      authorizationAvailable: false, capabilities: { localDraft: true, publish: false, readMetrics: false },
    })
    const account = await invoke(channel.CREATE_ACCOUNT, { platform: 'douyin', displayName: '本地抖音号', douyinHandle: 'studio_1' }) as { id: string }
    await expect(invoke(channel.UPDATE_DOUYIN_ACCOUNT, account.id, { displayName: '工作室', douyinHandle: 'studio_2' })).resolves.toMatchObject({
      displayName: '工作室', douyinHandle: 'studio_2', status: 'disconnected',
    })
    const input = { title: '选题', script: '0-3s：开场\n4-10s：演示', caption: '发布配文', hashtags: ['运营', '#运营'] }
    const draft = await invoke(channel.SAVE_DOUYIN_DRAFT, input) as { id: string }
    const edited = await invoke(channel.SAVE_DOUYIN_DRAFT, { ...input, draftId: draft.id, title: '修改后的选题' }) as { douyinRevision: string }
    expect(edited).toMatchObject({
      id: draft.id, douyinScript: input.script, platformCopies: { douyin: { title: '修改后的选题', body: '发布配文', hashtags: ['#运营'] } },
    })

    const plan = { draftId: draft.id, draftRevision: edited.douyinRevision, accountId: account.id, scheduledAt: Date.now() + 60_000 }
    await expect(invoke(channel.PLAN_DOUYIN_PUBLICATION, { ...plan, accountId: 'account-a' })).rejects.toThrow('抖音账号')
    await expect(invoke(channel.PLAN_DOUYIN_PUBLICATION, { ...plan, scheduledAt: Date.now() - 100 })).rejects.toThrow('计划发布时间')
    await expect(invoke(channel.SCHEDULE_PUBLICATION, { ...plan, platform: 'douyin' })).rejects.toThrow('new_media:invalid_enum:平台')
    await expect(invoke(channel.REQUEST_CONTROLLED_ACTION, { kind: 'publish', platform: 'douyin', targetId: draft.id, summary: '发布' })).rejects.toThrow('new_media:invalid_enum:平台')
    const planned = await invoke(channel.PLAN_DOUYIN_PUBLICATION, plan) as { planDigest: string }
    expect(planned).toMatchObject({ id: draft.id, accountName: '工作室（studio_2）', metrics: [] })
    expect(planned.planDigest).toHaveLength(64)
    expect(await invoke(channel.LIST_PUBLICATION_JOBS)).toEqual([])
    const counts = { draftId: draft.id, views: 13, likes: 2, comments: 0, shares: 1 }
    await expect(invoke(channel.RECORD_DOUYIN_METRICS, counts)).rejects.toThrow('先登记')
    await expect(invoke(channel.RECORD_DOUYIN_PUBLICATION, draft.id, account.id, 'https://www.douyin.com.example.com/video/123')).rejects.toThrow('作品链接')
    const reportedUrl = 'https://www.douyin.com/video/123'
    await expect(invoke(channel.RECORD_DOUYIN_PUBLICATION, draft.id, 'another-account', reportedUrl)).rejects.toThrow('账号已变更')
    await expect(invoke(channel.RECORD_DOUYIN_PUBLICATION, draft.id, account.id, `${reportedUrl}?tracking=sample`, planned.planDigest)).resolves.toMatchObject({ reported: { url: reportedUrl } })
    await expect(invoke(channel.RECORD_DOUYIN_PUBLICATION, draft.id, account.id, reportedUrl)).resolves.toMatchObject({ reported: { url: reportedUrl } })
    await expect(invoke(channel.PLAN_DOUYIN_PUBLICATION, plan)).rejects.toThrow('已登记发布')
    await expect(invoke(channel.SAVE_DOUYIN_DRAFT, { ...input, draftId: draft.id })).rejects.toThrow('已登记发布')
    await expect(invoke(channel.RECORD_DOUYIN_METRICS, { ...counts, views: 0.5 })).rejects.toThrow('非负整数')
    await Promise.all([
      invoke(channel.RECORD_DOUYIN_METRICS, counts),
      invoke(channel.RECORD_DOUYIN_METRICS, counts),
      invoke(channel.RECORD_DOUYIN_METRICS, { ...counts, views: 20 }),
    ])
    closeNewMediaDb()
    const publications = await invoke(channel.LIST_DOUYIN_PUBLICATIONS) as { id: string }[]
    expect(publications.filter(item => item.id === draft.id)).toEqual([
      expect.objectContaining({
        id: draft.id, reported: expect.objectContaining({ url: reportedUrl }),
        metrics: [expect.objectContaining({ views: 13 }), expect.objectContaining({ views: 20 })],
      }),
    ])
  })

  test('合法调用可写入并按通道读回，未登记事件不会进入审计', async () => {
    const draft = await invoke(NEW_MEDIA_IPC_CHANNELS.CREATE_DRAFT, '烟测内容', ['xiaohongshu']) as { id: string }
    expect(draft.id).toBeDefined()

    const job = await invoke(NEW_MEDIA_IPC_CHANNELS.SCHEDULE_PUBLICATION, {
      draftId: draft.id, platform: 'xiaohongshu', accountId: 'account-1', scheduledAt: Date.now() + 60_000,
    }) as { status: string }
    expect(job.status).toBe('pending_approval')

    const jobs = await invoke(NEW_MEDIA_IPC_CHANNELS.LIST_PUBLICATION_JOBS) as Array<{ id: string }>
    expect(jobs.map((item) => item.id)).toContain((job as unknown as { id: string }).id)

    const schema = await invoke(NEW_MEDIA_IPC_CHANNELS.GET_SCHEMA_INFO) as { version: number; unknownKinds: string[] }
    expect(schema.version).toBeGreaterThanOrEqual(2)
    expect(schema.unknownKinds).toEqual([])

    const handoff = await invoke(NEW_MEDIA_IPC_CHANNELS.PREPARE_XHS_HANDOFF, draft.id, 'account-a') as { status: string; id: string }
    expect(handoff.status).toBe('draft_ready')
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.CONFIRM_XHS_PUBLISHED, handoff.id, 'Carol')).rejects.toThrow('必须先完成发布交接')
    const audit = await invoke(NEW_MEDIA_IPC_CHANNELS.GET_XHS_HANDOFF_AUDIT, handoff.id) as Array<{ event: string }>
    expect(audit.map((entry) => entry.event)).toEqual(['prepared'])
  })

  test('设计预览 IPC 只返回草稿对应的 PNG，不暴露本地路径', async () => {
    const { createDirectorBrand, createDirectorPlan, confirmDirectorPlan, createDirectorXiaohongshuDraft } = await import('./director-workflow')
    const { saveDirectorDesign } = await import('./director-design')
    const { PNG } = await import('pngjs')
    const brand = await createDirectorBrand('品牌', '资料')
    const plan = await createDirectorPlan(brand.id, 'xiaohongshu', '方案')
    await confirmDirectorPlan(plan.id)
    const draft = await createDirectorXiaohongshuDraft({ planId: plan.id, title: '标题', body: '正文', hashtags: [] })
    const png = PNG.sync.write(new PNG({ width: 1, height: 1 }))
    const asset = await saveDirectorDesign(draft.id, '<svg viewBox="0 0 10 10"></svg>', async () => png)
    const preview = await invoke(NEW_MEDIA_IPC_CHANNELS.GET_DIRECTOR_DESIGN_PREVIEW, draft.id)
    expect(preview).toEqual({ assetId: asset.id, dataUrl: `data:image/png;base64,${png.toString('base64')}` })
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.PREPARE_XHS_HANDOFF, draft.id, 'account-a', 'stale-asset')).rejects.toThrow('封面已变化')
    expect((await invoke(NEW_MEDIA_IPC_CHANNELS.PREPARE_XHS_HANDOFF, draft.id, 'account-a', asset.id) as { designAssetId: string }).designAssetId).toBe(asset.id)
    expect(String(preview)).not.toContain(testDir)
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.GET_DIRECTOR_DESIGN_PREVIEW, '')).rejects.toThrow('new_media:invalid_text:draftId')
  })

  test('公众号凭据导入只接受账号和档案，取消选择不读取路径或写入', async () => {
    const result = await invoke(NEW_MEDIA_IPC_CHANNELS.IMPORT_WECHAT_CREDENTIAL, { accountId: 'account', accountType: 'service', verificationStatus: 'verified', ipWhitelistConfigured: true })
    expect(result).toEqual({ canceled: true })
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.IMPORT_WECHAT_CREDENTIAL, { accountId: 'account', accountType: 'bad', verificationStatus: 'verified', ipWhitelistConfigured: true })).rejects.toThrow()
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.CONFIRM_DIRECTOR_WECHAT_NOT_CREATED, { draftId: 'draft', accountId: 'account', confirmed: false })).rejects.toThrow('请先在公众号草稿箱确认未创建')
  })

  test('账号能力查询只读且不含凭据字段', async () => {
    const account = await invoke(NEW_MEDIA_IPC_CHANNELS.CREATE_ACCOUNT, { platform: 'wechat-official-account', displayName: '服务号' }) as { id: string }
    const result = await invoke(NEW_MEDIA_IPC_CHANNELS.GET_ACCOUNT_CAPABILITIES, account.id) as { capabilities: unknown[]; profile: unknown }
    expect(result.capabilities).toEqual([])
    expect(result.profile).toBeNull()
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.GET_ACCOUNT_CAPABILITIES, '')).rejects.toThrow('new_media:invalid_text:accountId')
  })

  test('受控外发与账号通道保持无密钥契约', async () => {
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.CREATE_ACCOUNT, { platform: 'xiaohongshu', displayName: '小红书主号' })).resolves.toBeDefined()
    // 渲染进程无法直接提交 token 类字段：多余字段不会进入持久化记录。
    const account = await invoke(NEW_MEDIA_IPC_CHANNELS.CREATE_ACCOUNT, { platform: 'xiaohongshu', displayName: '主号2', accessToken: 'should-be-ignored' }) as Record<string, unknown>
    expect(JSON.stringify(account)).not.toContain('should-be-ignored')

    const action = await invoke(NEW_MEDIA_IPC_CHANNELS.REQUEST_CONTROLLED_ACTION, { kind: 'publish', platform: 'xiaohongshu', targetId: 'draft-1', summary: '发布' }) as { id: string }
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.SIMULATE_CONTROLLED_ACTION, action.id)).rejects.toThrow('尚未批准')
    await invoke(NEW_MEDIA_IPC_CHANNELS.APPROVE_CONTROLLED_ACTION, action.id)
    await invoke(NEW_MEDIA_IPC_CHANNELS.REJECT_CONTROLLED_ACTION, action.id, '内容表述需要复核')
    const audit = await invoke(NEW_MEDIA_IPC_CHANNELS.GET_CONTROLLED_ACTION_AUDIT, action.id) as Array<{ event: string }>
    expect(audit.map((entry) => entry.event)).toEqual(['requested', 'approved', 'rejected'])
  })
})

describe('封面上传 IPC', () => {
  test('交接不存在时报错', async () => {
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.UPLOAD_XHS_COVER, 'not-exist')).rejects.toThrow('不存在')
  })

  test('创作窗口没打开时提示先打开', async () => {
    const { createDirectorBrand, createDirectorPlan, confirmDirectorPlan, createDirectorXiaohongshuDraft } = await import('./director-workflow')
    const { saveDirectorDesign } = await import('./director-design')
    const { prepareXiaohongshuHandoff } = await import('./xiaohongshu-handoff')
    const { PNG } = await import('pngjs')
    const brand = await createDirectorBrand('上传测试品牌', '简报')
    const plan = await createDirectorPlan(brand.id, 'xiaohongshu', '方案')
    await confirmDirectorPlan(plan.id)
    const draft = await createDirectorXiaohongshuDraft({ planId: plan.id, title: '标题', body: '正文', hashtags: [] })
    // 交接必须带封面，否则会先报「没有可保存的封面」，测不到窗口提示。
    await saveDirectorDesign(draft.id, '<svg viewBox="0 0 10 10"></svg>', async () => PNG.sync.write(new PNG({ width: 1, height: 1 })))
    const handoff = await prepareXiaohongshuHandoff(draft.id, 'account-a')
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.UPLOAD_XHS_COVER, handoff.id)).rejects.toThrow('创作页')
  })
})

describe('系列方案 IPC', () => {
  test('列出方案时返回空数组而不是报错', async () => {
    // 清一次库，避免其他用例残留的 series-plan 记录污染断言。
    const { clearNewMediaRecordsForTests } = await import('./new-media-sqlite-store')
    await clearNewMediaRecordsForTests()
    expect(await invoke(NEW_MEDIA_IPC_CHANNELS.LIST_SERIES_PLANS)).toEqual([])
  })

  test('确认不存在的方案报错', async () => {
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.CONFIRM_SERIES_PLAN, 'not-exist')).rejects.toThrow('方案不存在')
  })

  test('确认后状态变为 confirmed', async () => {
    const { createSeriesPlan } = await import('./series-plan')
    const plan = await createSeriesPlan({
      sourceFingerprint: 'fp-ipc',
      units: [{
        id: 'u1', headingPath: ['第一章'], text: '正文', charCount: 2,
        thesis: [], terms: [], sourceAnchor: 'u1',
      }],
      notes: [{ order: 1, title: '标题', hook: '钩子', unitIds: ['u1'], angle: '切口' }],
    })
    const confirmed = await invoke(NEW_MEDIA_IPC_CHANNELS.CONFIRM_SERIES_PLAN, plan.id) as { status: string }
    expect(confirmed.status).toBe('confirmed')
  })
})

test('外发只接受主窗口原生确认，取消、页面切换和换号都不消耗批准', async () => {
  const { setMainWindow } = await import('../../main-window')
  const { dialog } = await import('electron')
  const frame = { detached: false }
  const sender = Object.assign(new EventEmitter(), { id: 77, mainFrame: frame, isDestroyed: () => false })
  const main = { sender, senderFrame: frame }
  const host = { webContents: sender, isDestroyed: () => false } as unknown as import('electron').BrowserWindow
  setMainWindow(host)
  const channels = NEW_MEDIA_IPC_CHANNELS
  const account = { id: 'qa-wechat', status: 'connected', platform: 'wechat-official-account',
    credentialRef: 'private-test-ref', displayName: '测试公众号', wechatDirect: { appId: 'qa-origin' } }
  const put = (appId: string) => putNewMediaRecord('connected-account', { ...account, wechatDirect: { appId } })
  await put('qa-origin')
  const actions = await import('./controlled-actions')
  const action = await actions.requestControlledAction({ kind:'publish', platform:'wechat-official-account',
    accountId: account.id, targetId:'qa-publication', summary:'本地演练' })
  await actions.approveControlledAction(action.id)
  const execute = () => handlers.get(channels.EXECUTE_CONTROLLED_ACTION)!(main, action.id)
  const prompt = spyOn(dialog, 'showMessageBox').mockResolvedValue({ response: 0, checkboxChecked: false })
  try {
    for (const channel of [channels.PUBLISH_EDITORIAL_WECHAT, channels.PUBLISH_EDITORIAL_DOUYIN,
      channels.EXECUTE_CONTROLLED_ACTION, channels.RETRY_CONTROLLED_EXECUTION]) {
      await expect(handlers.get(channel)!({ sender, senderFrame: {} }, {confirmed:true})).rejects.toThrow('主窗口')
    }
    expect(prompt).not.toHaveBeenCalled()
    await expect(execute()).rejects.toThrow('取消')
    expect(JSON.stringify(prompt.mock.calls[0]?.at(-1))).not.toContain('private-test-ref')
    prompt.mockImplementationOnce(async () => {
      sender.emit('did-start-navigation')
      return { response: 1, checkboxChecked: false }
    })
    await expect(execute()).rejects.toThrow('失效')
    prompt.mockImplementationOnce(async () => {
      await put('qa-changed')
      return { response: 1, checkboxChecked: false }
    })
    await expect(execute()).rejects.toThrow('变更')
    expect((await actions.listControlledActions()).find(a => a.id === action.id)?.status).toBe('approved')
    expect(sender.listenerCount('did-start-navigation')).toBe(0)
  } finally {
    prompt.mockRestore()
    setMainWindow(null)
  }
})

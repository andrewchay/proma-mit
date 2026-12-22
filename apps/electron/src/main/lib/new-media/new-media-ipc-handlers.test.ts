/**
 * 新媒体 IPC 处理器注册与入参校验的端到端单测。
 *
 * 通过 electron mock 捕获 ipcMain.handle 注册的处理器，直接调用它们，
 * 验证渲染进程传入畸形参数时在进入服务层之前就被拒绝。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mock } from 'bun:test'
import { buildElectronMock } from '../testing/electron-mock'

mock.module('electron', () => buildElectronMock())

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
afterAll(() => { closeNewMediaDb(); delete process.env.PROMA_TEST_CONFIG_DIR; rmSync(testDir, { recursive: true, force: true }) })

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
beforeEach(async () => { await seedXhsAccount() })

const event = { sender: null }
async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`未注册的通道: ${channel}`)
  return handler(event, ...args)
}

const ALL_NEW_MEDIA_CHANNELS = Object.values(NEW_MEDIA_IPC_CHANNELS) as string[]

describe('新媒体 IPC 处理器', () => {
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
    await expect(invoke(channel.SAVE_DOUYIN_DRAFT, { ...input, draftId: draft.id, title: '修改后的选题' })).resolves.toMatchObject({
      id: draft.id, douyinScript: input.script, platformCopies: { douyin: { title: '修改后的选题', body: '发布配文', hashtags: ['#运营'] } },
    })

    const plan = { draftId: draft.id, accountId: account.id, scheduledAt: Date.now() + 60_000 }
    await expect(invoke(channel.PLAN_DOUYIN_PUBLICATION, { ...plan, accountId: 'account-a' })).rejects.toThrow('抖音账号')
    await expect(invoke(channel.PLAN_DOUYIN_PUBLICATION, { ...plan, scheduledAt: Date.now() - 100 })).rejects.toThrow('计划发布时间')
    await expect(invoke(channel.SCHEDULE_PUBLICATION, { ...plan, platform: 'douyin' })).rejects.toThrow('new_media:invalid_enum:平台')
    await expect(invoke(channel.REQUEST_CONTROLLED_ACTION, { kind: 'publish', platform: 'douyin', targetId: draft.id, summary: '发布' })).rejects.toThrow('new_media:invalid_enum:平台')
    await expect(invoke(channel.PLAN_DOUYIN_PUBLICATION, plan)).resolves.toMatchObject({ id: draft.id, accountName: '工作室（studio_2）', metrics: [] })
    expect(await invoke(channel.LIST_PUBLICATION_JOBS)).toEqual([])
    const counts = { draftId: draft.id, views: 13, likes: 2, comments: 0, shares: 1 }
    await expect(invoke(channel.RECORD_DOUYIN_METRICS, counts)).rejects.toThrow('先登记')
    await expect(invoke(channel.RECORD_DOUYIN_PUBLICATION, draft.id, account.id, 'https://www.douyin.com.example.com/video/123')).rejects.toThrow('作品链接')
    const reportedUrl = 'https://www.douyin.com/video/123'
    await expect(invoke(channel.RECORD_DOUYIN_PUBLICATION, draft.id, 'another-account', reportedUrl)).rejects.toThrow('账号已变更')
    await expect(invoke(channel.RECORD_DOUYIN_PUBLICATION, draft.id, account.id, `${reportedUrl}?tracking=sample`)).resolves.toMatchObject({ reported: { url: reportedUrl } })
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
    await expect(invoke(channel.LIST_DOUYIN_PUBLICATIONS)).resolves.toEqual([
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

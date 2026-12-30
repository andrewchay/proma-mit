import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EditorialCopyReference } from '@gravitas/shared'
import type { SeedanceApprovalRequest } from '../../new-media/editorial-seedance-budget'
import type { ToolContext } from '../types'
import { bindTestToolContext } from '../../testing/bound-tool-context'
import { buildElectronMock } from '../../testing/electron-mock'
import { revokeRuntimeSessionIdentity } from '../runtime-session-identity'

mock.module('electron', () => buildElectronMock())
const config = {
  channelId: 'synthetic-channel', channelUpdatedAt: 42, model: 'synthetic-model',
  baseUrl: 'https://provider.invalid/api/v3', apiKey: 'synthetic-secret',
}
const selection = { engine: 'seedance' as const, label: 'Seedance 模拟渠道', channelId: config.channelId,
  channelUpdatedAt: config.channelUpdatedAt, model: config.model }
mock.module('../../marketing/video/video-catalog-service', () => ({ listEditorialVideoOptions: () => [selection] }))
mock.module('../../new-media/editorial-topics', () => ({
  requireEditorialVersion: async (reference: EditorialCopyReference) => {
    if (reference.fingerprint !== 'current-version') throw new Error('成稿版本已更新，请刷新后重新核对')
    return { draftId: reference.topicId + '-draft', videoAssetId: 'cut-1', videoShotCount: 2 }
  },
}))

const { editorialSeedanceSubmit, prepareEditorialSeedanceDispatch } = await import('../../new-media/editorial-seedance-dispatch')
const submitted: string[] = []
mock.module('../../new-media/editorial-media', () => ({
  generateEditorialVideo: async (reference: EditorialCopyReference, selected: typeof selection, revision: unknown, approval: SeedanceApprovalRequest) => {
    expect(selected).toEqual(selection)
    if (reference.topicId === 'revision') expect(revision).toEqual({ index: 1, visual: '蓝色天空' })
    else expect(revision).toBeUndefined()
    const job = { draftId: reference.topicId + '-draft', fingerprint: reference.fingerprint, operation: 'first-render',
      assertAccess: approval.assertAccess }
    const dispatch = await prepareEditorialSeedanceDispatch(job, ['1'], config, {
      ...approval, validateDraft: async () => { approval.assertAccess?.() },
    }, () => {})
    return editorialSeedanceSubmit(job, '1', config, dispatch)({
      model: config.model, content: [{ type: 'text', text: '合成素材' }],
    }, async () => {
      submitted.push(reference.topicId)
      return 'fixture-video'
    })
  },
}))

const { editorialSeedanceTool } = await import('./editorial-seedance-tool')
const { initProjectDb, closeProjectDb } = await import('../../project-sqlite-store')
const { closeNewMediaDb } = await import('../../new-media/new-media-sqlite-store')
const { createAgentSession } = await import('../../agent-session-manager')
let root: string
const previous = process.env.PROMA_TEST_CONFIG_DIR
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'gravitas-agent-seedance-'))
  process.env.PROMA_TEST_CONFIG_DIR = root
  await writeFile(join(root, 'editorial-seedance-budget.json'), JSON.stringify({
    ...selection, baseUrl: config.baseUrl, version: 'synthetic-price-v1', expiresAt: Date.now() + 60_000,
    perShotFen: 150, operationLimitFen: 200,
  }))
  await initProjectDb()
})
afterAll(async () => {
  closeNewMediaDb()
  closeProjectDb()
  if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = previous
  await rm(root, { recursive: true, force: true })
})

function input(topicId: string) {
  return {
    topicId, fingerprint: 'current-version', channelId: config.channelId,
    channelUpdatedAt: config.channelUpdatedAt, model: config.model,
  }
}
function context(onAskUser?: ToolContext['onAskUser'], permissionMode?: ToolContext['permissionMode']) {
  return bindTestToolContext<ToolContext>({
    sessionId: createAgentSession('Seedance 交互回归').id, cwd: root,
    abortSignal: new AbortController().signal, onAskUser, permissionMode,
  }, 'pi')
}

test('Agent 新作业走原授权费用门禁，重复操作读取原任务而不重新提交或确认', async () => {
  let confirmations = 0
  const ctx = context(async request => {
    confirmations += 1
    const [{ question }] = request.questions as [{ question: string }]
    expect(question).toContain('https://provider.invalid')
    expect(question).toContain('新增预留 ¥1.50')
    expect(question).toContain('作业上限 ¥2.00')
    expect(question).not.toContain(config.apiKey)
    return { behavior: 'allow', answers: { [question]: '授权外发并生成' } }
  })
  const request = input('new-job')
  for (let run = 0; run < 2; run += 1) {
    const result = await editorialSeedanceTool.execute(request, ctx)
    expect(JSON.parse(result.content)).toMatchObject({ status: 'ready-for-review', topicId: request.topicId, assetId: 'fixture-video' })
  }
  expect(confirmations).toBe(1)
  expect(submitted.filter(id => id === request.topicId)).toHaveLength(1)
})

test('拒绝、人机交互缺失、计划模式、失效版本或撤权均不提交', async () => {
  const request = input('denied-job')
  const deny = mock(async () => ({ behavior: 'allow' as const, answers: { '0': '暂不生成' } }))
  expect((await editorialSeedanceTool.execute({ ...request, approved: true }, context(deny))).isError).toBe(true)
  expect(deny).toHaveBeenCalledTimes(1)
  expect((await editorialSeedanceTool.execute(request, context(deny, 'plan'))).content).toContain('退出计划模式')
  expect((await editorialSeedanceTool.execute(request, context(deny, 'safe'))).content).toContain('安全模式')
  expect((await editorialSeedanceTool.execute(request, context())).content).toContain('人工确认')
  expect((await editorialSeedanceTool.execute({ ...request, fingerprint: 'obsolete' }, context(deny))).content).toContain('成稿版本')
  expect((await editorialSeedanceTool.execute({ ...request, channelUpdatedAt: 41 }, context(deny))).content).toContain('重新查询视频目录')
  expect(deny).toHaveBeenCalledTimes(1)
  const revoked = context(async () => {
    revokeRuntimeSessionIdentity(revoked)
    return { behavior: 'allow', answers: { '0': '授权外发并生成' } }
  })
  expect((await editorialSeedanceTool.execute(request, revoked)).content).toContain('绑定已失效')
  expect(submitted).not.toContain(request.topicId)
})

test('Agent 单镜返工确认中列出原版、镜号和画面，拒绝错版或不完整参数', async () => {
  const request = { ...input('revision'), baseAssetId: 'cut-1', shotNumber: 2, visual: '蓝色天空' }
  const questions: string[] = []
  const ctx = context(async req => {
    questions.push((req.questions as [{ question: string }])[0].question)
    return { behavior: 'allow', answers: { '0': '授权外发并生成' } }
  })
  for (const invalid of [{ baseAssetId: 'old' }, { shotNumber: 0 }, { shotNumber: 1.5 }, { shotNumber: 3 },
    { visual: ' ' }, { baseAssetId: undefined }, { shotNumber: undefined }, { subtitle: '改写事实' }]) {
    expect((await editorialSeedanceTool.execute({ ...request, ...invalid }, ctx)).isError).toBe(true)
  }
  expect(questions).toHaveLength(0)
  const result = await editorialSeedanceTool.execute(request, ctx)
  expect(result.isError).toBeFalsy()
  expect(questions).toHaveLength(1)
  expect(questions[0]).toContain('cut-1')
  expect(questions[0]).toContain('仅重做第 2 镜')
  expect(questions[0]).toContain('蓝色天空')
  expect(submitted.filter(id => id === 'revision')).toHaveLength(1)
})

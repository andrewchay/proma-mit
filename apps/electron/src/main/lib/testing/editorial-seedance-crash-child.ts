import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { editorialSeedanceSubmit, getEditorialSeedanceRecovery, prepareEditorialSeedanceDispatch } from '../new-media/editorial-seedance-dispatch'
import { listNewMediaRecords } from '../new-media/new-media-sqlite-store'
import { buildSeedanceContent, generateVideoWithSeedance, type VideoGenerationRequest } from '../marketing/video/video-generation-service'

const stage = process.argv[2]
const mode = process.argv[3] ?? 'original'
const root = process.env.PROMA_TEST_CONFIG_DIR
if (!root || !stage) throw new Error('缺少 Seedance 测试阶段或隔离目录')
const providerLog = join(root, 'synthetic-provider.jsonl')
const image = Buffer.from(mode === 'frame-other' ? 'other-qa-image' : 'qa-image')
const frame = mode.startsWith('frame') ? {
  shotId: '1', dataUrl: 'data:image/png;base64,' + image.toString('base64'),
  summary: { sha256: createHash('sha256').update(image).digest('hex'), width: 720, height: 1280 },
} : undefined
const job = {
  draftId: 'fixture-draft', fingerprint: 'fixture-v1',
  operation: frame ? frame.summary.sha256 : mode === 'new-operation' ? 'fixture-op-2' : 'fixture-op',
  firstFrame: frame,
}
const config = {
  baseUrl: 'https://provider.invalid/api/v3', apiKey: mode === 'changed' ? 'fixture-other-account' : 'fixture-secret',
  model: 'fixture-seedance', channelId: mode === 'different-channel' ? 'fixture-other-channel' : 'fixture-channel', channelUpdatedAt: 1,
}
const request: VideoGenerationRequest = {
  engine: 'seedance', model: config.model,
  method: frame || mode === 'image' ? 'image_to_video' : 'text_to_video',
  ...(frame || mode === 'image' ? { firstFrameImage: mode !== 'frame-mismatch' && frame ? frame.dataUrl : 'data:image/png;base64,AA==' } : {}),
  prompt: 'fixture-private-prompt', duration: 5, aspectRatio: '9:16',
}
const providerTaskId = mode === 'new-operation' ? 'fixture-accepted-second' : 'fixture-accepted-original'
const createPath = config.baseUrl + '/contents/generations/tasks'

function hold(): Promise<Response> {
  console.log('G30_CRASH_POINT')
  // 保持进程活着，等待父测试进程强杀。
  return new Promise(() => { setInterval(() => {}, 1000) })
}

globalThis.fetch = Object.assign(async (url: string | URL | Request, init?: RequestInit) => {
  const method = init?.method ?? 'GET'
  if ((method === 'POST' && String(url) !== createPath)
    || (method === 'GET' && String(url) !== createPath + '/' + providerTaskId)) throw new Error('调用了意外的供应商地址')
  if (method === 'POST' && stage !== 'legacy') {
    const body = JSON.parse(String(init?.body))
    if (body.duration !== 5 || body.ratio !== (frame ? 'adaptive' : '9:16') || body.resolution !== '720p'
      || body.content?.[0]?.text !== request.prompt) throw new Error('付费请求未锁定方舟输出规格')
    if (frame && (body.content?.length !== 2 || body.content[1].role !== 'first_frame'
      || body.content[1].image_url?.url !== frame.dataUrl)) throw new Error('首帧请求未按方舟协议发送所选图片')
  }
  // 模拟供应商的独立记录。提交已生效，随后才决定是否把回执交还给本机。
  appendFileSync(providerLog, JSON.stringify({ method, taskId: providerTaskId }) + '\n')
  if (stage === 'before-receipt' && method === 'POST') return hold()
  if (stage === 'after-receipt' && method === 'GET') return hold()
  return Response.json(method === 'POST' ? { id: providerTaskId } : {
    id: providerTaskId, model: mode === 'missing-model' ? undefined : config.model, status: 'succeeded', content: { video_url: 'https://provider.invalid/output.mp4?signature=fixture-url-secret' },
  })
}, { preconnect: () => {} }) as typeof fetch

console.log('G30_RECOVERY ' + JSON.stringify(await getEditorialSeedanceRecovery(job.draftId, job.fingerprint) ?? null))
try {
  let checks = 0
  const approval = stage !== 'restart' && mode !== 'no-approval' ? {
    isRevoked: () => mode === 'revoke' && checks >= 3,
    validateDraft: async () => { checks++ },
    confirm: async (details: unknown) => {
      console.log('G30_CONFIRM ' + JSON.stringify(details))
      return mode !== 'decline' && mode !== 'frame-decline'
    },
  } : undefined
  const shotIds = stage.startsWith('multi-') ? ['1', '2'] : ['1']
  const dispatch = await prepareEditorialSeedanceDispatch(job, shotIds, config, approval, () => {})
  const shotId = stage === 'multi-second' ? '2' : '1'
  const submit = editorialSeedanceSubmit(job, shotId, config, dispatch)
  if (stage === 'legacy') {
    const body = { model: config.model, content: buildSeedanceContent(request) }
    const taskId = await submit(body, async () => {
      const response = await fetch(createPath, { method: 'POST', body: JSON.stringify(body) })
      return (await response.json() as { id: string }).id
    })
    console.log('G30_RESULT ' + JSON.stringify({ status: 'success', taskId }))
  } else {
    const result = await generateVideoWithSeedance(request, config, submit)
    console.log('G30_RESULT ' + JSON.stringify({ status: result.status, taskId: result.taskId, error: result.error }))
  }
} catch (error) {
  console.log('G30_RESULT ' + JSON.stringify({ status: 'failed', taskId: '', error: (error as Error).message }))
}
console.log('G30_RECEIPTS ' + JSON.stringify(await listNewMediaRecords('editorial-seedance-task')))

import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { editorialSeedanceSubmit, getEditorialSeedanceRecovery, prepareEditorialSeedanceDispatch } from '../new-media/editorial-seedance-dispatch'
import { listNewMediaRecords } from '../new-media/new-media-sqlite-store'
import { generateVideoWithSeedance, type VideoGenerationRequest } from '../marketing/video/video-generation-service'

const stage = process.argv[2]
const mode = process.argv[3]
const root = process.env.PROMA_TEST_CONFIG_DIR
if (!root || !stage) throw new Error('缺少 Seedance 测试阶段或隔离目录')
const providerLog = join(root, 'synthetic-provider.jsonl')
const job = {
  draftId: 'fixture-draft', fingerprint: 'fixture-v1',
  operation: mode === 'new-operation' ? 'fixture-op-2' : 'fixture-op',
}
const config = {
  baseUrl: 'https://provider.invalid/api/v3', apiKey: mode === 'changed' ? 'fixture-other-account' : 'fixture-secret',
  model: 'fixture-seedance', channelId: mode === 'different-channel' ? 'fixture-other-channel' : 'fixture-channel', channelUpdatedAt: 1,
}
const request: VideoGenerationRequest = {
  engine: 'seedance', model: config.model,
  method: mode === 'image' ? 'image_to_video' : 'text_to_video',
  ...(mode === 'image' ? { firstFrameImage: 'data:image/png;base64,AA==' } : {}),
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
  // 模拟供应商的独立记录。提交已生效，随后才决定是否把回执交还给本机。
  appendFileSync(providerLog, JSON.stringify({ method, taskId: providerTaskId }) + '\n')
  if (stage === 'before-receipt' && method === 'POST') return hold()
  if (stage === 'after-receipt' && method === 'GET') return hold()
  return Response.json(method === 'POST' ? { id: providerTaskId } : {
    id: providerTaskId, status: 'succeeded', content: { video_url: 'https://provider.invalid/output.mp4?signature=fixture-url-secret' },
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
      return mode !== 'decline'
    },
  } : undefined
  const shotIds = stage.startsWith('multi-') ? ['1', '2'] : ['1']
  const dispatch = await prepareEditorialSeedanceDispatch(job, shotIds, config, approval, () => {})
  const shotId = stage === 'multi-second' ? '2' : '1'
  const result = await generateVideoWithSeedance(request, config, editorialSeedanceSubmit(job, shotId, config, dispatch))
  console.log('G30_RESULT ' + JSON.stringify({ status: result.status, taskId: result.taskId, error: result.error }))
} catch (error) {
  console.log('G30_RESULT ' + JSON.stringify({ status: 'failed', taskId: '', error: (error as Error).message }))
}
console.log('G30_RECEIPTS ' + JSON.stringify(await listNewMediaRecords('editorial-seedance-task')))

import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { editorialSeedanceSubmit, getEditorialSeedanceRecovery } from '../new-media/editorial-seedance-dispatch'
import { generateVideoWithSeedance, type VideoGenerationRequest } from '../marketing/video/video-generation-service'

const stage = process.argv[2]
const mode = process.argv[3]
const root = process.env.PROMA_TEST_CONFIG_DIR
if (!root) throw new Error('缺少隔离测试目录')
const providerLog = join(root, 'synthetic-provider.jsonl')
const job = { draftId: 'fixture-draft', fingerprint: 'fixture-v1', operation: 'fixture-op' }
const config = {
  baseUrl: 'https://provider.invalid/api/v3', apiKey: mode === 'changed' ? 'fixture-other-account' : 'fixture-secret',
  channelId: mode === 'different-channel' ? 'fixture-other-channel' : 'fixture-channel', channelUpdatedAt: 1,
}
const request: VideoGenerationRequest = {
  engine: 'seedance', method: 'text_to_video', prompt: 'fixture-private-prompt', duration: 5, aspectRatio: '9:16',
}
const providerTaskId = 'fixture-accepted-original'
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
const result = await generateVideoWithSeedance(request, config, editorialSeedanceSubmit(job, '1', config))
console.log('G30_RESULT ' + JSON.stringify({ status: result.status, taskId: result.taskId, error: result.error }))

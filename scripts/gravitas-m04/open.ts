// 使用正式读取函数，禁止加载应用入口、模型或后台服务。
import assert from 'node:assert/strict'
import { readFileSync, existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { digest } from '../gravitas-m02/plan'
import { publish } from '../gravitas-m03/tree'
import { context, inside, run } from './pilot'

const { trial, candidate, mappings, expected, separate, now } = context()
assert(
  process.env.PROMA_TEST_CONFIG_DIR === candidate &&
    process.env.HOME === join(trial, 'clean/home'),
)
const phase = process.argv[4]
assert(phase === 'first' || phase === 'restart')
const checks = run('verify')
const lib = '../../apps/electron/src/main/lib/'
const { bindStartupProfile } = await import(lib + 'startup-profile')
bindStartupProfile(
  '.gravitas',
  join(trial, 'clean/application-data'),
  candidate,
)
const { getConfigDir } = await import(lib + 'config-paths')
assert.equal(realpathSync(getConfigDir()), candidate)
const {
  listAgentSessions,
  getAgentSessionTranscriptSDKMessages,
  getAgentSessionSDKMessages,
} = await import(lib + 'agent-session-manager')
const { readAttachmentAsBase64 } = await import(lib + 'attachment-service')
const { getAgentWorkspace, getAgentWorkspaceCwd } = await import(
  lib + 'agent-workspace-manager'
)
const index = listAgentSessions() as typeof expected.sessions
assert.equal(index.length, expected.sessions.length)
const rows = new Map(index.map((r) => [r.id, r]))
const samples = new Map<string, { size: number; id: string }>()
const hashes: string[] = []
let opened = 0,
  expanded = 0,
  messages = 0,
  piLines = 0,
  refs = 0
const attachments = new Set<string>()
for (const m of mappings) {
  const row = rows.get(m.id)
  assert(
    row &&
      row.archived &&
      row.projectId === m.project &&
      row.workspaceId === m.workspace &&
      row.knowledgeScopeMode === 'none',
  )
  if (separate) {
    const workspace = getAgentWorkspace(m.workspace)
    assert(workspace && workspace.rootPath === now.get(m.workspace)?.rootPath)
    assert.equal(
      getAgentWorkspaceCwd(workspace, m.id, { create: false }),
      workspace.rootPath,
    )
    assert(!row.activeWorktree && !row.forkSourceDir)
  }
  if (row.piSessionFile) {
    for (const line of readFileSync(
      inside(candidate, row.piSessionFile),
      'utf8',
    ).split('\n')) {
      if (line.trim()) {
        JSON.parse(line)
        piLines++
      }
    }
  }
  const raw = readFileSync(m.out, 'utf8')
  const active = getAgentSessionSDKMessages(m.id)
  const history = getAgentSessionTranscriptSDKMessages(m.id)
  assert(
    active.length &&
      active.length === raw.split('\n').filter((line) => line.trim()).length &&
      history.length >= active.length,
    '历史加载不完整',
  )
  const full = JSON.stringify(history)
  const linked = new Set<string>()
  for (const msg of history) {
    if (msg.type !== 'user') continue
    const content = msg.message?.content
    const parts =
      typeof content === 'string'
        ? [content]
        : Array.isArray(content)
          ? content.map((i: { text?: string }) => i.text ?? '')
          : []
    for (const part of parts)
      for (const block of part.matchAll(
        /<attached_files>([\s\S]*?)<\/attached_files>/g,
      )) {
        for (const link of block[1]!.matchAll(/^-\s+.+?:\s+(.+)$/gm))
          linked.add(link[1]!.trim())
      }
    for (const file of msg._attachments ?? [])
      if (file.localPath) linked.add(file.localPath)
  }
  for (const file of linked) {
    const src = inside(m.target, file)
    const bytes = Buffer.from(readAttachmentAsBase64(src), 'base64')
    assert(bytes.length > 0 && digest(bytes) === digest(readFileSync(src)))
    attachments.add(file)
    refs++
  }
  const archive = history.length > active.length
  if (archive) expanded++
  if (
    history.some((x: { type: string }) => x.type === 'user') &&
    history.some((x: { type: string }) => x.type === 'assistant')
  ) {
    const key =
      m.source + (linked.size ? 'attachment' : archive ? 'archive' : 'normal')
    if ((samples.get(key)?.size ?? Infinity) > full.length)
      samples.set(key, { size: full.length, id: m.id })
  }
  opened++
  messages += history.length
  hashes.push(digest(full))
}
assert.equal(attachments.size, checks.files)
const result = {
  ...checks,
  opened,
  messages,
  expanded,
  piLines,
  refs,
  attachments: attachments.size,
  historyDigest: digest(JSON.stringify(hashes)),
  samples: samples.size,
}
if (phase === 'restart')
  assert.deepEqual(
    result,
    JSON.parse(readFileSync(join(trial, 'first.json'), 'utf8')),
  )
else if (!separate) {
  const ui = join(trial, 'ui-samples.json')
  assert(!existsSync(ui))
  publish(
    ui,
    [...samples.values()].map((m) => ({
      id: m.id,
      history: getAgentSessionTranscriptSDKMessages(m.id),
    })),
  )
}
publish(join(trial, phase + '.json'), result)
console.log(result)

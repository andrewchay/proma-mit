// M05 使用合成会话与同名文件，不把本机聊天或项目路径放进验收包。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2]
assert(dir && /^\/tmp\/gravitas-accept\.[\w-]+$/.test(dir))
assert(!lstatSync(dir).isSymbolicLink() && lstatSync(dir).uid === process.getuid?.())
assert(lstatSync(join(dir, 'fingerprints')).isFile())
const profile = join(dir, 'profile')
mkdirSync(profile, { mode: 0o700 })
const root = join(profile, 'owner-config')
function put(path: string, data: unknown) {
  writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data), { mode: 0o600, flag: 'wx' })
}
mkdirSync(join(root, 'agent-sessions'), { recursive: true })
const workspaces = []
const sessions = []
const cases = []
const now = Date.now()
for (const k of [0, 1]) {
  const workspace = randomUUID()
  const project = randomUUID()
  const slug = 'pilot-' + k
  const path = join(root, slug)
  mkdirSync(path)
  put(join(path, 'marker'), String(k))
  put(join(path, 'index.ts'), 'same name, different file')
  put(join(path, 'report.md'), 'not the original')
  workspaces.push({ id: workspace, slug, rootPath: realpathSync(path), name: slug, createdAt: now, updatedAt: now })
  for (const image of [false, true]) {
    const id = randomUUID()
    const old = '/m05-fixture/.proma/agent-workspaces/old/project'
    const session = join(root, 'agent-workspaces', slug, id)
    mkdirSync(session, { recursive: true })
    const file = join(session, 'image.png')
    if (image) {
      const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
      writeFileSync(file, Buffer.from(pixel, 'base64'), { flag: 'wx' })
    }
    const question = (image ? '<attached_files>\n- image.png: ' + file + '\n</attached_files>\n' : '') + '查看文件变更'
    const messages = [
      { type: 'user', message: { role: 'user', content: [{ type: 'text', text: question }] } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Edit', id: 'edit',
        input: { file_path: old + '/index.ts', old_string: 'v1', new_string: 'v2' } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'edit', content: 'ok' }] } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '[报告](' + old + '/report.md)' }] } },
    ]
    put(join(root, 'agent-sessions', id + '.jsonl'), messages.map(m => JSON.stringify({ ...m, uuid: randomUUID() })).join('\n') + '\n')
    sessions.push({ id, title: '历史差异 ' + cases.length, projectId: project, workspaceId: workspace,
      archived: true, knowledgeScopeMode: 'none', agentRuntime: 'ai-sdk', createdAt: now, updatedAt: now })
    cases.push({ id, workspace, project, k, image, historyOnly: true })
  }
}
put(join(root, 'agent-sessions.json'), { version: 1, sessions })
put(join(root, 'agent-workspaces.json'), { version: 2, workspaces })
put(join(dir, 'cases.json'), cases)

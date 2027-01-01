import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { getConfigDir } from '../../apps/electron/src/main/lib/config-paths'
import { createAgentSession, updateAgentSessionMeta } from '../../apps/electron/src/main/lib/agent-session-manager'
import { createAgentWorkspace } from '../../apps/electron/src/main/lib/agent-workspace-manager'
import { createAgentExecution, createProject, createTask } from '../../apps/electron/src/main/lib/project-sqlite-store'
import { bindWorkspaceToProject } from '../../apps/electron/src/main/lib/project-workspace-bindings'

function seed(dir) {
  mkdirSync(dir + '/history-relations')
  const folder = realpathSync(dir + '/history-relations')
  const workspaceId = createAgentWorkspace('历史资料 QA', folder).id
  const projectId = createProject({ title: '历史关系 QA', description: '' }).id
  assert(bindWorkspaceToProject(projectId, workspaceId))
  const active = createAgentSession('当前会话样例', undefined, workspaceId).id
  const archive = createAgentSession('归档会话样例', undefined, workspaceId).id
  const unbound = createAgentSession('未归属样例', undefined, workspaceId).id
  const attachment = folder + '/历史关系附件.txt'
  updateAgentSessionMeta(active, { projectId, attachedFiles: [attachment] })
  updateAgentSessionMeta(archive, { projectId, archived: true })
  mkdirSync(getConfigDir() + '/agent-sessions', { recursive: true })
  writeFileSync(getConfigDir() + '/agent-sessions/' + archive + '.jsonl', JSON.stringify({
    type: 'user', uuid: randomUUID(), parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'text', text: '隔离归档正文' }] },
  }) + '\n')
  const task = createTask(projectId, { title: '核对历史交付', description:'', workspaceId })
  createAgentExecution({ id: randomUUID(), projectId, entityType: 'task', entityId: task.id,
    agentId: 'qa', sessionId: active, prompt: '', status: 'completed' })
  const file = folder + '/历史关系产物.md'
  writeFileSync(attachment, '仅供测试的附件')
  writeFileSync(file, '当前原件')
  for (const [sessionId, digest, path] of [
    [active, 'a', file], [active, 'b', file], [archive, 'b', file], [unbound, 'f', file],
    [active, 'a', folder + '/历史关系缺件.md'],
  ]) {
    appendFileSync(getConfigDir() + '/file-mutations.jsonl', JSON.stringify({
      type: 'settled', id: randomUUID(), sessionId, tool: 'write', status: 'ok', path, postHash: digest.repeat(64),
      createdAt: new Date().toISOString(), bootId: 'history-qa',
    }) + '\n')
  }
  const fixture = { projectId, workspaceId, active, archive, taskId: task.id }
  writeFileSync(dir + '/history-fixture.json', JSON.stringify(fixture))
  return fixture
}

export async function checkHistoryRelations(win, dir, restart) {
  const fixture = restart ? JSON.parse(readFileSync(dir + '/history-fixture.json', 'utf8')) : seed(dir)
  // 夹具由主进程直接写入，重载后让正常入口读取项目和会话索引。
  if (!restart) {
    const loaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve))
    win.webContents.reload()
    await loaded
  }
  const run = source => win.webContents.executeJavaScript(source, true)
  const args = JSON.stringify({ projectId: fixture.projectId, kind: 'list' })
  const results = await run('window.electronAPI.paa.project.studioMaterials(' + args + ')')
  const file = results.rows.find(row => row.location === '历史关系产物.md')
  assert(file?.confirmedWrite)
  assert.equal(file.sessionId, undefined)
  assert.equal(file.sources.length, 2)
  assert.equal(file.sources.find(origin => origin.sessionId === fixture.active).versions.length, 2)
  assert.deepEqual(file.sources.find(origin => origin.sessionId === fixture.archive).tasks, [])
  assert.equal(file.sources.find(origin => origin.sessionId === fixture.archive).archived, true)
  assert(!results.rows.some(row => row.location === '历史关系缺件.md'))
  assert(results.notices.some(notice => notice.includes('已移动或不可用')))
  const attachment = results.rows.find(row => row.location === '历史关系附件.txt')
  assert(attachment?.sources?.[0]?.attached)
  assert.equal(attachment.sources[0].tasks[0].id, fixture.taskId)

  async function ready(expression, label) {
    for (let attempt = 0; attempt < 80; attempt++) {
      if (await run('Boolean(' + expression + ')')) return
      await new Promise(resolve => setTimeout(resolve, 120))
    }
    throw Error('历史关系 QA 未找到 ' + label)
  }
  const button = (name, scope = 'document') => '[...' + scope + '.querySelectorAll("button")].find(b => b.offsetWidth && (b.getAttribute("aria-label") === ' +
    JSON.stringify(name) + ' || b.textContent.trim() === ' + JSON.stringify(name) + '))'
  async function click(name, scope) {
    const target = button(name, scope)
    await ready(target, name)
    await run(target + '.click()')
  }
  await click('Gravitas 首页')
  await click('全部项目')
  const card = 'document.querySelector(' + JSON.stringify('section[data-project-id="' + fixture.projectId + '"]') + ')'
  await ready(card, '测试项目')
  await click('继续工作', card)
  await click('浏览项目资料')
  const row = '[...document.querySelectorAll("[data-material]")].find(el => el.innerText.includes("历史关系产物.md"))'
  await ready(row + '?.querySelector("details")', '历史来源')
  await run(row + '.querySelector("summary").click()')
  assert(await run(row + '.innerText.includes("核对历史交付")'))
  assert(await run(row + '.innerText.includes("2 个历史写入版本")'))
  await click('历史关系产物.md', '(' + row + ')')
  await ready(row + '?.querySelector("pre")?.textContent === "当前原件"', '当前原件')
  await click('归档会话样例（归档）', '(' + row + ')')
  await ready('document.querySelector("[aria-label=归档预览]")?.innerText.includes("隔离归档正文")', '只读归档')
}

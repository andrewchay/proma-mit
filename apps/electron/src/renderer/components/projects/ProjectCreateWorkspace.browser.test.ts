import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium, type BrowserContext } from '@playwright/test'

const root = resolve(import.meta.dir, '../../../../../..')
const renderer = join(root, 'apps/electron/src/renderer')
const directory = mkdtempSync(join(tmpdir(), 'project-create-workspace-'))
let context: BrowserContext | undefined
afterAll(async () => {
  await context?.close()
  rmSync(directory, { recursive: true, force: true })
})
async function newPage() {
  context ??= await chromium.launchPersistentContext(join(directory, 'chromium'), { headless: true, timeout: 10_000,
    args: process.platform === 'darwin' ? ['--single-process', '--no-zygote'] : [] })
  return context.newPage()
}
const browserTest = existsSync(chromium.executablePath()) ? test : test.skip

interface FixtureFacts { created: number; workspaceName: string | null; bindCalls: Array<{ projectId: string; workspaceId: string }> }

browserTest('Given 新建项目面板 When 默认创建 Then 创建 Owner 专用工作区并自动绑定', async () => {
  await renderFixture()
  const page = await openPage()
  try {
    await page.getByRole('button', { name: '+ 新建项目' }).click()
    await page.getByText('项目工作空间').waitFor()
    // 默认选中「创建新的 Owner 专用工作区」
    await page.getByRole('radio', { name: /创建新的 Owner 专用工作区/ }).waitFor()
    await page.getByPlaceholder('项目名称').fill('五年日记本')
    await page.getByRole('button', { name: '创建', exact: true }).click()
    await page.waitForFunction("window.fixture.facts().created === 1")
    const facts = await page.evaluate<FixtureFacts>('window.fixture.facts()')
    expect(facts.created).toBe(1)
    expect(facts.workspaceName).toMatch(/^Owner-p1-[0-9a-f]{6}$/)
    expect(facts.bindCalls).toEqual([{ projectId: 'p1', workspaceId: 'w-new' }])
  } finally { await page.close() }
}, 30000)

browserTest('Given 新建项目面板 When 选择使用现有工作区 Then 不创建新工作区并绑定所选', async () => {
  await renderFixture()
  const page = await openPage()
  try {
    await page.getByRole('button', { name: '+ 新建项目' }).click()
    await page.getByRole('radio', { name: /使用现有工作区/ }).check()
    await page.locator('fieldset select').selectOption('w1')
    await page.getByPlaceholder('项目名称').fill('五年日记本')
    await page.getByRole('button', { name: '创建', exact: true }).click()
    await page.waitForFunction("window.fixture.facts().created === 1")
    const facts = await page.evaluate<FixtureFacts>('window.fixture.facts()')
    expect(facts.created).toBe(1)
    expect(facts.workspaceName).toBeNull()
    expect(facts.bindCalls).toEqual([{ projectId: 'p1', workspaceId: 'w1' }])
  } finally { await page.close() }
}, 30000)

browserTest('Given 项目尚无工作空间 When 本地目录绑定失败后重试 Then 打开准确关联项目和目录的 Agent 会话', async () => {
  await renderFixture()
  const page = await openPage('?workspace=1')
  try {
    await page.getByRole('button', { name: '绑定本地文件夹' }).click()
    await page.getByText('项目或工作空间已不可用，请刷新后重试').waitFor()
    expect(await page.getByRole('combobox').inputValue()).toBe('w-folder')
    await page.getByRole('button', { name: '绑定', exact: true }).click()
    await page.getByText('/fixture/测试目录', { exact: false }).waitFor()
    await page.getByRole('button', { name: '新建 Agent 会话' }).click()
    await page.waitForFunction("window.fixture.facts().openWorkspace === 'w-folder'")
    expect(await page.evaluate<unknown>('window.fixture.facts()')).toMatchObject({
      folderCreates: 1, bindCalls: [{ projectId: 'p1', workspaceId: 'w-folder' }, { projectId: 'p1', workspaceId: 'w-folder' }],
      openWorkspace: 'w-folder', openSession: 'session-1',
      projectUpdates: [{ sessionId: 'session-1', projectId: 'p1' }],
    })
  } finally { await page.close() }
}, 30000)

browserTest('Given 两个项目共享同一工作区 When 分别继续上次会话 Then 恢复各自的会话与目录', async () => {
  await renderFixture()
  for (const [projectId, sessionId, title] of [['p1', 'a-recent', '项目甲最近会话'], ['p2', 'b-recent', '项目乙最近会话']] as const) {
    const page = await openPage('?resume=' + projectId)
    try {
      const resume = page.getByRole('button', { name: '继续上次会话' })
      expect(await resume.getAttribute('title')).toBe(title)
      await resume.click()
      await page.waitForFunction(id => (window as unknown as { fixture: { facts: () => { openSession: string } } }).fixture.facts().openSession === id, sessionId)
      expect(await page.evaluate<unknown>('window.fixture.facts()')).toMatchObject({ openSession: sessionId, openWorkspace: 'w1', projectUpdates: [], settings: ['w1'] })
    } finally { await page.close() }
  }
}, 30000)

browserTest('Given 工作空间有协作记录 When 展开并进入等待中的分支 Then 显示产物和阻塞并定位原子会话', async () => {
  await renderFixture()
  const page = await openPage('?workspace=1&runs=1')
  try {
    await page.getByRole('button', { name: '协作运行', exact: true }).click()
    await page.getByRole('button', { name: /并行研究/ }).click()
    await page.getByText('证据.md', { exact: true }).waitFor()
    await page.getByText('请确认资料来源', { exact: true }).waitFor()
    await page.getByText('已完成材料汇总', { exact: true }).waitFor()
    const blocked = page.getByRole('listitem').filter({ hasText: '请确认资料来源' })
    await blocked.getByRole('button', { name: '进入子会话' }).click()
    await page.waitForFunction("window.fixture.facts().openSession === 'child-blocked'")
    expect(await page.evaluate<unknown>('window.fixture.facts()')).toMatchObject({ openWorkspace: 'w1' })
  } finally { await page.close() }
}, 30000)

async function renderFixture(): Promise<void> {
  writeFileSync(join(directory, 'entry.tsx'), `
import React from 'react'; import {createRoot} from 'react-dom/client'; import {Provider,createStore} from 'jotai';
import {ProjectList} from ${JSON.stringify(join(renderer, 'components/projects/ProjectView.tsx'))};
import {ProjectWorkspacesPanel} from ${JSON.stringify(join(renderer, 'components/projects/ProjectWorkspacesPanel.tsx'))};
import {agentSessionsAtom,currentAgentSessionIdAtom,currentAgentWorkspaceIdAtom} from ${JSON.stringify(join(renderer, 'atoms/agent-atoms.ts'))};
const store=createStore();
const query=new URLSearchParams(location.search), testWorkspace=query.has('workspace'), resumeProject=query.get('resume'), testRuns=query.has('runs');
if (testRuns) store.set(agentSessionsAtom,[{id:'child-blocked',title:'核对来源',workspaceId:'w1'}]);
let created=0, workspaceName=null, bindCalls=[], bindings=resumeProject?[{projectId:resumeProject,workspaceId:'w1'}]:testRuns?[{projectId:'p1',workspaceId:'w1',createdAt:1}]:[], folderCreates=0, projectUpdates=[], settings=[];
const workspaces=[{id:'w1',name:'研发',slug:'dev',rootPath:'/project'},{id:'w2',name:'托管空间',slug:'m',rootPath:null}];
const session=(id,title,projectId,updatedAt,extra)=>({id,title,projectId,updatedAt,createdAt:updatedAt,workspaceId:'w1',...extra});
const persisted=[session('a-recent','项目甲最近会话','p1',30),session('b-recent','项目乙最近会话','p2',40),session('a-old','项目甲较早会话','p1',20),
  session('a-automation','自动化','p1',50,{sourceAutomationId:'a'}),session('a-other-workspace','其他工作区','p1',60,{workspaceId:'w2'}),
  session('a-archived','以往归档','p1',70,{archived:true}),session('a-owner','Owner 审阅','p1',80,{ownerReadOnly:true})];
if(resumeProject)store.set(agentSessionsAtom,persisted);
window.electronAPI={
  listAgentWorkspaces:async()=>[...workspaces],
  listAgentSessions:async()=>persisted,
  openFolderDialog:async()=>({name:'测试目录',path:'/fixture/测试目录'}),
  createAgentWorkspace:async(name,rootPath)=>{folderCreates++;const row={id:'w-folder',name,rootPath};workspaces.push(row);return row},
  createAgentSession:async(_,channelId,workspaceId)=>({id:'session-1',title:'会话',workspaceId}),
  updateAgentSessionProject:async value=>{projectUpdates.push(value);return {id:'session-1',title:'会话',workspaceId:'w-folder',projectId:value.projectId}},
  updateSettings:async({agentWorkspaceId})=>{settings.push(agentWorkspaceId)},
  paa:{
    project:{
      createProject:async(input)=>{created++;return {id:'p1',title:input.title,description:input.description}},
      createOwnerDedicatedWorkspace:async({name})=>{workspaceName=name;return {ok:true,value:{id:'w-new',name,slug:name}}},
    },
    projectWorkspace:{
      listByProject:async()=>bindings,
      listCollaborationRuns:async(projectId,workspaceId,runId)=>testRuns && projectId==='p1' && workspaceId==='w1' ? [{
        id:'run-1', parentSessionId:'parent', title:'并行研究', startedAt:1, updatedAt:2, legacy:false,
        branches:[
          {sessionId:'child-done',title:'材料汇总',status:'completed',blockers:[],
            ...(runId==='run-1' ? {output:'已完成材料汇总',artifacts:['证据.md']} : {})},
          {sessionId:'child-blocked',title:'核对来源',status:'blocked',blockers:['请确认资料来源']},
        ],
      }] : [],
      bind:async(projectId,workspaceId)=>{
        bindCalls.push({projectId,workspaceId});
        if(testWorkspace && bindCalls.length===1)return null;
        const row={projectId,workspaceId,createdAt:1};
        bindings=[row];return row;
      },
    },
  },
};
window.fixture={facts:()=>({created,workspaceName,bindCalls,folderCreates,projectUpdates,settings,
  openWorkspace:store.get(currentAgentWorkspaceIdAtom),openSession:store.get(currentAgentSessionIdAtom)})};
createRoot(document.getElementById('root')).render(<Provider store={store}>{testWorkspace || resumeProject
  ? <ProjectWorkspacesPanel projectId={resumeProject ?? 'p1'}/>
  : <ProjectList projects={[]} isLoading={false} onSelectProject={()=>{}} onProjectsChange={()=>{}}/>}</Provider>);
`)
  await build({ entryPoints: [join(directory, 'entry.tsx')], outfile: join(directory, 'entry.js'), bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', absWorkingDir: root, nodePaths: [join(root, 'node_modules')], alias: { '@': renderer }, define: { 'process.env.NODE_ENV': '"test"' }, loader: { '.mp3': 'empty', '.css': 'empty', '.png': 'empty', '.svg': 'empty', '.woff2': 'empty' }, logLevel: 'silent' })
}

async function openPage(query = '') {
  const page = await newPage()
  await page.route('https://owner-test.invalid/**', route => route.request().url().endsWith('/entry.js')
    ? route.fulfill({ path: join(directory, 'entry.js'), contentType: 'application/javascript' })
    : route.fulfill({ body: '<div id="root"></div><script src="/entry.js"></script>', contentType: 'text/html' }))
  await page.goto('https://owner-test.invalid/' + query)
  return page
}

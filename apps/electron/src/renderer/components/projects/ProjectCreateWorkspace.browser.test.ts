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
    await page.getByRole('button', { name: '打开 Agent' }).click()
    await page.waitForFunction("window.fixture.facts().openWorkspace === 'w-folder'")
    expect(await page.evaluate<unknown>('window.fixture.facts()')).toMatchObject({
      folderCreates: 1, bindCalls: [{ projectId: 'p1', workspaceId: 'w-folder' }, { projectId: 'p1', workspaceId: 'w-folder' }],
      openWorkspace: 'w-folder', openSession: 'session-1',
      projectUpdates: [{ sessionId: 'session-1', projectId: 'p1' }],
    })
  } finally { await page.close() }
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
const testWorkspace=new URLSearchParams(location.search).has('workspace');
const testRuns=new URLSearchParams(location.search).has('runs');
if (testRuns) store.set(agentSessionsAtom,[{id:'child-blocked',title:'核对来源',workspaceId:'w1'}]);
let created=0, workspaceName=null, bindCalls=[], bindings=testRuns?[{projectId:'p1',workspaceId:'w1',createdAt:1}]:[], folderCreates=0, projectUpdates=[];
const workspaces=[{id:'w1',name:'研发',slug:'dev',rootPath:'/project'},{id:'w2',name:'托管空间',slug:'m',rootPath:null}];
window.electronAPI={
  listAgentWorkspaces:async()=>[...workspaces],
  openFolderDialog:async()=>({name:'测试目录',path:'/fixture/测试目录'}),
  createAgentWorkspace:async(name,rootPath)=>{folderCreates++;const row={id:'w-folder',name,rootPath};workspaces.push(row);return row},
  createAgentSession:async(_,channelId,workspaceId)=>({id:'session-1',title:'会话',workspaceId}),
  updateAgentSessionProject:async value=>{projectUpdates.push(value);return {id:'session-1',title:'会话',workspaceId:'w-folder',projectId:value.projectId}},
  updateSettings:async()=>{},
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
window.fixture={facts:()=>({created,workspaceName,bindCalls,folderCreates,projectUpdates,
  openWorkspace:store.get(currentAgentWorkspaceIdAtom),openSession:store.get(currentAgentSessionIdAtom)})};
createRoot(document.getElementById('root')).render(<Provider store={store}>{testWorkspace
  ? <ProjectWorkspacesPanel projectId="p1"/>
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

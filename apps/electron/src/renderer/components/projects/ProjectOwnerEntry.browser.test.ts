import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from '@playwright/test'

const root = resolve(import.meta.dir, '../../../../../..')
const renderer = join(root, 'apps/electron/src/renderer')
const directory = mkdtempSync(join(tmpdir(), 'project-owner-entry-'))
afterAll(() => rmSync(directory, { recursive: true, force: true }))
const browserTest = existsSync(chromium.executablePath()) ? test : test.skip

browserTest('Given 项目管理模式 When 打开和创建项目 Then 优先展示 Owner 和交付物且创建只提交一次', async () => {
  const entry = join(directory, 'entry.tsx')
  writeFileSync(entry, `
import React from 'react';import {createRoot} from 'react-dom/client';
import {Provider,createStore} from 'jotai';
import {ProjectView} from ${JSON.stringify(join(renderer, 'components/projects/ProjectView.tsx'))};
const empty=async()=>[];
let source=null, checked=false;
const ownerSources={
  getOwnerExternalSources:async()=>({bots:[{id:'bot',name:'项目 Bot',platform:'feishu'}],sources:source?[source]:[],observations:checked?[{id:'change',sourceId:'doc',kind:'document',label:'上线计划',observedAt:1,state:'reviewed'}]:[]}),
  addOwnerExternalSource:async(projectId,input)=>{if(projectId!=='p'||input.botId!=='bot')throw Error('绑定项目或 Bot 错误');source={...input,id:'doc',title:'上线计划',checkedAt:null,error:null,webhookEnabled:false};return 'doc'},
  checkOwnerExternalDocument:async(projectId,id)=>{if(projectId!=='p'||id!=='doc')throw Error('检查来源错误');source.checkedAt=2;checked=true},
  getOwnerExternalObservation:async(projectId,id)=>({projectId,id,label:'上线计划',kind:'document',previousText:'周二上线',text:'周五上线',truncated:false})
};

window.electronAPI={listChannels:empty,listAgentWorkspaces:empty,paa:{agentEmployees:{list:empty},projectWorkspace:{listByProject:empty},project:{...ownerSources,listProjects:async()=>[{id:'p',title:'产品定位',description:'形成建议',status:'planning',createdAt:1,updatedAt:1}],getOwnerGoalDraft:async()=>({ok:true,value:null}),getOwnerManagement:async()=>({ok:true,value:{messages:[]}}),getOwnerManagementDelegation:async()=>({ok:true,value:null}),onProjectActivityChanged:()=>()=>{},listTasks:empty,listMeetingNotes:empty,getKanbanBoard:async()=>null,listDingTalkTodoRetries:empty,listTaskDependencies:empty,listTaskBlockers:empty,listProjectAlerts:empty,listProjectActivities:empty,listTaskStatuses:empty,listPilotInbox:empty}},getSettings:async()=>({})};
window.createCalls = 0;
window.electronAPI.paa.project.createProject = async ({title,description}) => {
  window.createCalls++;
  return {id:'created-project',title,description,status:'planning',createdAt:1,updatedAt:1};
};
window.electronAPI.paa.project.createOwnerDedicatedWorkspace = () => new Promise(resolve => {
  window.finishWorkspace = () => resolve({ok:true,value:{id:'created-workspace'}});
});
window.electronAPI.paa.projectWorkspace.bind = async () => ({id:'binding'});
createRoot(document.getElementById('root')).render(<Provider store={createStore()}><ProjectView/></Provider>);
`)
  await build({ entryPoints: [entry], outfile: join(directory, 'entry.js'), bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.mp3': 'dataurl', '.png': 'dataurl' }, absWorkingDir: root, nodePaths: [join(root, 'node_modules'), join(root, 'apps/electron/node_modules')], alias: { '@': renderer }, define: { 'process.env.NODE_ENV': '"test"' }, logLevel: 'silent' })
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('<div id="root"></div><script src="/entry.js"></script>', { headers: { 'Content-Type': 'text/html' } }), routes: { '/entry.js': async () => new Response(await Bun.file(join(directory, 'entry.js')).arrayBuffer(), { headers: { 'Content-Type': 'text/javascript' } }) } })
  const browser = await chromium.launch({ headless: true, args: process.platform === 'darwin' ? ['--single-process', '--no-zygote'] : [] })
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  const browserErrors: string[] = []
  page.on('pageerror', error => browserErrors.push(error.message))
  try {
    await page.goto(`http://127.0.0.1:${server.port}`)
    const entryButton = page.getByRole('button', { name: '与 产品定位 的 Owner 对话', exact: true })
    await entryButton.waitFor()
    for (const label of ['我的工作', '看板', '团队', '日程管家', '风险正常', '任务 0/0', '进度']) expect(await page.getByText(label, { exact: true }).count()).toBe(0)
    await entryButton.click()
    await page.getByRole('heading', { name: '项目 Owner' }).waitFor()
    await page.getByLabel('希望达成的目标').waitFor()
    expect(await page.getByText('项目管理详情（高级）', { exact: true }).count()).toBe(0)
    expect(await page.getByRole('button', { name: '我的工作', exact: true }).count()).toBe(0)
    const nav = page.getByRole('tablist', { name: '项目导航' })
    expect(await nav.getByRole('tab').allTextContents()).toEqual(['Owner', '成果', '更多'])
    await nav.getByRole('tab', { name: '成果' }).click()
    await page.getByText('项目尚无可查看的交付物。', { exact: true }).waitFor()
    expect(await page.getByLabel('希望达成的目标').isVisible()).toBe(false)
    expect(await page.getByRole('button', { name: '交付治理' }).isVisible()).toBe(false)
    await nav.getByRole('tab', { name: '更多' }).click()
    const categories = page.getByLabel('项目详情分类')
    for (const name of ['任务', '资料', '交付治理']) await categories.getByRole('button', { name, exact: true }).waitFor()
    await categories.getByRole('button', { name: 'Owner 来源', exact: true }).click()
    await page.getByRole('heading', { name: '绑定 Owner 外部来源' }).waitFor()
    await page.getByLabel('文档链接').fill('https://team.feishu.cn/docx/test')
    await page.getByRole('button', { name: '绑定来源', exact: true }).click()
    await page.getByText('已分析', { exact: true }).waitFor()
    await page.getByRole('button', { name: '查看证据', exact: true }).click()
    await page.getByText('周五上线', { exact: true }).waitFor()

    await nav.getByRole('tab', { name: 'Owner' }).click()
    await page.getByLabel('希望达成的目标').waitFor()
    await page.getByRole('button', { name: '← 返回', exact: true }).click()
    await page.getByRole('button', { name: '+ 新建项目', exact: true }).click()
    await page.getByPlaceholder('项目名称').fill('异步建仓项目')
    await page.getByRole('button', { name: '创建', exact: true }).dblclick()
    const pending = page.getByRole('button', { name: '正在创建…', exact: true })
    await pending.waitFor()
    expect(await pending.isDisabled()).toBe(true)
    expect(await page.getByRole('button', { name: '取消', exact: true }).isDisabled()).toBe(true)
    await page.waitForFunction('typeof window.finishWorkspace === "function"')
    expect(await page.evaluate<number>('window.createCalls')).toBe(1)
    await page.evaluate('window.finishWorkspace()')
    await page.getByRole('button', { name: '与 异步建仓项目 的 Owner 对话', exact: true }).waitFor()
    expect(browserErrors).toEqual([])
  } catch (error) {
    throw new Error(`项目页面未达到预期：${browserErrors.join('\n')}\n${await page.locator('body').innerText()}`, { cause: error })
  } finally { await browser.close(); server.stop(true) }
}, 30000)

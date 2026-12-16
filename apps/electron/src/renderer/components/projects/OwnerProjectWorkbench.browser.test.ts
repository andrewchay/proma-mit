import { afterAll, beforeAll, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, type Browser, type Page } from '@playwright/test'
import { build } from 'esbuild'

const root = resolve(import.meta.dir, '../../../../../..')
const renderer = join(root, 'apps/electron/src/renderer')
const directory = mkdtempSync(join(tmpdir(), 'owner-workbench-browser-'))
const script = join(directory, 'portfolio.js')
const stylesheet = join(directory, 'style.css')
const pagePath = join(directory, 'index.html')
let browser: Browser | undefined
let page: Page
afterAll(async () => {
  try { await browser?.close() }
  finally { rmSync(directory, { recursive: true, force: true }) }
})

beforeAll(async () => {
  const entry = join(directory, 'portfolio.tsx')
  writeFileSync(entry, `
import React from 'react';import {createRoot} from 'react-dom/client';
import {ProjectView} from ${JSON.stringify(join(renderer, 'components/projects/ProjectView.tsx'))};
const count=Number(new URLSearchParams(location.search).get('count')), stamp=1760000000000;
const projects=Array.from({length:count},(_,i)=>({id:String(i),title:'项目 '+(i+1),description:'项目目标 '+(i+1),status:i===6?'completed':'planning',createdAt:stamp,updatedAt:stamp}));
const reads=new Map();
let inFlight=0, peak=0;
const task=(id,title,responsibility,state='open')=>({id,title,state,statusLabel:state==='completed'?'已完成':'待处理',responsibility,updatedAt:stamp});
const snapshot=projectId=>{
  const i=Number(projectId);
  const schedule={projectId,state:['waiting','running','waiting','ready','paused','waiting'][i]||'no_grant',reason:'',reservedCostMicros:0,committedCostMicros:0,runReservations:0};
  const runs=i===1?[{id:'live',taskId:'t',title:'正在整理资料',state:'running',updatedAt:stamp}]:i===2?[{id:'failed',taskId:'t',title:'接口验证',state:'failed',error:'服务连接失败',updatedAt:stamp}]:[];
  const decisions=i===0?[{id:'budget',title:'确认继续使用预算（50%）'},{id:'scope',title:'确认新的交付范围'}]:[];
  if(i===3) schedule.nextAction='execute';
  return {projectId,schedule,tasks:[task('own','Owner 自主待办','owner'),task('human','人员业务任务','human'),task('done','已完成业务任务','owner','completed')],
    decisions,runs,followUp:i===0?{id:'waiting-receipt',check:'核对验收回执',dueAt:stamp,state:'scheduled',waitsForExecution:true}:undefined,planChanges:i===0?[{version:2,state:'confirmed',reason:'调整研究路径',createdAt:stamp}]:[],
    delivery:i===5?'pending':undefined,budget:i===0?{scope:'project',committedMicros:500000,limitMicros:1000000}:undefined,errors:[]};
};
const api={
  listProjects:async()=>projects,
  getOwnerWorkbench:async({projectId,visit})=>{
    reads.set(projectId,(reads.get(projectId)||0)+1);
    peak=Math.max(peak,++inFlight);
    await new Promise(resolve=>setTimeout(resolve,15));
    --inFlight;
    if(projectId==='8')return {ok:false,error:{message:'读取状态失败'}};
    return {ok:true,value:{...snapshot(projectId),...(visit?{visit:{previousAt:stamp-1,through:stamp,changes:[{kind:'plan',id:'new-plan',title:'最近确认了方案 v2',createdAt:stamp}]}}:{})}};
  },
  archiveProject:async id=>Object.assign(projects.find(project=>project.id===id),{archivedAt:stamp}),
  restoreProject:async id=>Object.assign(projects.find(project=>project.id===id),{archivedAt:undefined}),
};
window.electronAPI={listChannels:async()=>[],listAgentWorkspaces:async()=>[],paa:{project:{
  ...api,getOwnerGoalDraft:async()=>({ok:true,value:null}),
  getOwnerRuntimeBinding:async()=>({ok:true,value:null}),
  getOwnerManagementDelegation:async()=>({ok:true,value:{delegation:null,state:'none',usedRequests:0,reservedCostMicros:0}})
},projectWorkspace:{listByProject:async()=>[]},agentEmployees:{list:async()=>[]}}};
window.fixture={peak:()=>peak,readCount:()=>reads.size};
createRoot(document.getElementById('root')).render(<>
  <div id="workbench-shell" className="relative z-[60] h-screen"><ProjectView/></div>
  <div id="shell-resize-handle" className="absolute inset-y-0 left-0 z-[70] w-2"/>
</>);
`)
  await build({ entryPoints: [entry], outfile: script, bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.mp3': 'dataurl', '.png': 'dataurl' }, absWorkingDir: root, nodePaths: [join(root, 'node_modules'), join(root, 'apps/electron/node_modules')], alias: { '@': renderer }, logLevel: 'silent' })
  const inputCss = join(directory, 'input.css')
  writeFileSync(inputCss, '@tailwind base; @tailwind utilities;')
  execFileSync(process.execPath, [
    join(root, 'node_modules/tailwindcss/lib/cli.js'), '-i', inputCss, '-o', stylesheet,
    '-c', join(root, 'apps/electron/tailwind.config.js'), '--content',
    [entry, join(renderer, 'components/projects/*.tsx'), join(renderer, 'components/ui/sheet.tsx')].join(','),
  ], { cwd: root, stdio: 'pipe' })
  writeFileSync(pagePath, '<!doctype html><meta charset="utf-8"><div id="root"></div>')
  browser = await chromium.launch({ headless: true, args: process.platform === 'darwin' ? ['--single-process', '--no-zygote'] : [] })
  page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  page.setDefaultTimeout(5000)
}, 30000)

test.each([1, 10, 30])('Given %i 个项目 When 切换视图、筛选并打开项目 Then 工作台保留项目和决策上下文', async count => {
  const errors: string[] = []
  const recordError = (error: Error) => { errors.push(error.message) }
  page.on('pageerror', recordError)
  try {
    const pageUrl = pathToFileURL(pagePath)
    pageUrl.searchParams.set('count', String(count))
    await page.goto(pageUrl.href, { waitUntil: 'domcontentloaded' })
    await page.addStyleTag({ path: stylesheet })
    await page.addScriptTag({ path: script })
    const list = page.getByRole('region', { name: '我的项目', exact: true })
    const all = list.getByRole('article')
    await page.getByRole('region', { name: '需要你决策' }).getByRole('button', { name: /确认继续使用预算/ }).waitFor()
    expect(await all.count()).toBe(count)
    await page.waitForFunction(expected => (window as unknown as { fixture: { readCount(): number } }).fixture.readCount() === expected, count)
    expect(await page.evaluate<number>('window.fixture.peak()')).toBeLessThanOrEqual(6)
    const initialView = count === 1 ? '卡片视图' : '紧凑列表'
    expect(await page.getByRole('button', { name: initialView, exact: true }).getAttribute('aria-pressed')).toBe('true')
    await page.getByRole('button', { name: count === 1 ? '紧凑列表' : '卡片视图', exact: true }).click()
    expect(await all.count()).toBe(count)

    const first = all.filter({ has: page.getByRole('button', { name: '项目 1', exact: true }) })
    expect(await first.innerText()).toContain('1/3 · 33%')
    expect(await first.innerText()).toContain('50%')
    await first.getByRole('button', { name: '等待运行结果 · 核对验收回执', exact: true }).waitFor()
    expect(await first.locator('time[datetime]').getAttribute('datetime')).toBe(new Date(1760000000000).toISOString())
    await first.getByRole('button', { name: '项目 1', exact: true }).click()
    const details = page.getByRole('dialog', { name: '项目 1 项目详情' })
    // 无障碍树可以读到被工作台覆盖的抽屉，因此需检查实际绘制层级。
    const panelLayers = await details.evaluate(dialog => {
      const layer = (element: Element) => Number(getComputedStyle(element).zIndex)
      return {
        content: layer(dialog),
        overlay: layer(dialog.previousElementSibling!),
        shell: layer(document.getElementById('workbench-shell')!),
        resizeHandle: layer(document.getElementById('shell-resize-handle')!),
      }
    })
    const highestShellLayer = Math.max(panelLayers.shell, panelLayers.resizeHandle)
    expect(panelLayers.overlay).toBeGreaterThan(highestShellLayer)
    expect(panelLayers.content).toBeGreaterThanOrEqual(panelLayers.overlay)
    await details.getByRole('heading', { name: 'Owner 执行待办' }).waitFor()
    await details.getByRole('button', { name: /人员业务任务/ }).waitFor()
    await details.getByRole('heading', { name: '自上次查看后的变化' }).waitFor()
    await details.getByRole('button', { name: '最近确认了方案 v2', exact: true }).click()
    await details.getByText('调整研究路径').waitFor()
    await page.keyboard.press('Escape')
    await details.waitFor({ state: 'hidden' })
    await first.getByRole('button', { name: '等待运行结果 · 核对验收回执', exact: true }).click()
    const goal = details.getByRole('textbox', { name: '希望达成的目标' })
    await goal.click()
    expect(await goal.evaluate(element => document.activeElement === element)).toBe(true)
    await details.getByRole('button', { name: 'Close', exact: true }).click()
    await details.waitFor({ state: 'hidden' })
    if (count > 1) {
      const status = page.getByLabel('项目状态筛选')
      await status.selectOption('blocked')
      await list.getByText('服务连接失败', { exact: true }).waitFor()
      expect(await all.count()).toBe(1)
      await status.selectOption('all')
      await all.filter({ has: page.getByRole('button', { name: '项目 4', exact: true }) }).getByText('待执行', { exact: true }).waitFor()
      await all.filter({ has: page.getByRole('button', { name: '项目 6', exact: true }) }).getByText('待验收', { exact: true }).waitFor()
      await list.getByText('读取状态失败', { exact: true }).waitFor()
    }
    await page.getByLabel('项目 1 的项目操作').click()
    await page.getByRole('button', { name: '归档项目 项目 1', exact: true }).click()
    await page.getByRole('button', { name: '已归档（1）', exact: true }).click()
    const archived = page.getByRole('article', { name: '项目 1', exact: true })
    await archived.getByText('已归档', { exact: true }).waitFor()
    await archived.getByLabel('项目 1 的项目操作').click()
    await archived.getByRole('button', { name: '恢复项目 项目 1', exact: true }).click()
    await page.getByText('没有归档项目', { exact: true }).waitFor()
    await page.getByRole('button', { name: '返回活跃项目', exact: true }).click()
    expect(await all.count()).toBe(count)
    expect(errors).toEqual([])
  } finally { page.off('pageerror', recordError) }
}, 30000)

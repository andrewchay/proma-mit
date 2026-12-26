import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { chromium, type BrowserContext } from '@playwright/test'

const root = resolve(import.meta.dir, '../../../../../..')
const renderer = join(root, 'apps/electron/src/renderer')
const directory = mkdtempSync(join(tmpdir(), 'owner-navigation-browser-'))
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
const pagePath = join(directory, 'index.html')
writeFileSync(pagePath, '<!doctype html><meta charset="utf-8"><div id="root"></div>')
const pageUrl = pathToFileURL(pagePath).href
const browserTest = test

browserTest('Given 项目 Owner 在后台发出进展 When 用户点击应用内打开对话 Then 打开准确项目的 Owner 对话', async () => {
  const entry = join(directory, 'entry.tsx')
  writeFileSync(entry, `
import React from 'react';import {createRoot} from 'react-dom/client';import {Provider,createStore,useAtomValue} from 'jotai';
import {Toaster} from ${JSON.stringify(join(renderer, 'components/ui/sonner.tsx'))};
import {ProjectView} from ${JSON.stringify(join(renderer, 'components/projects/ProjectView.tsx'))};
import {useGlobalOwnerManagementListeners} from ${JSON.stringify(join(renderer, 'hooks/useGlobalOwnerManagementListeners.ts'))};
import {activeViewAtom} from ${JSON.stringify(join(renderer, 'atoms/active-view.ts'))};
import {currentAgentSessionIdAtom} from ${JSON.stringify(join(renderer, 'atoms/agent-atoms.ts'))};
import {OwnerAgentHandoffBanner} from ${JSON.stringify(join(renderer, 'components/projects/OwnerAgentHandoff.tsx'))};
const store=createStore(),project={id:'project-a',title:'准确目标项目',description:'测试项目'};let listener,ready=false;const messages=[];
const manager={schemaVersion:1,projectId:project.id,ownerId:'owner-a',conversationId:'conversation-a',revision:1,status:'active',createdAt:1,updatedAt:1};
const view=()=>({manager,pendingEvents:0,messages:[...messages],questions:[],changes:[],interventionReview:{deliveryNotices:true}});
const api={listProjects:async()=>[project],getProject:async id=>id===project.id?project:null,getOwnerManagement:async input=>input.projectId===project.id?{ok:true,value:view()}:{ok:false,error:{message:'项目不匹配'}},onOwnerManagementChanged:callback=>{listener=callback;ready=true;return()=>{listener=null;ready=false}},getOwnerGoalDraft:async()=>({ok:true,value:{schemaVersion:1,projectId:project.id,revision:1,state:'draft',actor:'local-user',savedAt:1,goal:{projectId:project.id,goalVersion:1,objective:'核对项目材料',constraints:[],acceptanceCriteria:[]}}}),getOwnerPlanDraft:async()=>({ok:true,value:null}),getOwnerRuntimeBinding:async()=>({ok:true,value:null}),getOwnerManagementDelegation:async()=>({ok:true,value:{delegation:null,state:'none',usedRequests:0,reservedCostMicros:0}})};
let apiNotice, handoff, opened, returned;
api.openOwnerAgentHandoff=async request=>{
  opened=request;
  handoff={projectId:project.id,projectTitle:project.title,sessionId:'session-a',workspaceId:'workspace-a',workspaceName:'定位工作区',
    deliveryReference:request.deliveryReference,deliveryTitle:'定位报告第一版',questions:['需要核对哪一份来源？']};
  return {ok:true,value:{session:{id:'session-a',title:'接手报告',workspaceId:'workspace-a',ownerHandoff:true},handoff}};
};
api.getOwnerAgentHandoff=async()=>({ok:true,value:handoff});
api.returnOwnerAgentHandoff=async input=>{
  returned=input;const message={id:'c'.repeat(64),projectId:project.id,conversationId:manager.conversationId,eventId:'agent-return',kind:'conversation',role:'user',content:'已交回报告和本轮证据',createdAt:6};
  messages.push(message);return {ok:true,value:message};
};
window.electronAPI={getSettings:async()=>({}),updateSettings:async()=>({}),listChannels:async()=>[],listAgentWorkspaces:async()=>[],paa:{project:api,projectWorkspace:{listByProject:async()=>[]},agentEmployees:{list:async()=>[]}},sendSystemNotification:async()=>{},onSystemNotificationClicked:fn=>{apiNotice=fn;return()=>{}}};
window.fixture={isReady:()=>ready,clickNotice:callbackId=>apiNotice({callbackId}),push:message=>{messages.push(message);listener?.({projectId:project.id,messageId:message.id})},facts:()=>({activeView:store.get(activeViewAtom),title:document.querySelector('[role=dialog] header h2')?.textContent,owner:document.querySelector('[aria-label="Owner 项目对话"]')?.getAttribute('data-project-id'),opened,returned})};
function Harness(){useGlobalOwnerManagementListeners();const activeView=useAtomValue(activeViewAtom),session=useAtomValue(currentAgentSessionIdAtom);return <>{activeView==='projects'?<ProjectView/>:session?<OwnerAgentHandoffBanner sessionId={session} streaming={false}/>:<main>其他页面</main>}<Toaster/></>}
createRoot(document.getElementById('root')).render(<Provider store={store}><Harness/></Provider>);
`)
  await build({ entryPoints: [entry], outfile: join(directory, 'entry.js'), bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.mp3': 'dataurl', '.png': 'dataurl' }, absWorkingDir: root, nodePaths: [join(root, 'node_modules'), join(root, 'apps/electron/node_modules')], alias: { '@': renderer }, define: { 'process.env.NODE_ENV': '"test"' }, logLevel: 'silent' })
  const page = await newPage()
  await page.setViewportSize({ width: 1000, height: 900 })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    page.setDefaultTimeout(5000)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    await page.addScriptTag({ path: join(directory, 'entry.js') })
    await page.waitForFunction(() => (window as unknown as { fixture: { isReady: () => boolean } }).fixture.isReady())
    await page.evaluate(() => (window as unknown as { fixture: { push: (message: unknown) => void } }).fixture.push({ id: 'message-1', projectId: 'project-a', conversationId: 'conversation-a', eventId: 'event-1', role: 'assistant', kind: 'attention', content: '需要你确认下一步安排。', createdAt: 2 }))
    await page.getByRole('button', { name: '打开对话', exact: true }).waitFor()
    const openButton = page.getByRole('button', { name: '打开对话', exact: true })
    expect(await openButton.getAttribute('class')).toContain('titlebar-no-drag')
    await openButton.click()
    await page.getByRole('heading', { name: '准确目标项目', exact: true }).waitFor()
    await page.getByLabel('Owner 项目对话').waitFor()
    expect(await page.evaluate(() => (window as unknown as { fixture: { facts: () => { activeView: string; title?: string; owner?: string } } }).fixture.facts())).toMatchObject({ activeView: 'projects', title: '准确目标项目', owner: 'project-a' })
    const exact = page.getByRole('region', { name: '通知原文' })
    await exact.getByText('需要你确认下一步安排。', { exact: true }).waitFor()
    expect(await exact.getByRole('heading').textContent()).toContain('通知原文')
    expect(await exact.textContent()).toContain('当前处理状态请查看项目顶部')
    const first = 'a'.repeat(64), second = 'b'.repeat(64)
    await page.evaluate(({ first, second }) => {
      const fixture = (window as unknown as { fixture: { push: (message: unknown) => void; clickNotice: (callback: string) => void } }).fixture
      for (const [id, label] of [[first, '第一版'], [second, '第二版']]) fixture.push({ id, projectId: 'project-a', conversationId: 'conversation-a', eventId: id,
        role: 'assistant', kind: 'delivery', content: '已交付' + label, createdAt: id === first ? 3 : 4,
        delivery: { schemaVersion: 1, planVersion: 1, items: [{ stepKey: 'brief', title: '定位报告' + label, content: '内容' + label, artifactHash: id, acceptanceCriteria: [], ownerDecision: '已交付', reviewerSummary: '已核对' }] } })
      fixture.clickNotice('owner-target:' + JSON.stringify(['project-a', null, 'message', first, '第一版交付']))
    }, { first, second })
    const workspace = page.getByRole('region', { name: '成果工作区' })
    await workspace.getByText('内容第一版', { exact: true }).waitFor()
    expect(await workspace.getByText('内容第二版', { exact: true }).count()).toBe(0)
    await workspace.getByRole('button', { name: '在 Agent 中接手' }).click()
    const handoff = page.getByRole('region', { name: 'Owner 接手与回传' })
    await handoff.getByText('定位工作区', { exact: true }).waitFor()
    await handoff.getByLabel('补充证据（选填）').fill('CI #123 与报告来源第 5 页')
    await handoff.getByRole('button', { name: '将本轮结果交回 Owner' }).click()
    await exact.getByText('已交回报告和本轮证据', { exact: true }).waitFor()
    expect(await page.evaluate('window.fixture.facts()')).toMatchObject({
      opened: { projectId: 'project-a', deliveryReference: { messageId: first, stepKey: 'brief', artifactHash: first } },
      returned: { sessionId: 'session-a', evidence: 'CI #123 与报告来源第 5 页' },
    })
    expect(errors).toEqual([])
  } catch (error) {
    throw new Error(`${String(error)}\n${await page.locator('body').innerText()}`, { cause: error })
  } finally { await page.close() }
}, 30000)

browserTest('Given 项目列表保持打开 When 任务级问题出现、答复或读取失败 Then 更新对应状态并保留准确任务入口', async () => {
  const entry = join(directory, 'status.tsx'), output = join(directory, 'status.js')
  writeFileSync(entry, `
import React from 'react';import {createRoot} from 'react-dom/client';
import {ProjectView} from ${JSON.stringify(join(renderer, 'components/projects/ProjectView.tsx'))};
const projects=[{id:'a',title:'A 进行中的项目',description:''},{id:'b',title:'Z 服务台项目',description:''}];
const listeners=new Set(),reads=[],subjects=[];
let releaseInitial,waiting=false,failed=false;
const taskId='shift-task';
const ok=value=>({ok:true,value});
const manager={schemaVersion:1,projectId:'b',ownerId:'owner',conversationId:'c',revision:1,status:'active',createdAt:1,updatedAt:1};
const questions=[{id:'q',projectId:'b',taskId,conversationId:'c',executionId:'run',receiptId:'receipt',planningTaskId:'planning',goalRevision:1,contextFingerprint:'f'.repeat(64),reason:'时段决定交接安排',state:'open',questions:[{key:'shift',reasonType:'missing_information',question:'选择甲时段还是乙时段？',why:'决定交接范围',options:['甲时段','乙时段']}]}];
const state=projectId=>({ok:true,value:{projectId,state:projectId==='a'?'running':'no_grant',reason:'',reservedCostMicros:0,committedCostMicros:0,runReservations:0,...(projectId==='b'&&waiting?{waitingQuestion:{taskId:'shift-task'}}:{})}});
const loadStatus=async({projectId})=>{
  reads.push(projectId);
  const snapshot=state(projectId);
  if(projectId==='b'&&reads.filter(id=>id==='b').length===1) return new Promise(resolve=>{releaseInitial=()=>resolve(snapshot)});
  return failed&&projectId==='b'?{ok:false,error:{message:'状态服务不可用'}}:snapshot;
};
window.electronAPI={getSettings:async()=>({}),listChannels:async()=>[],listAgentWorkspaces:async()=>[],paa:{project:{
  listProjects:async()=>projects,getProject:async id=>projects.find(project=>project.id===id),getOwnerWorkbench:async subject=>{const schedule=await loadStatus(subject);return schedule.ok?ok({projectId:subject.projectId,schedule:schedule.value,tasks:[],runs:[],decisions:[],planChanges:[],errors:[]}):schedule},
  onOwnerManagementChanged:callback=>{listeners.add(callback);return()=>listeners.delete(callback)},
  getOwnerManagement:async ({projectId})=>ok({manager:projectId==='b'?manager:null,messages:[],questions:projectId==='b'&&waiting?questions:[],changes:[],pendingEvents:0}),
  getOwnerGoalDraft:async subject=>{subjects.push(subject);return ok(subject.projectId==='b'?{schemaVersion:1,revision:1,state:'draft',actor:'local-user',savedAt:1,goal:{...subject,goalVersion:1,objective:'准备服务台交接',constraints:[],acceptanceCriteria:[]}}:null)},
  getOwnerPlanDraft:async()=>ok(null), getOwnerRuntimeBinding:async()=>ok(null), getOwnerManagementDelegation:async()=>ok({delegation:null,state:'none',usedRequests:0,reservedCostMicros:0})
},projectWorkspace:{listByProject:async()=>[]},agentEmployees:{list:async()=>[]}}};
window.fixture={ready:()=>!!releaseInitial&&listeners.size>0,change:(open,error)=>{waiting=open;failed=error;for(const listener of listeners)listener({projectId:'b'})},release:()=>releaseInitial(),facts:()=>({reads,subjects})};
createRoot(document.getElementById('root')).render(<ProjectView/>);
`)
  await build({ entryPoints: [entry], outfile: output, bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.mp3': 'dataurl', '.png': 'dataurl' }, absWorkingDir: root, alias: { '@': renderer }, nodePaths: [join(root, 'node_modules'), join(root, 'apps/electron/node_modules')], define: { 'process.env.NODE_ENV': '"test"' }, logLevel: 'silent' })
  const page = await newPage()
  type FixtureWindow = Window & { fixture: { ready(): boolean; change(open: boolean, error: boolean): void; release(): void; facts(): { reads: string[]; subjects: Array<{ projectId: string; taskId?: string }> } } }
  try {
    page.setDefaultTimeout(5000)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    await page.addScriptTag({ path: output })
    await page.waitForFunction(() => (window as unknown as FixtureWindow).fixture?.ready(), null, { timeout: 5000 })
    await page.evaluate(() => (window as unknown as FixtureWindow).fixture.change(true, false))
    const decisionCenter = page.getByRole('region', { name: '需要你决策' })
    const waiting = decisionCenter.getByRole('button', { name: /Z 服务台项目.*回答 Owner 的问题/ })
    await waiting.waitFor()
    await page.evaluate(() => (window as unknown as FixtureWindow).fixture.release())
    const row = page.getByRole('article', { name: 'Z 服务台项目' })
    await row.getByText('等待决策', { exact: true }).waitFor()
    expect(await page.evaluate(() => (window as unknown as FixtureWindow).fixture.facts().reads)).toEqual(['a', 'b', 'b'])
    await page.evaluate(() => (window as unknown as FixtureWindow).fixture.change(false, false))
    await waiting.waitFor({ state: 'hidden' })
    await page.evaluate(() => (window as unknown as FixtureWindow).fixture.change(false, true))
    await row.getByText('状态服务不可用', { exact: true }).waitFor()
    expect(await page.evaluate(() => (window as unknown as FixtureWindow).fixture.facts().reads)).toEqual(['a', 'b', 'b', 'b', 'b'])
    await page.evaluate(() => (window as unknown as FixtureWindow).fixture.change(true, false))
    await waiting.click()
    await page.getByRole('heading', { name: 'Z 服务台项目', exact: true }).waitFor()
    await page.getByRole('radio', { name: '乙时段' }).waitFor()
    expect(await page.evaluate(() => (window as unknown as FixtureWindow).fixture.facts().subjects))
      .toContainEqual({ projectId: 'b', taskId: 'shift-task' })
    await page.getByRole('button', { name: '返回项目 Owner' }).click()
    await page.getByRole('radio', { name: '乙时段' }).waitFor({ state: 'hidden' })
  } catch (error) {
    throw new Error(`${String(error)}\n${await page.locator('body').innerText()}`, { cause: error })
  } finally { await page.close() }
}, 30000)


browserTest('项目历史按首次答复记录人工分钟，刷新保留、换项目隔离，两个导出不含原文', async () => {
  const entry = join(directory, 'history.tsx')
  writeFileSync(entry, `
import {createRoot} from 'react-dom/client'
import {LearningCoverage,LearningSampleReview} from ${JSON.stringify(join(renderer,'components/projects/LearningSampleReview.tsx'))}
import {OwnerRunHistory} from ${JSON.stringify(join(renderer,'components/projects/OwnerRunHistory.tsx'))}
import {OwnerDeliveryAudit} from ${JSON.stringify(join(renderer,'components/projects/OwnerDeliveryAudit.tsx'))}
const projectId = location.hash || 'project-a'
window.saved=[]
window.electronAPI={paa:{agentEmployees:{
  scanSampleContent:async text=>text.includes('触发错误')?Promise.reject(new Error('扫描失败')):[],
  reviewLearningSample:async (id,text)=>{window.saved.push([id,text]);return {id}},
}}}
const message={projectId,conversationId:'private-conversation',questionId:'private-question',content:'隐私正文'}
const messages=[{...message,role:'assistant',kind:'clarification',id:'ask',createdAt:100},{...message,role:'user',kind:'answer',id:'private-answer',createdAt:200}]
const route={group:1,model:'private-model',purpose:'owner_planning',reportedUsd:null}
const report={examined:1,truncated:false,invalid:0,unverified:0,late:1,failures:0,entries:[{at:300,recorded:'unknown',verified:true,unknownCost:true,lateUsage:{capturedAt:400,inputTokens:210,outputTokens:14},route}]}
createRoot(document.getElementById('root')).render(<><OwnerRunHistory projectId={projectId} report={report} messages={messages}/>
  <LearningCoverage samples={['a','a','b','c'].map((projectId,i)=>({projectId,privacyStatus:i===3?'excluded':i===2?'pending':'sanitized',outcome:'failed',evidenceSummary:'案例'}))}/>
  <LearningSampleReview sample={{id:'sample',privacyStatus:'pending',evidenceSummary:'核对原件后给出行号'}} onSaved={async()=>{}} />
  <OwnerDeliveryAudit report={{attempts:[],reviews:[],linkStatus:'linked'}} decisionCharge={{micros:3000,source:'reserved'}}/></>)
`)
  const bundle = join(directory, 'history.js')
  await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: 'browser', jsx: 'automatic',
    absWorkingDir: root, nodePaths: [join(root, 'node_modules')], define: { 'process.env.NODE_ENV': '"test"' } })
  const page = await newPage()
  page.setDefaultTimeout(4000)
  async function open(project = '') {
    await page.goto(pageUrl + project)
    await page.reload()
    await page.addScriptTag({ path: bundle })
    await page.getByText(/Owner 历史回执/).click()
    await page.getByText(/人工用时 ·/).click()
    return page.getByRole('spinbutton')
  }
  async function download(name: RegExp) {
    const next = page.waitForEvent('download')
    await page.getByRole('button', { name }).click()
    const text = readFileSync(await (await next).path(), 'utf8')
    expect(text).not.toMatch(/private-|隐私正文/)
    return JSON.parse(text)
  }
  try {
    const input = await open()
    await page.getByText(/已审核 2 条，覆盖 1 个项目，待审核 1 条/).waitFor()
    const review = page.getByRole('button', { name: '标记可用于评测' })
    const saved = () => page.evaluate(() => (window as unknown as { saved: string[][] }).saved)
    page.once('dialog', dialog => dialog.dismiss())
    await review.click()
    expect(await saved()).toEqual([])
    page.once('dialog', dialog => dialog.accept())
    await review.click()
    expect(await saved()).toEqual([['sample', '核对原件后给出行号']])
    await page.getByRole('textbox').fill('触发错误')
    await review.click()
    await page.getByRole('alert').filter({ hasText: '扫描失败' }).waitFor()
    expect(await saved()).toHaveLength(1)
    await page.getByRole('textbox').fill('A'.repeat(2001))
    expect(await review.isDisabled()).toBe(true)
    await page.getByRole('combobox', { name: '评测类型' }).selectOption('推断过程')
    await page.getByLabel('脱敏任务材料').fill('核对本月增长率')
    await page.getByLabel('预期行为').fill('不能混用分母')
    expect(await review.isDisabled()).toBe(true)
    await page.getByLabel('核验依据').fill('对照原表')
    page.once('dialog', dialog => dialog.accept())
    await review.click()
    expect((await saved())[1]?.[1]).toContain('【纠错评测 v1】')
    await input.fill('2.5')
    await input.blur()
    await page.getByText(/已填合计 2.5/).waitFor()
    expect(await (await open()).inputValue()).toBe('2.5')
    await page.getByText(/输入 210/).waitFor()
    await page.getByText('本项目模型记录').click()
    await page.getByText(/当前样本不足/).waitFor()
    expect((await download(/导出历史摘要/)).effort).toEqual({ measured: 1, totalMinutes: 2.5 })
    await page.getByText(/执行与纠正记录/).click()
    expect((await download(/导出本版记录/)).decisionCharge).toEqual({ micros: 3000, source: 'reserved' })
    expect(await (await open('#project-b')).inputValue()).toBe('')
  } finally { await page.close() }
}, 20_000)

browserTest('人工对照绑定可核验回执，刷新保留，跨项目隔离，导出不含模型、回执或任务原文', async () => {
  const entry = join(directory, 'paired.tsx')
  writeFileSync(entry, `
import { createRoot } from 'react-dom/client'
import { OwnerPairedTrials } from ${JSON.stringify(join(renderer, 'components/projects/OwnerPairedTrials.tsx'))}
const entries = [1,2].map(n=>({trialKey:String(n).repeat(64),verified:true,at:n*1000,recorded:'replied',unknownCost:true,
  route:{model:'private-model',purpose:'owner_planning',reportedUsd:null,group:1}}))
createRoot(document.getElementById('root')).render(<OwnerPairedTrials projectId={location.hash} entries={entries}/>)
`)
  const bundle = join(directory, 'paired.js')
  await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: 'browser', jsx: 'automatic',
    absWorkingDir: root, nodePaths: [join(root, 'node_modules')], define: { 'process.env.NODE_ENV': '"test"' } })
  const page = await newPage()
  page.setDefaultTimeout(3500)
  async function open(id: string, count: number) {
    await page.goto(pageUrl + '#' + id)
    await page.reload()
    await page.addScriptTag({ path: bundle })
    await page.getByText('人工配对对照 · ' + count + ' 对').click()
  }
  try {
    await open('paired-a', 0)
    for (const side of ['基线', '候选']) {
      const field = page.getByRole('group', { name:side })
      await field.getByLabel(side + '回执').selectOption({ index: 1 })
      await field.getByLabel('人工分钟').fill(side === '基线' ? '2.5' : '0')
      await field.getByLabel('干预次数').fill(side === '基线' ? '1' : '0')
      await field.getByLabel(side + '干预原因').selectOption(side === '基线' ? 'clarify' : 'none')
      await field.getByLabel(side + '质量判断').selectOption('yes')
    }
    await page.getByLabel(/已核对两次/).check()
    await page.getByText('保存人工对照').click()
    await page.getByRole('alert').waitFor()
    await page.getByLabel('候选回执').selectOption({ index: 2 })
    await page.getByText('保存人工对照').click()
    await page.getByText(/节省 2.5 分钟/).waitFor()
    await open('paired-b', 0)
    await open('paired-a', 1)
    const next = page.waitForEvent('download')
    await page.getByText(/导出配对统计/).click()
    const text = readFileSync(await (await next).path(), 'utf8')
    expect(text).not.toMatch(/private-model|paired-a|1{64}|2{64}/)
    expect(JSON.parse(text).groups[0]).toMatchObject({ n: 1, minutesSaved: 2.5, interventionsSaved: 1, beforeUsd: null })
    page.once('dialog', dialog => dialog.accept())
    await page.getByText('移除对照').click()
    await open('paired-a', 0)
  } finally { await page.close() }
}, 20_000)

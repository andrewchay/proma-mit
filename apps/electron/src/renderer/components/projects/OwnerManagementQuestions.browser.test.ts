import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from '@playwright/test'
const root = resolve(import.meta.dir, '../../../../../..')
const renderer = join(root, 'apps/electron/src/renderer')
const directory = mkdtempSync(join(tmpdir(), 'owner-question-browser-'))
afterAll(() => rmSync(directory, { recursive: true, force: true }))
const browserTest = existsSync(chromium.executablePath()) ? test : test.skip
// 这些测试使用合成页面，不需要 macOS 为独立 Chromium 子进程登记 Mach 服务。
const launchBrowser = () => chromium.launch({ headless: true, args: process.platform === 'darwin' ? ['--single-process', '--no-zygote'] : [] })
browserTest('Given 启动时已有Owner问题 When 恢复提醒、重复推送并答复丢回包后重试 Then 保留输入、同请求幂等且不显示旧问题', async () => {
  writeFileSync(join(directory, 'entry.tsx'), `
import React from 'react';import {createRoot} from 'react-dom/client';import {Provider,createStore} from 'jotai';import {Toaster} from 'sonner';
import {OwnerManagementQuestions} from ${JSON.stringify(join(renderer, 'components/projects/OwnerManagementQuestions.tsx'))};
import {useGlobalOwnerManagementListeners} from ${JSON.stringify(join(renderer, 'hooks/useGlobalOwnerManagementListeners.ts'))};
import {ownerConversationNavigationAtom} from ${JSON.stringify(join(renderer, 'atoms/project-owner-management-atoms.ts'))};
import {activeViewAtom} from ${JSON.stringify(join(renderer, 'atoms/active-view.ts'))};
import {notificationsEnabledAtom} from ${JSON.stringify(join(renderer, 'atoms/notifications.ts'))};
const store=createStore();store.set(notificationsEnabledAtom,true);
let listener,requests=[];const goal={schemaVersion:1,revision:2,state:'draft',actor:'local-user',savedAt:2,goal:{projectId:'p',goalVersion:2,objective:'产品定位',constraints:['受众为现有用户'],acceptanceCriteria:[]}};
const view={manager:{schemaVersion:1,projectId:'p',ownerId:'owner',conversationId:'conversation',revision:1,status:'active',createdAt:1,updatedAt:1},pendingEvents:0,messages:[{id:'message',projectId:'p',conversationId:'conversation',eventId:'e',role:'assistant',kind:'clarification',questionId:'q',content:'需要确认受众',createdAt:1}],questions:[{id:'q',projectId:'p',conversationId:'conversation',executionId:'run',receiptId:'receipt',planningTaskId:'planning',goalRevision:1,contextFingerprint:'f'.repeat(64),reason:'受众决定方案取舍',state:'open',questions:[{key:'audience',reasonType:'missing_information',question:'主要服务谁？',why:'决定定位范围',options:['新用户','现有用户'],recommended:'现有用户'},{key:'source',reasonType:'missing_information',question:'请补充基点论文。',why:'分析需要原文',options:['我会在下一条消息粘贴论文标题与摘要','提供论文链接']}]}]};
window.electronAPI={sendSystemNotification:async()=>{},onSystemNotificationClicked:()=>()=>{},paa:{project:{
listProjects:async()=>[{id:'p'}],getOwnerManagement:async()=>({ok:true,value:structuredClone(view)}),onOwnerManagementChanged:cb=>{listener=cb;return()=>{listener=null}},
answerOwnerManagementQuestion:async input=>{requests.push(input);view.questions[0].state='answered';if(requests.length===1)throw Error('回包丢失，输入已保留');return {ok:true,value:goal}},
getOwnerGoalDraft:async()=>({ok:true,value:goal}),getOwnerPlanningContext:async()=>({ok:true,value:{goal,fingerprint:'next',sources:{project:{id:'p',title:'项目',description:''},roles:[]}}}),getOwnerPlanDraft:async()=>({ok:true,value:null}),listOwnerPlanHistory:async()=>({ok:true,value:[]})
}}};
window.fixture={push:()=>listener?.({projectId:'p',messageId:'message'}),facts:()=>({requests,navigation:store.get(ownerConversationNavigationAtom),activeView:store.get(activeViewAtom)})};
function Harness(){useGlobalOwnerManagementListeners();return <><OwnerManagementQuestions projectId="p"/><Toaster/></>}
createRoot(document.getElementById('root')).render(<Provider store={store}><Harness/></Provider>);
`)
  await build({ entryPoints: [join(directory, 'entry.tsx')], outfile: join(directory, 'entry.js'), bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.mp3': 'dataurl' }, absWorkingDir: root, nodePaths: [join(root, 'node_modules'), join(root, 'apps/electron/node_modules')], alias: { '@': renderer }, define: { 'process.env.NODE_ENV': '"test"' }, logLevel: 'silent' })
  const browser = await launchBrowser()
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  await page.route('https://owner-test.invalid/**', route => route.request().url().endsWith('/entry.js')
    ? route.fulfill({ path: join(directory, 'entry.js'), contentType: 'application/javascript; charset=utf-8' })
    : route.fulfill({ body: '<div id="root"></div><script src="/entry.js"></script>', contentType: 'text/html; charset=utf-8' }))
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto('https://owner-test.invalid/')
    await page.getByRole('heading', { name: '有件事需要和你确认' }).waitFor()
    await page.getByRole('button', { name: '打开对话', exact: true }).waitFor()
    await page.evaluate('window.fixture.push()')
    expect(await page.getByRole('button', { name: '打开对话', exact: true }).count()).toBe(1)
    await page.getByRole('button', { name: '打开对话', exact: true }).click()
    expect(await page.evaluate<string>('window.fixture.facts().navigation.projectId')).toBe('p')
    expect(await page.evaluate<string>('window.fixture.facts().activeView')).toBe('projects')
    await page.getByRole('radio', { name: '现有用户', exact: true }).check()
    expect(await page.getByLabel('主要服务谁？', { exact: true }).inputValue()).toBe('现有用户')
    const sourceField = page.getByLabel('请补充基点论文。', { exact: true })
    const submit = page.getByRole('button', { name: '答复，让 Owner 继续', exact: true })
    expect(await page.getByRole('radio').count()).toBe(2)
    expect(await sourceField.getAttribute('placeholder')).toBe('填写实际资料正文、要点或可访问的链接')
    expect(await submit.isDisabled()).toBe(true)
    await sourceField.fill('标题：协作模型的分布外泛化。摘要：我们比较三种协作策略。')
    await page.getByRole('button', { name: '答复，让 Owner 继续', exact: true }).click()
    await page.getByRole('alert').filter({ hasText: '回包丢失' }).waitFor()
    expect(await page.getByLabel('主要服务谁？', { exact: true }).inputValue()).toBe('现有用户')
    await page.getByRole('button', { name: '答复，让 Owner 继续', exact: true }).click()
    await page.waitForFunction('window.fixture.facts().requests.length===2 && !document.querySelector("form")')
    expect(await page.evaluate<boolean>('window.fixture.facts().requests[0].requestId===window.fixture.facts().requests[1].requestId')).toBe(true)
    expect(await page.evaluate<string>('window.fixture.facts().requests[1].answers.source')).toContain('协作模型的分布外泛化')
    expect(await page.locator('body').evaluate(element => element.scrollWidth <= window.innerWidth)).toBe(true)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 30000)

browserTest('Given冻结接口检查 When用户提交一次性凭据 Then准确发送确认并立即清除输入', async () => {
  const entry = join(directory, 'endpoint-entry.tsx')
  const script = join(directory, 'endpoint-entry.js')
  writeFileSync(entry, `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {OwnerEndpointApprovalCard} from ${JSON.stringify(join(renderer, 'components/projects/OwnerEndpointApprovalCard.tsx'))};
import {OwnerRunAudit} from ${JSON.stringify(join(renderer, 'components/projects/OwnerRunAudit.tsx'))};
let submitted; let finish;
window.electronAPI={paa:{project:{approveOwnerEndpointCheck: input => {submitted=input;return new Promise(resolve=>{finish=resolve})}}}};
window.fixture={request:()=>submitted,finish:()=>finish({ok:true,value:true})};
createRoot(document.getElementById('root')).render(<><OwnerEndpointApprovalCard subject={{projectId:'p'}} approval={{
  taskId:'page',commandId:'run',validationId:'exact-version',snapshotHash:'a'.repeat(64),
  url:'https://rates.example.com/latest',auth:'bearer',checks:[{path:'rates.HKD',type:'positive_number'}]
}} onChanged={()=>document.body.dataset.refreshed='true'}/><OwnerRunAudit audit={{
  grantId:'grant',grantIssuedAt:1,grantExpiresAt:2,workspaceId:'workspace',sourceHash:'source',workers:[],controls:[],approvals:[],
  validations:[{id:'previous-version',kind:'endpoint',state:'failed',endpoint:{httpStatus:403,outcome:'request_failed',failedFields:[]}}]
}}/></>);
`)
  await build({ entryPoints: [entry], outfile: script, bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', absWorkingDir: root, nodePaths: [join(root, 'node_modules'), join(root, 'apps/electron/node_modules')], logLevel: 'silent' })
  const browser = await launchBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    await page.route('https://owner-test.invalid/**', route => route.request().url().endsWith('/entry.js')
      ? route.fulfill({ path: script, contentType: 'application/javascript; charset=utf-8' })
      : route.fulfill({ body: '<!doctype html><div id="root"></div><script src="/entry.js"></script>', contentType: 'text/html; charset=utf-8' }))
    await page.goto('https://owner-test.invalid/')
    const approval = page.getByRole('form', { name: '确认真实接口验证' })
    expect(await approval.getByText('GET https://rates.example.com/latest').textContent()).toContain('GET')
    const credential = approval.getByLabel('本次请求的 Bearer 令牌')
    expect(await credential.getAttribute('type')).toBe('password')
    await credential.fill('one-time-browser-test')
    await approval.getByRole('button', { name: '允许并验证' }).click()
    expect(await page.evaluate<{ projectId: string; validationId: string; credential: string }>('window.fixture.request()'))
      .toEqual({ projectId: 'p', validationId: 'exact-version', credential: 'one-time-browser-test' })
    expect(await credential.inputValue()).toBe('')
    expect(await approval.getByRole('button', { name: '正在本机验证…' }).isDisabled()).toBe(true)
    await page.evaluate('window.fixture.finish()')
    await page.waitForFunction("document.body.dataset.refreshed === 'true'")
    await page.getByText('运行证据', { exact: true }).click()
    expect(await page.getByText('HTTP 403 · 请求失败').isVisible()).toBe(true)
  } finally { await browser.close() }
}, 30000)

browserTest('Owner 日常进展保留在更新入口，待决事项才主动提醒并直达原对话', async () => {
  writeFileSync(join(directory, 'progress-entry.tsx'), `
import React from 'react';import {createRoot} from 'react-dom/client';import {Provider,createStore} from 'jotai';import {Toaster} from 'sonner';
import {useGlobalOwnerManagementListeners} from ${JSON.stringify(join(renderer, 'hooks/useGlobalOwnerManagementListeners.ts'))};
import {ownerConversationNavigationAtom,ownerConversationNoticesAtom,ownerAttentionAlertsAtom,loadOwnerManagementAtom} from ${JSON.stringify(join(renderer, 'atoms/project-owner-management-atoms.ts'))};
import {activeViewAtom} from ${JSON.stringify(join(renderer, 'atoms/active-view.ts'))};
import {notificationsEnabledAtom} from ${JSON.stringify(join(renderer, 'atoms/notifications.ts'))};
const store=createStore();store.set(notificationsEnabledAtom,true);let listener,desktopNotifications=0,reads=0,readGate=null,releaseRead=null,endpointId;const view={manager:{schemaVersion:1,projectId:'p',ownerId:'owner',conversationId:'conversation',revision:1,status:'active',createdAt:1,updatedAt:1},pendingEvents:0,messages:[],questions:[]};
window.electronAPI={sendSystemNotification:async()=>{desktopNotifications++},onSystemNotificationClicked:()=>()=>{},paa:{project:{listProjects:async()=>[],getOwnerManagement:async()=>{reads++;const snapshot=structuredClone(view);if(readGate){const gate=readGate;readGate=null;await gate}return {ok:true,value:snapshot}},getOwnerAutonomousScheduleStatus:async()=>({ok:true,value:{endpointApproval:endpointId?{validationId:endpointId}:undefined}}),onOwnerManagementChanged:cb=>{listener=cb;return()=>{listener=null}}}}};
window.fixture={subscribed:()=>Boolean(listener),raceAttention:message=>{view.messages.push(message);listener?.({projectId:'p',messageId:message.id});readGate=new Promise(resolve=>{releaseRead=resolve});void store.set(loadOwnerManagementAtom,'p')},releaseRead:()=>releaseRead?.(),disableNotifications:()=>store.set(notificationsEnabledAtom,false),push:message=>{if(message.id!=='not-persisted')view.messages.push(message);listener?.({projectId:'p',messageId:message.id})},pushInternal:message=>{if(message)view.messages.push(message);listener?.({projectId:'p'})},resetNavigation:()=>{store.set(activeViewAtom,'settings');store.set(ownerConversationNavigationAtom,{projectId:'other',at:Date.now()})},facts:()=>({navigation:store.get(ownerConversationNavigationAtom),activeView:store.get(activeViewAtom),notices:[...store.get(ownerConversationNoticesAtom)],alerts:[...store.get(ownerAttentionAlertsAtom)],desktopNotifications,reads})};
function Harness(){useGlobalOwnerManagementListeners();return <Toaster/>}createRoot(document.getElementById('root')).render(<Provider store={store}><Harness/></Provider>);
window.fixture.publishRework=(reports,reviewerCommandId)=>{view.reworkReports=reports;listener?.({projectId:'p',reviewerCommandId})};
window.fixture.publishEndpoint=(message,active)=>{endpointId=active;window.fixture.push(message)};
`)
  await build({ entryPoints: [join(directory, 'progress-entry.tsx')], outfile: join(directory, 'progress-entry.js'), bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.mp3': 'dataurl' }, absWorkingDir: root, nodePaths: [join(root, 'node_modules'), join(root, 'apps/electron/node_modules')], alias: { '@': renderer }, define: { 'process.env.NODE_ENV': '"test"' }, logLevel: 'silent' })
  const browser = await launchBrowser()
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(5000)
  await page.route('https://owner-test.invalid/**', route => route.request().url().endsWith('/entry.js')
    ? route.fulfill({ path: join(directory, 'progress-entry.js'), contentType: 'application/javascript; charset=utf-8' })
    : route.fulfill({ body: '<!doctype html><div id="root"></div><script src="/entry.js"></script>', contentType: 'text/html; charset=utf-8' }))
  try {
    await page.goto('https://owner-test.invalid/')
    await page.waitForFunction('window.fixture?.subscribed() === true')
    const routineProgress = { id: 'routine-1', projectId: 'p', conversationId: 'conversation', eventId: 'event-routine', role: 'assistant', kind: 'management_progress', content: '我正在按授权范围准备团队安排。', createdAt: 1 }
    await page.evaluate(message => (window as unknown as { fixture: { push: (value: unknown) => void } }).fixture.push(message), routineProgress)
    expect(await page.getByRole('button', { name: '打开对话', exact: true }).count()).toBe(0)
    expect(await page.evaluate<number>('window.fixture.facts().desktopNotifications')).toBe(0)
    const message = { id: 'progress-1', projectId: 'p', conversationId: 'conversation', eventId: 'event-1', role: 'assistant', kind: 'management_progress', content: '员工已完成第一步，我正在检查成果。', createdAt: 2 }
    await page.evaluate(message => (window as unknown as { fixture: { push: (value: unknown) => void } }).fixture.push(message), message)
    await page.waitForFunction(() => (window as unknown as { fixture: { facts: () => { notices: [string, { messageId: string }][] } } }).fixture.facts().notices[0]?.[1].messageId === 'progress-1')
    expect(await page.getByRole('button', { name: '打开对话', exact: true }).count()).toBe(0)
    expect(await page.evaluate<number>('window.fixture.facts().desktopNotifications')).toBe(0)
    const decision = { ...message, id: 'decision-1', kind: 'attention', content: '需要你决定下一步。' }
    await page.evaluate(message => (window as unknown as { fixture: { push: (value: unknown) => void } }).fixture.push(message), decision)
    await page.getByText('项目 Owner 发现需要留意的事项', { exact: true }).waitFor()
    await page.evaluate(message => (window as unknown as { fixture: { push: (value: unknown) => void } }).fixture.push(message), decision)
    expect(await page.getByText('项目 Owner 发现需要留意的事项', { exact: true }).count()).toBe(1)
    await page.getByRole('button', { name: '打开对话', exact: true }).click()
    expect(await page.evaluate<string>('window.fixture.facts().navigation.projectId')).toBe('p')
    expect(await page.evaluate<string>('window.fixture.facts().activeView')).toBe('projects')
    const delivery = { ...message, id: 'delivery-1', eventId: 'event-2', kind: 'delivery', content: '交付内容不放进通知正文。' }
    await page.evaluate(message => (window as unknown as { fixture: { push: (value: unknown) => void } }).fixture.push(message), delivery)
    await page.waitForFunction(() => (window as unknown as { fixture: { facts: () => { notices: [string, { messageId: string }][] } } }).fixture.facts().notices[0]?.[1].messageId === 'delivery-1')
    expect(await page.getByText('项目成果已交付', { exact: true }).count()).toBe(0)
    const desktopCount = await page.evaluate<number>('window.fixture.facts().desktopNotifications')
    await page.evaluate('window.fixture.disableNotifications()')
    const taskProgress = { ...message, kind: 'attention', id: 'task-progress', taskId: 'task-1', createdAt: 4 }
    await page.evaluate(message => (window as unknown as { fixture: { push: (value: unknown) => void } }).fixture.push(message), taskProgress)
    await page.getByText('项目 Owner 发现需要留意的事项', { exact: true }).last().waitFor()
    await page.getByRole('button', { name: '打开对话', exact: true }).last().click()
    expect(await page.evaluate<string>('window.fixture.facts().navigation.taskId')).toBe('task-1')
    expect(await page.evaluate<string>('window.fixture.facts().notices[0][1].taskId')).toBe('task-1')
    expect(await page.evaluate<number>('window.fixture.facts().desktopNotifications')).toBe(desktopCount)
    const internal = { ...message, id: 'internal-observation', kind: 'execution_observation', createdAt: 5 }
    const readsBeforeInternal = await page.evaluate<number>('window.fixture.facts().reads')
    const genericNoticesBeforeInternal = await page.getByText('项目 Owner 有新的进展', { exact: true }).count()
    await page.evaluate(message => (window as unknown as { fixture: { pushInternal: (value: unknown) => void } }).fixture.pushInternal(message), internal)
    await page.waitForFunction(reads => (window as unknown as { fixture: { facts: () => { reads: number } } }).fixture.facts().reads > reads, readsBeforeInternal)
    expect(await page.getByText('项目 Owner 有新的进展', { exact: true }).count()).toBe(genericNoticesBeforeInternal)
    expect(await page.evaluate<string>('window.fixture.facts().notices[0][1].messageId')).toBe('task-progress')
    // 下一次刷新完成后内部观察仍不能替换可见更新入口。
    await page.evaluate(message => (window as unknown as { fixture: { push: (value: unknown) => void } }).fixture.push(message), taskProgress)
    expect(await page.evaluate<string>('window.fixture.facts().notices[0][1].messageId')).toBe('task-progress')
    const attention = { id: 'race-attention', projectId: 'p', conversationId: 'conversation', eventId: 'event-attention', role: 'assistant', kind: 'attention', content: '需要检查风险。', createdAt: 6 }
    await page.evaluate(message => (window as unknown as { fixture: { raceAttention: (value: unknown) => void } }).fixture.raceAttention(message), attention)
    await page.waitForFunction("window.fixture.facts().alerts.some(([, value]) => value.messageId === 'race-attention')")
    await page.evaluate('window.fixture.releaseRead()')
    const rework = [{ id: 'round-0', scopeTaskId: 'task-1', businessTaskId: 'delivery', title: '研究报告', failedRounds: 2, reworkRounds: 1,
      patterns: [{ criterion: '附上验证结果', firstObservedStage: 'review', failures: [
        { roundId: 'round-0', reviewerCommandId: 'q0', reworkOrdinal: 0, at: 7, outcome: 'rework' },
        { roundId: 'round-1', reviewerCommandId: 'q1', reworkOrdinal: 1, at: 8, outcome: 'blocked' },
      ] }] }]
    const reads = await page.evaluate<number>('window.fixture.facts().reads')
    await page.evaluate(reports => (window as unknown as { fixture: { publishRework: (value: unknown, id?: string) => void } }).fixture.publishRework(reports), rework)
    await page.waitForFunction(count => (window as unknown as { fixture: { facts: () => { reads: number } } }).fixture.facts().reads > count, reads)
    const reworkNotice = page.getByText('Owner 交付有一项标准再次未通过', { exact: true })
    expect(await reworkNotice.count()).toBe(0)
    await page.evaluate(reports => (window as unknown as { fixture: { publishRework: (value: unknown, id?: string) => void } }).fixture.publishRework(reports, 'q1'), rework)
    await reworkNotice.waitFor()
    await page.evaluate(reports => (window as unknown as { fixture: { publishRework: (value: unknown, id?: string) => void } }).fixture.publishRework(reports, 'q1'), rework)
    expect(await reworkNotice.count()).toBe(1)
    expect(await page.evaluate<number>('window.fixture.facts().desktopNotifications')).toBe(desktopCount)
    const firstEndpoint = { ...message, kind: 'attention', id: 'endpoint-a', eventId: 'owner-endpoint-approval:a', createdAt: 9 }
    await page.evaluate(value => (window as unknown as { fixture: { publishEndpoint: (value: unknown, active: string) => void } }).fixture.publishEndpoint(value, 'a'), firstEndpoint)
    const endpointNotice = page.getByText('Owner 等待真实接口确认', { exact: true })
    await endpointNotice.waitFor()
    const secondEndpoint = { ...firstEndpoint, id: 'endpoint-b', eventId: 'owner-endpoint-approval:b', createdAt: 10 }
    await page.evaluate(value => (window as unknown as { fixture: { publishEndpoint: (value: unknown, active: string) => void } }).fixture.publishEndpoint(value, 'b'), secondEndpoint)
    await endpointNotice.nth(1).waitFor()
    expect(await page.evaluate<string>('window.fixture.facts().notices[0][1].messageId')).toBe('endpoint-b')
  } finally { await browser.close() }
}, 30000)

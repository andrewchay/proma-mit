import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from '@playwright/test'
const root = resolve(import.meta.dir, '../../../../../..'), renderer = join(root, 'apps/electron/src/renderer')
const directory = mkdtempSync(join(tmpdir(), 'owner-understanding-browser-'))
afterAll(() => rmSync(directory, { recursive: true, force: true }))
const browserTest = existsSync(chromium.executablePath()) ? test : test.skip
browserTest('Given同框必要问题 When自然答复、确认理解、修订目标 Then表单可选且明确确认后才改变内容', async () => {
  writeFileSync(join(directory, 'entry.tsx'), `
import React from 'react';import {createRoot} from 'react-dom/client';import {Provider,createStore} from 'jotai';
import {OwnerManagementConversation} from ${JSON.stringify(join(renderer, 'components/projects/OwnerManagementConversation.tsx'))};
import {ownerGoalEditorsAtom,getOwnerGoalEditor} from ${JSON.stringify(join(renderer, 'atoms/project-owner-goal-atoms.ts'))};
const store=createStore(),ok=value=>({ok:true,value}),listeners=new Set();let goal={schemaVersion:1,revision:1,state:'draft',actor:'local-user',savedAt:1,goal:{projectId:'p',goalVersion:1,objective:'定位建议',constraints:['不得联网'],acceptanceCriteria:['包含依据']}};
const manager={schemaVersion:1,projectId:'p',ownerId:'owner',conversationId:'conversation',revision:1,status:'active',createdAt:1,updatedAt:1};
const question={id:'q'.repeat(64),projectId:'p',conversationId:'conversation',executionId:'e',receiptId:'r',planningTaskId:'t',goalRevision:1,contextFingerprint:'ctx',reason:'受众决定定位',questions:[{key:'audience',reasonType:'missing_information',question:'主要服务谁？',why:'决定定位',options:['现有用户','新用户'],recommended:'现有用户'}],state:'open'};
const messages=[],changes=[],calls=[];let applied=0,sendCount=0;
const emit=()=>listeners.forEach(cb=>cb({projectId:'p'}));
window.electronAPI={paa:{project:{getOwnerManagement:async()=>ok({manager,messages,questions:[question],changes,pendingEvents:0}),onOwnerManagementChanged:cb=>{listeners.add(cb);return()=>listeners.delete(cb)},getOwnerGoalDraft:async()=>ok(goal),getOwnerPlanDraft:async()=>ok(null),listOwnerPlanHistory:async()=>ok([]),getOwnerPlanningContext:async()=>ok({goal,sources:{project:{id:'p',title:'项目',description:''},roles:[]},fingerprint:'ctx'}),
sendOwnerManagementMessage:async input=>{sendCount++;const message={id:'m'+sendCount,projectId:'p',conversationId:'conversation',eventId:input.requestId,role:'user',kind:'conversation',goalRevision:goal.revision,content:input.content,createdAt:sendCount};messages.push(message);changes.push({id:String(sendCount).repeat(64),projectId:'p',conversationId:'conversation',messageId:message.id,goalRevision:goal.revision,summary:sendCount===1?'我理解受众是现有用户，请确认。':'改为客户定位；将移除原来的不得联网约束和依据标准，请确认。',change:sendCount===1?{kind:'clarification_answers',questionId:question.id,answers:{audience:'现有用户'}}:sendCount>=3?{kind:'goal_revision',goal:{...structuredClone(goal.goal),objective:sendCount===4?'客户定位建议（新版 notice.txt）':goal.goal.objective},replacement:{filename:'notice.txt',previousSha256:'b'.repeat(64),sha256:'c'.repeat(64)}}:{kind:'goal_revision',goal:{objective:'客户定位建议',constraints:[],acceptanceCriteria:['有明确建议']}},currentGoal:structuredClone(goal.goal),questions:sendCount===1?[{key:'audience',question:'主要服务谁？'}]:[],previewHash:'a'.repeat(64),state:'pending'});return ok(message)},
decideOwnerConversationChange:async input=>{calls.push(input);const item=changes.find(c=>c.id===input.changeId);item.state=input.action==='apply'?'applied':'dismissed';if(input.action==='apply'){applied++;goal={...goal,revision:goal.revision+1,goal:{...goal.goal,goalVersion:goal.goal.goalVersion+1,...(item.change.kind==='goal_revision'?item.change.goal:{constraints:[...goal.goal.constraints,'受众：现有用户']})}};question.state='answered'}emit();if(applied===1)throw Error('模拟已提交后丢回包');return ok({changeId:item.id,action:input.action,...(input.action==='apply'?{goal}: {})})}
}}};
store.set(ownerGoalEditorsAtom,new Map([[JSON.stringify(['p',null]),{...getOwnerGoalEditor(new Map(),{projectId:'p'}),loaded:true,snapshot:goal}]]));window.understandingFixture={facts:()=>({goal,calls,applied,sendCount})};createRoot(document.getElementById('root')).render(<Provider store={store}><OwnerManagementConversation projectId="p"><p>当前项目</p></OwnerManagementConversation></Provider>);
`)
  await build({ entryPoints: [join(directory, 'entry.tsx')], outfile: join(directory, 'entry.js'), bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', absWorkingDir: root, nodePaths: [join(root, 'node_modules'), join(root, 'apps/electron/node_modules')], alias: { '@': renderer }, define: { 'process.env.NODE_ENV': '"test"' }, logLevel: 'silent' })
  const browser = await chromium.launch({ headless: true, args: process.platform === 'darwin' ? ['--single-process', '--no-zygote'] : [] }), page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(5000)
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  try {
    await page.route('https://owner-test.invalid/', route => route.fulfill({
      body: '<!doctype html><div id="root"></div>',
      contentType: 'text/html; charset=utf-8',
    }))
    await page.goto('https://owner-test.invalid/', { waitUntil: 'domcontentloaded' })
    await page.addScriptTag({ path: join(directory, 'entry.js') })
    await page.getByRole('heading', { name: '有件事需要和你确认' }).waitFor()
    // 讨论面板默认收起（1280px 窄容器下也要显式展开），先打开再断言输入框可见。
    await page.getByRole('button', { name: '与 Owner 讨论', exact: true }).click()
    expect(await page.locator('[contenteditable="true"][aria-label="给项目 Owner 的消息"]:visible').count()).toBe(1)
    expect(await page.getByRole('button', { name: '答复，让 Owner 继续', exact: true }).isVisible()).toBe(true)
    await page.getByRole('radio', { name: '现有用户', exact: true }).check()
    expect(await page.getByLabel('主要服务谁？').inputValue()).toBe('现有用户')
    await page.getByLabel('给项目 Owner 的消息').fill('保留已有约束\n主要服务谁？：现有用户')
    await page.getByRole('button', { name: '发送给 Owner', exact: true }).click()
    await page.getByLabel('Owner理解待确认').getByText('我理解受众是现有用户，请确认。', { exact: true }).waitFor()
    expect(await page.evaluate<number>('window.understandingFixture.facts().goal.revision')).toBe(1)
    await page.getByRole('button', { name: '确认答复，继续规划', exact: true }).click()
    // 确认后待决项清空，「此前内容确认」归档进默认收起的「项目详情」。
    await page.getByText('项目详情', { exact: true }).click()
    await page.getByText('此前内容确认', { exact: true }).waitFor()
    expect(await page.evaluate<number>('window.understandingFixture.facts().goal.revision')).toBe(2)
    expect(await page.evaluate<number>('window.understandingFixture.facts().calls.length')).toBe(1)
    await page.getByLabel('给项目 Owner 的消息').fill('改为客户定位，删除不得联网和包含依据的要求')
    await page.getByRole('button', { name: '发送给 Owner', exact: true }).click()
    await page.getByText('将移除的原约束：不得联网；受众：现有用户', { exact: true }).waitFor()
    await page.getByText('将移除的原完成标准：包含依据', { exact: true }).waitFor()
    expect(await page.evaluate<number>('window.understandingFixture.facts().goal.revision')).toBe(2)
    await page.getByRole('button', { name: '确认更新目标', exact: true }).click()
    await page.waitForFunction('window.understandingFixture.facts().goal.revision===3')
    expect(await page.evaluate<string>('window.understandingFixture.facts().goal.goal.objective')).toBe('客户定位建议')
    await page.getByLabel('给项目 Owner 的消息').fill('只换同名附件')
    await page.getByRole('button', { name: '发送给 Owner', exact: true }).click()
    await page.getByRole('button', { name: '确认替换目标附件', exact: true }).waitFor()
    const preview = await page.getByLabel('Owner理解待确认').textContent()
    expect(preview).toContain('目标文字不变')
    expect(preview).toContain('notice.txt')
    expect(preview).toContain('b'.repeat(64))
    expect(preview).toContain('c'.repeat(64))
    expect(await page.evaluate<number>('window.understandingFixture.facts().goal.revision')).toBe(3)
    await page.getByRole('button', { name: '理解有误，暂不采用', exact: true }).click()
    await page.getByLabel('Owner理解待确认').waitFor({ state: 'hidden' })
    await page.getByLabel('给项目 Owner 的消息').fill('更新目标并替换附件')
    await page.getByRole('button', { name: '发送给 Owner', exact: true }).click()
    await page.getByRole('button', { name: '确认更新目标并替换附件', exact: true }).waitFor()
    const combined = await page.getByLabel('Owner理解待确认').textContent()
    expect(combined).toContain('目标文字也有变动')
    expect(combined).not.toContain('目标文字不变')
    expect(await page.evaluate<number>('window.understandingFixture.facts().goal.revision')).toBe(3)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 30000)

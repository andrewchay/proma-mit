import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from '@playwright/test'

const root = resolve(import.meta.dir, '../../../../../..')
const renderer = join(root, 'apps/electron/src/renderer')
const directory = mkdtempSync(join(tmpdir(), 'owner-notification-browser-'))
afterAll(() => rmSync(directory, { recursive: true, force: true }))
const browserTest = existsSync(chromium.executablePath()) ? test : test.skip
// 本机 macOS 执行环境限制 Chromium 子进程的 Mach 注册；CI 使用标准多进程模式。
const chromiumArgs = process.platform === 'darwin' && !process.env.CI ? ['--single-process', '--no-zygote'] : []

browserTest('Owner 日常进展保留在更新入口，待决事项才主动提醒并直达原对话', async () => {
  writeFileSync(join(directory, 'progress-entry.tsx'), `
import React from 'react';import {createRoot} from 'react-dom/client';import {Provider,createStore} from 'jotai';import {Toaster,toast} from 'sonner';
import {useGlobalOwnerManagementListeners} from ${JSON.stringify(join(renderer, 'hooks/useGlobalOwnerManagementListeners.ts'))};
import {ownerConversationNavigationAtom,ownerConversationNoticesAtom,ownerAttentionAlertsAtom,loadOwnerManagementAtom} from ${JSON.stringify(join(renderer, 'atoms/project-owner-management-atoms.ts'))};
import {activeViewAtom} from ${JSON.stringify(join(renderer, 'atoms/active-view.ts'))};
import {notificationsEnabledAtom} from ${JSON.stringify(join(renderer, 'atoms/notifications.ts'))};
const store = createStore();
store.set(notificationsEnabledAtom, true);
document.hasFocus = () => false;
let listener, releaseRead, endpointId;
let desktopNotifications = 0, reads = 0, readGate = null;
const view = {
  manager: { schemaVersion: 1, projectId: 'p', ownerId: 'owner', conversationId: 'conversation', revision: 1, status: 'active', createdAt: 1, updatedAt: 1 },
  pendingEvents: 0, messages: [], questions: [],
};
window.electronAPI = {
  sendSystemNotification: async () => { desktopNotifications++ },
  onSystemNotificationClicked: () => () => {},
  paa: { project: {
    listProjects: async () => [],
    getOwnerManagement: async ({ detail }) => {
      reads++;
      const snapshot = structuredClone(view);
      if (detail === 'summary' && readGate) {
        const gate = readGate;
        readGate = null;
        await gate;
      }
      return { ok: true, value: snapshot };
    },
    getOwnerAutonomousScheduleStatus: async () => ({ ok: true, value: { endpointApproval: endpointId ? { validationId: endpointId } : undefined } }),
    onOwnerManagementChanged: callback => { listener = callback; return () => { listener = null } },
  } },
};
// 通知历史不受 toast 自动关闭和视觉过渡影响。
window.fixture = {
  countToasts: title => toast.getHistory().filter(item => title === undefined || item.title === title).length,
  subscribed: () => Boolean(listener),
  raceAttention: message => {
    view.messages.push(message);
    readGate = new Promise(resolve => { releaseRead = resolve });
    void store.set(loadOwnerManagementAtom, 'p');
    listener?.({ projectId: 'p', messageId: message.id });
  },
  releaseRead: () => releaseRead?.(),
  disableNotifications: () => store.set(notificationsEnabledAtom, false),
  push: message => {
    view.messages.push(message);
    listener?.({ projectId: 'p', messageId: message.id });
  },
  pushInternal: message => {
    view.messages.push(message);
    listener?.({ projectId: 'p' });
  },
  facts: () => ({
    navigation: store.get(ownerConversationNavigationAtom), activeView: store.get(activeViewAtom),
    notices: [...store.get(ownerConversationNoticesAtom)], alerts: [...store.get(ownerAttentionAlertsAtom)],
    desktopNotifications, reads,
  }),
};
function Harness(){useGlobalOwnerManagementListeners();return <Toaster/>}createRoot(document.getElementById('root')).render(<Provider store={store}><Harness/></Provider>);
window.fixture.publishRework=(reports,reviewerCommandId)=>{view.reworkReports=reports;listener?.({projectId:'p',reviewerCommandId})};
window.fixture.publishEndpoint=(message,active)=>{endpointId=active;window.fixture.push(message)};
`)
  await build({ entryPoints: [join(directory, 'progress-entry.tsx')], outfile: join(directory, 'progress-entry.js'), bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.mp3': 'dataurl' }, absWorkingDir: root, nodePaths: [join(root, 'node_modules'), join(root, 'apps/electron/node_modules')], alias: { '@': renderer }, define: { 'process.env.NODE_ENV': '"test"' }, logLevel: 'silent' })
  const browser = await chromium.launch({ headless: true, args: chromiumArgs, timeout: 10000 })
  let phase = '加载通知测试页面'
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(5000)
    const polling = { polling: 50 } as const
    const decisionTitle = '项目 Owner 发现需要留意的事项'
    const reworkTitle = 'Owner 交付有一项标准再次未通过'
    const endpointTitle = 'Owner 等待真实接口确认'
    const decisionToast = page.locator('[data-sonner-toast]').filter({ hasText: decisionTitle })
    const toastCount = (title?: string) => page.evaluate<number, string | undefined>(
      name => (window as unknown as { fixture: { countToasts: (title?: string) => number } }).fixture.countToasts(name), title,
    )
    const waitForToastCount = (title: string, count: number) => page.waitForFunction(
      ({ title, count }) => (window as unknown as { fixture: { countToasts: (title: string) => number } }).fixture.countToasts(title) === count,
      { title, count }, polling,
    )
    await page.route('https://owner-test.invalid/', route => route.fulfill({
      body: '<!doctype html><div id="root"></div>',
      contentType: 'text/html; charset=utf-8',
    }))
    await page.goto('https://owner-test.invalid/', { waitUntil: 'domcontentloaded' })
    await page.addScriptTag({ path: join(directory, 'progress-entry.js') })
    await page.waitForFunction('window.fixture?.subscribed() === true', undefined, polling)
    phase = '保留日常进展和交付入口'
    const routineProgress = { id: 'routine-1', projectId: 'p', conversationId: 'conversation', eventId: 'event-routine', role: 'assistant', kind: 'management_progress', content: '我正在按授权范围准备团队安排。', createdAt: 1 }
    await page.evaluate(message => (window as unknown as { fixture: { push: (value: unknown) => void } }).fixture.push(message), routineProgress)
    expect(await toastCount()).toBe(0)
    expect(await page.evaluate<number>('window.fixture.facts().desktopNotifications')).toBe(0)
    const message = { id: 'progress-1', projectId: 'p', conversationId: 'conversation', eventId: 'event-1', role: 'assistant', kind: 'management_progress', content: '员工已完成第一步，我正在检查成果。', createdAt: 2 }
    await page.evaluate(message => (window as unknown as { fixture: { push: (value: unknown) => void } }).fixture.push(message), message)
    await page.waitForFunction(() => (window as unknown as { fixture: { facts: () => { notices: [string, { messageId: string }][] } } }).fixture.facts().notices[0]?.[1].messageId === 'progress-1', undefined, polling)
    expect(await toastCount()).toBe(0)
    expect(await page.evaluate<number>('window.fixture.facts().desktopNotifications')).toBe(0)
    phase = '显示首次待决通知并打开项目对话'
    const decision = { ...message, id: 'decision-1', kind: 'attention', content: '需要你决定下一步。' }
    await page.evaluate(message => (window as unknown as { fixture: { push: (value: unknown) => void } }).fixture.push(message), decision)
    await decisionToast.waitFor({ state: 'attached' })
    await page.evaluate(message => (window as unknown as { fixture: { push: (value: unknown) => void } }).fixture.push(message), decision)
    expect(await toastCount(decisionTitle)).toBe(1)
    await page.waitForFunction('window.fixture.facts().desktopNotifications === 1', undefined, polling)
    await decisionToast.getByRole('button', { name: '打开对话', exact: true }).dispatchEvent('click')
    expect(await page.evaluate<string>('window.fixture.facts().navigation.projectId')).toBe('p')
    expect(await page.evaluate<string>('window.fixture.facts().activeView')).toBe('projects')
    await decisionToast.waitFor({ state: 'detached' })
    const delivery = { ...message, id: 'delivery-1', eventId: 'event-2', kind: 'delivery', content: '交付内容不放进通知正文。' }
    await page.evaluate(message => (window as unknown as { fixture: { push: (value: unknown) => void } }).fixture.push(message), delivery)
    await page.waitForFunction(() => (window as unknown as { fixture: { facts: () => { notices: [string, { messageId: string }][] } } }).fixture.facts().notices[0]?.[1].messageId === 'delivery-1', undefined, polling)
    expect(await toastCount('项目成果已交付')).toBe(0)
    const desktopCount = await page.evaluate<number>('window.fixture.facts().desktopNotifications')
    await page.evaluate('window.fixture.disableNotifications()')
    phase = '关闭系统通知后仍打开对应任务的对话'
    const taskProgress = { ...message, kind: 'attention', id: 'task-progress', taskId: 'task-1', createdAt: 4 }
    await page.evaluate(message => (window as unknown as { fixture: { push: (value: unknown) => void } }).fixture.push(message), taskProgress)
    await decisionToast.waitFor({ state: 'attached' })
    await decisionToast.getByRole('button', { name: '打开对话', exact: true }).dispatchEvent('click')
    expect(await page.evaluate<string>('window.fixture.facts().navigation.taskId')).toBe('task-1')
    expect(await page.evaluate<string>('window.fixture.facts().notices[0][1].taskId')).toBe('task-1')
    expect(await page.evaluate<number>('window.fixture.facts().desktopNotifications')).toBe(desktopCount)
    phase = '忽略内部观察并验证刷新期间的待决消息'
    const internal = { ...message, id: 'internal-observation', kind: 'execution_observation', createdAt: 5 }
    const readsBeforeInternal = await page.evaluate<number>('window.fixture.facts().reads')
    const genericNoticesBeforeInternal = await toastCount('项目 Owner 有新的进展')
    await page.evaluate(message => (window as unknown as { fixture: { pushInternal: (value: unknown) => void } }).fixture.pushInternal(message), internal)
    await page.waitForFunction(reads => (window as unknown as { fixture: { facts: () => { reads: number } } }).fixture.facts().reads > reads, readsBeforeInternal, polling)
    expect(await toastCount('项目 Owner 有新的进展')).toBe(genericNoticesBeforeInternal)
    expect(await page.evaluate<string>('window.fixture.facts().notices[0][1].messageId')).toBe('task-progress')
    // 下一次刷新完成后内部观察仍不能替换可见更新入口。
    await page.evaluate(message => (window as unknown as { fixture: { push: (value: unknown) => void } }).fixture.push(message), taskProgress)
    expect(await page.evaluate<string>('window.fixture.facts().notices[0][1].messageId')).toBe('task-progress')
    const attention = { id: 'race-attention', projectId: 'p', conversationId: 'conversation', eventId: 'event-attention', role: 'assistant', kind: 'attention', content: '需要检查风险。', createdAt: 6 }
    await page.evaluate(message => (window as unknown as { fixture: { raceAttention: (value: unknown) => void } }).fixture.raceAttention(message), attention)
    await page.waitForFunction("window.fixture.facts().alerts.some(([, value]) => value.messageId === 'race-attention')", undefined, polling)
    await page.evaluate('window.fixture.releaseRead()')
    phase = '区分历史与实时返工通知'
    const rework = [{ id: 'round-0', scopeTaskId: 'task-1', businessTaskId: 'delivery', title: '研究报告', failedRounds: 2, reworkRounds: 1,
      patterns: [{ criterion: '附上验证结果', firstObservedStage: 'review', failures: [
        { roundId: 'round-0', reviewerCommandId: 'q0', reworkOrdinal: 0, at: 7, outcome: 'rework' },
        { roundId: 'round-1', reviewerCommandId: 'q1', reworkOrdinal: 1, at: 8, outcome: 'blocked' },
      ] }] }]
    const reads = await page.evaluate<number>('window.fixture.facts().reads')
    await page.evaluate(reports => (window as unknown as { fixture: { publishRework: (value: unknown, id?: string) => void } }).fixture.publishRework(reports), rework)
    await page.waitForFunction(count => (window as unknown as { fixture: { facts: () => { reads: number } } }).fixture.facts().reads > count, reads, polling)
    expect(await toastCount(reworkTitle)).toBe(0)
    await page.evaluate(reports => (window as unknown as { fixture: { publishRework: (value: unknown, id?: string) => void } }).fixture.publishRework(reports, 'q1'), rework)
    await waitForToastCount(reworkTitle, 1)
    await page.evaluate(reports => (window as unknown as { fixture: { publishRework: (value: unknown, id?: string) => void } }).fixture.publishRework(reports, 'q1'), rework)
    expect(await toastCount(reworkTitle)).toBe(1)
    expect(await page.evaluate<number>('window.fixture.facts().desktopNotifications')).toBe(desktopCount)
    phase = '核对两次不同接口验证通知'
    const firstEndpoint = { ...message, kind: 'attention', id: 'endpoint-a', eventId: 'owner-endpoint-approval:a', createdAt: 9 }
    await page.evaluate(value => (window as unknown as { fixture: { publishEndpoint: (value: unknown, active: string) => void } }).fixture.publishEndpoint(value, 'a'), firstEndpoint)
    await waitForToastCount(endpointTitle, 1)
    const secondEndpoint = { ...firstEndpoint, id: 'endpoint-b', eventId: 'owner-endpoint-approval:b', createdAt: 10 }
    await page.evaluate(value => (window as unknown as { fixture: { publishEndpoint: (value: unknown, active: string) => void } }).fixture.publishEndpoint(value, 'b'), secondEndpoint)
    await waitForToastCount(endpointTitle, 2)
    expect(await page.evaluate<string>('window.fixture.facts().notices[0][1].messageId')).toBe('endpoint-b')
  } catch (error) {
    console.error(`Owner 通知测试失败阶段：${phase}`, error)
    throw error
  } finally { await browser.close() }
}, 30000)

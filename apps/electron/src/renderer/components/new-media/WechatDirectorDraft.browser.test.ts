import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from '@playwright/test'

const root = resolve(import.meta.dir, '../../../../../..')
const renderer = join(root, 'apps/electron/src/renderer')
const directory = mkdtempSync(join(tmpdir(), 'nm-wechat-ui-'))
afterAll(() => rmSync(directory, { recursive: true, force: true }))
const browserTest = existsSync(chromium.executablePath()) ? test : test.skip

browserTest('公众号草稿同步前检查封面和账号，未知结果须先核对', async () => {
  writeFileSync(join(directory, 'entry.tsx'), `
import React from 'react'; import {createRoot} from 'react-dom/client';
import {WechatDirectorDraft} from ${JSON.stringify(join(renderer, 'components/new-media/WechatDirectorDraft.tsx'))};
let calls=[], status='creating'; window.fixture=()=>calls;
window.electronAPI={paa:{newMedia:{controlledOutbound:{request:async input=>{calls.push(['approval',input]);return {...input,id:'approval-id',status:'pending_approval',requestedAt:1,attempts:0}}},accounts:{list:async()=>[{id:'account',displayName:'测试公众号',platform:'wechat-official-account',status:'connected',credentialProtection:'encrypted'},{id:'other',displayName:'另一个公众号',platform:'wechat-official-account',status:'connected',credentialProtection:'encrypted'}]},content:{getDirectorDesignPreview:async()=>({assetId:'asset',dataUrl:'data:image/png;base64,AA=='}),getWechatSyncDetail:async({accountId})=>accountId==='account'?{status,remoteDraftId:status==='synced'?'remote-draft':undefined}:null,confirmWechatNotCreated:async input=>{calls.push(['confirm',input]);status='not_created'},syncWechatDraft:async input=>{calls.push(['sync',input]);status='synced';return {id:'remote-draft',status:'synced',platformMediaId:'media'}}}}}};
function Fixture(){
  const [actions, setActions] = React.useState([]);
  return <WechatDirectorDraft draftId="draft" copy={{ title: "测试文案", body: "草稿正文", hashtags: [] }} actions={actions} onApprovalCreated={action=>setActions([action])} onOpenApproval={id=>calls.push(['open',id])}/>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
`)
  await build({ entryPoints: [join(directory, 'entry.tsx')], outfile: join(directory, 'entry.js'), bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', absWorkingDir: root, nodePaths: [join(root, 'node_modules')], alias: { '@': renderer }, define: { 'process.env.NODE_ENV': '"test"' }, logLevel: 'silent' })
  const browser = await chromium.launch({ headless: true, args: process.platform === 'darwin' ? ['--single-process', '--no-zygote'] : [] })
  try {
    const page = await browser.newPage()
    await page.setContent('<div id="root"></div>')
    await page.addScriptTag({ path: join(directory, 'entry.js') })
    const stage = (name: string) => page.getByRole('group', { name: '公众号草稿流程' }).getByRole('button', { name, exact: true })
    await page.getByRole('combobox').selectOption('account')
    await stage('预览').click()
    await page.getByText('草稿正文', { exact: true }).waitFor()
    await page.getByRole('img', { name: '待审核的公众号封面' }).waitFor()
    await stage('回执').click()
    expect(await page.getByRole('button', { name: '创建发布审批' }).count()).toBe(0)
    await stage('检查').click()
    expect(await page.evaluate(() => (window as unknown as { fixture: () => unknown[] }).fixture())).toEqual([])
    await page.getByText('上次草稿提交结果不明。请先在公众号草稿箱检查，避免重复创建。').waitFor()
    expect(await page.getByRole('button', { name: '核对后同步到公众号草稿箱' }).isDisabled()).toBe(true)
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: '记录核对并允许重试' }).click()
    await page.getByRole('button', { name: '核对后同步到公众号草稿箱' }).click()
    await page.getByText('已同步到公众号草稿箱，尚未发布。请在公众号后台检查后确认发布。').waitFor()
    await stage('回执').click()
    await page.getByText('同步记录 remote-draft', { exact: true }).waitFor()
    const calls = await page.evaluate(() => (window as unknown as { fixture: () => unknown[] }).fixture())
    expect(calls).toEqual([['confirm', { draftId: 'draft', accountId: 'account', confirmed: true }], ['sync', { draftId: 'draft', accountId: 'account', assetId: 'asset' }]])
    await page.getByRole('button', { name: '创建发布审批' }).click()
    await page.getByText('已创建待审批的发布请求，请到「外发」页确认后执行。').waitFor()
    expect(await page.evaluate(() => (window as unknown as { fixture: () => unknown[] }).fixture().at(-1))).toEqual(
      ['approval', { kind: 'publish', platform: 'wechat-official-account', targetId: 'remote-draft', accountId: 'account', summary: '公众号草稿发布' }],
    )
    expect(await page.getByRole('button', { name: '创建发布审批' }).count()).toBe(0)
    await page.getByRole('button', { name: '查看审批与回执' }).click()
    expect(await page.evaluate(() => (window as unknown as { fixture: () => unknown[] }).fixture().at(-1))).toEqual(['open', 'approval-id'])
    await stage('输入').click()
    await page.getByRole('combobox').selectOption('other')
    await stage('回执').click()
    await page.getByText('暂无同步回执。', { exact: true }).waitFor()
    expect(await page.getByRole('button', { name: '创建发布审批' }).count()).toBe(0)
  } finally { await browser.close() }
}, 20_000)

import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from '@playwright/test'

const root = resolve(import.meta.dir, '../../../../../..')
const renderer = join(root, 'apps/electron/src/renderer')
const directory = mkdtempSync(join(tmpdir(), 'project-file-change-browser-'))
afterAll(() => rmSync(directory, { recursive: true, force: true }))
const browserTest = existsSync(chromium.executablePath()) ? test : test.skip

browserTest('Given 绑定工作区有变化 When 用户查看并加入草稿 Then 保留原草稿且不会自动发送', async () => {
  writeFileSync(join(directory, 'entry.tsx'), `
import React from 'react'; import {createRoot} from 'react-dom/client'; import {Provider,createStore} from 'jotai';
import {ProjectWorkspacesPanel} from ${JSON.stringify(join(renderer, 'components/projects/ProjectWorkspacesPanel.tsx'))};
import {workspaceFilesVersionAtom} from ${JSON.stringify(join(renderer, 'atoms/agent-atoms.ts'))};
import {editOwnerMessageAtom, ownerMessageComposersAtom, getOwnerMessageComposer, ownerConversationNavigationAtom} from ${JSON.stringify(join(renderer, 'atoms/project-owner-management-atoms.ts'))};
const store=createStore(), subject={projectId:'p'}; store.set(editOwnerMessageAtom,{subject,text:'已有草稿'});
let calls=0, sends=0, policyCalls=[], previewCalls=[], policy=null;
window.electronAPI={listAgentWorkspaces:async()=>[{id:'w',name:'研发',slug:'dev',rootPath:'/project'}],paa:{projectWorkspace:{listByProject:async()=>[{projectId:'p',workspaceId:'w',createdAt:1}],bind:async()=>null,unbind:async()=>true,listFileChanges:async()=>{calls++;return {changes:[{path:'src/file.ts',kind:'modified',observedAt:1000},{path:'src/deleted.ts',kind:'deleted',observedAt:999}],lastScannedAt:1000,baselineReset:{at:1000,reason:'ignore_changed'},scanError:null,watching:true}},openFilePreview:async(...args)=>{previewCalls.push(args)},getGitDiff:async()=>({status:'available',text:'+updated'}),getFileChangePolicy:async()=>policy,setFileChangePolicy:async(p,w,enabled)=>{policyCalls.push(enabled);policy=enabled?{revision:'r',enabledAt:1}:null;return policy}},project:{sendOwnerManagementMessage:async()=>{sends++}}}};
window.fixture={invalidate:()=>{policy=null;store.set(workspaceFilesVersionAtom,x=>x+1)},facts:()=>({calls,sends,policyCalls,previewCalls,composer:getOwnerMessageComposer(store.get(ownerMessageComposersAtom),subject),navigation:store.get(ownerConversationNavigationAtom)})};
createRoot(document.getElementById('root')).render(<Provider store={store}><ProjectWorkspacesPanel projectId="p"/></Provider>);
`)
  await build({ entryPoints: [join(directory, 'entry.tsx')], outfile: join(directory, 'entry.js'), bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', absWorkingDir: root, nodePaths: [join(root, 'node_modules')], alias: { '@': renderer }, define: { 'process.env.NODE_ENV': '"test"' }, logLevel: 'silent' })
  const browser = await chromium.launch({ headless: true, args: process.platform === 'darwin' ? ['--single-process', '--no-zygote'] : [] })
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  await page.route('http://localhost/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }))
  try {
    await page.goto('http://localhost/')
    await page.addScriptTag({ path: join(directory, 'entry.js') })
    const toggle = page.getByRole('checkbox', { name: /允许 Owner 自动分析/ })
    await toggle.check()
    await page.evaluate('window.fixture.invalidate()')
    await page.waitForFunction(() => !(document.querySelector('input[type=checkbox]') as HTMLInputElement)?.checked)
    await toggle.check()
    await toggle.uncheck()
    await page.getByRole('button', { name: '查看文件变化' }).click()
    await page.getByText(/src\/file.ts/).waitFor()
    await page.getByText(/忽略规则变化后已重新建立基线/).waitFor()
    const changedFile = page.getByRole('listitem').filter({ hasText: 'src/file.ts' })
    await changedFile.getByRole('button', { name: '打开当前文件' }).click()
    expect(await page.getByRole('button', { name: '打开当前文件' }).count()).toBe(1)
    await changedFile.getByRole('button', { name: '查看当前 Git 差异' }).click()
    await page.getByText('+updated', { exact: true }).waitFor()
    await page.getByRole('button', { name: '将最近 20 条加入 Owner 消息草稿' }).click()
    const facts = await page.evaluate<{ calls: number; sends: number; policyCalls: boolean[]; previewCalls: string[][]; composer: { text: string }; navigation: { projectId: string } }>('window.fixture.facts()')
    expect(facts.calls).toBe(1)
    expect(facts.sends).toBe(0)
    expect(facts.policyCalls).toEqual([true, true, false])
    expect(facts.previewCalls).toEqual([['p', 'w', 'src/file.ts']])
    expect(facts.composer.text).toContain('已有草稿')
    expect(facts.composer.text).toContain('src/file.ts')
    expect(facts.navigation.projectId).toBe('p')
  } finally { await browser.close() }
}, 30000)

import { expect, mock, test } from 'bun:test'
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { build } from 'esbuild'
import { chromium, type CDPSession, type Page } from '@playwright/test'
import AdmZip from 'adm-zip'
import type { IpcMainInvokeEvent } from 'electron'
import type { RoomCommand, Snapshot } from '@gravitas/shared'
import { buildElectronMock } from './testing/electron-mock'

const browserTest = existsSync(chromium.executablePath()) ? test : test.skip
const sourceRoot = resolve(import.meta.dir, '../..')
const noop = () => undefined

/** 只替换 Electron 宿主。读 DOM 和写隔离世界都落在同一张 Chromium 页面。 */
let duringSave=()=>{}
function testHost(page: Page, cdp: CDPSession, workbook: string) {
  const host = { isDestroyed:()=>false, once:noop, contentView:{addChildView:noop,removeChildView:noop} }
  class TestView {
    setBounds = noop
    setVisible = noop
    webContents = {
      getURL:()=>page.url(),getTitle:()=> '看板',close:noop,on:noop,setWindowOpenHandler:noop,
      session:{setPermissionCheckHandler:noop,setPermissionRequestHandler:noop,setDevicePermissionHandler:noop,on:noop},
      debugger:{attach:noop,isAttached:()=>true,sendCommand:cdp.send.bind(cdp)},
      async executeJavaScriptInIsolatedWorld(_id:number, parts:{code:string}[]) {
        const {frameTree} = await cdp.send('Page.getFrameTree')
        const {executionContextId} = await cdp.send('Page.createIsolatedWorld',{frameId:frameTree.frame.id,worldName:'room-test'})
        const response = await cdp.send('Runtime.evaluate',{expression:parts[0]!.code,contextId:executionContextId,returnByValue:true})
        return response.result.value
      },
    }
  }
  mock.module('electron',()=>({...buildElectronMock(),WebContentsView:TestView,
    BrowserWindow:{fromWebContents:()=>host},dialog:{showOpenDialog:async()=>({filePaths:[workbook]}),showSaveDialog:async()=>{duringSave();return {filePath:workbook+'.html'}}}}))
}

async function mount(page:Page, sessionId:string, snapshot:Snapshot | null, embedded=false) {
  const bundle = await build({
    stdin:{resolveDir:sourceRoot,loader:'tsx',contents:`
      import React from 'react'
      import {createRoot} from 'react-dom/client'
      import {WorkspaceRoomPanel} from './renderer/components/workbench/WorkspaceRoomPanel'
      window.electronAPI={paa:{agentEmployees:{list:window.readEmployees}},workbenchBrowser:{room:window.callRoom}}
      const root = createRoot(document.getElementById('room'))
      window.activateRoom = active => root.render(<WorkspaceRoomPanel active={active} embedded={${embedded}} workspaceId="ws"
        channelId="local" modelId="mock" snapshot={${JSON.stringify(snapshot)}} sessionId={${JSON.stringify(sessionId)}} />)
      window.activateRoom(true)
    `},
    bundle:true,platform:'browser',write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
  })
  await page.goto('about:blank')
  await page.setContent('<main id="room"></main>')
  await page.addScriptTag({content:bundle.outputFiles[0]!.text})
}

browserTest('项目协同实链路 · 同版双人盲审、人工批准、交叉改稿、重开不重派',async()=>{
  const dir = mkdtempSync(join(tmpdir(),'gravitas-joint-'))
  process.env.PROMA_TEST_CONFIG_DIR = dir
  const workbook = join(dir,'统计.xlsx')
  const zip = new AdmZip()
  zip.addFile('xl/workbook.xml',Buffer.from('<workbook xmlns:r="urn:rel"><sheets><sheet name="十一月" r:id="s1"/></sheets></workbook>'))
  zip.addFile('xl/_rels/workbook.xml.rels',Buffer.from('<Relationships><Relationship Id="s1" Target="a.xml"/></Relationships>'))
  zip.addFile('xl/a.xml',Buffer.from('<worksheet><sheetData><row><c r="B2" t="inlineStr"><is><t>留存 51/75</t></is></c><c r="C2"><v>987654</v></c></row></sheetData></worksheet>'))
  zip.writeZip(workbook)
  const prompts:string[] = []
  const server = Bun.serve({hostname:'127.0.0.1',port:0,async fetch(request) {
    if (request.method === 'GET') return new Response(`<!doctype html><title>看板</title>
      <select aria-label="月份"><option>十月</option><option>十一月</option></select>
      <p>留存 43/67</p><p>未选保密信息</p>
      <script>window.changes=0;document.querySelector('select').onchange=()=>window.changes++</script>`,
      {headers:{'content-type':'text/html;charset=utf-8'}})
    const req = await request.json() as {messages:{content:string}[]}
    const prompt = req.messages.at(-1)!.content
    prompts.push(prompt)
    const reviewer = req.messages[0]!.content.includes('复核员')
    const task = JSON.parse(prompt).reportTask
    const reject = task?.draft === '建议合并两期'
    const message = task?.recheckFindings ? '新版需分列 43/67、60/75，不能据此推断原因' :
      !task && prompt.includes('60/75') ? (reviewer?'新分母不支持因果判断':'十月与十一月应分列') :
      task?.draft ? (reject ? '漏掉分母差异' : '复算通过') :
      task ? (task.retry ? '口径不同，需分列 43/67、51/75' : '两期需分别列示') : reviewer ? '分母存在差异' : '表面上升 3.8 个百分点'
    const content = JSON.stringify({message,citations:[1,2],dissent:reject || (reviewer && !task),approvesEdit:!!task?.draft && !reject,
      filter:task ? undefined : {label:'月份',value:'十一月'}})
    return Response.json({id:'local',created:1,model:'mock',object:'chat.completion',choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content}}]})
  }})
  const browser=await chromium.launch({headless:true,args:process.platform==='darwin'?['--single-process','--no-zygote']:[]})
  try {
    const context = await browser.newContext()
    const dashboard=await context.newPage()
    const origin='http://127.0.0.1:'+server.port
    await dashboard.goto(origin)
    testHost(dashboard,await context.newCDPSession(dashboard),workbook)
    mock.module('./agent-workspace-manager',()=>({listAgentWorkspaces:()=>[{id:"ws",name:"协作环境"}],getAgentWorkspace:()=>({id:'ws'}),getWorkspaceMcpConfig:()=>({servers:{}})}))
    mock.module('./agent-session-manager',()=>({
      getAgentSessionMeta:()=>null,
      listAgentSessions:()=>[],
      getAgentSessionSDKMessages:()=>[],
    }))
    const binding=await import('./project-workspace-bindings')
    mock.module('./channel-manager',()=>({decryptApiKey:()=> 'local',getChannelById:()=>({
      id:'local',name:'本地模拟',provider:'openai',enabled:true,updatedAt:1,baseUrl:origin+'/v1',models:[{id:'mock',enabled:true}],
    })}))
    const db=await import('./project-sqlite-store')
    await db.initProjectDb()
    const members=['分析同事','复核同事'].map((name,index)=>db.createAgentEmployee({
      name,description:'角色样本',role:name,channelId:'channel-'+index,modelId:'mock',runtime:'ai-sdk',
      workspaceIds:['ws'],systemPrompt:'私有判断不允许发送',
    }))
    const service=await import('./workbench-browser-service')
    const event={sender:{id:94,isDestroyed:()=>false}} as unknown as IpcMainInvokeEvent
    const project=db.createProject({title:'隔离协同项目',description:'看板与指标'})
    binding.bindWorkspaceToProject(project.id,'ws')
    expect(service.listWorkbenchRooms()).toEqual([expect.objectContaining({projectId:project.id,workspaceId:'ws',updatedAt:undefined})])
    const goals=await import('./project-owner-goal-service')
    goals.saveProjectOwnerGoalDraft(project.id,0,{objective:'跟进看板变化',constraints:[],acceptanceCriteria:[]})
    const input={workspaceId:'ws',projectId:project.id,bounds:{x:0,y:0,width:800,height:620}}
    const {sessionId:id}=await service.openWorkbenchBrowser(event,input)
    const {snapshot}=await service.captureWorkbenchBrowserSnapshot(event,id)
    const web=await service.readWorkbenchSource(event,id,{kind:'webpage',snapshotId:snapshot.snapshotId})
    const sheet=await service.readWorkbenchSource(event,id,{kind:'file'})
    const combined=service.compareWorkbenchSources(event,id,[{snapshotId:web!.snapshot.snapshotId,
      row:web!.rows.findIndex(r=>r.text.includes('43/67'))},{snapshotId:sheet!.snapshot.snapshotId,row:0}])
    const ui=await context.newPage()
    ui.setDefaultTimeout(4500)
    await ui.exposeFunction('readEmployees',()=>db.listAgentEmployees())
    await ui.exposeFunction('callRoom',(sessionId:string,cmd:RoomCommand)=>service.workspaceRoom(event,sessionId,cmd))
    await mount(ui,id,combined.snapshot,true)
    const click=(name:string)=>ui.getByRole('button',{name,exact:true}).first().click()
    const send=async()=>{await click('预览协同请求');await click('确认发给成员')}
    await ui.getByText('成员设置 · 绑定 AI 员工').click()
    for (const [index,member] of members.entries()) {
      await ui.getByLabel(index===0?'分析员':'复核员',{exact:true}).selectOption(member.id)
      await ui.getByText(member.name+' · 就绪').waitFor()
    }
    await click('禁止复核员读取MCP')
    await ui.getByRole('button',{name:'允许复核员读取MCP'}).waitFor()
    await click('允许分析员申请切换筛选')
    await ui.getByRole('button',{name:'撤销分析员申请切换筛选'}).waitFor()
    await ui.getByLabel('协同问题').fill('分母一致吗？')
    await click('预览协同请求')
    const evidence = ui.getByLabel('双方收到的证据')
    await evidence.waitFor()
    expect(await evidence.innerText()).toContain('43/67')
    expect(await evidence.innerText()).not.toContain('未选保密信息')
    await ui.getByText('查看完整发送内容与上下文清单').click()
    const body = await ui.getByLabel('协同发送内容').innerText()
    await ui.evaluate('window.activateRoom(false)')
    await evidence.waitFor({state:'detached'})
    await ui.evaluate('window.activateRoom(true)')
    await ui.getByRole('button',{name:'预览协同请求'}).waitFor()
    expect(await ui.getByRole('button',{name:'确认发给成员'}).count()).toBe(0)
    expect(prompts).toHaveLength(0)
    await send()
    await ui.getByText('分母存在差异',{exact:true}).waitFor()
    expect(prompts).toHaveLength(2)
    expect(prompts[0]).toBe(prompts[1])
    expect(prompts[0]).toBe(body)
    for (const privateText of ['未选保密信息','987654','私有判断不允许发送']) expect(prompts[0]).not.toContain(privateText)
    const changes=()=>dashboard.evaluate<number>('window.changes')
    expect(await changes()).toBe(0)
    const source = ui.locator('details').filter({has:ui.getByRole('button',{name:'定位网页原文',includeHidden:true})}).first()
    await source.locator('summary').click()
    await click('定位网页原文')
    await source.getByText('已在当前页定位原文').waitFor()
    expect(await dashboard.evaluate(()=>window.getSelection()?.toString())).toContain('43/67')
    await click('批准切换')
    await ui.getByText(/已核对控件/).waitFor()
    expect(await changes()).toBe(1)
    await click('定位网页原文')
    await source.getByText(/请先切回引用的页面/).waitFor()
    for (const title of ['复查统计口径','复核分母']) {
      await click('转为项目待办')
      await ui.getByLabel('项目待办标题').fill(title)
      await click('保存项目草稿')
      await ui.getByText(title+' · 项目草稿').waitFor()
    }
    expect(db.listTasks(project.id)).toHaveLength(0)
    expect(db.listTasks(project.id,{includeDrafts:true})).toHaveLength(2)
    expect(JSON.stringify(db.listTasks(project.id,{includeDrafts:true}))).not.toContain('43/67')
    await click('加入报告')
    await click('改写第 1 段')
    await send()
    await click('编辑送审稿')
    await ui.getByLabel('送审稿正文').fill('建议合并两期')
    await click('另存送审稿')
    await ui.getByText('用户编辑 · 返工由分析员负责').waitFor()
    expect(prompts).toHaveLength(3)
    await click('请另一位成员复核')
    await send()
    await click('按复核意见再改')
    await send()
    expect(JSON.parse(prompts[4]!).reportTask.retry).toEqual({draft:'建议合并两期',feedback:'漏掉分母差异',references:[1,2]})
    await click('请另一位成员复核')
    await send()
    expect(prompts[5]).not.toContain('漏掉分母差异')
    expect(prompts[5]).not.toContain('建议合并两期')
    await click('采用修订')
    await ui.getByText('共同报告 · 第 2 版').waitFor()
    await click('预览 Owner 跟进')
    await click('确认交给 Owner')
    await ui.getByText(/项目 Owner .*跟进变化中/).waitFor()
    await click('选择原文件并启用检查')
    await click('立即核对文件')
    await ui.getByText('已核对，原文件版本未变化').waitFor()
    await click('停止文件检查')
    await click('选择原文件并启用检查')
    await ui.getByText('立即核对文件').waitFor()
    await click('预览本机分镜')
    await ui.getByText(/镜头 1 .*字幕/).waitFor()
    await click('确认保存分镜')
    await ui.getByText(/本机分镜 .*已保存/).waitFor()
    await ui.getByText(/^协同时间线/).click()
    const eventFilter=ui.getByLabel('筛选协同时间线')
    await eventFilter.selectOption('decisions')
    await click('查看转交')
    expect(await ui.locator('[data-room-ref]:focus').innerText()).toContain('已保存')
    expect(await ui.getByRole('button',{name:'查看结论'}).count()).toBe(0)
    await eventFilter.selectOption('evidence')
    await click('查看结论')
    expect(await ui.locator('[data-room-ref]:focus').innerText()).toContain('已交卷')
    expect(await ui.getByRole('button',{name:'查看转交'}).count()).toBe(0)
    await click('我来接管')
    await ui.getByRole('button',{name:'恢复协同'}).waitFor()
    expect(await ui.getByRole('button',{name:'导出 HTML 报告'}).isDisabled()).toBe(true)
    await click('恢复协同')
    await click('导出 HTML 报告')
    await ui.getByText('已保存第 2 版报告').waitFor()
    const html=readFileSync(workbook+'.html','utf8')
    for (const visible of ['已交叉复核','口径不同','十一月!B2','月份：十月']) expect(html).toContain(visible)
    for (const privateText of ['复查统计口径','表面上升','987654','未选保密信息','room-local']) expect(html).not.toContain(privateText)
    service.closeWorkbenchBrowser(event,id)
    const reopened=await service.openWorkbenchBrowser(event,input)
    await mount(ui,reopened.sessionId,null)
    await ui.getByText('共同报告 · 第 2 版').waitFor()
    await ui.getByText('查看第 1 版').click()
    expect(await ui.getByLabel('共同报告').innerText()).toContain('表面上升')
    expect(await changes()).toBe(1)
    expect(prompts).toHaveLength(6)
    await click('确认加入项目待办')
    await ui.getByText('复查统计口径 · 已加入项目').waitFor()
    expect(db.listTasks(project.id)).toHaveLength(1)
    expect(db.listTasks(project.id,{includeDrafts:true})).toHaveLength(2)
    await ui.getByText(/分歧跟踪/).click()
    await click('标为已处理')
    await ui.getByRole('button',{name:'重新跟进'}).first().waitFor()
    await click('重新跟进')
    await ui.getByRole('button',{name:'标为已处理'}).first().waitFor()
    await ui.getByText(/分歧跟踪/).click()
    await click('引用本轮原始资料')
    await ui.getByLabel('参与成员').selectOption('reviewer')
    await ui.getByLabel('协同问题').fill('请再看分母')
    await send()
    await ui.getByText('本轮基于历史摘录').waitFor()
    await ui.getByText('复核同事 · 已交卷').waitFor()
    expect(prompts).toHaveLength(7)
    expect(prompts[6]).toContain('用户主动选择的历史摘录')
    expect(await changes()).toBe(1)
    expect(await ui.getByRole('button',{name:'批准切换'}).count()).toBe(0)
    const recovered=await service.workspaceRoom(event,reopened.sessionId,{kind:'read'})
    expect(recovered.room.rounds[0]!.contexts?.map(c=>c.employee?.id)).toEqual(members.map(m=>m.id))
    expect(recovered.room.rounds[0]!.contexts?.map(c=>c.channelId)).toEqual(['channel-0','channel-1'])
    expect(JSON.stringify(recovered.room)).not.toContain('私有判断不允许发送')
    zip.updateFile('xl/a.xml',Buffer.from('<worksheet><sheetData><row><c r="B2" t="inlineStr"><is><t>留存 60/75</t></is></c></row></sheetData></worksheet>'))
    duringSave=()=>zip.writeZip(workbook)
    const report=recovered.room.reports.at(-1)!
    await expect(service.workspaceRoom(event,reopened.sessionId,{kind:'exportReport',revision:recovered.room.revision,
      artifactId:report.artifactId,version:2})).rejects.toThrow('原文件已换版')
    duringSave=()=>{}
    expect(readFileSync(workbook+'.html','utf8')).toBe(html)
    await ui.getByLabel('待复核报告').waitFor({timeout:7500})
    expect(service.listWorkbenchRooms()[0]?.needsReview).toBe(true)
    expect(prompts).toHaveLength(7)
    await service.readWorkbenchSource(event,reopened.sessionId,{kind:'file'})
    const updated = (await service.workspaceRoom(event,reopened.sessionId,{kind:'read'})).room
    expect(updated.outdated).toEqual([recovered.room.rounds[0]!.evidence[1]!])
    expect(updated.reports).toEqual(recovered.room.reports)
    expect(updated.transfers?.map(t=>t.state)).toEqual(['changed','changed'])
    expect(updated.deniedResources?.reviewer).toEqual(['mcp'])
    await ui.getByText('引用已变化，请用新版资料改写并复核后再导出。').waitFor({timeout:6500})
    expect(await ui.getByRole('button',{name:'导出 HTML 报告'}).isDisabled()).toBe(true)
    await ui.getByText(/^协同时间线/).click()
    await ui.getByLabel('筛选协同时间线').selectOption('evidence')
    await click('查看引用')
    expect(await ui.locator('details[open][data-room-ref]:focus').innerText()).toContain('十一月!B2')
    const taskId=updated.taskLinks[1]!.taskId
    await expect(service.workspaceRoom(event,reopened.sessionId,{kind:'taskConfirm',taskId,revision:updated.revision})).rejects.toThrow('引用已换版')
    await service.workspaceRoom(event,reopened.sessionId,{kind:'taskReject',taskId,revision:updated.revision})
    await expect(service.workspaceRoom(event,reopened.sessionId,{kind:'exportReport',revision:updated.revision+1,
      artifactId:updated.reports.at(-1)!.artifactId,version:2})).rejects.toThrow('引用已换版')
    expect(db.listTasks(project.id,{includeDrafts:true})).toHaveLength(1)
    await expect(service.workspaceRoom(event,reopened.sessionId,{kind:'preview',revision:updated.revision+1,ask:{
      archiveRoundId:recovered.room.rounds[0]!.id,snapshotId:'',channelId:'local',modelId:'mock',question:'旧版本',audience:'discussion',
    }})).rejects.toThrow('换版')
    expect(prompts).toHaveLength(7)
    const active=await service.openWorkbenchBrowser(event,input)
    await mount(ui,active.sessionId,null)
    // 两次保存之间未重新打开资料对照，直接重选当前原件仍能核对。
    zip.updateFile('xl/a.xml',Buffer.from(zip.readAsText('xl/a.xml').replace('60/75','60/75（最终）')))
    zip.writeZip(workbook)
    await click('选择新版文件并预览双人核对')
    const outgoing=await ui.getByLabel('换版实际发送内容').innerText()
    expect(outgoing).toContain('60/75（最终）')
    expect(outgoing).toContain('43/67')
    for(const hidden of ['51/75','表面上升','未选保密信息','复算通过']) expect(outgoing).not.toContain(hidden)
    expect(prompts).toHaveLength(7)
    const originalBytes=readFileSync(workbook)
    writeFileSync(workbook,'new alteration')
    await click('确认独立核对新版')
    await ui.getByText(/原文件已变化或预览已过期/).waitFor()
    expect(prompts).toHaveLength(7)
    writeFileSync(workbook,originalBytes)
    await click('选择新版文件并预览双人核对')
    await click('确认独立核对新版')
    await ui.getByText('新分母不支持因果判断',{exact:true}).waitFor()
    expect(prompts[7]).toEqual(prompts[8])
    expect(JSON.parse(prompts[7]!).history).toEqual([])
    await click('讨论本次分歧')
    await send()
    await ui.getByText('新分母不支持因果判断',{exact:true}).nth(1).waitFor()
    expect(JSON.parse(prompts[9]!).history).toHaveLength(1)
    await click('按双人核对结果改写')
    await send()
    await ui.getByText('新版需分列 43/67、60/75，不能据此推断原因',{exact:true}).waitFor()
    expect(JSON.parse(prompts[11]!).reportTask.recheckFindings).toHaveLength(2)
    await click('请另一位成员复核')
    await send()
    await ui.getByRole('button',{name:'采用修订'}).first().waitFor()
    expect(prompts[12]).not.toContain('新分母不支持因果判断')
    expect(prompts[12]).not.toContain('51/75')
    await click('采用修订')
    await ui.getByText('共同报告 · 第 3 版').waitFor()
    await click('导出 HTML 报告')
    await ui.getByText('已保存第 3 版报告').waitFor()
    const latest=readFileSync(workbook+'.html','utf8')
    expect(latest).toContain('60/75')
    expect(latest).toContain('第 2 版换版后双人独立核对')
    expect(latest).not.toContain('新分母不支持因果判断')
    const third=(await service.workspaceRoom(event,active.sessionId,{kind:'read'})).room
    expect(third.transfers?.map(t=>t.state)).toEqual(['changed','changed'])
    expect(third.reports.at(-1)?.paragraphs[0]?.id).toBe(updated.reports.at(-1)?.paragraphs[0]?.id)
    expect(!!third.reports.at(-1)?.paragraphs[0]?.reviewId).toBe(true)
    await click('预览 Owner 跟进')
    await click('确认交给 Owner')
    await ui.getByText(/项目 Owner .*第 3 版.*跟进变化中/).waitFor()
    const renewed=(await service.workspaceRoom(event,active.sessionId,{kind:'read'})).room
    expect(renewed.transfers?.at(-1)?.fileWatch).toBeUndefined()
    expect(renewed.transfers?.at(-1)?.version).toBe(3)
    expect(latest).not.toContain('51/75')
    expect(service.listWorkbenchRooms()[0]?.needsReview).not.toBe(true)
    expect(prompts).toHaveLength(13)
    expect(await changes()).toBe(1)
    service.closeWorkbenchBrowser(event,active.sessionId)
    service.closeWorkbenchBrowser(event,reopened.sessionId)
    expect(service.listWorkbenchRooms()[0]?.updatedAt).toBeGreaterThan(0)
    binding.unbindWorkspaceFromProject(project.id,'ws')
    expect(service.listWorkbenchRooms()).toEqual([])
    await expect(service.openWorkbenchBrowser(event,input)).rejects.toThrow('绑定不可用')
    db.closeProjectDb()
  } finally {
    await browser.close()
    server.stop(true)
    rmSync(dir,{recursive:true,force:true})
  }
},45000)

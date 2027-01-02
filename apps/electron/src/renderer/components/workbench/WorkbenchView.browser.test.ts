import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from '@playwright/test'
import type { AgentSendInput } from '@gravitas/shared'

const root = resolve(import.meta.dir, '../../../../../..')
const renderer = join(root, 'apps/electron/src/renderer')
const dir = mkdtempSync(join(tmpdir(), 'gravitas-home-workbench-'))
const browserAvailable = existsSync(chromium.executablePath())
const browserTest = browserAvailable ? test : test.skip
let browser: Browser | undefined
let page: Page

interface BrowserCalls {
  open: Array<{ workspaceId: string; url: string; bounds: { width: number } }>
  navigate: Array<{ sessionId: string; url: string }>
  create: Array<{ sessionId: string; url: string }>
  select: Array<{ sessionId: string; tabId: string }>
  closeTab: Array<{ sessionId: string; tabId: string }>
  capture: string[]
  close: string[]
}

beforeAll(async () => {
  if (!browserAvailable) return
  const entry = join(dir, 'entry.tsx')
  writeFileSync(entry, `
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import { Provider, createStore, useAtomValue } from 'jotai'
    import { ModeSwitcher } from '${renderer}/components/app-shell/ModeSwitcher'
    import { StudioSurface } from '${renderer}/components/workbench/StudioSurface'
    import { homePageAtom, studioSessionAtom } from '${renderer}/atoms/active-view'
    import { WorkbenchView } from '${renderer}/components/workbench/WorkbenchView'
    import { StudioHistoryWork } from '${renderer}/components/workbench/StudioHistoryWork'
    import { StudioBoard } from '${renderer}/components/workbench/StudioBoard'
    import { studioBoardMetrics } from '@gravitas/shared'
    import { historicalWorkPositionKey, rememberHistoricalWorkScope } from '${renderer}/components/workbench/workbench-model'
    import { NewMediaModuleView } from '${renderer}/components/new-media/NewMediaModuleView'
    import { activeViewAtom, studioProjectIdAtom, studioStartAtom } from '${renderer}/atoms/active-view'
    import { draftSessionIdsAtom } from '${renderer}/atoms/draft-session-atoms'
    import { appModeAtom } from '${renderer}/atoms/app-mode'
    import { agentSessionsAtom, currentAgentSessionIdAtom, currentAgentWorkspaceIdAtom, agentChannelIdAtom, agentModelIdAtom } from '${renderer}/atoms/agent-atoms'
    import { channelsAtom, conversationsAtom, currentConversationIdAtom } from '${renderer}/atoms/chat-atoms'
    import { ownerConversationNavigationAtom } from '${renderer}/atoms/project-owner-management-atoms'
    import { previewFileMapAtom } from '${renderer}/atoms/preview-atoms'

    const store = createStore()
    const projects = Array.from({length: window.projectCount}, (_, index) => ({
      id: 'p' + index, title: '项目 ' + index, status: 'active', updatedAt: 100 + index,
    }))
    const approval = {id:'approval-1', targetId:'draft-1', kind:'publish', platform:'xiaohongshu',
      summary:'待审发布申请', status:'pending_approval', requestedAt:100, attempts:0}
    const capabilityApproval = {id:'transfer-1', title:'迁移方法候选', sourceType:'employee_capability', summary:'复核合成样本',
      status:'pending', createdAt:130, proposedChange:{type:'employee_capability_adopt', agentId:'target', scope:'role',
        versionNumber:2, content:'方法正文', contentHash:'candidate-hash', evaluation:{splitHash:'split-proof',
          transferSource:{agentId:'source',versionId:'source-version',contentHash:'source-hash'}}}}
    const capabilityDecisions = []
    const previewRequests = []
    const ok = value => ({ok:true, value})
    const empty = async () => []
    const savedFollowUps = []
    const openedWorkSources = []
    const browserCalls = {open:[],navigate:[],create:[],select:[],closeTab:[],capture:[],bounds:[],close:[]}
    let browserSession = null
    const agentQuestions = []
    if (!crypto.randomUUID) Object.defineProperty(crypto, 'randomUUID', { value: () => '12345678-1234-4234-8234-123456789012' })
    const conflictAt = Math.floor(Date.now() / 60000) * 60000 + 3600000
    const project = {
      saveOwnerFollowUp: async input => { savedFollowUps.push(input); return ok({...input, state:'scheduled', revision:4}) },
      listProjects: async () => projects,
      getOwnerWorkbench: async ({projectId}) => window.rescheduleFixture ? ok({
        projectId, errors: [], decisions: [], planChanges: [], planState:'confirmed',
        followUp:{id:'check-'+projectId, state:'scheduled', check:'例行核对', dueAt:conflictAt, revision:3},
        schedule:{projectId, state:'waiting', reason:'等待例行核对'},
      }) : ok({
        projectId, errors: [], planChanges: [], planState: 'confirmed',
        decisions: projectId === 'p0' ? [{id:'q1', title:'回答 Owner 的问题', taskId:'source-task'}] : [],
        followUp: projectId === 'p0' ? {id:'next', state:'scheduled', check:'检查回执', dueAt:1797415800000} : undefined,
        delivery: projectId === 'p0' ? 'delivered' : undefined,
        latestDeliveryAt: projectId === 'p0' ? 1797415700000 : undefined,
        schedule: {projectId, state:projectId === 'p0' ? 'waiting' : 'ready',
          reason:projectId === 'p0' ? '等待业务验收' : '已准备', nextAction:projectId === 'p0' ? 'await_business_acceptance' : 'execute'},
      }),
      onOwnerManagementChanged: () => () => {},
      onProjectActivityChanged: () => () => {},
    }
    window.auditRequests=[]
    window.electronAPI = {
      listAgentTraces:async()=>({runs:[{traceId:'t',calls:[],startedAt:1,toolCount:1,assetCount:0}]}),
      listPendingUnknownActionsForReview:async()=>[{sessionId:'agent-1'},{sessionId:'different'}],
      getAgentRetryReview:async()=>null,
      getAgentTraceReview:async()=>({ready:true,traceFingerprint:'abc',messages:[],assets:[],tools:[{id:'t',name:'read',outcome:'error'}]}),
      checkAgentWork:async input=>{
        window.auditRequests.push(input)
        return input.token ? {review:'未核实原始报表',destination:'模拟'} : {token:'nonce',destination:'模拟',prompt:'示例问题',system:'复核'}
      },
      getSettings: async () => ({}), updateSettings: async () => ({}),
      createAgentSession: async () => ({id:'agent-new',title:'当前页问答',workspaceId:'ws',updatedAt:400,createdAt:400}),
      sendAgentMessage: async input => { agentQuestions.push(input) },
      listFileEvents: async () => [
        {id:'file-1', sessionId:'agent-1', action:'write', at:200, filePath:'报告.html', resolvedPath:'/original/报告.html'},
        {id:'file-2', sessionId:'agent-1', action:'write', at:150, filePath:'已移走.md', resolvedPath:'/original/已移走.md'},
      ],
      resolveFilePath: async (path, options) => {
        previewRequests.push({path, ...options})
        return path.endsWith('报告.html') ? {resolvedPath:path} : null
      },
      workbenchBrowser: {
        library: async (id,action) => {
          ;(window.libraryCalls ??= []).push({id,action})
          return {tabs:[{url:'https://example.invalid/',title:'上次页面'}],active:0,bookmarks:[],excerpts:[],
            history:action?.kind==='clear-history'?[]:[{url:'https://example.invalid/',title:'浏览记录样例',at:1}]}
        },
        rooms:async()=>window.revoked?[]:[{projectId:'p0',workspaceId:'ws-other',project:'联测项目',workspace:'协作环境',accountRef:'secondary',updatedAt:10,needsReview:true}],
        room: async (id, command) => {
          const room = window.room ??= { id:'r', revision:0, members:['user','analyst','reviewer'], rounds:[], evidence:[], outdated:[], timeline:[], operations:[], taskLinks:[], reports:[], changes:[], observed:[] }
          if (command.kind === 'preview') {
            window.roomAsk = command.ask
            return {room:structuredClone(room),preview:{token:'p',destination:'本机模拟',agents:['analyst','reviewer'],prompt:command.ask.question}}
          }
          if (command.kind === 'append') {
            room.revision++
            room.reports=[{artifactId:"report-id",version:1,baseVersion:0,paragraphs:[{id:'p1',roundId:command.roundId,agent:command.agent}]}]
          }
          if (command.kind === 'submit' && command.token === 'p') {
            room.revision++
            room.timeline.push({at:10,actor:'system',text:'已固定看板引用',ref:'e'})
            room.evidence = [{id:'e', title:'看板', location:'第 2 行', text:'本月 43/67', version:'v1'}]
            room.rounds.push({id:'r1',question:window.roomAsk.question,at:10,audience:window.roomAsk.audience,evidence:['e'],
              replies:['analyst','reviewer'].map((agent,i)=>({agent,state:'done',message:i?'分母存在差异':'指标发生变化',citations:['e'],dissent:!!i}))})
          }
          return {room:structuredClone(room)}
        },
        read: async (_, request) => {
          const file = request.kind === 'file'
          return { label:file?'报告.csv':'网页',kind:request.kind,snapshot:{snapshotId:file?'doc':'web',version:'1234',capturedAt:100,missingReasons:[]},rows:[{location:'第 1 行',text:file?'收入 15 元':'收入 10 元'}, {location:'第 11 行',text:'差额 HKD 700.00'}, {location:'第 12 行',text:'差额 HKD 0.00'}] }
        },
        fileQuestions: async (_, key, turn) => key === 'doc' ? [{ sessionId:'linked', turnId:'asked', currentRow:0,
          excerpts:turn === 'asked' ? ['原答复 [2]'] : undefined, at:1000, citation:2, row:0, comparison:'initial', state:'changed' }] : [{ sessionId:'linked', turnId:'asked', currentRow:0, at:1000,
          citation:1, row:0, comparison:'initial', state:'same', excerpts:turn === 'asked' ? ['上期 [1]'] : undefined }],
        locateAnswer: async (_, key, turn, citation) => key === 'web' && turn === 'asked' && citation === 1 ? 'located' : 'changed',
        videoImpact: async () => [{ title: '两期比较', assetId: '12345678', shots: [{ index: 1, state: 'changed' }] }],
        storyboard: async (_, input) => { window.savedStoryboard = input; return { id: 'new-topic', title: input.title } },
        compare: async (_, picks, corrects) => ({ snapshot:{snapshotId:'combined',version:'v1',sourceId:'comparison-1',missingReasons:['仅选定摘录']},text:(corrects ? '修正 '+corrects : '核对结果')+' '+JSON.stringify(picks) }),
        remove: async () => undefined,
        open: async input => {
          browserCalls.open.push(input)
          browserSession = {sessionId:'browser-1',tabs:[{tabId:'tab-1',url:input.url || '',title:'示例页面',loading:false,visible:true}]}
          return browserSession
        },
        navigate: async (sessionId,url) => { browserCalls.navigate.push({sessionId,url}); browserSession.tabs[0].url=url; return browserSession },
        createTab: async (sessionId,url) => { browserCalls.create.push({sessionId,url}); browserSession.tabs=[{tabId:'tab-1',title:'示例页面',url:'',loading:false,visible:false},{tabId:'tab-2',title:'新标签',url:url || '',loading:false,visible:true}]; return browserSession },
        selectTab: async (sessionId,tabId) => { browserCalls.select.push({sessionId,tabId}); browserSession.tabs.forEach(tab => {tab.visible=tab.tabId===tabId}); return browserSession },
        closeTab: async (sessionId,tabId) => { browserCalls.closeTab.push({sessionId,tabId}); browserSession.tabs=browserSession.tabs.filter(tab => tab.tabId!==tabId); return browserSession },
        preview: async input => ({clientQueueId:'preview-1',source:'示例页面',destination:'本地 · model-a',text:'本轮已冻结的正文 ' + input.snapshotId}),
        captureSnapshot: async sessionId => { browserCalls.capture.push(sessionId); return {tabId:'tab-1',snapshot:{snapshotId:'snapshot-1',sourceId:'source-1',capturedAt:100,version:'v1',contentDigest:'a'.repeat(64),coverage:'complete',missingReasons:[]}} },
        createEvidence: async () => ({evidence:{evidenceId:'evidence-1',snapshotId:'snapshot-2',locator:{kind:'html',value:'{"quote":"合计 200"}'},quoteDigest:'b'.repeat(64),sourceRoot:'source-1',version:'v2'},snapshot:{snapshotId:'snapshot-2',sourceId:'source-1',capturedAt:200,version:'v2',contentDigest:'b'.repeat(64),coverage:'complete',missingReasons:[]}}),
        locateEvidence: async () => ({status:window.changed ? 'changed' : 'located',evidence:{evidenceId:'evidence-1'}}),
        setBounds: async (sessionId,bounds) => { browserCalls.bounds.push({sessionId,bounds}) },
        close: async sessionId => { browserCalls.close.push(sessionId) },
      },
      paa:{project, calendarSync:{readSystemCalendar:async options => {
        if(!options.busyOnly)throw Error('只读忙闲')
        const end=conflictAt+(window.newConflict ? 180000 : 120000)
        return {success:true,events:[{startTime:new Date(conflictAt).toISOString(),endTime:new Date(end).toISOString()}]}
      }}, projectWorkspace:{listByWorkspace: async () => window.revoked ? [] : [{projectId:'p0'}]}, ...(window.capabilityFixture ? {agentEmployees:{
        listCapabilityApprovals:async()=>capabilityApproval.status==='pending' ? [{...capabilityApproval}] : [],
        resolveCapabilityApproval:async(id,decision,reason)=>{
          capabilityDecisions.push({id,decision,reason})
          capabilityApproval.status='approved'
          return {...capabilityApproval,executionStatus:'failed', executionError:'目标样本已失效'}
        },
      }} : {}), newMedia:{
        content:{listDrafts:empty,listPublicationJobs:empty},
        controlledOutbound:{list:async()=>[{...approval}],listExecutors:empty, approve:async()=>{approval.status='approved';return {...approval}}},
        community:{listEngagements:empty},listening:{listQueries:empty,listMentions:empty},
        analytics:{listSnapshots:empty,listTrends:empty,getReport:async()=>null},
        xiaohongshuHandoff:{list:empty},accounts:{list:empty},seriesPlan:{list:empty},
      }},
    }
    store.set(agentSessionsAtom,[{id:'agent-1',title:'报告会话',workspaceId:'ws',updatedAt:300,createdAt:1}])
    store.set(currentAgentWorkspaceIdAtom,'ws')
    store.set(channelsAtom,[{enabled:true,id:'local',name:'本地渠道',models:[{id:'room-local',enabled:true}]}])
    store.set(agentChannelIdAtom,'channel-a')
    store.set(agentModelIdAtom,'model-a')
    store.set(conversationsAtom,[{id:'chat-1',title:'原聊天',updatedAt:250,createdAt:1}])
    window.fixture = {
      boardWatch:()=>{
        window.boardWatchView={enabled:true,status:'overdue',lastSuccessAt:1,nextAt:2,sourceScopeChanged:true}
        window.boardWatchCalls=[]
        project.studioOwnerWatch=async input=>{
          window.boardWatchCalls.push(input)
          return structuredClone(window.boardWatchView)
        }
        project.studioMaterials=async()=>({ rows:[], notices:[], projectObservation:structuredClone(window.boardObservation) })
        store.set(activeViewAtom,'project-studio')
      },
      conversation:()=>{
        projects[0].title = projects[1].title
        store.set(ownerConversationNavigationAtom,{projectId:'p0',at:1})
        store.set(agentSessionsAtom,[{id:'agent-project',title:'报告会话',projectId:'p1',workspaceId:'ws',updatedAt:300,createdAt:1}])
        store.set(currentAgentSessionIdAtom,'agent-project')
        store.set(appModeAtom,'agent')
        store.set(activeViewAtom,'conversations')
      },
      location:()=>({page:store.get(homePageAtom),session:store.get(studioSessionAtom)}),
      delayedWork:()=>{
        const source = {projectId:'p0',workspaceId:'ws',workId:'w0',sessionId:'agent-1',archived:false}
        rememberHistoricalWorkScope(source.projectId,source.workspaceId)
        localStorage.setItem(historicalWorkPositionKey(source.projectId,source.workspaceId),source.workId)
        project.studioHistoryWork=({kind})=>kind==='list'
          ? Promise.resolve({works:[{id:source.workId,title:'B2 合成 Work',status:'active',sources:[{...source,available:true}]}]})
          : new Promise(resolve=>{window.finishWorkLookup=()=>resolve({source})})
      },
      workDetail:()=>{
        window.workDetailFixture=true
        const source = {projectId:'p0',workspaceId:'ws',workId:'w0',sessionId:'agent-1',archived:false}
        project.studioHistoryWork=({kind})=>kind==='list'
          ? Promise.resolve({works:[{id:source.workId,title:'B2 合成 Work',revision:1,status:'active',issue:'',goals:[],tasks:[],
              sources:[{...source,title:'合成历史会话',available:true}]}],goals:[],tasks:[]})
          : new Promise(resolve=>{window.finishWorkLookup=()=>resolve({source})})
        project.studioMaterials=async()=>({rows:[],notices:[]})
        store.set(activeViewAtom,'project-studio')
      },
      workConflict:()=>{
        window.workDetailFixture=true
        window.workConflictCalls=[]
        const source = {projectId:'p0',workspaceId:'ws',workId:'w0',sessionId:'agent-1',archived:false}
        const conflict = {id:'conflict-1',baseRevision:1,currentRevision:2,
          proposed:{issue:'第二版问题',goalIds:[]},changedFields:['issue'],recordedAt:1700000000000}
        project.studioHistoryWork=async request=>{
          window.workConflictCalls.push(request)
          if(request.kind==='list') return {works:[{id:source.workId,title:'B2 合成 Work',revision:2,status:'active',
            issue:'第一版问题',goals:[],tasks:[],sources:[{...source,title:'合成历史会话',available:true}],conflicts:[conflict]}],goals:[],tasks:[]}
          return {works:[{id:source.workId,title:'B2 合成 Work',revision:3,status:'active',issue:'第一版问题',goals:[],tasks:[],
            sources:[{...source,title:'合成历史会话',available:true}]}],goals:[],tasks:[],focusedWorkId:source.workId}
        }
        project.studioMaterials=async()=>({rows:[],notices:[]})
        store.set(activeViewAtom,'project-studio')
      },
      openedWorkSources:()=>openedWorkSources,
      history:()=>{
        store.set(draftSessionIdsAtom,new Set(['unsent']))
        store.set(conversationsAtom,[
          {id:'older',title:'同名讨论',updatedAt:100,createdAt:1},
          {id:'archived',title:'已归档',updatedAt:500,createdAt:1,archived:true},
          {id:'unsent',title:'空草稿',updatedAt:600,createdAt:1},
          {id:'newer',title:'同名讨论',updatedAt:300,createdAt:1},
        ])
      },
      workbench:()=>store.set(activeViewAtom,'workbench'),
      facts:()=>({view:store.get(activeViewAtom),project:store.get(studioProjectIdAtom),start:store.get(studioStartAtom),mode:store.get(appModeAtom),
        owner:store.get(ownerConversationNavigationAtom), agentId:store.get(currentAgentSessionIdAtom),
        chatId:store.get(currentConversationIdAtom), preview:store.get(previewFileMapAtom).get('agent-1'), previewRequests, savedFollowUps, conflictAt, browserCalls, agentQuestions, capabilityDecisions}),
    }
    function App() {
      const view=useAtomValue(activeViewAtom)
      const session=useAtomValue(currentAgentSessionIdAtom)
      if(view==='project-studio' && window.workDetailFixture) return <StudioHistoryWork projectId="p0" workspaceId="ws"
        openSource={id=>openedWorkSources.push(id)}/>
      if(view==='project-studio' && window.boardWatchView) return <StudioBoard projectId="p0" description=""
        data={{rows:[],states:new Map(),metrics:studioBoardMetrics([],[]),docs:[],members:[],taskError:false,libraryError:false}}
        tasks={()=>{}} ask={()=>{}} owner={()=>{window.openedBoardOwner='p0'}} bindings={()=>{window.openedBoardBindings='p0'}}/>
      if(view==='conversations' && session==='agent-project') return <StudioSurface>对话内容</StudioSurface>
      return <><ModeSwitcher/><button type="button" onClick={window.fixture.workbench}>打开工作台</button>
        {view==='workbench' ? <WorkbenchView/> : view==='new-media' ? <NewMediaModuleView/> : <p>当前视图：{view}</p>}</>
    }
    createRoot(document.getElementById('root')).render(<Provider store={store}><App/></Provider>)
  `)
  await build({
    entryPoints: [entry], outfile: join(dir, 'entry.js'), bundle: true, platform: 'browser', jsx: 'automatic',
    loader: { '.md': 'text', '.mp3': 'dataurl', '.png': 'dataurl', '.webp': 'dataurl', '.svg': 'dataurl' },
    nodePaths: [join(root, 'node_modules'), join(root, 'apps/electron/node_modules')],
    alias: { '@/types': join(root, 'apps/electron/src/types'), '@': renderer }, define: { 'process.env.NODE_ENV': '"test"' }, logLevel: 'silent',
  })
  await Bun.$`${join(root, 'node_modules/.bin/tailwindcss')} -c tailwind.config.js -i src/renderer/styles/globals.css -o ${join(dir, 'app.css')}`.cwd(join(root, 'apps/electron')).quiet()
  browser = await chromium.launch({ headless: true, args: process.platform === 'darwin' ? ['--single-process', '--no-zygote'] : [] })
  page = await browser.newPage()
}, 30000)

afterAll(async () => {
  await browser?.close()
  rmSync(dir, { recursive: true, force: true })
})

let fixtureIndex = 0
async function renderWorkbenchFixture(count: number, width: number, reschedule = false, capability = false) {
  // 每个样例使用独立页面。让 Chromium 直接加载同一份构建产物，避免逐次通过 Playwright 传送整个工作台脚本。
  const html = join(dir, `workbench-${++fixtureIndex}.html`)
  writeFileSync(html, `<meta charset="utf-8"><link rel="stylesheet" href="./app.css"><div id="root"></div>
    <script>window.projectCount=${count};window.rescheduleFixture=${reschedule};window.capabilityFixture=${capability}</script>
    <script src="./entry.js"></script>`)
  await page.setViewportSize({ width, height: 850 })
  await page.goto(pathToFileURL(html).href)
}

for (const count of [1, 10, 30]) {
  browserTest(`${count} 个真实来源项目可从工作台进入原会话、成果验收和文件 Review`, async () => {
    const errors: string[] = []
    const captureError = (error: Error) => { errors.push(error.message) }
    page.on('pageerror', captureError)
    page.setDefaultTimeout(5000)
    try {
      await renderWorkbenchFixture(count, count === 30 ? 420 : 1280)
      await page.getByText('当前视图：conversations').waitFor()
      const workbench = page.getByRole('button', { name: '打开工作台' })
      await workbench.click()
      await page.getByRole('region', { name: '接下来' }).getByText('检查回执', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Owner 已交付成果' }).waitFor()
      const projects = page.getByRole('region', { name: '项目进展' })
      await projects.getByText(`项目 ${count - 1}`, { exact: true }).waitFor()
      expect(await projects.getByRole('listitem').count()).toBe(count)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await page.getByRole('button', { name: '查看待验收成果 · 审阅成果并验收' }).click()
      expect(await page.evaluate('window.fixture.facts().owner')).toMatchObject({ projectId: 'p0', focus: 'decisions' })
      await workbench.click()
      await page.getByRole('button', { name: '去 Owner 对话 · 回答 Owner 的问题' }).click()
      expect(await page.evaluate('window.fixture.facts().owner')).toMatchObject({ projectId: 'p0', taskId: 'source-task', focus: 'discussion' })

      await workbench.click()
      await page.getByRole('button', { name: '文件', exact: true }).click()
      await page.getByRole('button', { name: '打开文件 Review · 报告.html' }).click()
      await page.waitForFunction('window.fixture.facts().preview?.filePath === "/original/报告.html"')
      expect(await page.evaluate('window.fixture.facts()')).toMatchObject({
        view: 'conversations', agentId: 'agent-1', preview: { readOnly: true, exactPath: true },
        previewRequests: [{ path: '/original/报告.html', sessionId: 'agent-1', exactPath: true }],
      })

      await workbench.click()
      await page.getByRole('button', { name: '打开文件 Review · 已移走.md' }).click()
      await page.waitForFunction('window.fixture.facts().previewRequests.length === 2')
      expect(await page.evaluate('window.fixture.facts()')).toMatchObject({
        view: 'conversations', agentId: 'agent-1', preview: { filePath: '/original/报告.html' },
      })

      await workbench.click()
      await page.getByRole('button', { name: '智能体', exact: true }).click()
      await page.getByText('当前视图：conversations').waitFor()
      await workbench.click()
      await page.getByRole('button', { name: '对话', exact: true }).click()
      await page.getByRole('button', { name: '继续对话 · 原聊天' }).click()
      expect(await page.evaluate('window.fixture.facts()')).toMatchObject({ mode: 'chat', chatId: 'chat-1', view: 'conversations' })
      expect(errors).toEqual([])
    } finally {
      page.off('pageerror', captureError)
    }
  }, 20000)
}

browserTest('待审批跳到原操作，来源批准后返回工作台时待办消失', async () => {
  page.setDefaultTimeout(5000)
  await renderWorkbenchFixture(1, 1280)
  await page.getByRole('button', { name: '打开工作台' }).click()
  await page.getByRole('button', { name: '去审批 · 待审发布申请' }).click()
  const original = page.locator('#outbound-approval-1')
  await original.getByRole('button', { name: '批准', exact: true }).waitFor()
  await page.waitForFunction('document.activeElement?.id === "outbound-approval-1"')
  await original.getByRole('button', { name: '批准', exact: true }).click()
  await original.getByText('待执行').waitFor()
  await page.getByRole('button', { name: '打开工作台' }).click()
  await page.getByRole('button', { name: '去审批 · 待审发布申请' }).waitFor({ state: 'detached' })
}, 15000)

browserTest('工作台员工审批展示冻结来源、要求填写理由，并如实报告执行失败', async () => {
  await renderWorkbenchFixture(1, 1280, false, true)
  await page.getByRole('button', { name: '打开工作台' }).click()
  await page.getByRole('button', { name: '去审批 · 迁移方法候选' }).click()
  const dialog = page.getByRole('dialog', { name: '迁移方法候选' })
  const approve = dialog.getByRole('button', { name: '同意并激活' })
  expect(await approve.isDisabled()).toBe(true)
  await dialog.getByText('查看 AI 员工能力候选').click()
  await dialog.getByText('source-version', { exact: true }).waitFor()
  await dialog.getByText('split-proof', { exact: true }).waitFor()
  await dialog.getByRole('textbox', { name: '审批理由（同意时必填）' }).fill('核对来源与留出证据')
  await approve.click()
  await dialog.getByRole('alert').getByText('目标样本已失效').waitFor()
  expect(await page.evaluate<unknown>('window.fixture.facts().capabilityDecisions')).toEqual([
    { id: 'transfer-1', decision: 'approve', reason: '核对来源与留出证据' },
  ])
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('button', { name: '去审批 · 迁移方法候选' }).waitFor({ state: 'detached' })
}, 15000)

browserTest('跨项目跟进冲突只在确认后按原版本保存改期', async () => {
  await renderWorkbenchFixture(2, 1280, true)
  await page.getByRole('button', { name: '打开工作台' }).click()
  await page.getByText('跨项目安排核对 · 1 条线索').click()
  await page.getByRole('button', { name: '审核改期' }).first().click()
  const form = page.getByRole('form', { name: '持续跟进' })
  await form.getByRole('heading', { name: '修改持续跟进' }).waitFor()
  expect(await page.evaluate<number>('window.fixture.facts().savedFollowUps.length')).toBe(0)
  await form.getByRole('button', { name: '保存跟进' }).click()
  await form.waitFor({ state: 'detached' })
  const facts = await page.evaluate<{ conflictAt: number; savedFollowUps: unknown[] }>('window.fixture.facts()')
  expect(facts.savedFollowUps).toMatchObject([{ projectId:'p0', id:'check-p0', expectedRevision:3, check:'例行核对', dueAt:facts.conflictAt + 60_000 }])
}, 15000)

browserTest('G44 工作台可打开浏览、管理标签并在关闭时释放会话', async () => {
  await renderWorkbenchFixture(1, 1280)
  await page.getByRole('button', { name: '打开工作台' }).click()
  await page.getByRole('button', { name: '浏览网页' }).click()
  await page.getByRole('textbox', { name: '网页地址' }).fill('example.com')
  await page.getByRole('button', { name: '启用浏览' }).click()
  await page.getByRole('tab', { name: '示例页面' }).waitFor()

  let calls = await page.evaluate<BrowserCalls>('window.fixture.facts().browserCalls')
  expect(calls.open[0]).toMatchObject({ workspaceId: 'ws', url: 'example.com' })
  expect(calls.open[0]!.bounds.width).toBeGreaterThan(0)

  await page.getByRole('button', { name: '新建标签' }).click()
  await page.getByRole('tab', { name: '新标签' }).waitFor()
  await page.getByRole('tab', { name: '示例页面' }).click()
  await page.getByRole('button', { name: '关闭标签 新标签' }).click()
  await page.getByRole('textbox', { name: '网页地址' }).fill('https://example.com/next')
  await page.getByRole('button', { name: '转到', exact: true }).click()
  await page.getByRole('button', { name: '读取当前页' }).click()
  await page.getByRole('status').filter({ hasText: '已读取当前页' }).waitFor()
  await page.getByRole('button', { name: '关闭浏览' }).click()

  calls = await page.evaluate<BrowserCalls>('window.fixture.facts().browserCalls')
  expect(calls.create).toEqual([{ sessionId: 'browser-1', url: 'example.com' }])
  expect(calls.select).toEqual([{ sessionId: 'browser-1', tabId: 'tab-1' }])
  expect(calls.closeTab).toEqual([{ sessionId: 'browser-1', tabId: 'tab-2' }])
  expect(calls.navigate).toEqual([{ sessionId: 'browser-1', url: 'https://example.com/next' }])
  expect(calls.capture).toEqual(['browser-1'])
  expect(calls.close).toEqual(['browser-1'])
}, 20000)

browserTest('G46 当前页提问只向 Agent 发送问题与快照引用', async () => {
  await renderWorkbenchFixture(1, 1280)
  await page.getByRole('button', { name: '打开工作台' }).click()
  await page.getByRole('button', { name: '浏览网页' }).click()
  await page.getByRole('button', { name: '启用浏览' }).click()
  await page.getByRole('button', { name: '读取当前页' }).click()
  await page.getByRole('button', { name: '保存选区证据' }).click()
  await page.getByText('已保存选区证据，可在同版页面回跳。').waitFor()
  await page.getByRole('textbox', { name: '关于当前页的问题' }).fill('这里怎么算的？')
  await page.getByRole('button', { name: '提问当前页' }).click()
  await page.getByText('本轮已冻结的正文 snapshot-2').waitFor()
  expect(await page.evaluate<number>('window.fixture.facts().agentQuestions.length')).toBe(0)
  await page.getByRole('button', { name: '取消发送' }).click()
  expect(await page.getByRole('button', { name: '确认发送' }).count()).toBe(0)
  await page.getByRole('button', { name: '提问当前页' }).click()
  await page.getByRole('button', { name: '确认发送' }).waitFor()
  await page.getByRole('textbox', { name: '关于当前页的问题' }).fill('问题已变')
  expect(await page.getByRole('button', { name: '确认发送' }).count()).toBe(0)
  await page.getByRole('textbox', { name: '关于当前页的问题' }).fill('这里怎么算的？')
  await page.getByRole('button', { name: '提问当前页' }).click()
  await page.getByRole('button', { name: '确认发送' }).click()
  await page.waitForFunction('window.fixture.facts().agentQuestions.length === 1')
  const questions = await page.evaluate<AgentSendInput[]>('window.fixture.facts().agentQuestions')
  expect(questions[0]).toMatchObject({
    sessionId: 'agent-new', channelId: 'channel-a', modelId: 'model-a', workspaceId: 'ws', userMessage: '这里怎么算的？',
    sourceSnapshot: { sessionId: 'browser-1', snapshotId: 'snapshot-2' },
  })
  expect(questions[0]!.runtimeInstruction).toBeUndefined()
  expect(questions[0]!.userMessage).not.toContain('分子')
}, 20000)

browserTest('G44 返回浏览时保留本次归属和身份，撤销绑定后不恢复旧项目', async () => {
  await renderWorkbenchFixture(1, 1280)
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('打开工作台')
  await click('浏览网页')
  const project = page.getByLabel('浏览资料归属')
  const account = page.getByLabel('浏览身份')
  await project.selectOption('p0')
  await account.selectOption('secondary')
  await click('关闭浏览')
  await click('浏览网页')
  expect(await project.inputValue()).toBe('p0')
  expect(await account.inputValue()).toBe('secondary')
  await click('启用浏览')
  await page.getByRole('tab', { name: '示例页面' }).waitFor()
  const calls = await page.evaluate<BrowserCalls>('window.fixture.facts().browserCalls')
  expect(calls.open[0]).toMatchObject({workspaceId:'ws', projectId:'p0', accountRef:'secondary'})
  await click('关闭浏览')
  await page.evaluate('window.revoked = true')
  await click('浏览网页')
  await page.getByText(/原项目绑定不可用/).waitFor()
  expect(await project.inputValue()).toBe('')
}, 20000)

browserTest('G47 单独保存证据不打开整页提问，换版后必须重新取材', async () => {
  await renderWorkbenchFixture(1, 1280)
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('打开工作台')
  await click('浏览网页')
  await click('启用浏览')
  await click('保存选区证据')
  await page.getByText(/已保存选区证据/).waitFor()
  const submit = page.getByRole('button', { name: '提问当前页' })
  expect(await submit.count()).toBe(0)
  await click('读取当前页')
  await submit.waitFor()
  await page.evaluate('window.changed = true')
  await click('回跳证据')
  await page.getByText(/页面已换版/).waitFor()
  expect(await submit.count()).toBe(0)
  await click('读取当前页')
  await submit.waitFor()
  expect(await page.getByText(/页面已换版/).count()).toBe(0)
}, 20000)

browserTest('G49 搜索与已选原文不一致时阻断旧引用，明确选择后按新位置核对', async () => {
  await renderWorkbenchFixture(1, 1280)
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  for (const label of ['打开工作台', '浏览网页', '启用浏览', '读取当前页', '资料对照', '加入页面摘录']) await click(label)
  const panel = page.getByRole('complementary', { name: '资料对照' })
  const check = panel.getByRole('button', { name: '本机核对已选资料（1）' })
  const search = panel.getByLabel('查找 网页')
  await panel.getByLabel('比较数值 网页').selectOption('0')
  await check.click()
  await panel.getByText(/核对结果/).waitFor()
  await search.fill('700.00')
  expect(await check.isDisabled()).toBe(true)
  expect(await panel.getByText('引用到提问').count()).toBe(0)
  await click('选用第 11 行')
  expect(await panel.getByLabel('比较数值 网页').inputValue()).toBe('')
  await check.click()
  await panel.getByText(/核对结果/).waitFor()
  expect(await panel.locator('pre').textContent()).toContain('"row":1')
  await search.fill('未命中')
  expect(await check.isDisabled()).toBe(true)
  expect(await panel.getByText('引用到提问').count()).toBe(0)
  await search.fill('差额')
  expect(await check.isEnabled()).toBe(true)
  await search.fill('收入')
  expect(await check.isDisabled()).toBe(true)
  await click('清除查找')
  expect(await check.isEnabled()).toBe(true)
  expect(await panel.getByLabel('原文位置 网页').inputValue()).toBe('1')
}, 20000)

browserTest('G49 分栏勾选网页与文件，预览后移除一份立即撤掉原提问', async () => {
  await renderWorkbenchFixture(1, 1280)
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('打开工作台')
  await click('浏览网页')
  await click('启用浏览')
  await click('读取当前页')
  await click('资料对照')
  await click('加入页面摘录')
  await page.getByLabel('比较数值 网页').selectOption('0')
  await click('选择文件')
  await page.getByLabel('比较数值 报告.csv').selectOption('0')
  await click('本机核对已选资料（2）')
  const panel = page.getByRole('complementary', { name: '资料对照' })
  await panel.getByText(/核对结果/).waitFor()
  expect(await panel.locator('pre').textContent()).toContain('"numberIndex":0')
  await click('[2] 查看原文')
  expect(await page.evaluate<boolean>("document.activeElement?.tagName === 'ARTICLE' && document.activeElement.textContent.includes('报告.csv')")).toBe(true)
  await page.getByLabel('比较数值 报告.csv').selectOption('')
  await click('修正上次引用并重新核对')
  await panel.getByText(/修正 combined/).waitFor()
  expect(await panel.locator('pre').textContent()).not.toContain('"snapshotId":"doc","row":0,"numberIndex"')
  await click('追溯网页提问')
  await click('核对答复引用')
  await panel.getByText('上期 [1]').waitFor()
  await click('[1] 在当前网页定位')
  await panel.getByText('已在当前页标出答复原文。').waitFor()
  await click('追溯关联提问')
  await panel.getByText(/原文变化，需复核/).waitFor()
  expect(await panel.getByRole('button', { name: '打开原会话' }).count()).toBe(1)
  await click('核对答复引用')
  await panel.getByText('原答复 [2]').waitFor()
  await panel.getByText('[2] 查看新版位置（内容已变）').click()
  expect(await panel.locator('details[open] blockquote').textContent()).toContain('15 元')
  await click('检查此版对成片的影响')
  await panel.getByText(/镜头 2 原文变化/).waitFor()
  await click('用引用起草分镜')
  await page.getByLabel('分镜选题').fill('两期比较')
  await page.getByLabel('镜头 2 字幕').fill('虚构数据')
  expect(await page.getByRole('button', { name: '确认保存本机分镜' }).isDisabled()).toBe(true)
  await page.getByLabel('镜头 2 字幕').fill('15 元')
  await page.getByRole('button', { name: '删除该镜' }).first().click()
  await click('确认保存本机分镜')
  await panel.getByText(/已保存到本机/).waitFor()
  expect(await page.evaluate<unknown[]>('window.savedStoryboard.shots')).toEqual([expect.objectContaining({ citation: 2, subtitle: '15 元' })])
  await click('引用到提问')
  await page.getByLabel('关于资料的问题').fill('比较这两项')
  await click('预览资料提问')
  await page.getByRole('button', { name: '确认发送' }).waitFor()
  await click('移除 报告.csv')
  await page.getByRole('button', { name: '确认发送' }).waitFor({ state: 'detached' })
  expect(await page.evaluate<number>('window.fixture.facts().agentQuestions.length')).toBe(0)
}, 20000)

browserTest('用户主动核对日历，保存前日历新增冲突时不写入', async () => {
  await renderWorkbenchFixture(2, 1280, true)
  const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click()
  await click('打开工作台')
  await click('用 Mac 系统日历核对改期')
  await page.getByText('跨项目安排核对 · 1 条线索').click()
  await page.getByText(/与系统日历冲突/).first().waitFor()
  await click('审核改期')
  await page.evaluate('window.newConflict=true')
  await click('保存跟进')
  await page.getByText(/系统日历此时已有安排/).waitFor()
  expect(await page.evaluate<number>('window.fixture.facts().savedFollowUps.length')).toBe(0)
  await page.evaluate('window.newConflict=false')
  await click('保存跟进')
  await page.getByRole('form', { name: '持续跟进' }).waitFor({ state: 'detached' })
  const facts = await page.evaluate<{conflictAt:number;savedFollowUps:unknown[]}>('window.fixture.facts()')
  expect(facts.savedFollowUps).toMatchObject([{avoidOverlap:true,dueAt:facts.conflictAt + 120000}])
}, 15000)

browserTest('G63–G66 预览后双人同屏交卷，可展开原文且不跳入独立会话', async () => {
  await renderWorkbenchFixture(1, 1280)
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('打开工作台')
  await click('浏览网页')
  await page.getByLabel('浏览资料归属').selectOption('p0')
  await click('启用浏览')
  await click('读取当前页')
  await click('双人协同')
  await page.getByLabel('协同问题').fill('两月指标是否可比')
  await click('预览协同请求')
  await page.getByText(/2 次只读调用/).waitFor()
  expect(await page.getByText('分母存在差异').count()).toBe(0)
  await click('确认发给成员')
  await page.getByText('分母存在差异').waitFor()
  expect(await page.getByText('有异议').count()).toBe(1)
  await page.getByText(/看板 · 第 2 行/).first().click()
  await page.getByText('本月 43/67').first().waitFor()
  await click('收起协同')
  await click('双人协同')
  await page.getByText('指标发生变化').waitFor()
  await page.getByText(/协同时间线 · 1/).click()
  await page.getByLabel('筛选协同时间线').selectOption('evidence')
  await click('查看引用')
  await page.locator('details[data-room-ref="e"][open]:focus').waitFor()
  await page.getByRole('button',{name:'加入报告'}).first().click()
  await click('改写第 1 段')
  expect(await page.getByLabel('参与成员').inputValue()).toBe('analyst')
  await click('预览协同请求')
  expect(await page.evaluate<string>('window.roomAsk.edit.paragraphId')).toBe('p1')
  expect(await page.evaluate<number>('window.fixture.facts().agentQuestions.length')).toBe(0)
}, 20000)

browserTest('G63 从工作台恢复上次项目和身份，空白承载页不访问历史网址或发起提问', async () => {
  await renderWorkbenchFixture(1,1280)
  const click = (name: string) => page.getByRole('button', { name, exact:true }).click()
  await click('打开工作台')
  await click('继续协同')
  await page.getByLabel('协同问题').waitFor()
  const calls = await page.evaluate<BrowserCalls>('window.fixture.facts().browserCalls')
  expect(calls.open).toHaveLength(1)
  expect(calls.open[0]).toMatchObject({workspaceId:'ws-other',projectId:'p0',accountRef:'secondary'})
  expect(calls.open[0]).not.toHaveProperty('url')
  expect(calls.open[0]).not.toHaveProperty('restoreTabs')
  expect(calls.navigate).toEqual([])
  expect(await page.evaluate('window.roomAsk')).toBeUndefined()
  await page.getByLabel('临时席位模型').selectOption({label:'本地渠道 · room-local'})
  await click('退出协同')
  await click('报告待复核 · 1')
  await page.getByLabel('协同问题').waitFor()
  const reopened=await page.evaluate<BrowserCalls>('window.fixture.facts().browserCalls')
  expect(reopened.open[1]).toMatchObject({workspaceId:'ws-other',projectId:'p0',accountRef:'secondary'})
  expect(reopened.navigate).toEqual([])
  expect(await page.evaluate('window.roomAsk')).toBeUndefined()
  await click('退出协同')
  await click('项目协同')
  await page.getByRole('region',{name:'选择协同项目'}).getByRole('button',{name:/联测项目.*协作环境.*第二身份/}).waitFor()
})

browserTest('从工作台检查本机记录，用户明确确认后才派发独立复核',async()=>{
  await renderWorkbenchFixture(1,1280)
  const click=(name:string)=>page.getByRole('button',{name,exact:true}).click()
  await click('打开工作台')
  await click('检查当前工作')
  await page.locator("li").filter({hasText:/1 个动作待人工核对/}).waitFor()
  await page.locator("li").filter({hasText:/1 次工具调用失败/}).waitFor()
  expect(await page.evaluate<number>('window.auditRequests.length')).toBe(0)
  await page.getByLabel('复核模型').selectOption({index:1})
  await click('预览复核内容')
  await page.getByText(/示例问题/).waitFor()
  expect(await page.evaluate('window.auditRequests[0].token')).toBeUndefined()
  await click('确认发送并复核')
  await page.getByText('未核实原始报表').waitFor()
  expect(await page.evaluate<string>('window.auditRequests[1].token')).toBe('nonce')
  await click('回到原会话')
},15000)

browserTest('首页冷启动可在深色窄屏查旧入口，保留隐藏项和返回路径', async () => {
  await renderWorkbenchFixture(1,720)
  await page.addStyleTag({ path: join(dir,'entry.css') })
  await page.evaluate("document.documentElement.classList.add('dark')")
  const click = (name:string) => page.getByRole('button',{name,exact:true}).click()
  await click('打开工作台')
  await click('导航菜单')
  await click('设置与账户')
  await page.getByRole('button',{name:'高级与关于'}).waitFor()
  expect(await page.locator('.gv-topic').evaluate(el=>getComputedStyle(el).display)).toBe('flex')
  await click('高级与关于')
  await click('查阅台账')
  await page.getByRole('table',{name:'旧功能迁移台账'}).waitFor()
  expect(await page.locator('.gv-migration tbody tr').count()).toBe(68)
  await page.getByLabel('搜索旧功能').fill('Goals')
  await click('Goals 目标')
  await page.getByText('保留历史记录，未恢复独立入口。').waitFor()
  expect(await page.getByRole('dialog').getByRole('button').count()).toBe(1)
  await click('关闭详情')
  await click('返回首页')
  await page.getByText('功能索引',{exact:true}).first().waitFor({state:'attached'})
},15000)

browserTest('项目索引保留全局导航，空列表可管理，三十个项目按原 ID 进入各子页', async () => {
  page.setDefaultTimeout(4000)
  await renderWorkbenchFixture(0, 1440)
  const workbench = page.getByRole('button', { name: '打开工作台', exact: true })
  const index = page.getByRole('button', { name: '全部项目', exact: true })
  await workbench.click()
  await index.click()
  await page.getByText('还没有项目。', { exact: false }).waitFor()
  await page.getByRole('button', { name: '项目管理与新建' }).click()
  expect(await page.evaluate('window.fixture.facts()')).toMatchObject({ view: 'projects', owner: null })
  await renderWorkbenchFixture(30, 1440)
  for (const [button, start] of [['打开 Owner', 'owner'], ['继续工作', 'overview'], ['查看', 'tasks'], ['项目设置', 'bindings']] as const) {
    await workbench.click()
    await index.click()
    const project = page.locator('[data-project-id="p19"]')
    await project.waitFor()
    expect(await page.locator('[data-project-id]').count()).toBe(30)
    expect(await index.getAttribute('aria-current')).toBe('page')
    await project.getByRole('button', { name: button, exact: true }).click()
    expect(await page.evaluate('window.fixture.facts()')).toMatchObject({ view: 'project-studio', project: 'p19', start })
  }
}, 30000)

browserTest('主窗口会话和项目沿用原型配色，特殊主题与独立窗口仍使用用户设置', async () => {
  await page.goto('about:blank')
  await page.setContent('<div class="gv-host"><div class="gv-shell"><div class="bg-content-area"></div></div></div><button class="bg-primary">操作</button>')
  await page.addStyleTag({ path: join(dir, 'app.css') })
  await page.addStyleTag({ path: join(dir, 'entry.css') })
  const colors = (theme: string, main: boolean) => page.evaluate(({ theme, main }) => {
    document.documentElement.className = theme
    document.body.firstElementChild!.classList.toggle('gv-host', main)
    return ['.bg-content-area', 'button'].map(selector => getComputedStyle(document.querySelector(selector)!).backgroundColor)
  }, { theme, main })
  const original = await colors('', false)
  expect(await colors('', true)).toEqual(['rgb(250, 251, 249)', 'rgb(23, 106, 78)'])
  expect(await colors('dark', true)).toEqual(['rgb(19, 29, 24)', 'rgb(130, 217, 174)'])
  for (const theme of ['theme-peach', 'theme-ocean-light', 'dark theme-forest-dark']) {
    const originalTheme = await colors(theme, false)
    expect(await colors(theme, true)).toEqual(originalTheme)
    expect(await page.locator('.gv-shell').evaluate(el => {
      el.style.backgroundColor = 'var(--gv-canvas)'
      return getComputedStyle(el).backgroundColor
    })).toBe(originalTheme[0]!)
  }
  expect(await colors('', false)).toEqual(original)
})

browserTest('对话页仅列有效历史，按更新时间打开同名对话且保留未发问题', async () => {
  await renderWorkbenchFixture(1, 1440)
  await page.evaluate('window.fixture.history()')
  const open = async () => {
    await page.getByRole('button', { name: '打开工作台', exact: true }).click()
    await page.getByRole('button', { name: '全部对话', exact: true }).click()
  }
  await open()
  const draft = page.getByRole('textbox', { name: '临时对话' })
  await draft.fill('仅保留，不发给其他会话')
  const chats = page.getByRole('region', { name: '最近对话' }).getByRole('button')
  expect(await chats.count()).toBe(2)
  for (const [index, chatId] of ['newer', 'older'].entries()) {
    await chats.nth(index).click()
    expect(await page.evaluate('window.fixture.facts()')).toMatchObject({ view: 'conversations', mode: 'chat', chatId, agentQuestions: [] })
    await open()
    expect(await draft.inputValue()).toBe('仅保留，不发给其他会话')
  }
}, 20000)

browserTest('旧批准正文否决时报告摘要与交付入口一致，仍可查看原文和返工', async () => {
  await renderWorkbenchFixture(1,1280)
  await page.getByRole('button',{name:'打开工作台',exact:true}).click()
  await page.evaluate(`window.room = {
    id:'r',revision:1,members:['user','analyst','reviewer'],outdated:[],timeline:[],operations:[],taskLinks:[],changes:[],observed:[],
    evidence:[{id:'e',title:'看板',location:'第 2 行',text:'43/67',version:'v1'}],
    rounds:[{id:'draft',at:1,question:'改写',audience:'analyst',evidence:['e'],replies:[
      {agent:'analyst',state:'done',message:'原始送审稿',citations:['e']}]},
      {id:'check',at:2,question:'核对',audience:'reviewer',evidence:['e'],edit:{version:1,draftId:'draft',paragraphId:'p'},
      replies:[{agent:'reviewer',state:'done',message:'审核结论：不通过（引用错误）',approvesEdit:true,citations:['e']}]}],
    reports:[{artifactId:'art',version:2,baseVersion:1,paragraphs:[{id:'p',agent:'analyst',roundId:'draft',reviewId:'check'}]}]
  }`)
  await page.getByRole('button',{name:'继续协同'}).click()
  const button = (name:string) => page.getByRole('button',{name,exact:true})
  await button('导出 HTML 报告').waitFor()
  expect(await button('报告 v2 · 待复核').count()).toBe(1)
  expect(await button('采用修订').count()).toBe(0)
  for (const name of ['导出 HTML 报告','预览 Owner 跟进','预览本机分镜']) {
    expect(await button(name).isDisabled()).toBe(true)
  }
  expect(await button('改写第 1 段').isEnabled()).toBe(true)
  expect(await page.getByText(/原始送审稿/).count()).toBeGreaterThan(0)
},20000)


browserTest('浏览记录按需打开空白会话，清空只传会话编号，切换身份不展示旧记录',async()=>{
  await renderWorkbenchFixture(1,1280)
  const click=(name:string)=>page.getByRole('button',{name,exact:true}).click()
  await click('打开工作台')
  await click('浏览网页')
  await page.getByLabel('网页地址').fill('https://pending.invalid/')
  expect(await page.evaluate<unknown>('window.libraryCalls')).toBeUndefined()
  await click('浏览历史')
  await page.getByText(/浏览记录样例/).waitFor()
  const calls=await page.evaluate<BrowserCalls>('window.fixture.facts().browserCalls')
  expect(calls.open).toHaveLength(1)
  expect(calls.open[0]?.url).toBeUndefined()
  expect(calls.open[0]).toMatchObject({restoreTabs:false})
  expect(calls.navigate).toEqual([])
  await click('清空历史')
  await page.getByText('暂无记录').waitFor()
  expect(await page.evaluate<unknown>('window.libraryCalls')).toEqual([{id:'browser-1'},{id:'browser-1',action:{kind:'clear-history'}}])
  await page.getByLabel('浏览身份').selectOption('secondary')
  await page.getByRole('button',{name:'启用浏览'}).waitFor()
  expect(await page.getByText('暂无记录').count()).toBe(0)
  expect(await page.evaluate<number>('window.libraryCalls.length')).toBe(2)
},20000)

browserTest('完整对话顶部可按原会话返回同名项目，窄窗仍可直接进入全部项目', async () => {
  await renderWorkbenchFixture(2, 800)
  await page.evaluate('window.fixture.conversation()')
  const header = page.locator('.gv-bar')
  await header.getByRole('button', { name: '项目 1', exact: true }).click({ timeout: 3000 })
  expect(await page.evaluate('window.fixture.facts()')).toMatchObject({ view: 'project-studio', project: 'p1', start: 'overview' })
  expect(await page.evaluate('window.fixture.location()')).toMatchObject({
    session: { projectId: 'p1', workspaceId: 'ws', sessionId: 'agent-project' },
  })
  await page.evaluate('window.fixture.conversation()')
  await header.getByRole('button', { name: '项目', exact: true }).press('Enter')
  await page.locator('section[data-project-id="p1"]').waitFor()
  expect(await page.evaluate('window.fixture.location()')).toMatchObject({ page: 'projects', session: null })
  expect(await page.evaluate('window.fixture.facts()')).toMatchObject({ view: 'workbench', owner: null })
}, 15000)

browserTest('晚到的 Work 恢复结果不会覆盖随后选择的页面', async () => {
  await renderWorkbenchFixture(2, 1280)
  await page.evaluate('window.fixture.delayedWork()')
  const click = (name: string) => page.getByRole('button', { name, exact:true }).first().click()
  const finish = () => page.evaluate<void>('window.finishWorkLookup()')
  await click('打开工作台')
  await click('打开上次 Work')
  await click('全部项目')
  const card = page.locator('section[data-project-id="p0"]')
  await card.waitFor()
  await finish()
  expect(await page.evaluate('window.fixture.location()')).toMatchObject({ page:'projects' })

  const resume = card.getByRole('button',{ name:'打开上次 Work' })
  await resume.click()
  await click('Gravitas 首页')
  await click('全部项目')
  await card.waitFor()
  await finish()
  expect(await page.evaluate('window.fixture.location()')).toMatchObject({ page:'projects' })

  await resume.click()
  await finish()
  expect(await page.evaluate('window.fixture.facts()')).toMatchObject({ view:'project-studio',project:'p0' })
}, 20000)

browserTest('离开 Work 详情后，迟到的来源回执不会打开会话', async () => {
  await renderWorkbenchFixture(1,1280)
  await page.evaluate('window.fixture.workDetail()')
  const click = (name:string) => page.getByRole('button',{name,exact:true}).click()
  const sources = () => page.evaluate('window.fixture.openedWorkSources()')
  await click('B2 合成 Work')
  await click('继续来源会话')
  await click('返回历史工作列表')
  await page.evaluate('window.finishWorkLookup()')
  expect(await sources()).toEqual([])
  await click('B2 合成 Work')
  await click('继续来源会话')
  await page.evaluate('window.finishWorkLookup()')
  expect(await sources()).toEqual(['agent-1'])
}, 16000)

browserTest('Work 详情展示基于过期版本的待解决冲突，并可采纳或保留当前', async () => {
  await renderWorkbenchFixture(1,1280)
  await page.evaluate('window.fixture.workConflict()')
  const click = (name:string) => page.getByRole('button',{name,exact:true}).click()
  await click('B2 合成 Work')
  const conflicts = page.getByRole('region',{name:'待解决冲突'})
  await conflicts.waitFor()
  await conflicts.getByText('待解决问题提案：第二版问题').waitFor()
  await conflicts.getByText(/基于修订 1，当前修订 2/).waitFor()
  await conflicts.getByRole('button',{name:'保留当前'}).click()
  await page.waitForFunction('window.workConflictCalls.length === 2')
  expect(await page.evaluate('window.workConflictCalls[1]')).toMatchObject({
    kind:'resolve-conflict', projectId:'p0', workspaceId:'ws', workId:'w0',
    revision:2, conflictId:'conflict-1', choice:'keep-current',
  })
}, 16000)

browserTest('项目看板区分观察逾期和历史成功，点击只打开同一 Owner 页面', async () => {
  await renderWorkbenchFixture(1,1280)
  await page.evaluate('window.fixture.boardWatch()')
  const watch = page.getByRole('region',{name:'Owner 观察摘要'})
  await watch.getByText('周期检查已逾期').waitFor()
  expect(await watch.getByText(/最近完整核对/).count()).toBe(1)
  expect(await watch.getByText(/执行环境范围已变化/).count()).toBe(1)
  await watch.getByRole('button',{name:'查看 Owner 观察'}).click()
  expect(await page.evaluate<string>('window.openedBoardOwner')).toBe('p0')

  await page.evaluate(`window.boardWatchView={enabled:false,status:'inactive'};
    window.dispatchEvent(new Event('focus'))`)
  await watch.getByText('尚未启用').waitFor()
  expect(await watch.getByText(/周期检查已逾期|最近完整核对/).count()).toBe(0)
  expect(await page.evaluate<Array<{ projectId:string; kind:string }>>('window.boardWatchCalls')).toEqual([
    {projectId:'p0',kind:'read'}, {projectId:'p0',kind:'read'},
  ])
}, 15000)

browserTest('项目看板区分无可核对环境、部分覆盖与已核对的零任务', async () => {
  await renderWorkbenchFixture(1,1280)
  await page.evaluate(`window.fixture.boardWatch(); window.boardObservation={
    observedAt:100,workspaceScopeKey:'scope',checkedWorkspaceCount:0,uncheckedWorkspaceCount:0,incomplete:false,
    taskCounts:{total:0,completed:0,unknown:0},works:[],notices:[],
    goal:{title:'项目目标',revision:1,criteria:[{text:'保存原始结果',state:'uncovered',sources:[]}]},
  }`)
  const status = page.getByRole('region',{name:'项目状态汇总'})
  await status.getByRole('button',{name:'核对项目状态',exact:true}).click()
  await status.getByText('当前没有可核对的执行环境。').waitFor({timeout:3000})
  expect(await status.getByText(/已完成 0\/0|尚无 Work 覆盖/).count()).toBe(0)
  await status.getByRole('button',{name:'检查执行环境'}).click()
  expect(await page.evaluate<string>('window.openedBoardBindings')).toBe('p0')

  await page.evaluate(`Object.assign(window.boardObservation,{checkedWorkspaceCount:1,uncheckedWorkspaceCount:1,incomplete:true})`)
  const refresh = status.getByRole('button',{name:'重新核对项目状态'})
  await refresh.click()
  await status.getByText(/是否覆盖仍待核对/).waitFor()
  expect(await status.getByText(/本次核对范围内的关联任务/).count()).toBe(1)

  await page.evaluate(`Object.assign(window.boardObservation,{uncheckedWorkspaceCount:0,incomplete:false})`)
  await refresh.click()
  await status.getByText(/已完成 0\/0/).waitFor()
  expect(await status.getByText(/尚无 Work 覆盖/).count()).toBe(1)
}, 15000)

import { ratioChecks, RoomOutputLimitError, unresolvedReview } from './workspace-room-policy'
import { renderRoomReport } from './workspace-room-delivery'
import { recordEdit, reportTask, updateReport } from './workspace-room-report'
import { RoomService } from './workspace-room-service'
import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { archivedEvidence, observeRevision, selectedEvidence, beginRound, contextFor, dispatchFilter, proposeFilter, roomKey, takeControl, WorkspaceRoomStore } from './workspace-room'
import type { RoomEvidence } from '@gravitas/shared'

const root = mkdtempSync(join(tmpdir(), 'room-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const store = new WorkspaceRoomStore(root)
const key = (projectId: string) => roomKey({ workspaceId: 'test', projectId })
const sheet: RoomEvidence = { id: 'x', sourceId: 'book', version: '1', text: '51/75', location: 'B2', title: 'Excel', gaps: [], capturedAt: 10 }
const page = { ...sheet, sourceId: 'url', id: 'y', text: '43/67' }

test('双人独立复核上下文隔离，已发表结论可以讨论，同版不复制', () => {
  const id = key('a')
  const a = store.change(id, 0, r => {
    beginRound(r, '分析', 'independent', 'mock', [page, sheet])
    const [first, second] = r.rounds[0]!.replies
    first!.state = 'done'
    first!.message = '保密到交卷'
    expect(contextFor(r, 'discussion')).toEqual([])
    second!.state = 'done'
    expect(contextFor(r, 'independent')).toEqual([])
    expect(JSON.stringify(contextFor(r, 'discussion'))).toContain('保密到交卷')
    beginRound(r, '追问', 'analyst', 'mock', [page, sheet])
    r.rounds[1]!.replies[0]!.state = 'done'
    expect(JSON.stringify(contextFor(r, 'reviewer'))).not.toContain('追问')
  })
  expect(a.evidence).toHaveLength(2)
  expect(store.read(key('b')).rounds).toHaveLength(0)
  expect(() => store.change(id, 0, takeControl)).toThrow('已更新')
  const b = store.change(id, a.revision, r => { beginRound(r, '比较', 'independent', 'mock', [{ ...page, version: '2', id: 'z' }, sheet]) })
  expect(b.outdated).toEqual(['y'])
  const restored = new WorkspaceRoomStore(root).read(id)
  expect(restored.rounds[2]!.replies.map(m => m.state)).toEqual(['interrupted', 'interrupted'])
  expect(restored.rounds[0]!.replies[0]!.message).toBe('保密到交卷')
})

test('两位成员同目标提议合并，换目标拒绝，接管与重启不重派', () => {
  const id = key('op')
  const a = store.change(id, 0, r => {
    const round = beginRound(r, '操作', 'independent', 'mock', [page])
    for (const m of r.rounds[0]!.replies) {
      m.state = 'done'
      proposeFilter(r, round, m.agent, 't', '月份', '六月')
    }
  })
  expect(a.operations).toHaveLength(1)
  const op = a.operations[0]!.id
  expect(() => store.change(id, 1, r => dispatchFilter(r, op, 'other'))).toThrow('失效')
  const b = store.change(id, 1, r => dispatchFilter(r, op, 't'))
  expect(() => dispatchFilter(b, op, 't')).toThrow('失效')
  takeControl(b)
  expect(b.operations[0]!.state).toBe('unknown')
  const restart = new WorkspaceRoomStore(root).read(id)
  expect(restart.operations[0]!.state).toBe('unknown')
  expect(() => dispatchFilter(restart, op, 't')).toThrow('失效')
  takeControl(a)
  expect(a.operations[0]!.state).toBe('cancelled')
})

test('接管时已派发的筛选进入待核对，迟到回执及重复批准都不能再次执行', async () => {
  const id = key('approve')
  const service = new RoomService(store)
  const access = { id, sessionId:'tab', sources:()=>[page], provider:()=>{throw Error()} }
  const room = store.change(id, 0, r => {
    const round = beginRound(r, '核对', 'analyst', 'mock', [page])
    r.rounds[0]!.replies[0]!.state = 'done'
    proposeFilter(r, round, 'analyst', 'target', '月份', '十一月')
  })
  const operationId = room.operations[0]!.id
  let executions = 0
  const deferred = Promise.withResolvers<'verified'>()
  const run = () => service.approve(id,room.revision,operationId,'target',() => { executions++; return deferred.promise })
  const result = run()
  await expect(run()).rejects.toThrow()
  const paused = service.request(access,{kind:'pause'})
  deferred.resolve('verified')
  expect((await result).room.operations[0]!.state).toBe('unknown')
  const checked = service.request(access,{kind:'reconcile',operationId,revision:paused.room.revision})
  expect(checked.room.operations[0]!.state).toBe('reconciled')
  expect(executions).toBe(1)
})

test('读取新版仅标记同来源依赖，恢复旧字节不能私自恢复历史决定，受限资料不回传', () => {
  const room=store.read(key('version'))
  const a=beginRound(room,'复核','analyst','mock',[{...page,allowArchive:true},sheet])
  room.rounds[0]!.replies[0]!.state = 'done'
  proposeFilter(room,a,'analyst','tab','月份','十一月')
  expect(()=>archivedEvidence(room,a)).toThrow('授权')
  observeRevision(room,sheet.sourceId,'2')
  expect(room.outdated).toEqual([sheet.id])
  expect(room.operations[0]!.state).toBe('cancelled')
  expect(()=>selectedEvidence(room,sheet)).toThrow('换版')
  observeRevision(room,sheet.sourceId,'1')
  expect(selectedEvidence(room,sheet).id).not.toEqual(sheet.id)
  expect(room.outdated).toEqual([sheet.id])
})

test('原稿资料换版后只有引用同一位置新版的修订可重新验收，历史不被修改', () => {
  const room=store.read(key('rework'))
  const round=beginRound(room,'核对','analyst','mock',[sheet,page])
  Object.assign(room.rounds[0]!.replies[0]!,{state:'done',citations:[sheet.id],message:'原文'})
  updateReport(room,{kind:'append',roundId:round,agent:'analyst',revision:0})
  const edit={paragraphId:room.reports[0]!.paragraphs[0]!.id,version:1}
  const ask={snapshotId:'test',modelId:'m',channelId:'c',audience:'analyst' as const,question:'修订',edit}
  observeRevision(room,sheet.sourceId,'2')
  const next=selectedEvidence(room,{...sheet,version:'2',text:'60/75'})
  expect(()=>reportTask(room,ask,[page])).toThrow('同版')
  expect(reportTask(room,ask,[next])?.originalOutdated).toBe(true)
  const draftId=beginRound(room,ask.question,'analyst','mock',[next])
  room.rounds[1]!.edit=edit
  Object.assign(room.rounds[1]!.replies[0]!,{state:'done',citations:[next.id],message:'已更新至 60/75'})
  recordEdit(room)
  const reviewId=beginRound(room,'复核','reviewer','mock',[next])
  room.rounds[2]!.edit={...edit,draftId}
  Object.assign(room.rounds[2]!.replies[0]!,{state:'done',citations:[next.id],message:'核对原表与改稿均为 60/75',approvesEdit:true})
  recordEdit(room)
  updateReport(room,{kind:'adopt',revision:0,reviewId})
  expect(room.reports[1]!.paragraphs[0]!.roundId).toBe(draftId)
  expect(room.reports[0]!.paragraphs[0]!.roundId).toBe(round)
  expect(room.outdated).toEqual([sheet.id])
})

test('盲审一方先交卷、另一方被撤权时不公开结论，禁止带入报告、动作、待办与讨论', async () => {
  const id=key('partial')
  const service=new RoomService(store)
  const delayed=Promise.withResolvers<string>()
  let revoked=false
  const access={
    id, sessionId:'session', sources:()=>[{...page,filters:['月份：十月']}],
    checkAccess:()=>{if(revoked)throw new Error('已解绑')},
    target:()=> '目标网页', taskDraft:()=>{throw new Error('不应保存')},
    provider:()=>({fingerprint:'temp',destination:'测试',run:async (agent:string)=>agent==='analyst'
      ? JSON.stringify({message:'保密判断',citations:[1],filter:{label:'月份',value:'十一月'}}) : delayed.promise}),
  }
  const ask={question:'复核',channelId:'c',modelId:'m',snapshotId:'snap',audience:'independent' as const}
  const {preview}=service.request(access,{kind:'preview',revision:0,ask})
  service.request(access,{kind:'submit',revision:0,token:preview!.token})
  await Bun.sleep(0)
  const read=()=>service.request(access,{kind:'read'}).room
  expect(store.read(id).rounds[0]!.replies[0]!.message).toBe('保密判断')
  expect(JSON.stringify(read())).not.toContain('保密判断')
  expect(read().operations).toHaveLength(0)
  revoked=true
  delayed.resolve(JSON.stringify({message:'迟到结论',citations:[1]}))
  await Bun.sleep(0)
  revoked=false
  const {rounds,revision}=read()
  expect(rounds[0]!.replies.map(m=>m.state)).toEqual(['done','failed'])
  expect(JSON.stringify(store.read(id))).not.toContain('迟到结论')
  expect(JSON.stringify(read())).not.toContain('保密判断')
  expect(read().operations).toHaveLength(0)
  const msg={revision,roundId:rounds[0]!.id,agent:'analyst' as const}
  expect(()=>service.request(access,{...msg,kind:'append'})).toThrow('结论未完成')
  expect(()=>service.request(access,{...msg,kind:'taskDraft',title:'待办'})).toThrow('复核当前引用')
  expect(()=>service.request(access,{kind:'preview',revision,ask:{...ask,audience:'discussion'}})).toThrow('独立交卷')
  expect(service.request(access,{kind:'preview',revision,ask}).preview?.prompt).not.toContain('保密判断')
})

test('定向问答按当前员工和模型渠道隔离，临时席位换模型时不继承旧私聊', async () => {
  const service=new RoomService(store)
  const access={
    id:key('private'),sessionId:'session',sources:()=>[page],
    provider:()=>({fingerprint:'shared-endpoint',destination:'测试',
      run:async()=>JSON.stringify({message:'个人结论',citations:[1]})}),
  }
  const ask={question:'复核',channelId:'c',modelId:'one',snapshotId:'snap',audience:'reviewer' as const}
  const {preview}=service.request(access,{kind:'preview',revision:0,ask})
  service.request(access,{kind:'submit',revision:0,token:preview!.token})
  await Bun.sleep(0)
  const revision=service.request(access,{kind:'read'}).room.revision
  expect(service.request(access,{kind:'preview',revision,ask}).preview!.prompt).toContain('个人结论')
  expect(service.request(access,{kind:'preview',revision,ask:{...ask,channelId:'other'}}).preview!.prompt).not.toContain('个人结论')
  expect(service.request(access,{kind:'preview',revision,ask:{...ask,modelId:'two'}}).preview!.prompt).not.toContain('个人结论')
})

for (const phase of ['pending','dispatched','changed'] as const) {
  test('退出发起页面或撤销现场后不重派 · '+phase, async () => {
    const id=key('close-'+phase)
    const service=new RoomService(store)
    const access={
      id,sessionId:'s1',sources:()=>[{...page,filters:['月份：十月']}],target:()=> 'old',
      provider:()=>({fingerprint:'temp',destination:'测试',run:async()=>JSON.stringify({
        message:'切换筛选',citations:[1],filter:{label:'月份',value:'十一月'},
      })}),
    }
    service.request(access,{kind:'permission',agent:'analyst',allow:true,revision:0,modelId:'one',channelId:'c'})
    const ask={question:'下月情况',channelId:'c',modelId:'one',snapshotId:'snap',audience:'analyst' as const}
    const {preview}=service.request(access,{kind:'preview',revision:1,ask})
    service.request(access,{kind:'submit',revision:1,token:preview!.token})
    await Bun.sleep(0)
    const {room}=service.request({...access,sessionId:'s2'},{kind:'read'})
    service.close('s2')
    expect(store.read(id).revision).toBe(room.revision)
    const op=room.operations[0]!
    const wait=Promise.withResolvers<'verified'>()
    let applied=0
    const apply=()=>{applied++;return wait.promise}
    const outcome=phase!=='pending' ? service.approve(id,room.revision,op.id,phase==='changed'?'new':'old',apply) : undefined
    service.close('s1')
    wait.resolve('verified')
    await outcome
    const restored=store.read(id)
    expect(restored.operations[0]!.state).toBe(phase==='dispatched'?'unknown':'cancelled')
    await expect(service.approve(id,restored.revision,op.id,'old',apply)).rejects.toThrow()
    expect(applied).toBe(phase==='dispatched'?1:0)
    service.pauseAll()
    expect(store.read(id).revision).toBe(restored.revision)
  })
}

test('离线报告绑定成果编号和当前版本，正文与来源仅作文本处理',()=>{
  const room=store.read(key('export'))
  const roundId=beginRound(room,'不公开问题','analyst','mock',[{...page,title:'<img src=x>',text:'私有原始摘录'}])
  Object.assign(room.rounds[0]!.replies[0]!,{state:'done',message:'<script>run()</script> & 结论',citations:[page.id]})
  updateReport(room,{kind:'append',revision:0,agent:'analyst',roundId})
  const id=room.reports[0]!.artifactId
  expect(()=>renderRoomReport(room,'其他报告',1)).toThrow('报告已更新')
  expect(()=>renderRoomReport(room,id,2)).toThrow('报告已更新')
  const html=renderRoomReport(room,id,1)
  expect(html).toContain('&lt;script&gt;run()&lt;/script&gt; &amp; 结论')
  expect(html).toContain('&lt;img src=x&gt;')
  expect(html).not.toMatch(/<script|<img|私有原始摘录|不公开问题/)
  expect(html).toContain("default-src 'none'")
})

test('输出到顶、非法答卷、错误引文及请求失败分别记账，未公开回复不写入历史',async()=>{
  const failures = {
    limit: () => {throw new RoomOutputLimitError('内部信息')},
    format: () => JSON.stringify({message:'内部信息',citations:[1],dissent:'false'}),
    citation: () => JSON.stringify({message:'内部信息',citations:[3]}),
    provider: () => {throw new Error('内部信息')},
  }
  for (const [reason,run] of Object.entries(failures)) {
    const service=new RoomService(store)
    const access={
      id:key('failure-'+reason),sessionId:'failed',sources:()=>[page],
      provider:()=>({fingerprint:'test',destination:'本机',run:async(agent:string)=>agent==='analyst'
        ? JSON.stringify({message:'封存的结论',citations:[1],dissent:false}) : run()}),
    }
    const ask={question:'核验',audience:'independent' as const,channelId:'c',modelId:'m',snapshotId:'s'}
    const {preview}=service.request(access,{kind:'preview',revision:0,ask})
    service.request(access,{kind:'submit',revision:0,token:preview!.token})
    await Bun.sleep(0)
    const {room}=service.request(access,{kind:'read'})
    expect(room.rounds[0]!.replies[1]).toMatchObject({state:'failed',failure:reason})
    expect(JSON.stringify(room)).not.toContain('封存的结论')
    expect(JSON.stringify(store.read(access.id))).not.toContain('内部信息')
  }
})

test('仅用已选原文计算明确比例，无效分母、日期与不相关分数不参与', () => {
  expect(ratioChecks('留存 100 人，其中 40 人，120 人中 60 人')).toEqual([
    '100 人，其中 40 人 → 40/100 ≈ 40%', '120 人中 60 人 → 60/120 ≈ 50%', '如口径可比，第二项减第一项为 10 个百分点',
  ])
  expect(ratioChecks('转化 10/100 与 0/20')?.at(-1)).toContain('-10 个百分点')
  expect(ratioChecks('留存 2026/12/27，2/0，-1/5，1/2.5，120/100')).toBeUndefined()
  expect(ratioChecks('页码 5/7')).toBeUndefined()
  expect(ratioChecks('续费 ' + '1/3 '.repeat(50))).toHaveLength(12)
})

test('改稿只使用同版公开异议，复制原文或丢失更正依据时不生成提案', async () => {
  const id = key('revision')
  const service = new RoomService(store)
  let output = { message:'原 文', citations:[1,2] }
  const access = { id, sessionId:'s', sources:()=>[page,sheet], provider:()=>({
    fingerprint:'mock', destination:'mock', run:async()=>JSON.stringify(output),
  }) }
  const room = store.change(id,0,r=>{
    const roundId = beginRound(r,'核对','independent','mock',[page,sheet])
    const [first,second] = r.rounds[0]!.replies
    Object.assign(first!,{message:'原文',citations:[page.id],state:'done'})
    Object.assign(second!,{message:'表中有更新',dissent:true,citations:[sheet.id],state:'done'})
    updateReport(r,{kind:'append',revision:0,agent:'analyst',roundId})
  })
  const edit = {version:1,paragraphId:room.reports[0]!.paragraphs[0]!.id}
  const ask = {question:'改稿',channelId:'c',modelId:'m',snapshotId:'s',audience:'analyst' as const,edit}
  expect(reportTask(room,ask,[sheet,page])?.peerFeedback).toEqual({message:'表中有更新',references:[1]})
  expect(()=>reportTask(room,ask,[page])).toThrow('同版')
  const stale = {...room,outdated:[sheet.id]}
  expect(()=>reportTask(stale,ask,[page,sheet])).toThrow('同版')
  const revised = reportTask(stale,ask,[page,{...sheet,version:'2',id:'x2'}])
  expect(revised?.peerFeedback).toBeUndefined()
  expect(revised?.revisitReferences).toEqual([2])
  expect(JSON.stringify(revised)).not.toContain('表中有更新')
  const reverse = structuredClone(room)
  reverse.rounds[0]!.replies[0]!.dissent = true
  reverse.rounds[0]!.replies[1]!.dissent = false
  expect(reportTask(reverse,ask,[page,sheet])?.peerFeedback?.message).toBe('表中有更新')
  async function attempt() {
    const revision = store.read(id).revision
    const {preview} = service.request(access,{kind:'preview',ask,revision})
    service.request(access,{kind:'submit',revision,token:preview!.token})
    await Bun.sleep(0)
    const result = store.read(id)
    expect(result.changes).toHaveLength(0)
    expect(result.reports).toHaveLength(1)
    return result.rounds.at(-1)!.replies[0]!.failure
  }
  expect(await attempt()).toBe('unchanged')
  output = {message:'已修改',citations:[1]}
  expect(await attempt()).toBe('citation')
  output = {message:'已修改',citations:[2]}
  expect(await attempt()).toBe('citation')
})

test('批准语中的保留意见和已核对的补证建议分开处理', () => {
  for (const message of ['候选稿仍需核实净额。','数字无误，但需要重新核对计算。','口径一致，尚待确认。','草稿无计算错误。候选稿结论错误。']) {
    expect(unresolvedReview(message)).toBe(true)
  }
  for (const message of ['草稿无计算错误。','无需确认。公式无误。','已核实，不需要重新核对。','草稿建议补齐名单后再审批，依据充分。']) {
    expect(unresolvedReview(message)).toBe(false)
  }
})

test('仅复述模板的批准不会通过，正文明确否决时保留原句和冲突提示并拦截采用', async () => {
  const id = key('empty-approval')
  const service = new RoomService(store)
  const room = store.change(id,0,r=>{
    const roundId = beginRound(r,'核对','analyst','mock',[page,sheet])
    Object.assign(r.rounds[0]!.replies[0]!,{message:'原文',citations:[page.id],state:'done'})
    updateReport(r,{kind:'append',revision:0,agent:'analyst',roundId})
    beginRound(r,'改稿','analyst','mock',[page,sheet])
    const round = r.rounds[1]!
    round.edit = {version:1,paragraphId:r.reports[0]!.paragraphs[0]!.id}
    Object.assign(round.replies[0]!,{message:'修订稿',citations:[page.id,sheet.id],state:'done'})
    recordEdit(r)
  })
  const draft = room.rounds[1]!
  const ask = {question:'检查',channelId:'c',modelId:'m',snapshotId:'s',audience:'reviewer' as const,
    edit:{...draft.edit!,draftId:draft.id}}
  async function review(message:string,citations=[1,2]) {
    const access = { id, sessionId:'s', sources:()=>[page,sheet], provider:()=>({
      fingerprint:'mock', destination:'mock', run:async()=>JSON.stringify({message,citations,approvesEdit:true,dissent:false}),
    }) }
    const revision = store.read(id).revision
    const {preview} = service.request(access,{kind:'preview',ask,revision})
    const prompt = JSON.parse(preview!.prompt)
    expect(prompt.reportTask.original).toBeUndefined()
    expect(preview!.prompt).not.toContain(draft.edit!.paragraphId)
    expect(prompt.reportTask.draft).toBe('修订稿')
    service.request(access,{kind:'submit',revision,token:preview!.token})
    await Bun.sleep(0)
    const result = store.read(id)
    const last = result.rounds.at(-1)!
    expect(()=>updateReport(result,{kind:'adopt',revision:result.revision,reviewId:last.id})).toThrow()
    return last.replies[0]!
  }
  expect(await review('核对结果')).toMatchObject({state:'failed',failure:'unsupported'})
  expect(await review('同意采用。')).toMatchObject({state:'failed',failure:'unsupported'})
  for (const text of ['**通过**','审核结论：通过','## 复核意见：同意。','核对一致']) {
    expect(await review(text)).toMatchObject({state:'failed',failure:'unsupported'})
  }
  const reservation = '草稿公式逻辑正确，但需确认‘超出部分’是否包含在‘已回款’中。'
  expect(await review(reservation)).toMatchObject({state:'done',message:reservation,verdictConflict:true,dissent:true,approvesEdit:false})
  const legacy = store.read(id)
  const prior = legacy.rounds.at(-1)!
  Object.assign(prior.replies[0]!,{dissent:false,approvesEdit:true,verdictConflict:false})
  expect(()=>updateReport(legacy,{kind:'adopt',revision:legacy.revision,reviewId:prior.id})).toThrow('尚未通过')
  const oldReport = legacy.reports[0]!
  oldReport.paragraphs[0]!.roundId = draft.id
  oldReport.paragraphs[0]!.reviewId = prior.id
  expect(()=>renderRoomReport(legacy,oldReport.artifactId,oldReport.version)).toThrow('未决问题')
  for (const message of ['核对结果：不通过。','审核结论：不同意采用。','同意采用。','通过。依据待核实。']) {
    prior.replies[0]!.message = message
    expect(()=>renderRoomReport(legacy,oldReport.artifactId,oldReport.version)).toThrow('未决问题')
  }
  for (const message of ['审核结论：不通过（引用错误）','候选稿需要补充证据后才能通过','复核未通过，仍缺来源。',
    '拒绝采纳，证据不足。','**审核结论：不通过**：引用错误','草稿与原文一致，但需要补证后才能采纳。']) {
    expect(await review(message)).toMatchObject({state:'done',verdictConflict:true,dissent:true,approvesEdit:false})
    prior.replies[0]!.message=message
    expect(()=>renderRoomReport(legacy,oldReport.artifactId,oldReport.version)).toThrow('未决问题')
  }
  const veto = '两期基数缺失。\n判断：不能直接使用。'
  expect(await review(veto)).toMatchObject({state:'done',message:veto,verdictConflict:true,dissent:true,approvesEdit:false})
  expect(await review('引用一致，对照两期结果无误',[1])).toMatchObject({state:'done',approvesEdit:false})
})

test('复核补充的独有证据随报告交付，换版阻止导出及缩减引用返工', () => {
  const room = store.read(key('review-only-source'))
  const original = beginRound(room,'起草','analyst','mock',[sheet])
  Object.assign(room.rounds[0]!.replies[0]!,{state:'done',citations:[sheet.id],message:'初稿'})
  updateReport(room,{kind:'append',roundId:original,agent:'analyst',revision:0})
  const edit = {paragraphId:room.reports[0]!.paragraphs[0]!.id,version:1}
  const draftId = beginRound(room,'改写','analyst','mock',[sheet])
  room.rounds[1]!.edit = edit
  Object.assign(room.rounds[1]!.replies[0]!,{state:'done',citations:[sheet.id],message:'十一月留存 68%'})
  recordEdit(room)
  const extra = {...page,title:'核对用看板',location:'第 4 行'}
  const reviewId = beginRound(room,'复核','reviewer','mock',[sheet,extra])
  room.rounds[2]!.edit = {...edit,draftId}
  Object.assign(room.rounds[2]!.replies[0]!,{state:'done',citations:[sheet.id,extra.id],message:'核对两处通过',approvesEdit:true})
  recordEdit(room)
  updateReport(room,{kind:'adopt',revision:0,reviewId})
  const report = room.reports.at(-1)!
  const render = () => renderRoomReport(room,report.artifactId,2)
  expect(render()).toContain('核对用看板')
  expect(render()).not.toContain('核对两处通过')
  const approved = room.rounds[2]!.replies[0]!
  approved.citations = [extra.id]
  expect(render).toThrow('复核意见')
  approved.citations = [sheet.id,extra.id]
  observeRevision(room,extra.sourceId,'2')
  expect(render).toThrow('换版')
  const ask = {snapshotId:'s',modelId:'m',channelId:'c',audience:'analyst' as const,question:'返工',edit:{...edit,version:2}}
  expect(()=>reportTask(room,ask,[sheet])).toThrow('同版')
  const newer = selectedEvidence(room,{...extra,version:'2'})
  expect(reportTask(room,ask,[sheet,newer])).toMatchObject({originalOutdated:true,references:[1,2]})
})

test('人工另存保留原稿，旧稿批准不可转用，禁止重复另存和作者自审', () => {
  const room = store.read(key('manual-revision'))
  const first = beginRound(room,'初稿','analyst','mock',[sheet])
  Object.assign(room.rounds[0]!.replies[0]!,{state:'done',citations:[sheet.id],message:'初稿'})
  updateReport(room,{kind:'append',roundId:first,agent:'analyst',revision:0})
  const edit = {paragraphId:room.reports[0]!.paragraphs[0]!.id,version:1}
  const draftId = beginRound(room,'改稿','analyst','mock',[sheet])
  room.rounds[1]!.edit = edit
  Object.assign(room.rounds[1]!.replies[0]!,{state:'done',citations:[sheet.id],message:'成员原文'})
  recordEdit(room)
  const reviewId = beginRound(room,'核对','reviewer','mock',[sheet])
  room.rounds[2]!.edit = {...edit,draftId}
  Object.assign(room.rounds[2]!.replies[0]!,{state:'done',citations:[sheet.id],message:'同意成员原文',approvesEdit:true})
  recordEdit(room)
  const revise = (text:string) => updateReport(room,{kind:'reviseDraft',draftId,text,revision:0})
  expect(()=>revise(' 成员 原文 ')).toThrow('有变化')
  expect(()=>revise('段'.repeat(8001))).toThrow('8000')
  revise('用户新文')
  const manual = room.rounds.at(-1)!
  expect(manual.userEditOf).toBe(draftId)
  expect(manual.contexts).toBeUndefined()
  expect(manual.replies[0]?.citations).toEqual([sheet.id])
  expect(room.rounds[1]!.replies[0]?.message).toBe('成员原文')
  expect(room.changes.at(-1)!.reviewDecisions).toEqual([])
  expect(()=>revise('重复操作')).toThrow('已处理')
  expect(()=>updateReport(room,{kind:'adopt',revision:0,reviewId})).toThrow('已处理')
  const ask = {snapshotId:'s',modelId:'m',channelId:'c',audience:'analyst' as const,question:'核对',edit:{...edit,draftId:manual.id}}
  expect(()=>reportTask(room,ask,[sheet])).toThrow('另一位成员')
  const task = reportTask(room,{...ask,audience:'reviewer'},[sheet])
  expect(task?.draft).toBe('用户新文')
  expect(JSON.stringify(task)).not.toContain('成员原文')
  const fresh = beginRound(room,'复核新稿','reviewer','mock',[sheet])
  room.rounds.at(-1)!.edit = ask.edit
  Object.assign(room.rounds.at(-1)!.replies[0]!,{state:'done',citations:[sheet.id],message:'重新核算正确',approvesEdit:true})
  recordEdit(room)
  updateReport(room,{kind:'adopt',revision:0,reviewId:fresh})
  const html = renderRoomReport(room,room.reports[0]!.artifactId,2)
  expect(html).toContain('用户编辑 · 已交叉复核')
  expect(html).not.toContain('成员原文')
})

test('同版纠错按原始引用预览，确认绑定选区和理由，阻止旧证据再用且不影响旁证', () => {
  const id=key('remap')
  const service=new RoomService(store)
  const old={...sheet,allowArchive:true}
  const next={...old,id:'z',text:'51/78',location:'B3'}
  const access={id,sessionId:'s',sources:()=>[next],provider:()=>{throw Error('纠错无需模型')}}
  const original=store.change(id,0,r=>{
    beginRound(r,'核对','analyst','模拟',[old,page])
    const round=r.rounds[0]!
    Object.assign(round.replies[0]!,{state:'done',message:'结果',citations:[old.id]})
    updateReport(r,{kind:'append',roundId:round.id,agent:'analyst',revision:0})
    r.taskLinks.push({taskId:'t',title:'复核',agent:'analyst',roundId:round.id,evidenceRefs:[old.id]})
    proposeFilter(r,round.id,'analyst','web','地区','西区')
  })
  const cmd={kind:'correct' as const,revision:original.revision,evidenceId:old.id,snapshotId:'new',reason:'引用了表头下一行'}
  for (const bad of [old,{...next,version:'2'},page,{...next,allowArchive:false}]) {
    expect(()=>service.request({...access,sources:()=>[bad]},cmd)).toThrow()
  }
  const preview=()=>service.request(access,cmd).correction!
  const plan=preview()
  expect(plan).toMatchObject({conclusions:1,tasks:1,paragraphs:[1],operations:1})
  expect(store.read(id).revision).toBe(original.revision)
  expect(()=>service.request(access,{...cmd,token:plan.token,reason:'变更'})).toThrow('重新预览')
  expect(()=>service.request(access,{...cmd,token:plan.token})).toThrow('重新预览')
  const {room}=service.request(access,{...cmd,token:preview().token})
  expect(room.outdated).toEqual([old.id])
  expect(room.operations[0]!.state).toBe('cancelled')
  expect(()=>selectedEvidence(room,old)).toThrow('已纠正')
  expect(selectedEvidence(room,page)).toEqual(page)
  expect(()=>renderRoomReport(room,room.reports[0]!.artifactId,1)).toThrow()
  expect(new WorkspaceRoomStore(root).read(id).corrections?.[0]?.to).toBe(next.id)
})

for (const phase of ['readonly','working','pending','dispatched','changed-model','conflict'] as const) {
  test('按成员限制筛选，撤权不接受迟到回执 · '+phase,async()=>{
    const id=key('permission-'+phase)
    const service=new RoomService(store)
    const wait=Promise.withResolvers<void>()
    const access={id,sessionId:'owner',sources:()=>[{...page,filters:['地区：北区']}],target:()=> 'v',
      provider:()=>({fingerprint:'fp',destination:'测试',run:async()=>{
        await wait.promise
        return JSON.stringify({message:phase==='conflict'?'审核结论：不通过。':'核对',dissent:false,citations:[1],filter:{label:'地区',value:'南区'}})
      }})}
    const revision=()=>store.read(id).revision
    const grant=(allow:boolean)=>service.request(access,{kind:'permission',revision:revision(),agent:'analyst',allow,channelId:'c',modelId:'m'})
    if (phase!=='readonly') grant(true)
    const ask={question:'地区',channelId:'c',modelId:phase==='changed-model'?'m2':'m',snapshotId:'s',audience:'independent' as const}
    const {preview}=service.request(access,{kind:'preview',revision:revision(),ask})
    service.request(access,{kind:'submit',revision:revision(),token:preview!.token})
    if (phase==='working') grant(false)
    wait.resolve()
    await Bun.sleep(0)
    const ops=store.read(id).operations
    if (phase!=='pending' && phase!=='dispatched') {
      expect(ops).toHaveLength(0)
      return
    }
    expect(ops.map(o=>o.actor)).toEqual(['analyst'])
    const op=ops[0]!
    const gate=Promise.withResolvers<'verified'>()
    const approval=phase==='dispatched' ? service.approve(id,revision(),op.id,'v',()=>gate.promise) : undefined
    grant(false)
    gate.resolve('verified')
    await approval
    expect(store.read(id).operations[0]!.state).toBe(approval?'unknown':'cancelled')
    if (approval) {
      expect(()=>grant(true)).toThrow('核对')
      service.request(access,{kind:'reconcile',revision:revision(),operationId:op.id})
    }
    grant(true)
    await expect(service.approve(id,revision(),op.id,'v',async()=>'verified')).rejects.toThrow()
    expect(new WorkspaceRoomStore(root).read(id).filterGrants).toBeUndefined()
  })
}

test('独立答卷先认可又要求核实关键数字，讨论与定向追问均保留冲突，盲审仍隔离', async () => {
  const id = key('conditional-acceptance')
  const service = new RoomService(store)
  const conditional = '结论与数字正确。但需确认两渠道客户集合是否重叠。'
  const qualified = '原文认为资料不足，需核实交集才能去重。这一限制成立。'
  const access = { id, sessionId:'blind', sources:()=>[page,sheet], provider:()=>({
    fingerprint:'local', destination:'local', run:async (agent:string)=>JSON.stringify({
      message:agent==='analyst' ? conditional : qualified, citations:[1,2], dissent:false,
    }),
  }) }
  const ask = {question:'核对',channelId:'a',modelId:'m',snapshotId:'s',audience:'independent' as const}
  const { preview } = service.request(access, { kind:'preview', revision:0, ask })
  service.request(access, { kind:'submit', revision:0, token:preview!.token })
  await Bun.sleep(0)
  const room = store.read(id)
  const [first, second] = room.rounds[0]!.replies
  expect(first).toMatchObject({message:conditional,dissent:true,verdictConflict:true})
  expect(second).toMatchObject({message:qualified,dissent:false})
  for (const audience of ['discussion','reviewer'] as const) {
    const context = contextFor(room,audience)
    expect(context[0]?.answers[0]).toMatchObject({message:conditional,dissent:true,verdictConflict:true,citations:[1,2]})
  }
  expect(contextFor(room,'independent')).toEqual([])
})

test('讨论五轮后仍保留点选的原始判断，盲审始终空历史',()=>{
  const room=store.read(key('anchor'))
  for (let i=0;i<5;i++) {
    beginRound(room,'分歧'+i,i?'discussion':'independent','mock',[page])
    for (const m of room.rounds.at(-1)!.replies) Object.assign(m,{state:'done',message:'结论'+i,citations:[page.id]})
  }
  const first=room.rounds[0]!.id
  const context=contextFor(room,'discussion',undefined,first)
  expect(context.map(r=>r.question)).toEqual(['分歧0','分歧2','分歧3','分歧4'])
  expect(contextFor(room,'independent',undefined,first)).toEqual([])
})

test('本地模拟断网后保留单方交卷封存，冷启动不会重发',async()=>{
  const id=key('network-loss')
  let requests=0
  const access={id,sessionId:'qa',sources:()=>[page],provider:()=>({destination:'local',fingerprint:'fixture',
    run:async (agent:string)=>{
      requests++
      if(agent==='reviewer') throw new Error('offline')
      return JSON.stringify({message:'不能提前发布',citations:[1]})
    }})}
  const service=new RoomService(store)
  const ask={audience:'independent' as const,question:'口径',snapshotId:'s',modelId:'m',channelId:'local'}
  const {preview}=service.request(access,{kind:'preview',revision:0,ask})
  service.request(access,{kind:'submit',revision:0,token:preview!.token})
  for(let i=0;i<50&&store.read(id).rounds[0]!.replies.some(r=>r.state==='working');i++) await Bun.sleep(5)
  const restarted=new RoomService(new WorkspaceRoomStore(root))
  const {room}=restarted.request(access,{kind:'read'})
  expect(room.rounds[0]?.replies.map(m=>m.state)).toEqual(['done','failed'])
  expect(JSON.stringify(room)).not.toContain('不能提前发布')
  expect(()=>restarted.request(access,{kind:'preview',revision:room.revision,ask:{...ask,audience:'discussion'}})).toThrow('独立交卷')
  expect(requests).toBe(2)
})

test('独立提交缺席、重复或被其他轮次污染不能转交讨论', () => {
  store.change(key('missing-peer'), 0, room => {
    beginRound(room, '核对', 'independent', 'mock', [page])
    const r = room.rounds[0]!
    for (const m of r.replies) { m.state = 'done'; m.message = '单方意见' }
    const peer = r.replies.pop()!
    expect(contextFor(room, 'discussion')).toEqual([])
    r.replies.push({ ...r.replies[0]! })
    expect(contextFor(room, 'discussion')).toEqual([])
    r.replies[1] = peer
    r.contexts = r.replies.map(({ agent }) => ({ agent, destination: 'local', channelId: 'c', modelId: 'm',
      system: '', promptDigest: 'd', evidenceRefs: r.evidence, historyRounds: ['private'],
      tools: [], retrieval: false, privateMemory: false }))
    expect(contextFor(room, 'discussion')).toEqual([])
    for (const c of r.contexts) c.historyRounds = []
    expect(contextFor(room, 'discussion')).toHaveLength(1)
  })
})

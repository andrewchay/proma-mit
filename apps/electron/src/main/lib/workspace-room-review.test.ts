import {test,expect} from 'bun:test'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {checkReview,addReviewFixture} from '../../../../../scripts/stable-qa/review.mjs'
import {parseVerificationGap} from './workspace-room-verification'
import {beginRound,WorkspaceRoomStore,roomKey} from './workspace-room'
import {updateReport} from './workspace-room-report'

for(const mode of ['resolved','limited']) test('反证权限不足后只按新增证据补验，跨重启保留原结论 · '+mode,async()=>{
  const dir=mkdtempSync(join(tmpdir(),'room-review-'))
  try {
    const events:unknown[]=[]
    for(let i=0;i<2;i++) await checkReview(dir,(value:unknown)=>events.push(value),mode)
    expect(events).toHaveLength(2)
  } finally {rmSync(dir,{recursive:true,force:true})}
})

test('模型不得扩展动作和权限，缺失所需范围、无效说明一律拒绝',()=>{
  for(const bad of ['read',[],{need:'shell',reason:'修改'},{need:'read',reason:' '},{need:'write',reason:'测'.repeat(301)}]) {
    expect(()=>parseVerificationGap(bad)).toThrow()
  }
  expect(parseVerificationGap({need:'write',reason:'缺原表',permission:true,path:'other'})).toEqual({need:'write',reason:'缺原表'})
})

test('退回只影响一个候选稿，不可沿用已退回的批准',()=>{
  const dir=mkdtempSync(join(tmpdir(),'room-return-'))
  try {
    const r=new WorkspaceRoomStore(dir).read(roomKey({workspaceId:'local'}))
    const src={id:'x',version:'v',title:'资料',sourceId:'source',location:'第1行',text:'51/75',gaps:[],capturedAt:1}
    const roundId=beginRound(r,'核实','analyst','qa',[src])
    Object.assign(r.rounds[0]!.replies[0]!,{state:'done',message:'原文',citations:['x']})
    r.reports.push({artifactId:'art',baseVersion:1,version:2,at:1,paragraphs:[0,1,2,3].map(i=>({
      id:'p'+i,agent:'analyst',roundId,
    }))})
    addReviewFixture(r,src)
    const change=r.changes[0]!
    const reviewId=change.reviewDecisions[0]!.reviewId!
    const preview=structuredClone(r)
    updateReport(preview,{kind:'adopt',reviewId,revision:r.revision})
    expect(preview.reports.at(-1)?.version).toBe(3)
    const other=structuredClone(r.changes.slice(1))
    updateReport(r,{kind:'discard',draftId:change.draftId,revision:r.revision})
    expect(r.changes.slice(1)).toEqual(other)
    expect(()=>updateReport(r,{kind:'adopt',reviewId,revision:r.revision})).toThrow('已处理')
  } finally {rmSync(dir,{recursive:true,force:true})}
})

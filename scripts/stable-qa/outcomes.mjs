import assert from 'node:assert/strict'
import { readFileSync,writeFileSync } from 'node:fs'
import { replayDenominator,decideTrial,denominatorReminder,missingDenominator } from '../../apps/electron/src/main/lib/owner-correction-trial'
import { outcomeBaseline,replayFollow } from '../../apps/electron/src/main/lib/owner-outcomes'
import { knowledgeVersionChanges } from '../../apps/electron/src/main/lib/project-owner-knowledge-impact'
import { findVideoImpacts } from '../../apps/electron/src/main/lib/new-media/editorial-evidence'
import { editorialHash } from '../../apps/electron/src/main/lib/new-media/editorial-topics'
import { assertVideoBase,getEditorialVideoOwnerAcceptance,videoVersionId,VIDEO_OWNER_ACCEPTANCE_KIND,VIDEO_VERSION_KIND } from '../../apps/electron/src/main/lib/new-media/editorial-video-versions'
import { putNewMediaRecord } from '../../apps/electron/src/main/lib/new-media/new-media-sqlite-store'

export async function checkOutcomes(dir,log,restart) {
  const path=dir+'/trial-decisions.json'
  const sample=(id,project,correction=true,task='monthly-rate')=>({
    id,project,source:id,authorized:true,difficulty:project==='p'?'routine':'complex',
    read:()=>({original:id+(correction?' 60%':' 60% (3/5)'),accepted:id+' 60% (3/5)',task,correction})
  })
  const samples=[sample('a','p'),sample('b','p'),sample('c','holdout'),sample('d','holdout',false),
    sample('other','holdout',false,'summary'),{...sample('copy','holdout'),source:'a'},
    {...sample('revoked','p'),authorized:false,read:()=>assert.fail('撤权记录被读取')},
    {...sample('open','p'),read:()=>({original:'草案'})}]
  const trial=replayDenominator('p',samples)
  assert.deepEqual(trial.skipped,{duplicate:1,revoked:1,incomplete:1})
  assert.equal(trial.eligible,true)
  assert.equal(replayDenominator('p',samples.slice(0,2)).eligible,false)
  const next={project:'p',binding:trial.binding,version:3,action:'adopt'}
  for(const check of [()=>true,()=>false]){
    const bad=replayDenominator('p',samples,check)
    assert.throws(()=>decideTrial([],{...next,binding:bad.binding},bad),/退化/)
  }
  const changed=replayDenominator('p',[sample('a2','p'),...samples.slice(1)])
  assert.throws(()=>decideTrial([],next,changed),/样本已变化/)
  const history=restart?JSON.parse(readFileSync(path,'utf8')):decideTrial([],next,trial)
  const hint=(records,version,current=trial)=>denominatorReminder(records,current,version,'monthly-rate','成功率 60%')
  assert(hint(history,4))
  assert(!hint(history,3) && !hint(history,4,{...trial,project:'other'}))
  assert(!missingDenominator('summary','60%'))
  assert(!hint(decideTrial([],{...next,action:'reject'},trial),4))
  const decisions=restart?decideTrial(history,{...next,action:'rollback',version:4}):history
  if(restart) assert(!hint(decisions,5))
  writeFileSync(path,JSON.stringify(decisions))
  log({q11:restart?'rollback':'adopt',q24:trial.groups,simulated:true,skipped:trial.skipped,decisions:decisions.map(d=>d.action)})

  const correction={id:'notice',kind:'correction'}
  const jobs=Array.from({length:6},(_,i)=>({id:String(i),due:1,revoked:i===5,costMicros:i===1?null:1,
    attempts:i===4?[]:i===3?['failed','failed','passed']:['passed'],
    interventions:i===3?[correction,correction]:i===0?[{id:'manual',kind:'approval'}]:[]}))
  const claims=['correct','wrong',undefined,undefined].map((independent,i)=>({at:1,id:String(i),independent}))
  const metrics=outcomeBaseline(0,2,[...jobs,jobs[0],{...jobs[0],id:'outside',due:2}],claims)
  assert.deepEqual([metrics.autonomous.ratio,metrics.firstPass.ratio,metrics.corrections,metrics.perHundred,
    metrics.revoked,metrics.unsubmitted,metrics.unknownCost,metrics.wrongClaims.ratio,metrics.reviewCoverage.ratio],
    [.6,.75,1,20,1,1,1,.5,.5])
  assert.equal(outcomeBaseline(0,2,jobs,[]).wrongClaims,null)
  log({q12:metrics,simulated:true})
  const check={type:'check',sha:'A',sequence:1,result:'failed'}
  const events=[{type:'head',sha:'A'},check,check,{type:'review',thread:'r'},
    {type:'head',sha:'B'},{...check,sequence:2,result:'passed'}]
  assert.deepEqual(replayFollow(events,false).follow,[])
  const late=replayFollow(events,true)
  assert.deepEqual(late.follow,['A'])
  assert.equal(late.result,'unknown')
  events.push({...check,sha:'B',result:'passed'})
  const passed=replayFollow(events,true)
  assert(!passed.readyForReview && passed.result==='passed')
  assert.deepEqual(passed.pending,['r'])
  const cancelled=replayFollow([...events,{type:'cancel'},{...check,sha:'B',sequence:2}],true)
  assert(!cancelled.active)
  assert.deepEqual(cancelled.follow,['A'])
  log({q13:'local',late,passed,cancelled})
  await checkVideo(log,restart)
}

async function checkVideo(log,restart) {
  const sourceId='monthly'
  const scope={workspaceId:'qa'}
  const references=['month','summary'].map(stepKey=>({sourceId,documentId:'nov',stepKey,contentHash:'v1'}))
  const affected=[...knowledgeVersionChanges(references,[],()=> 'v2').keys()]
  assert.deepEqual(affected,['month','summary'])
  const topicId='qa-topic',id='qa-draft'
  const old={id,assetId:'v1',sha256:'old',sourceHash:'board'}
  const current={...old,assetId:'v2',sha256:'new'}
  if(!restart){
    const evidence={sourceId:editorialHash(['qa',undefined,undefined,sourceId]),version:'v1',location:'B3',rowDigest:editorialHash('51/75')}
    const key=videoVersionId(topicId,old.assetId)
    await putNewMediaRecord(VIDEO_VERSION_KIND,{...old,id:key,draftId:id,topicId,shotEvidence:[{sourceId:'other'},evidence]})
    await putNewMediaRecord(VIDEO_OWNER_ACCEPTANCE_KIND,{id:key,acceptance:{topicId,assetId:old.assetId,sha256:old.sha256}})
    await putNewMediaRecord('editorial-video',old)
    await assertVideoBase(id,old)
    await putNewMediaRecord('editorial-video',current)
  }
  const impacts=await findVideoImpacts({kind:'file',snapshot:{sourceId,version:'v2'},rows:[{location:'B3',text:'51/79'}]},scope)
  assert.deepEqual(impacts.map(row=>row.shots),[[{index:1,state:'changed'}]])
  await assert.rejects(assertVideoBase(id,old),/迟到结果/)
  await assertVideoBase(id,current)
  assert(await getEditorialVideoOwnerAcceptance(topicId,'v1','old'))
  assert.equal(await getEditorialVideoOwnerAcceptance(topicId,'v2','new'),undefined)
  log({q25:restart?'restart':'first',affected,shots:impacts[0].shots,simulatedProvider:true,lateBlocked:true,approvalReused:false})
}

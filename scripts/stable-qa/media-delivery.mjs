// 隔离安装包内用合成像素、音频和本机回执验证真实编排与文件。无供应商请求。
import assert from 'node:assert/strict'
import { app } from 'electron'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createChannel, updateChannel } from '../../apps/electron/src/main/lib/channel-manager'
import { createAgentSession } from '../../apps/electron/src/main/lib/agent-session-manager'
import { bindRuntimeSessionIdentity, revokeRuntimeSessionIdentity } from '../../apps/electron/src/main/lib/agent-runtime/runtime-session-identity'
import { editorialSeedanceTool } from '../../apps/electron/src/main/lib/agent-runtime/tool-impls/editorial-seedance-tool'
import { videoCatalogTool } from '../../apps/electron/src/main/lib/agent-runtime/tool-impls/video-catalog-tool'
import { listEditorialVideoOptions } from '../../apps/electron/src/main/lib/marketing/video/video-catalog-service'
import { resolveSelectedVideoEngine, SEEDANCE_DEFAULT_MODEL } from '../../apps/electron/src/main/lib/marketing/video/video-credential-resolver'
import { getSeedanceBudgetStatus, saveSeedanceBudgetPolicy } from '../../apps/electron/src/main/lib/new-media/editorial-seedance-budget'
import { createEditorialVideoSample, saveEditorialStoryboard, generateEditorialVideo, replaceEditorialVideoNarration, requireVerifiedEditorialVideo } from '../../apps/electron/src/main/lib/new-media/editorial-media'
import { getEditorialTopicView } from '../../apps/electron/src/main/lib/new-media/editorial-topics'
import { getEditorialVideoVersion, editorialNarrationPath, shotPath } from '../../apps/electron/src/main/lib/new-media/editorial-video-versions'
import { readEditorialFirstFrame } from '../../apps/electron/src/main/lib/new-media/editorial-first-frame'
import { decideEditorialVideoOwnerReview, prepareEditorialVideoOwnerReview } from '../../apps/electron/src/main/lib/new-media/editorial-video-owner-review'
import { createProject } from '../../apps/electron/src/main/lib/project-sqlite-store'
import { saveProjectOwnerGoalDraft } from '../../apps/electron/src/main/lib/project-owner-goal-service'
import { withOwnerImportedFiles } from '../../apps/electron/src/main/lib/project-owner-message-files'
import * as owner from '../../apps/electron/src/main/lib/project-owner-management-store'

const model=SEEDANCE_DEFAULT_MODEL
const origin='https://synthetic-media.invalid'
function ff(...args) {
  return execFileSync('ffmpeg',['-nostdin','-v','error',...args],{timeout:30000})
}
function sample(path,time) {
  return createHash('sha256').update(ff('-ss',String(time),'-i',path,'-frames:v','1','-s','90x160','-f','rawvideo','-')).digest('hex')
}
async function current(topicId) {
  const copy=(await getEditorialTopicView(topicId)).copies.find(c=>c.platform==='douyin')
  return {copy,ref:{topicId,platform:'douyin',fingerprint:copy.fingerprint}}
}
async function send(projectId,ref,assetId) {
  const file=await prepareEditorialVideoOwnerReview(ref,assetId,projectId)
  const message=await withOwnerImportedFiles(owner.getOwnerManager(projectId).conversationId,{raw:[file]},files=>({
    result:owner.appendOwnerManagementMessage({projectId,eventId:randomUUID(),role:'user',kind:'conversation',content:'合成片交付核对',...files}),
    retained:true,
  }))
  return {assetId,projectId,messageId:message.id,verdict:'approved'}
}

function fixture(dir,requests) {
  for (const color of ['blue','green','red']) {
    ff('-f','lavfi','-i','color=c='+color+':s=180x320:r=30:d=5','-c:v','libx264',dir+'/'+color+'.mp4')
  }
  return async (input,init)=>{
    const url=new URL(String(input))
    if(url.origin!==origin) throw Error('隔离媒体测试禁止联网')
    if(init?.method==='POST') {
      const body=JSON.parse(init.body)
      assert.equal(body.model,model)
      assert.equal(body.duration,5)
      requests.push(body)
      return Response.json({id:'cgt-'+requests.length})
    }
    const id=url.pathname.split('/').at(-1)
    if(id.endsWith('.mp4')) return new Response(readFileSync(dir+'/'+id))
    const body=requests[Number(id.slice(4))-1]
    const color=body.content[0].text.includes('绿')?'green':body.content[0].text.includes('红')?'red':'blue'
    return Response.json({id,model,status:'succeeded',content:{video_url:origin+'/'+color+'.mp4'}})
  }
}

export async function checkMedia(dir,restart) {
  assert(app.hasSingleInstanceLock())
  const file=dir+'/delivery.json'
  if(restart) {
    const {topicId,ids,decision,channelId,frames}=JSON.parse(readFileSync(file))
    const {ref,copy}=await current(topicId)
    assert.equal(copy.videoAssetId,decision.assetId)
    assert.equal(copy.videoOwnerAcceptance?.verdict,'approved')
    assert.equal(copy.videoVersions.length,ids.length)
    for(const id of ids) await requireVerifiedEditorialVideo(ref,id)
    assert.equal((await decideEditorialVideoOwnerReview(decision)).assetId,decision.assetId)
    assert(!listEditorialVideoOptions().some(o=>o.channelId===channelId))
    const {path}=await requireVerifiedEditorialVideo(ref)
    assert.deepEqual([2,7,12].map(t=>sample(path,t)),frames)
    return ['media-three-versions-reopen','owner-receipt-replay','disabled-channel-reopen','decoded-frames-reopen']
  }
  const prior=globalThis.fetch
  const requests=[]
  const questions=[]
  const ctx={sessionId:createAgentSession('隔离媒体制作').id,cwd:dir,runtime:'pi',boundSession:{},
    abortSignal:new AbortController().signal,onAskUser:async req=>{
      questions.push(req.questions[0].question)
      return {behavior:'allow',answers:{'0':'授权外发并生成'}}
    }}
  bindRuntimeSessionIdentity(ctx.boundSession,ctx)
  try {
    globalThis.fetch=fixture(dir,requests)
    const channel=createChannel({name:'隔离视频',provider:'doubao',baseUrl:origin,enabled:true,apiKey:'qa-dummy-key',
      models:['seedance-fixture',model].map(id=>({id,name:id,enabled:true}))})
    const options=listEditorialVideoOptions().filter(o=>o.channelId===channel.id)
    assert.deepEqual(options.map(o=>o.model),['seedance-fixture',model])
    const catalog=await videoCatalogTool.execute({},ctx)
    assert.deepEqual(JSON.parse(catalog.content).filter(o=>o.channelId===channel.id),options)
    assert.doesNotMatch(catalog.content,/qa-dummy-key|synthetic-media.invalid/)
    const choice=options[1]
    const config=resolveSelectedVideoEngine(choice)
    const policy={perShotFen:100,operationLimitFen:300}
    saveSeedanceBudgetPolicy(config,policy)
    assert.equal(getSeedanceBudgetStatus(resolveSelectedVideoEngine(options[0])).status,'missing')
    assert.equal(getSeedanceBudgetStatus(config,'first-frame').status,'missing')
    const {id:topicId}=await createEditorialVideoSample()
    const {copy}=await current(topicId)
    await saveEditorialStoryboard(topicId,copy.draftId,['蓝','红','蓝'].map((visual,i)=>({seconds:5,visual,subtitle:'样例'+i})),()=>{})
    const make=async (ref,extra={})=>{
      const result=await editorialSeedanceTool.execute({...ref,...choice,...extra},ctx)
      assert(!result.isError,result.content)
      return JSON.parse(result.content).assetId
    }
    const first=await make((await current(topicId)).ref)
    assert.equal(requests.length,3)
    const base=await current(topicId)
    const projectId=createProject({title:'隔离成片审阅',description:''}).id
    owner.recordOwnerManagementGoal(saveProjectOwnerGoalDraft(projectId,0,{objective:'审阅合成素材'}))
    const old=await send(projectId,base.ref,first)
    const second=await make(base.ref,{baseAssetId:first,shotNumber:2,visual:'绿色'})
    assert.match(questions[1],/仅重做第 2 镜/)
    assert.equal(requests.length,4)
    await assert.rejects(decideEditorialVideoOwnerReview(old))
    const revised=await current(topicId)
    const one=await requireVerifiedEditorialVideo(revised.ref,first)
    const two=await requireVerifiedEditorialVideo(revised.ref,second)
    const frames=[2,7,12].map(t=>sample(two.path,t))
    assert.deepEqual([2,7,12].map((t,i)=>sample(one.path,t)===frames[i]),[true,false,true])
    assert.deepEqual(one.video.shotHashes.map((sha,i)=>sha===two.video.shotHashes[i]),[true,false,true])
    const wav=dir+'/tone.wav'
    ff('-f','lavfi','-i','sine=frequency=400:duration=2',wav)
    const over=dir+'/over.wav'
    ff('-f','lavfi','-i','sine=frequency=600:duration=17',over)
    await assert.rejects(replaceEditorialVideoNarration(revised.ref,over),/配音超过画面时长/)
    assert.equal((await current(topicId)).copy.videoAssetId,second)
    await replaceEditorialVideoNarration(revised.ref,wav)
    const final=await current(topicId)
    const third=final.copy.videoAssetId
    const manifest=await getEditorialVideoVersion(topicId,third)
    assert(manifest.hasAudio)
    assert.equal(manifest.narration.sha256,createHash('sha256').update(readFileSync(wav)).digest('hex'))
    const decision=await send(projectId,final.ref,third)
    const voice=editorialNarrationPath(manifest.narration)
    const audioBytes=readFileSync(voice)
    writeFileSync(voice,'changed')
    await assert.rejects(decideEditorialVideoOwnerReview(decision),/配音原件/)
    writeFileSync(voice,audioBytes)
    await decideEditorialVideoOwnerReview(decision)
    const shot=shotPath(second,1)
    const original=readFileSync(shot)
    writeFileSync(shot,'changed')
    const altered=await current(topicId)
    assert.equal(altered.copy.videoOwnerAcceptance,undefined)
    assert.equal(altered.copy.videoVersions.find(v=>v.assetId===third).ownerAcceptance.verdict,'approved')
    await assert.rejects(prepareEditorialVideoOwnerReview(final.ref,third,projectId),/镜头 2 原片/)
    writeFileSync(shot,original)
    assert.equal((await current(topicId)).copy.videoOwnerAcceptance.verdict,'approved')
    const sampleTopic=await createEditorialVideoSample()
    const single=await current(sampleTopic.id)
    const image=dir+'/frame.png'
    ff('-f','lavfi','-i','color=c=cyan:s=360x640','-frames:v','1',image)
    const frame={...await readEditorialFirstFrame(image),sourceHash:(await getSource(single.copy.draftId))}
    saveSeedanceBudgetPolicy(config,policy,'first-frame')
    await generateEditorialVideo(single.ref,choice,undefined,{isRevoked:()=>false,confirm:async details=>{
      assert.equal(details.firstFrame.sha256,frame.summary.sha256)
      return true
    }},frame)
    assert.equal(requests.length,5)
    assert.equal(requests[4].content[1].image_url.url,frame.dataUrl)
    updateChannel(channel.id,{enabled:false})
    assert.throws(()=>resolveSelectedVideoEngine(choice))
    writeFileSync(file,JSON.stringify({topicId,ids:[first,second,third],decision,channelId:channel.id,frames}))
    return ['catalog-two-models','model-budget-isolation','agent-three-shots','agent-middle-only','owner-old-rejected',
      'audio-source-digest','overlong-audio-blocked','tampered-audio-rejected','tampered-shot-historical-only','restored-source-verified','owner-current-approved','first-frame-bytes','old-channel-refused']
  } finally {
    globalThis.fetch=prior
    revokeRuntimeSessionIdentity(ctx.boundSession)
  }
}

import { getNewMediaRecord } from '../../apps/electron/src/main/lib/new-media/new-media-sqlite-store'
import { editorialHash } from '../../apps/electron/src/main/lib/new-media/editorial-topics'
async function getSource(draftId) {
  return editorialHash((await getNewMediaRecord('editorial-storyboard',draftId)).storyboard)
}

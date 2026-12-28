import {checkOwnerAcceptance} from './final-checks.mjs'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {readFileSync,writeFileSync,mkdirSync,existsSync,statSync,utimesSync} from 'node:fs'
import {createSource,createKnowledgeBase,bindProject} from '../../apps/electron/src/main/lib/knowledge-catalog-service'
import {indexSource,openKnowledgeIndexStore} from '../../apps/electron/src/main/lib/knowledge-index-service'
import {studioLibrary} from '../../apps/electron/src/main/lib/project-studio-service'
import {currentKnowledgeVersion,knowledgeVersionChanges} from '../../apps/electron/src/main/lib/project-owner-knowledge-impact'
import {WorkspaceRoomStore,roomKey,beginRound} from '../../apps/electron/src/main/lib/workspace-room'
import {updateReport} from '../../apps/electron/src/main/lib/workspace-room-report'
import {getProjectDb} from '../../apps/electron/src/main/lib/project-sqlite-store'
import {checkMonthly} from './monthly.mjs'

export async function checkIndex(dir,projectId,log) {
  const checkpoint=join(dir,'indexed.json')
  const root=join(dir,'vault')
  const file=join(root,'month.md')
  const search=()=>studioLibrary({projectId,kind:'search',query:'monthlyorders'})
  const {knowledge}=await openKnowledgeIndexStore()
  const impact=receipt=>[...knowledgeVersionChanges([receipt],
    [{key:'summary',dependencies:['month']},{key:'independent',dependencies:[]}],
    currentKnowledgeVersion(projectId)).keys()].sort()
  const again=existsSync(checkpoint)
  let receipt,old
  if (!again) {
    mkdirSync(root)
    writeFileSync(file,'# monthlyorders\n\n十一月 51/75 = 68.00%')
    const source=createSource({type:'vault',name:'月份摘录',locator:root})
    const base=createKnowledgeBase({name:'QA 月报',sourceIds:[source.id]})
    bindProject({projectId,knowledgeBaseId:base.id})
    assert.equal((await indexSource({sourceId:source.id,sourceType:'vault'})).indexed,1)
    const hit=(await search()).find(row=>row.text.includes('68.00%'))
    assert(hit)
    receipt={sourceId:source.id,documentId:hit.documentId,contentHash:hit.contentHash,stepKey:'month'}
    assert.deepEqual(impact(receipt),[])
    old=hit.text.match(/十一月 51\/75 = 68\.00%/)[0]
    const stat=statSync(file)
    writeFileSync(file,'# monthlyorders\n\n十一月 51/79 = 64.56%')
    assert.equal(stat.size,statSync(file).size)
    utimesSync(file,stat.atime,stat.mtime)
    writeFileSync(checkpoint,JSON.stringify({receipt,old}))
  } else ({receipt,old}=JSON.parse(readFileSync(checkpoint,'utf8')))
  const stale=knowledge.getDocument(receipt.documentId)?.contentHash===receipt.contentHash
  if (stale) {
    assert(knowledge.listChunks(receipt.documentId).some(chunk=>chunk.content.includes(old)))
    assert.deepEqual(await search(),[])
    assert.deepEqual(impact(receipt),['month','summary'])
    await assert.rejects(studioLibrary({...receipt,projectId,kind:'read',chunkIndex:0}))
  } else assert(again)
  await checkMonthly(dir,log,old)
  if (again) {
    await indexSource({sourceId:receipt.sourceId,sourceType:'vault'})
    assert((await search()).some(row=>row.text.includes('64.56%')))
    assert.deepEqual(impact(receipt),['month','summary'])
  }
  log({q21:again?'reindexed':'old-index',stale,affected:impact(receipt),oldReceiptStillBlocked:true})
}

// 同名项目均持有真实 Owner 消息。给首个工作台对应的报告追加一段，保留旧转交与原文。
export async function checkNotice(dir,wc,log,shot,again) {
  const sessions=JSON.parse(readFileSync(dir+'/sessions.json','utf8'))
  const first=readFileSync(dir+'/first','utf8')
  const scope=sessions.find(s=>s.id===first)
  const other=sessions.find(s=>s.id!==first)
  const store=new WorkspaceRoomStore(dir+'/profile/owner-config/workspace-rooms')
  const key=roomKey(scope)
  const read=()=>store.inspect(key)
  const link=read().transfers[0]
  const event='room-'+link.id+'-watching'
  const message=getProjectDb().prepare('SELECT id FROM project_owner_management_messages WHERE project_id=? AND event_id=?').get(scope.projectId,event)
  assert(message?.id)
  if (!again) {
    store.change(key,read().revision,r=>{
      const paused=r.paused
      r.paused=false
      const extra={id:'supplement',sourceId:'other',text:'仅在本机可见的原文',location:'第二行',version:'v1',capturedAt:1,gaps:[],allowArchive:true,title:'补充说明'}
      const roundId=beginRound(r,'私密问题','analyst','qa',[extra])
      Object.assign(r.rounds.at(-1).replies[0],{state:'done',message:'仅新版附录',citations:[extra.id]})
      updateReport(r,{kind:'append',roundId,agent:'analyst',revision:r.revision})
      r.paused=paused
    })
  }
  const revision=read().revision
  const run=js=>wc.executeJavaScript(js,true)
  const open=(id,latest)=>run('window.electronAPI.workbenchBrowser.reportNotice(...'+JSON.stringify([id,message.id,latest])+')')
  await assert.rejects(open(other.projectId,false))
  const old=await open(scope.projectId,false)
  const current=await open(scope.projectId,true)
  assert.equal(old.version,2)
  assert.equal(current.version,3)
  assert(!JSON.stringify(old).includes('仅新版附录'))
  assert.equal(current.paragraphs.at(-1).text,'仅新版附录')
  assert(!/仅在本机可见的原文|私密问题/.test(JSON.stringify(current)))
  assert.equal(read().revision,revision)
  log({q08:again?'history-reopened':'history',old:old.version,current:current.version,crossProjectDenied:true,unchanged:true})
  const attentionId = await checkOwnerAcceptance(dir,log,scope.projectId,again)
  if (!again) return
  async function wait(js) {
    for(let i=0;i<50;i++){
      if(await run('!!('+js+')')) return
      await new Promise(resolve=>setTimeout(resolve,200))
    }
    await shot('notice-error',wc)
    log({noticeError:js,screen:await run('document.body.innerText.slice(0,800)')})
    throw Error('未找到报告通知 '+js)
  }
  // 折叠区域仍保留 DOM。只有滚动进视口且中心可命中的控件才允许点击。
  async function visible(selector) {
    await wait('(()=>{const el='+selector+';if(!el?.offsetWidth||el.disabled)return false;'+
      'el.scrollIntoView({block:"center",behavior:"instant"});const r=el.getBoundingClientRect();'+
      'return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()')
  }
  async function click(selector) {
    await visible(selector)
    await run(selector+'.click();true')
  }
  await click('document.querySelector(\'[aria-label="项目工作台 · 同名项目"]\')')
  await click('Array.from(document.querySelectorAll("button")).find(b=>b.textContent.trim()==="完整 Owner 对话")')
  const article='document.getElementById("owner-message-'+message.id+'")'
  await wait(article)
  const toggle='document.querySelector(\'aside[aria-label="与项目Owner讨论"] button[aria-expanded]\')'
  await wait(toggle)
  if(await run(toggle+'.getAttribute("aria-expanded")==="false"')) await click(toggle)
  await wait(toggle+'.getAttribute("aria-expanded")==="true"')
  const earlier=article+'.closest("[data-owner-earlier-messages]")'
  if(await run('!!'+earlier+' && !'+earlier+'.open')) await click(earlier+'.querySelector("summary")')
  const button=text=>'Array.from('+article+'.querySelectorAll("button")).find(b=>b.textContent.trim()==="'+text+'")'
  await click(button('查看通知对应的报告'))
  const panel=article+'.querySelector(\'[aria-label="通知关联报告"]\')'
  await wait(panel+'?.innerText.includes("第 2 版 · 历史版")')
  assert(!await run(panel+'.innerText.includes("仅新版附录")'))
  await visible(panel+'.querySelector("strong")')
  await visible(button('查看最新版'))
  await visible(panel+'.querySelector("strong")')
  await shot('history',wc)
  await click(button('查看最新版'))
  await wait(panel+'?.innerText.includes("仅新版附录")')
  await visible(panel+'.querySelector("strong")')
  await shot('latest',wc)
  await click(button('返回通知原版'))
  await wait(panel+'?.innerText.includes("第 2 版 · 历史版")')
  await visible(panel+'.querySelector("strong")')
  log({q08:'clicked',visible:true,versions:[2,3,2]})
  const attention='document.getElementById("owner-message-'+attentionId+'")'
  await wait(attention+'?.innerText.includes("待人工裁定")')
  await visible(attention)
  await shot('criteria',wc)
  log({q10:'visible',mixed:true})
}

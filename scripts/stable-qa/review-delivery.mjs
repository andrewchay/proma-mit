// 只在隔离 Stable QA 中写入合成复核记录。通过真实按钮、IPC 和数据库验收，保存对话框仅替换目标路径。
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {dialog} from 'electron'
import {beginRound,roomKey,WorkspaceRoomStore} from '../../apps/electron/src/main/lib/workspace-room'
import {updateReport,recordEdit} from '../../apps/electron/src/main/lib/workspace-room-report'
import {saveProjectOwnerGoalDraft} from '../../apps/electron/src/main/lib/project-owner-goal-service'
import {makeDraft} from './review.mjs'

export function seedReviewDelivery(root,scope,restart) {
  const store=new WorkspaceRoomStore(root+'/workspace-rooms')
  const id=roomKey(scope)
  const source={id:'sample',sourceId:'qa-row',version:'v1',adapter:'webpage',allowArchive:true,
    title:'合成看板',location:'第 2 行',text:'有效记录 35 份',gaps:[],capturedAt:1}
  saveProjectOwnerGoalDraft(scope.projectId,0,{objective:'核对合成看板',constraints:[],acceptanceCriteria:[]})
  store.change(id,0,room=>{
    const original=beginRound(room,'统计','analyst','qa',[source])
    Object.assign(room.rounds[0].replies[0],{state:'done',message:'共 35 份',citations:[source.id]})
    updateReport(room,{kind:'append',roundId:original,agent:'analyst'})
    const paragraphId=room.reports[0].paragraphs[0].id
    const draftId=makeDraft(room,source,paragraphId,'有效记录共 35 份')
    const reviewId=beginRound(room,'独立核对','reviewer','qa',[source])
    const review=room.rounds.at(-1)
    review.edit={version:1,paragraphId,draftId}
    Object.assign(review.replies[0],{state:'done',approvesEdit:true,dissent:false,
      message:'看板第 2 行与改稿均为 35 份，口径一致。',citations:[source.id]})
    recordEdit(room)
    if (restart) {
      // 旧版本曾保存冲突批准，模拟原始历史记录，不能改写为通过。
      updateReport(room,{kind:'adopt',reviewId})
      review.replies[0].message='审核结论：不通过（引用错误）'
    }
  })
  return ()=>store.inspect(id)
}

export async function checkReviewDelivery({read,dir,run,until,click,shot,restart,label}) {
  await click('项目协同')
  const entry=`[...document.querySelectorAll('[aria-label="选择协同项目"] button')].find(b=>b.textContent.includes(${JSON.stringify(label)})&&!b.textContent.includes('第二身份'))`
  await until(entry)
  await run(entry+'.click()')
  const button=name=>`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(name)})`
  await until(button('导出 HTML 报告'))
  if (restart) {
    await until(button('报告 v2 · 待复核'))
    for(const name of ['导出 HTML 报告','预览 Owner 跟进','预览本机分镜']) {
      assert.equal(await run(button(name)+'.disabled'),true,name)
    }
    assert.equal(await run('!!'+button('采用修订')),false)
    assert.equal(read().transfers?.length??0,0)
    await click('报告 v2 · 待复核')
    await shot('review-blocked')
    return
  }
  await click('采用修订')
  await click('报告 v2 · 已交叉复核')
  assert.equal(read().reports.at(-1).version,2)
  const filePath=dir+'/adopted.html'
  const save=dialog.showSaveDialog
  try {
    dialog.showSaveDialog=async()=>({canceled:false,filePath})
    await click('导出 HTML 报告')
    await until("document.body.innerText.includes('已保存第 2 版报告')")
  } finally {dialog.showSaveDialog=save}
  const html=readFileSync(filePath,'utf8')
  assert.match(html,/已交叉复核/)
  assert.match(html,/有效记录共 35 份/)
  assert(!html.includes('独立核对'))
  await click('预览 Owner 跟进')
  await click('确认交给 Owner')
  await until("document.body.innerText.includes('跟进变化中')")
  await click('预览本机分镜')
  await click('确认保存分镜')
  await until("document.body.innerText.includes('本机分镜 · 第 2 版 · 已保存')")
  assert.deepEqual(read().transfers.map(t=>t.state).sort(),['saved','watching'])
  await shot('review-delivered')
}

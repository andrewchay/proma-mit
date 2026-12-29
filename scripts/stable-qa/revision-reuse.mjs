import assert from 'node:assert/strict'
import {createHash, randomUUID} from 'node:crypto'
import {readFileSync, writeFileSync} from 'node:fs'
import {createProject} from '../../apps/electron/src/main/lib/project-sqlite-store'
import {saveProjectOwnerGoalDraft} from '../../apps/electron/src/main/lib/project-owner-goal-service'
import {ownerExecutionHash} from '../../apps/electron/src/main/lib/project-owner-execution-hash'
import {readOwnerLocalTextRevision} from '../../apps/electron/src/main/lib/project-owner-local-text-revision'
import {appendOwnerManagementMessage, recordOwnerManagementGoal} from '../../apps/electron/src/main/lib/project-owner-management-store'
import {applyOwnerLocalTextEdit, parseOwnerLocalTextEdit} from '../../apps/electron/src/main/lib/project-owner-delivery-content'

// 只在独立数据根构造已交付和已采纳历史。后续读取、摘要与原文核对走实际服务。
export function checkRevisionReuse(dir, log, restart) {
  const path=dir+'/reuse-decision.json'
  const digest=text=>createHash('sha256').update(text).digest('hex')
  if(!restart) {
    const {id:projectId}=createProject({title:'同一修订退回',description:''})
    recordOwnerManagementGoal(saveProjectOwnerGoalDraft(projectId,0,{objective:'核对活动信息'}))
    const grantId=randomUUID(),stepKey='final'
    const content='# 活动信息\n\n请准时到场。\n'
    const base={stepKey,title:'活动',acceptanceCriteria:['完整'],content,artifactHash:digest(content),ownerDecision:'核对',reviewerSummary:'复核'}
    function deliver(delivery) {
      return appendOwnerManagementMessage({projectId,eventId:'owner-delivery:'+grantId+':'+ownerExecutionHash(delivery),
        role:'assistant',kind:'delivery',content:'隔离交付',delivery})
    }
    const first=deliver({schemaVersion:1,planVersion:1,items:[base]})
    const instruction='请只在「# 活动信息」之后新增一行「签到桌 13:45 开放」。'
    const request=appendOwnerManagementMessage({projectId,eventId:randomUUID(),role:'user',kind:'conversation',
      content:instruction,deliveryReference:{messageId:first.id,stepKey,artifactHash:base.artifactHash},
      localTextAction:true,deliveryReviewDecision:'changes_requested'})
    const edited=applyOwnerLocalTextEdit(content,parseOwnerLocalTextEdit(instruction))
    assert(edited?.includes('签到桌'))
    const revised={...base,content:edited,artifactHash:digest(edited),localTextRevision:{requestMessageId:request.id,
      previousMessageId:first.id,baseMessageId:first.id,baseArtifactHash:base.artifactHash}}
    const next=deliver({schemaVersion:1,planVersion:1,localTextRevisionOf:first.id,items:[revised]})
    const deliveryReference={messageId:next.id,stepKey,artifactHash:revised.artifactHash}
    const input=[projectId,null,grantId,stepKey,base.artifactHash]
    assert.equal(readOwnerLocalTextRevision(...input),null)
    appendOwnerManagementMessage({projectId,eventId:randomUUID(),role:'user',kind:'conversation',content:'采纳',
      deliveryReference,localTextAction:true,deliveryReviewDecision:'accepted'})
    assert.equal(readOwnerLocalTextRevision(...input)?.artifactHash,revised.artifactHash)
    appendOwnerManagementMessage({projectId,eventId:randomUUID(),role:'user',kind:'conversation',content:'退回核实',
      deliveryReference,deliveryReviewDecision:'changes_requested'})
    writeFileSync(path,JSON.stringify(input))
  }
  assert.equal(readOwnerLocalTextRevision(...JSON.parse(readFileSync(path,'utf8'))),'returned')
  log({scenario:'Q10',restart,localRevision:'returned',reuseBlocked:true})
}

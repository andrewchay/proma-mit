import {checkRevisionReuse} from './revision-reuse.mjs'
import assert from 'node:assert/strict'
import {createHash, randomUUID} from 'node:crypto'
import {readFileSync, writeFileSync} from 'node:fs'
import {createProject} from '../../apps/electron/src/main/lib/project-sqlite-store'
import {ownerDocumentIssue, ownerFinalChecks, ownerFinalCheckIssue} from '../../apps/electron/src/main/lib/project-owner-final-checks'
import {saveProjectOwnerGoalDraft} from '../../apps/electron/src/main/lib/project-owner-goal-service'
import {sendOwnerManagementMessage} from '../../apps/electron/src/main/lib/project-owner-management-conversation'
import {appendOwnerManagementMessage,getOwnerManagementMessage,getOwnerManager,recordOwnerManagementGoal} from '../../apps/electron/src/main/lib/project-owner-management-store'

// 两份答卷及交付正文是样例。核对、退回、精确版本选择和持久化走正式服务。
export function checkVersionChoice(dir,log,restart) {
  checkRevisionReuse(dir,log,restart)
  const goal={objective:'只使用给定事实。活动定于12月3日。',constraints:[],acceptanceCriteria:[]}
  const pair=[{criterion:'有日期',status:'met'}]
  for (const verification of ['automated','manual_review']) {
    const trace=[{criticality:'critical',verification,sourceText:'引文可定位'}]
    assert.match(ownerFinalCheckIssue(ownerFinalChecks(['有日期'],pair,pair,trace)),/未检查.*引文可定位/)
  }
  assert.match(ownerDocumentIssue(goal,[{content:'12月3日（星期四）签到'}]),/星期四/)
  assert.equal(ownerDocumentIssue(goal,[{content:'12月3日签到'}]),null)
  const file=dir+'/version-choice.json'
  if (!restart) {
    const {id:projectId}=createProject({title:'单项返工验收',description:''})
    const criteria=['月份唯一','成功数准确','分母可追溯','已人工确认截止日']
    const ok=criteria.map(criterion=>({criterion,status:'met'}))
    const pending=[{sourceText:criteria[3],verification:'user_decision',criticality:'critical'}]
    const rows=ownerFinalChecks(criteria,[ok[0],{...ok[1],status:'not_met'}],ok,pending)
    assert.deepEqual(rows.map(r=>r.status),['通过','不符合','未检查','待人工裁定'])
    assert(ownerFinalCheckIssue(rows))
    assert(ownerFinalCheckIssue(ownerFinalChecks(criteria,ok,ok,pending)))
    recordOwnerManagementGoal(saveProjectOwnerGoalDraft(projectId,0,{objective:'复核月报',acceptanceCriteria:criteria}))
    const conversationId=getOwnerManager(projectId).conversationId
    function delivery(content,planVersion) {
      const artifactHash=createHash('sha256').update(content).digest('hex')
      const item={stepKey:'monthly',title:'月报',acceptanceCriteria:criteria,artifactHash,content,
        ownerDecision:'隔离审阅样例',reviewerSummary:'核对原表'}
      const message=appendOwnerManagementMessage({projectId,eventId:randomUUID(),role:'assistant',kind:'delivery',
        content:'月报版本 '+planVersion,delivery:{schemaVersion:1,planVersion,items:[item]}})
      return {messageId:message.id,artifactHash,stepKey:item.stepKey}
    }
    const request=(reference,decision,content)=>({projectId,conversationId,requestId:randomUUID(),expectedGoalRevision:1,
      content,deliveryReference:reference,deliveryReviewDecision:decision})
    const old=delivery('十一月 50，分母待复查',1)
    const rejected=sendOwnerManagementMessage(request(old,'changes_requested','仅修订成功数并补充分母和截止日依据。'))
    assert.equal(rejected.deliveryReviewDecision,'changes_requested')
    // 在合成修订样例中加入已经确认的截止日，不能用两份自动答卷越过待裁定状态。
    const complete=ownerFinalChecks(criteria,ok,ok,[{...pending[0],verification:'manual_review'}])
    assert.equal(ownerFinalCheckIssue(complete),undefined)
    assert.throws(()=>sendOwnerManagementMessage(request(old,'accepted','重新采纳旧稿')),/已退回/)
    const current=delivery('十一月 51/79，截止日已核对为 11 月 30 日',2)
    const accept=request(current,'accepted','仅采纳这份修订稿。')
    assert.throws(()=>sendOwnerManagementMessage({...accept,deliveryReference:{...current,artifactHash:old.artifactHash}}),/成果版本/)
    const decision=sendOwnerManagementMessage(accept)
    assert.equal(sendOwnerManagementMessage(accept).id,decision.id)
    writeFileSync(file,JSON.stringify({projectId,old,current,rejected:rejected.id,accepted:decision.id}))
  }
  const {projectId,old,current,rejected,accepted}=JSON.parse(readFileSync(file,'utf8'))
  for(const [id,reference,choice] of [[rejected,old,'changes_requested'],[accepted,current,'accepted']]) {
    const message=getOwnerManagementMessage(projectId,id)
    assert.equal(message.deliveryReviewDecision,choice)
    assert.deepEqual(message.deliveryReference,reference)
  }
  const original=getOwnerManagementMessage(projectId,rejected)
  assert.throws(()=>sendOwnerManagementMessage({projectId,conversationId:original.conversationId,requestId:randomUUID(),
    expectedGoalRevision:original.goalRevision,content:'按原引用采纳旧稿',deliveryReference:old,deliveryReviewDecision:'accepted'}),/已退回/)
  log({scenario:'Q10',restart,oldBlocked:true,simulatedReviews:true,returned:1,accepted:2,mixedHashRejected:true,criteria:4})
}

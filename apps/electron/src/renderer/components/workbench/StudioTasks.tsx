import { useMemo, useRef } from 'react'
import { atom, useAtom } from 'jotai'
import type { OwnerWorkbenchTask, ProjectChain, ProjectChainCommand, ProjectDeliverable, ProjectJudgmentReasonCode } from '@gravitas/shared'
import { JudgmentReasonSelect, JUDGMENT_REASON_LABELS } from '../projects/JudgmentReasonSelect'
import { ownerDeliveryItems } from '../projects/OwnerDeliveryCatalog'
import { findLatestDeliveryReview } from '../projects/owner-delivery-reference'
import type { StudioRecordProps } from './StudioOwner'
import { canEditDelivery, deliveryVersions } from './studio-owner-model'

const button = 'rounded-lg bg-emerald-700/10 px-3 py-2 text-xs font-medium hover:bg-emerald-700/20 disabled:opacity-50'
const field = 'w-full rounded-lg border bg-background px-3 py-2'
const status = { draft: '草稿', submitted: '待验收', accepted: '已验收 · 待交接', changes_requested: '需修改', needs_review: '需重新核对', handoff_pending: '待接收', handed_off: '已确认接收' }
const actions = { draft: '保存版本', submit: '提交验收', accept: '验收通过', auto_accept: '自动验收', reject: '退回修改', request_handoff: '发起交接', handoff: '确认接收', reject_handoff: '退回交接' }

export function StudioTasks(props: StudioRecordProps) {
  const { data: { snapshot, view, chain }, open, busy, mutate } = props
  const { projectId, tasks } = snapshot
  const api = window.electronAPI.paa.project
  const [filter, choose] = useAtom(useMemo(() => atom('全部'), []))
  const deliveries = ownerDeliveryItems(view.messages).reverse()
  const toggle = (task: OwnerWorkbenchTask) => void mutate(async () => {
    const before = await api.getTask(task.id) as { projectId: string; updatedAt: number; status: string; assignee?: { userId: string } } | null
    if (before?.projectId !== projectId || before.updatedAt !== task.updatedAt || before.assignee?.userId !== 'local-user'
      || before.status !== (task.state === 'completed' ? 'completed' : 'pending')) throw new Error('待办状态已改变或使用自定义流程，请从项目管理核对')
    if (!await api.updateTask(task.id, { status: before.status === 'completed' ? 'pending' : 'completed' })) throw new Error('待办已移除')
  }, task.state === 'completed' ? '已恢复待办' : '已完成待办')
  if (!chain) return null
  return <>
    <section aria-label="项目待办" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto font-semibold">项目待办</h3>
        {['全部', '待处理', '已完成'].map(name => <button key={name} className="rounded-lg px-2 py-1 text-xs aria-pressed:bg-muted aria-pressed:font-bold" aria-pressed={filter === name} onClick={() => choose(name)}>{name}</button>)}
      </div>
      {tasks?.filter(t => filter === '全部' || (filter === '已完成' ? t.state === 'completed' : !['completed','cancelled'].includes(t.state))).map(t =>
        <div key={t.id} className="flex items-center gap-3 border-b pb-2">
          <div className="min-w-0 flex-1"><strong className="font-medium">{t.title}</strong>
            <p className="text-xs text-muted-foreground">{t.statusLabel} · {t.assignee || (t.responsibility === 'owner' ? 'Owner' : '未分配')}{t.blocker && ' · ' + t.blocker}</p>
          </div>
          {t.responsibility === 'human' && t.assigneeId === 'local-user' && !t.parentId && !t.hasDependencies
            && !t.blocker && ['open','completed'].includes(t.state) && !chain.drafts.some(d => d.taskId === t.id)
            && <button className={button} disabled={busy} onClick={() => toggle(t)}>{t.state === 'completed' ? '恢复待办' : '完成待办'}</button>}
        </div>)}
      {tasks?.length === 0 && <p className="text-muted-foreground">这个项目还没有待办。</p>}
      <form className="flex gap-2" onSubmit={event => {
        event.preventDefault()
        const form = event.currentTarget
        const title = String(new FormData(form).get('title')).trim()
        if (title) void mutate(async () => {
          await api.createTask(projectId, { title, description: '', assignee: { userId: 'local-user', displayName: '本机用户' } })
          form.reset()
          choose('全部')
        }, '已添加项目待办')
      }}>
        <input className={field} required disabled={busy} maxLength={80} name="title" aria-label="新建本项目待办" placeholder="新建本项目待办"/>
        <button disabled={busy} className={button + ' shrink-0'}>添加待办</button>
      </form>
    </section>
    <section className="space-y-3">
      <h3 className="font-semibold">项目交付物</h3>
      {!chain.drafts.length && <p className="text-muted-foreground">暂无项目交付版本。</p>}
      {!props.data.inspection && <p role="status">项目检查暂不可用，请刷新记录后再核对。</p>}
      {chain.drafts.map(item => <Delivery key={item.id} {...props} chain={chain} item={item}/>)}
      <button className={button} onClick={() => open({ id: projectId, title: '项目交付记录', destination: 'deliveries' })}>管理决策、交付与交接 ↗</button>
    </section>
    <section className="space-y-2">
      <h3 className="font-semibold">近期 Owner 成果</h3>
      {!deliveries.length && <p className="text-muted-foreground">近期项目对话中没有交付记录。</p>}
      {deliveries.map(({ message, item }) => {
        const reference = { messageId: message.id, stepKey: item.stepKey, artifactHash: item.artifactHash }
        const review = findLatestDeliveryReview(view.messages, message.taskId, reference)
        return <button key={JSON.stringify(reference)} className="block w-full rounded-xl border p-3 text-left hover:bg-muted"
          onClick={() => open({ id: message.id, title: item.title, taskId: message.taskId, target: { kind: 'message', id: message.id } }, reference)}>
          {item.title} ↗ <span className="text-xs">{review?.deliveryReviewDecision === 'accepted' ? '已认可' : review ? '已提出修改' : '查看原记录'}</span>
          <span className="block text-xs text-muted-foreground">{new Date(message.createdAt).toLocaleString()} · {item.artifactHash.slice(0, 12)}</span>
        </button>
      })}
      {view.olderMessagesAvailable && <button className={button} onClick={() => open()}>查看更早的 Owner 记录 ↗</button>}
    </section>
  </>
}

function Delivery({ chain, item, data, mutate, busy, open }: StudioRecordProps & { chain: ProjectChain; item: ProjectDeliverable }) {
  const { snapshot } = data
  // 项目活动刷新时停留在正在核对的版本，新版必须显式打开。
  const initial = useRef(item.version)
  const [selected, select] = useAtom(useMemo(() => atom(initial.current), []))
  const versions = deliveryVersions(chain, item)
  const version = versions.find(v => v.item.version === selected)
  const canEdit = canEditDelivery(chain, item, snapshot)
  const apply = (command: ProjectChainCommand, message: string) => void mutate(async () => {
    await window.electronAPI.paa.project.updateChain(snapshot.projectId, chain.revision, command)
  }, message)
  const localOwner = item.responsibilities?.ownerId === 'local-user'
  return <section className="space-y-3 rounded-xl border p-4" aria-label={item.title + '版本记录'}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong>{item.title}</strong><span className="text-xs">当前 v{item.version} · {status[item.status]}</span>
    </div>
    <div className="flex flex-wrap gap-2">{versions.map(({ item: v }) => <button key={v.version} className={button + ' aria-pressed:bg-[#19614f] aria-pressed:text-white'} aria-pressed={selected === v.version} onClick={() => select(v.version)}>查看 v{v.version}</button>)}</div>
    {selected !== item.version && <p role="status" className="text-amber-700 dark:text-amber-300">历史版本只读。请切换到 v{item.version} 重新核对。</p>}
    {version && <>
      <div className="max-h-60 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/50 p-3">{version.item.content}</div>
      {version.item.artifactRef && <p>成果引用 · {version.item.artifactRef}</p>}
      <p>验收标准 · {version.item.criteria}</p>
      {data.inspection?.warnings.some(w => w.id === item.id && w.version === selected) &&
        <p className="rounded-lg bg-amber-500/10 p-3" role="status">项目检查 #{data.inspection.active?.revision} · 正文中有百分比，未识别到分母。请核对样本量或写明分子/分母。此提醒不影响验收。</p>}
      <ul className="space-y-1 text-xs text-muted-foreground">{version.events.map(e => <li key={e.id}>
        {new Date(e.at).toLocaleString()} · {actions[e.action as keyof typeof actions] ?? e.action}
        {e.reasonCode && ' · ' + JUDGMENT_REASON_LABELS[e.reasonCode]} {e.changeReason || e.comment} {e.evidence && ' · 依据 ' + e.evidence}
      </li>)}</ul>
    </>}
    {selected === item.version && !canEdit && item.status === 'submitted' && (snapshot.schedule?.taskId === item.taskId
      ? <button className={button} onClick={() => open({ id: item.id, title: item.title, taskId: snapshot.scheduleSubjectTaskId }, undefined, 'decisions')}>前往 Owner 核对授权和验收 ↗</button>
      : <p>请在项目交付记录中核对执行、决策与验收责任。</p>)}
    {selected === item.version && canEdit && <div key={item.version + item.status}>
      {item.status === 'submitted' && item.responsibilities?.reviewerId === 'local-user' &&
        <form className="space-y-2" onSubmit={event => {
          event.preventDefault()
          const form = new FormData(event.currentTarget)
          const kind = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value
          const comment = String(form.get('comment')).trim()
          const evidence = String(form.get('evidence')).trim()
          const reasonCode = form.get('reasonCode') as ProjectJudgmentReasonCode
          if (kind !== 'accept' && kind !== 'reject') return
          if (kind === 'reject' && !reasonCode) {
            const select = event.currentTarget.querySelector('select')!
            select.setCustomValidity('请选择退回原因分类')
            select.reportValidity()
            select.setCustomValidity('')
            return
          }
          apply({ kind, draftId: item.id, comment, ...(kind === 'reject' ? { reasonCode } : { evidence, completedCriteria: form.getAll('criteria').map(String) }) },
            kind === 'accept' ? '已验收 v' + item.version + '，未对外发送' : '已退回 v' + item.version + '，请修订后重新提交')
        }}>
          <textarea name="comment" className={field} required aria-label="本版意见" placeholder="本版验收意见或纠正要求"/>
          <JudgmentReasonSelect name="reasonCode" disabled={busy}/>
          <input name="evidence" className={field} aria-label="本版依据" placeholder="通过时必填验收依据"/>
          {item.definitionOfDone.map(c => <label className="block" key={c}><input type="checkbox" name="criteria" value={c}/> {c}</label>)}
          <div className="flex gap-2">
            <button value="reject" className={button} disabled={busy}>退回 v{item.version} 修改</button>
            <button value="accept" className={button} disabled={busy}>验收通过 v{item.version}</button>
          </div>
        </form>}
      {item.status === 'changes_requested' && localOwner && !item.artifactRef && <form className="space-y-2" onSubmit={event => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        apply({ kind: 'draft', draftId: item.id, taskId: item.taskId, title: item.title, criteria: item.criteria, recipient: item.recipient,
          responsibilities: item.responsibilities, decisionIds: item.decisions.map(d => d.id), content: String(form.get('content')).trim(),
          changeReason: String(form.get('reason')).trim() }, '已保存新版本，请核对后再提交验收')
      }}>
        <textarea className={field} name="content" aria-label="修订正文" rows={4} defaultValue={item.content} required/>
        <input className={field} name="reason" aria-label="修订说明" placeholder="说明本次改动" required/>
        <button className={button} disabled={busy}>保存为 v{item.version + 1}</button>
      </form>}
      {((item.status === 'accepted' && localOwner) || (item.status === 'handoff_pending' && item.responsibilities?.recipientId === 'local-user')) &&
        <form className="space-y-2" onSubmit={event => {
          event.preventDefault()
          const comment = String(new FormData(event.currentTarget).get('comment')).trim()
          const kind = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value
          if (!comment || (kind !== 'handoff' && kind !== 'request_handoff' && kind !== 'reject_handoff')) return
          apply({ kind, draftId: item.id, comment }, '已记录 v' + item.version + (kind === 'request_handoff' ? ' 交接请求' : kind === 'handoff' ? ' 接收回执' : ' 交接退回'))
        }}>
          <p className="text-xs">接收方 · {item.recipient}。仅在项目内登记，不会对外发送。</p>
          <input className={field} required name="comment" aria-label="本版交接记录" placeholder={item.status === 'accepted' ? '交接范围与说明' : '填写接收回执或退回原因'}/>
          {item.status === 'accepted' ? <button className={button} disabled={busy} value="request_handoff">发起 v{item.version} 交接</button> :
            <div className="flex gap-2"><button className={button} disabled={busy} value="handoff">确认接收 v{item.version}</button>
              <button className={button} disabled={busy} value="reject_handoff">退回交接</button></div>}
        </form>}
      {item.status === 'draft' && localOwner && <button className={button} disabled={busy}
        onClick={() => apply({ kind: 'submit', draftId: item.id }, '已提交 v' + item.version + '，请核对当前验收状态')}>提交 v{item.version} 验收{chain.taskDodAutoAcceptance[item.taskId]?.enabled && '（已配置自动验收）'}</button>}
    </div>}
  </section>
}

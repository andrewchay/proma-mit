import { useMemo, useRef } from 'react'
import { Check, FileText } from 'lucide-react'
import { atom, useAtom } from 'jotai'
import type { OwnerWorkbenchTask, ProjectChain, ProjectChainCommand, ProjectDeliverable, ProjectJudgmentReasonCode } from '@gravitas/shared'
import { JudgmentReasonSelect, JUDGMENT_REASON_LABELS } from '../projects/JudgmentReasonSelect'
import { ownerDeliveryItems } from '../projects/OwnerDeliveryCatalog'
import { findLatestDeliveryReview } from '../projects/owner-delivery-reference'
import type { StudioRecordProps } from './StudioOwner'
import { canEditDelivery, deliveryVersions } from './studio-owner-model'

const button = 'gv-button gv-outline'
const field = 'w-full rounded-lg border bg-background px-3 py-2'
const status = { draft: '草稿', submitted: '待验收', accepted: '已验收 · 待交接', changes_requested: '需修改', needs_review: '需重新核对', handoff_pending: '待接收', handed_off: '已确认接收' }
const actions = { draft: '保存版本', submit: '提交验收', accept: '验收通过', auto_accept: '自动验收', reject: '退回修改', request_handoff: '发起交接', handoff: '确认接收', reject_handoff: '退回交接' }

export function StudioTasks(props: StudioRecordProps & { owner: () => void; message: string }) {
  const { data: { snapshot, view, chain }, open, busy, mutate } = props
  const { projectId, tasks } = snapshot
  const api = window.electronAPI.paa.project
  const [filter, choose] = useAtom(useMemo(() => atom('全部'), []))
  const records = useRef(new Map<string, HTMLButtonElement>())
  const deliveries = ownerDeliveryItems(view.messages).reverse()
  const toggle = (task: OwnerWorkbenchTask) => void mutate(async () => {
    const before = await api.getTask(task.id) as { projectId: string; updatedAt: number; status: string; assignee?: { userId: string } } | null
    if (before?.projectId !== projectId || before.updatedAt !== task.updatedAt || before.assignee?.userId !== 'local-user'
      || before.status !== (task.state === 'completed' ? 'completed' : 'pending')) throw new Error('待办状态已改变或使用自定义流程，请从项目管理核对')
    if (!await api.updateTask(task.id, { status: before.status === 'completed' ? 'pending' : 'completed' })) throw new Error('待办已移除')
  }, task.state === 'completed' ? '已恢复待办' : '已完成待办')
  const visible = tasks?.filter(t => filter === '全部' || (filter === '已完成' ? t.state === 'completed' : !['completed','cancelled'].includes(t.state)))
  if (!chain) return null
  return <>
    <section aria-label="项目待办">
      <div className="gv-sub flex flex-wrap items-center gap-1">
        <span className="mr-auto" role="status">{props.message || '项目记录只显示当前项目的事项。'}</span>
        {['全部', '待处理', '已完成'].map(name => <button key={name} className="gv-button gv-link gv-choice" aria-pressed={filter === name} onClick={() => choose(name)}>{name}</button>)}
      </div>
      {visible?.map((t,i) =>
        <div key={t.id} className="gv-row">
          <span className="gv-step" data-done={t.state === 'completed'}>{t.state === 'completed' ? <Check size={16}/> : i+1}</span>
          <div className="grow"><b>{t.title}</b>
            <small>{t.statusLabel} · {t.assignee || (t.responsibility === 'owner' ? 'Owner' : '未分配')}{t.blocker && ' · ' + t.blocker}</small>
          </div>
          {t.responsibility === 'owner' && <button className={button} onClick={props.owner}>打开</button>}
          {chain.drafts.filter(d => d.taskId === t.id).map(d => <button className="gv-button gv-link" key={d.id}
            aria-label={'查看交付物 · ' + d.title} onClick={() => {
              const record = records.current.get(d.id)
              if (record?.getAttribute('aria-expanded') === 'false') record.click()
              record?.focus({ preventScroll: true })
              record?.scrollIntoView({ block: 'start' })
            }}>查看{chain.drafts.filter(v=>v.taskId===t.id).length > 1 ? d.title : ''}</button>)}
          {t.responsibility === 'human' && t.assigneeId === 'local-user' && !t.parentId && !t.hasDependencies
            && !t.blocker && ['open','completed'].includes(t.state) && !chain.drafts.some(d => d.taskId === t.id)
            && <button className={button} disabled={busy} onClick={() => toggle(t)}>{t.state === 'completed' ? '恢复待办' : '完成待办'}</button>}
        </div>)}
      {visible?.length === 0 && <p className="gv-sub">{tasks?.length ? '没有符合条件的待办。' : '这个项目还没有待办。'}</p>}
      <form className="my-[17px] flex gap-2" onSubmit={event => {
        event.preventDefault()
        const form = event.currentTarget
        const title = String(new FormData(form).get('title')).trim()
        if (title) void mutate(async () => {
          await api.createTask(projectId, { title, description: '', assignee: { userId: 'local-user', displayName: '本机用户' } })
          form.reset()
          choose('全部')
        }, '已添加项目待办')
      }}>
        <input className="gv-entry" required disabled={busy} maxLength={80} name="title" aria-label="新建本项目待办" placeholder="新建本项目待办"/>
        <button disabled={busy} aria-label="添加待办" className={button + ' shrink-0'}>添加</button>
      </form>
    </section>
    <section>
      <h2 className="gv-section">项目交付物</h2>
      {!chain.drafts.length && <p className="text-muted-foreground">暂无项目交付版本。</p>}
      {!props.data.inspection && <p role="status">项目检查暂不可用，请刷新记录后再核对。</p>}
      {chain.drafts.map(item => <Delivery key={item.id} {...props} chain={chain} item={item} register={node=>{ if (node) records.current.set(item.id,node); else records.current.delete(item.id) }}/>)}
      <button className={button} onClick={() => open({ id: projectId, title: '项目交付记录', destination: 'deliveries' })}>管理决策、交付与交接 ↗</button>
    </section>
    <section className="space-y-2">
      <h2 className="gv-section">近期 Owner 成果</h2>
      {!deliveries.length && <p className="text-muted-foreground">近期项目对话中没有交付记录。</p>}
      {deliveries.map(({ message, item }) => {
        const reference = { messageId: message.id, stepKey: item.stepKey, artifactHash: item.artifactHash }
        const review = findLatestDeliveryReview(view.messages, message.taskId, reference)
        return <button key={JSON.stringify(reference)} className="gv-row w-full text-left hover:bg-muted"
          onClick={() => open({ id: message.id, title: item.title, taskId: message.taskId, target: { kind: 'message', id: message.id } }, reference)}>
          <FileText size={18}/><span className="grow"><b>{item.title}</b><small>{new Date(message.createdAt).toLocaleString()} · {item.artifactHash.slice(0, 12)}</small></span><span className="gv-link">{review?.deliveryReviewDecision === 'accepted' ? '已认可' : review ? '已提出修改' : '查看原记录'}</span>

        </button>
      })}
      {view.olderMessagesAvailable && <button className={button} onClick={() => open()}>查看更早的 Owner 记录 ↗</button>}
    </section>
  </>
}

function Delivery({ chain, item, data, mutate, busy, open, register }: StudioRecordProps & { register: (node: HTMLButtonElement | null) => void; chain: ProjectChain; item: ProjectDeliverable }) {
  const { snapshot } = data
  // 项目活动刷新时停留在正在核对的版本，新版必须显式打开。
  const initial = useRef(item.version)
  const [selected, select] = useAtom(useMemo(() => atom(initial.current), []))
  const versions = deliveryVersions(chain, item)
  const version = versions.find(v => v.item.version === selected)
  const [expanded, expand] = useAtom(useMemo(() => atom(false), []))
  const [comparison, compare] = useAtom(useMemo(() => atom<number | null>(null), []))
  const prior = versions.find(v => v.item.version === comparison && v.item.version !== item.version)
  const warning = data.inspection?.warnings.some(w => w.id === item.id && w.version === item.version)
  const canEdit = canEditDelivery(chain, item, snapshot)
  const apply = (command: ProjectChainCommand, message: string) => void mutate(async () => {
    await window.electronAPI.paa.project.updateChain(snapshot.projectId, chain.revision, command)
  }, message)
  const localOwner = item.responsibilities?.ownerId === 'local-user'
  return <section aria-label={item.title + '版本记录'}>
    <div className="gv-row">
      <FileText size={18} className="text-[var(--gv-green)]"/>
      <div className="grow"><b>{item.title}</b><small>当前 v{item.version} · {status[item.status]}</small></div>
      <button ref={register} className="gv-button gv-link" aria-expanded={expanded} aria-label={'版本记录 · ' + item.title} onClick={() => expand(!expanded)}>{expanded ? '收起' : '版本记录'}</button>
    </div>
    {warning && <p className="rounded-lg bg-amber-500/10 p-3" role="status">项目检查 #{data.inspection?.active?.revision} · 当前 v{item.version} 正文中有百分比，未识别到分母。请核对样本量或写明分子/分母。此提醒不影响验收。</p>}
    <div className="gv-box space-y-3" hidden={!expanded}>
    <div className="flex flex-wrap gap-2">{versions.map(({ item: v }) => <button key={v.version} className="gv-button gv-choice" aria-pressed={selected === v.version} onClick={() => { select(v.version); compare(null) }}>查看 v{v.version}</button>)}</div>
    {selected === item.version && versions.length > 1 && <div className="flex flex-wrap gap-1">
      {versions.slice(1).map(v => <button key={v.item.version} className="gv-button gv-link gv-choice" aria-pressed={comparison === v.item.version}
        onClick={() => compare(comparison === v.item.version ? null : v.item.version)}>对比 v{v.item.version}</button>)}
    </div>}
    {selected !== item.version && <p role="status" className="text-amber-700 dark:text-amber-300">历史版本只读。请切换到 v{item.version} 重新核对。</p>}
    {version && <>
      <div className="gv-versions">
        {prior && <div><b>v{prior.item.version} · 历史原文</b><p>{prior.item.content}</p></div>}
        <div><b>v{selected} · {selected === item.version ? '当前原文' : '历史原文'}</b><p>{version.item.content}</p></div>
      </div>
      {version.item.artifactRef && <p>成果引用 · {version.item.artifactRef}</p>}
      <p>验收标准 · {version.item.criteria}</p>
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
    </div>
  </section>
}

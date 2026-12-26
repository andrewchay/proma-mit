import * as React from 'react'
import { atom, useAtom } from 'jotai'
import { ArrowUpRight, Clapperboard, Copy, Plus } from 'lucide-react'
import { DOUYIN_CREATOR_CENTER_URL } from '@gravitas/shared'
import type { DouyinDraftInput, DouyinPublication, NewMediaConnectedAccount, NewMediaContentDraft } from '@gravitas/shared'

const inputClass = 'w-full rounded-lg bg-muted px-3 py-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring'
const primaryButton = 'rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50'
const secondaryButton = 'inline-flex items-center gap-1.5 rounded-lg bg-muted px-3 py-2 text-sm font-medium hover:bg-muted/70 disabled:opacity-50'
const METRICS = [['views', '播放'], ['likes', '点赞'], ['comments', '评论'], ['shares', '分享']] as const

function localDateTime(timestamp?: number): string {
  if (timestamp === undefined) return ''
  const date = new Date(timestamp)
  return new Date(timestamp - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function accountOptionLabel(account: NewMediaConnectedAccount): string {
  return account.douyinHandle ? `${account.displayName}（${account.douyinHandle}）` : account.displayName
}

interface DraftFormProps {
  draft?: NewMediaContentDraft
  onSave: (input: DouyinDraftInput) => Promise<void>
}

function DouyinDraftForm({ draft, onSave }: DraftFormProps): React.ReactElement {
  const [saving, setSaving] = useAtom(React.useMemo(() => atom(false), []))
  const [error, setError] = useAtom(React.useMemo(() => atom(''), []))
  const copy = draft?.platformCopies.douyin
  async function submit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    setSaving(true)
    setError('')
    try {
      await onSave({
        draftId: draft?.id,
        title: String(data.get('title') ?? ''),
        caption: String(data.get('caption') ?? ''),
        script: String(data.get('script') ?? ''),
        hashtags: String(data.get('topics') ?? '').split(/[\s,，]+/).filter(Boolean),
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : '草稿保存失败')
    } finally {
      setSaving(false)
    }
  }

  return <form className="mt-4 grid gap-3" onSubmit={(event) => void submit(event)}>
    <label className="grid gap-1 text-sm">标题
      <input className={inputClass} name="title" required maxLength={200} defaultValue={copy?.title} />
    </label>
    <label className="grid gap-1 text-sm">拍摄脚本
      <textarea className={inputClass} name="script" required rows={5} maxLength={20000} defaultValue={draft?.douyinScript} />
    </label>
    <label className="grid gap-1 text-sm">发布文案
      <textarea className={inputClass} name="caption" required rows={3} maxLength={5000} defaultValue={copy?.body} />
    </label>
    <label className="grid gap-1 text-sm">话题
      <input className={inputClass} name="topics" placeholder="用空格或逗号分隔" defaultValue={copy?.hashtags.join(' ')} />
    </label>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <div><button className={primaryButton} disabled={saving}>{saving ? '正在保存…' : '保存抖音草稿'}</button></div>
  </form>
}

interface MetricsFormProps {
  metrics: DouyinPublication['metrics']
  busy: boolean
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void
}

function DouyinMetricsForm({ metrics, busy, onSubmit }: MetricsFormProps): React.ReactElement {
  const latest = metrics.at(-1)

  return <>
    <form onSubmit={onSubmit} className="space-y-2">
      <fieldset className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <legend className="mb-2 text-sm font-medium">创作者中心累计数据</legend>
        {METRICS.map(([key, label]) => <label key={key} className="grid gap-1 text-sm">
          {label}
          <input name={key} className={inputClass} required type="number" min={0} step={1} defaultValue={latest?.[key]} />
        </label>)}
      </fieldset>
      <button className={primaryButton} disabled={busy}>保存作品数据</button>
    </form>
    {latest && <p className="text-xs text-muted-foreground">最近录入 {new Date(latest.recordedAt).toLocaleString()}</p>}
    {metrics.length > 1 && <details className="overflow-x-auto">
      <summary className="cursor-pointer text-sm text-primary">查看数据历史</summary>
      <table className="mt-2 w-full text-left text-xs">
        <thead>
          <tr>
            <th scope="col">录入时间</th>
            {METRICS.map(([key, label]) => <th key={key} scope="col">{label}</th>)}
          </tr>
        </thead>
        <tbody>
          {metrics.map((entry, index) => <tr key={index}>
            <td>{new Date(entry.recordedAt).toLocaleString()}</td>
            {METRICS.map(([key]) => <td key={key}>{entry[key].toLocaleString()}</td>)}
          </tr>)}
        </tbody>
      </table>
    </details>}
  </>
}

interface WorkCardProps {
  draft: NewMediaContentDraft
  publication?: DouyinPublication
  accounts: NewMediaConnectedAccount[]
  revision: number
  onPublication: (publication: DouyinPublication) => void
  onSave: (input: DouyinDraftInput) => Promise<void>
}

function DouyinWorkCard({ draft, publication, accounts, revision, onPublication, onSave }: WorkCardProps): React.ReactElement | null {
  const [message, setMessage] = useAtom(React.useMemo(() => atom({ text: '', failed: false }), []))
  const [busy, setBusy] = useAtom(React.useMemo(() => atom(false), []))
  const [cover, setCover] = useAtom(React.useMemo(() => atom<{ assetId: string; dataUrl: string } | null>(null), []))
  const [editing, setEditing] = useAtom(React.useMemo(() => atom(false), []))
  React.useEffect(() => {
    if (!draft.directorPlanId) return
    let active = true
    void window.electronAPI.paa.newMedia.content.getDirectorDesignPreview(draft.id)
      .then((value) => { if (active) setCover(value) })
      .catch(() => { if (active) setMessage({ text: '封面读取失败，请刷新后重试。', failed: true }) })
    return () => { active = false }
  }, [draft.id, draft.directorPlanId, revision, setCover, setMessage])

  const copy = draft.platformCopies.douyin
  if (!copy) return null
  const api = window.electronAPI.paa.newMedia.douyin
  const reported = publication?.reported
  const plannedAccount = accounts.find(account => account.id === publication?.accountId)
  const accountName = !reported && plannedAccount
    ? [plannedAccount.displayName, plannedAccount.douyinHandle].filter(Boolean).join(' · ')
    : publication?.accountName
  const stalePlan = publication && !reported && (!publication.planDigest || publication.draftRevision !== draft.douyinRevision
    || publication.accountUpdatedAt !== plannedAccount?.updatedAt
    || publication.accountName !== (plannedAccount?.douyinHandle ? `${plannedAccount.displayName}（${plannedAccount.douyinHandle}）` : plannedAccount?.displayName))
  let status = '草稿'
  if (reported) status = '已登记发布'
  else if (stalePlan) status = '计划待复核'
  else if (publication) status = '待发布'

  async function run(action: () => Promise<void>, success = ''): Promise<void> {
    setBusy(true)
    setMessage({ text: '', failed: false })
    try {
      await action()
      setMessage({ text: success, failed: false })
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : '操作失败', failed: true })
    } finally {
      setBusy(false)
    }
  }
  function submitPlan(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const accountId = String(values.get('account') ?? '')
    const when = String(values.get('when') ?? '')
    void run(async () => onPublication(await api.planPublication({
      draftId: draft.id, draftRevision: draft.douyinRevision, accountId, scheduledAt: when ? new Date(when).getTime() : undefined,
    })), '已保存本地发布计划。')
  }
  function submitPublication(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const digest = publication?.planDigest
    if (!digest || stalePlan) return
    const url = String(new FormData(event.currentTarget).get('url') ?? '')
    void run(async () => onPublication(await api.recordPublication(draft.id, publication.accountId, url, digest)), '已登记作品链接。')
  }
  function submitMetrics(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    void run(async () => onPublication(await api.recordMetrics({
      draftId: draft.id, views: Number(data.get('views')), likes: Number(data.get('likes')),
      comments: Number(data.get('comments')), shares: Number(data.get('shares')),
    })), '已保存本次数据。')
  }

  return <article className="rounded-2xl bg-background p-5 shadow-sm" aria-label={copy.title}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h3 className="break-words font-medium">{copy.title}</h3>
        <p className="mt-1 text-xs text-muted-foreground">{accountName ?? '尚未选择发布账号'}{publication?.scheduledAt ? ` · 计划 ${new Date(publication.scheduledAt).toLocaleString()}` : ''}</p>
      </div>
      <span className="rounded-full bg-muted px-2.5 py-1 text-xs text-foreground">{status}</span>
    </div>

    <details className="mt-4 text-sm">
      <summary className="cursor-pointer font-medium">脚本、文案和封面</summary>
      <div className="mt-3 grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="min-w-0 space-y-3">
          <div>
            <h4 className="font-medium">拍摄脚本</h4>
            <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{draft.douyinScript}</p>
          </div>
          <div>
            <h4 className="font-medium">发布文案</h4>
            <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{copy.body}</p>
            <p className="mt-1 break-words text-muted-foreground">{copy.hashtags.join(' ')}</p>
          </div>
        </div>
        {cover && <div className="space-y-2">
          <img src={cover.dataUrl} alt="抖音封面" className="aspect-[9/16] w-28 rounded-lg object-contain" />
          <button type="button" disabled={busy} className={secondaryButton} onClick={() => void run(async () => { await api.exportCover(draft.id, cover.assetId) })}>保存封面</button>
        </div>}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={busy} className={secondaryButton} onClick={() => void run(() => navigator.clipboard.writeText([copy.body, copy.hashtags.join(' ')].filter(Boolean).join('\n\n')), '已复制发布文案。')}><Copy size={14} />复制发布文案</button>
        {!reported && <button type="button" className={secondaryButton} onClick={() => setEditing(!editing)}>{editing ? '收起编辑' : '编辑草稿'}</button>}
      </div>
      {editing && !reported && <DouyinDraftForm draft={draft} onSave={async (input) => { await onSave(input); setEditing(false) }} />}
    </details>

    {!reported && accounts.length > 0 && <form className="mt-4 grid items-end gap-2 sm:grid-cols-[1fr_1fr_auto]" onSubmit={submitPlan} key={`${plannedAccount?.id}:${publication?.scheduledAt}`}>
      <label className="grid gap-1 text-sm">发布账号
        <select className={inputClass} name="account" defaultValue={plannedAccount?.id ?? ''} required>
          <option value="">选择账号</option>
          {accounts.map(account => <option key={account.id} value={account.id}>{accountOptionLabel(account)}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm">计划发布时间（可选）
        <input className={inputClass} name="when" type="datetime-local" defaultValue={localDateTime(publication?.scheduledAt)} />
      </label>
      <button className={primaryButton} disabled={busy}>保存发布计划</button>
    </form>}

    {stalePlan && <p role="status" className="mt-2 text-sm">请核对当前文案、脚本和账号，重新保存计划后再登记作品。</p>}
    {publication && !reported && !stalePlan && plannedAccount && <div key={publication.planDigest} className="mt-4 rounded-xl bg-muted/40 p-3">
      <p className="text-sm text-muted-foreground">在创作者中心核对账号、上传视频并发布，然后在这里登记作品链接。</p>
      <button type="button" className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline" onClick={() => void run(() => window.electronAPI.openExternal(DOUYIN_CREATOR_CENTER_URL))}>前往创作者中心<ArrowUpRight size={14} /></button>
      <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={submitPublication}>
        <label className="grid min-w-48 flex-1 gap-1 text-sm">抖音作品链接
          <input className={inputClass} name="url" type="url" required maxLength={2048} placeholder="https://www.douyin.com/video/…" />
        </label>
        <button className={primaryButton} disabled={busy}>登记已发布作品</button>
      </form>
    </div>}
    {publication && !reported && !plannedAccount && <p className="mt-3 text-sm text-muted-foreground">原计划账号已移除，请先选择另一个发布账号。</p>}

    {reported && <div className="mt-4 space-y-3 rounded-xl bg-muted/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline" onClick={() => void run(() => window.electronAPI.openExternal(reported.url))}>查看抖音作品<ArrowUpRight size={14} /></button>
        <span className="text-xs text-muted-foreground">手动登记 · {new Date(reported.recordedAt).toLocaleString()}</span>
      </div>
      <DouyinMetricsForm metrics={publication.metrics} busy={busy} onSubmit={submitMetrics} />
    </div>}
    {message.text && <p role={message.failed ? 'alert' : 'status'} className={`mt-3 text-sm ${message.failed ? 'text-destructive' : 'text-muted-foreground'}`}>{message.text}</p>}
  </article>
}

interface WorkbenchProps {
  drafts: NewMediaContentDraft[]
  accounts: NewMediaConnectedAccount[]
  revision: number
  onDraftSaved: (draft: NewMediaContentDraft) => void
  onAccounts: () => void
  onDirector: () => Promise<void>
}

export function DouyinWorkbench({ drafts, accounts, revision, onDraftSaved, onAccounts, onDirector }: WorkbenchProps): React.ReactElement {
  const [publications, setPublications] = useAtom(React.useMemo(() => atom<DouyinPublication[] | null>(null), []))
  const [loadError, setLoadError] = useAtom(React.useMemo(() => atom(''), []))
  const [creating, setCreating] = useAtom(React.useMemo(() => atom(false), []))
  const [accountFilter, setAccountFilter] = useAtom(React.useMemo(() => atom(''), []))
  const publicationChanges = React.useRef(0)
  React.useEffect(() => {
    let active = true
    const changesAtLoad = publicationChanges.current
    void window.electronAPI.paa.newMedia.douyin.listPublications().then((records) => {
      if (active && changesAtLoad === publicationChanges.current) { setPublications(records); setLoadError('') }
    }).catch(() => { if (active) setLoadError('抖音发布记录读取失败，请刷新后重试。') })
    return () => { active = false }
  }, [revision, setPublications, setLoadError])
  const byDraft = new Map(publications?.map(record => [record.id, record]))
  const douyinAccounts = accounts.filter(account => account.platform === 'douyin')
  const visible = drafts.filter(draft => draft.platformCopies.douyin && (!accountFilter || byDraft.get(draft.id)?.accountId === accountFilter))
  async function save(input: DouyinDraftInput): Promise<void> {
    onDraftSaved(await window.electronAPI.paa.newMedia.douyin.saveDraft(input))
    if (!input.draftId) {
      setCreating(false)
      setAccountFilter('')
    }
  }
  function updatePublication(value: DouyinPublication): void {
    publicationChanges.current += 1
    setPublications(current => [...(current ?? []).filter(record => record.id !== value.id), value])
  }
  return <div className="mx-auto max-w-4xl space-y-4">
    <header className="rounded-2xl bg-background p-5 shadow-sm">
      <h2 className="flex items-center gap-2 text-lg font-semibold"><Clapperboard className="text-primary" size={20} />抖音内容运营</h2>
      <p className="mt-2 text-sm text-muted-foreground">管理账号档案、短视频草稿、发布计划和作品数据。发布在抖音创作者中心完成。</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" className={primaryButton} onClick={() => void onDirector()}>让总监策划抖音</button>
        <button type="button" className={secondaryButton} onClick={() => setCreating(!creating)}><Plus size={15} />{creating ? '收起新建' : '手动新建草稿'}</button>
        <button type="button" className={secondaryButton} onClick={onAccounts}>{douyinAccounts.length ? '管理账号档案' : '登记抖音账号'}</button>
      </div>
      {creating && <DouyinDraftForm onSave={save} />}
    </header>
    {loadError && <p role="alert" className="text-sm text-destructive">{loadError}</p>}
    {douyinAccounts.length > 1 && <label className="block text-sm">按账号查看
      <select className={`mt-1 ${inputClass}`} value={accountFilter} onChange={event => setAccountFilter(event.target.value)}>
        <option value="">全部账号及未分配草稿</option>
        {douyinAccounts.map(account => <option key={account.id} value={account.id}>{accountOptionLabel(account)}</option>)}
      </select>
    </label>}
    {publications === null && !loadError && <p role="status" className="text-sm text-muted-foreground">正在读取发布记录…</p>}
    {publications && visible.map(draft => <DouyinWorkCard key={draft.id} draft={draft} publication={byDraft.get(draft.id)} accounts={douyinAccounts} revision={revision}
      onSave={save} onPublication={updatePublication} />)}
    {publications && visible.length === 0 && <p className="rounded-xl bg-background p-5 text-sm text-muted-foreground">{accountFilter ? '这个账号还没有作品或发布计划。' : '还没有抖音草稿。'}</p>}
  </div>
}

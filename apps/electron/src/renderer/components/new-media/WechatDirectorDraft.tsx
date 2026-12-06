import * as React from 'react'
import { atom, useAtom } from 'jotai'
import type { NewMediaConnectedAccount, NewMediaContentDraft, NewMediaControlledAction } from '@gravitas/shared'
import { SegmentedControl } from '@/components/ui/segmented-control'

const DRAFT_VIEWS = [
  { id: 'input', label: '输入' },
  { id: 'preview', label: '预览' },
  { id: 'check', label: '检查' },
  { id: 'receipts', label: '回执' },
] as const

type DraftView = (typeof DRAFT_VIEWS)[number]['id']
type WechatCopy = NonNullable<NewMediaContentDraft['platformCopies']['wechat-official-account']>

const SYNC_RECEIPT_STATUS = {
  uploading: '封面上传尚未完成，请前往「检查」。',
  creating: '同步结果待核对，请前往「检查」。',
  upload_failed: '上次封面上传失败，请前往「检查」。',
  not_created: '已核对，公众号草稿尚未创建。',
  synced: '同步记录不完整，请到公众号草稿箱核对。',
}

/** 让用户核对封面并选择公众号；同步只创建平台草稿，不触发发布。 */
export function WechatDirectorDraft({ draftId, copy, actions, onApprovalCreated, onOpenApproval }: {
  draftId: string
  copy: WechatCopy
  actions: readonly NewMediaControlledAction[]
  onApprovalCreated: (action: NewMediaControlledAction) => void
  onOpenApproval: (id: string) => void
}): React.ReactElement {
  const viewAtom = React.useMemo(() => atom<DraftView>('input'), [draftId])
  const [view, setView] = useAtom(viewAtom)
  const [preview, setPreview] = React.useState<{ assetId: string; dataUrl: string } | null>(null)
  const [accounts, setAccounts] = React.useState<NewMediaConnectedAccount[]>([])
  const [accountId, setAccountId] = React.useState('')
  const [loading, setLoading] = React.useState(true)
  const [busy, setBusy] = React.useState(false)
  const [notice, setNotice] = React.useState('')
  const [status, setStatus] = React.useState<keyof typeof SYNC_RECEIPT_STATUS | null>(null)
  const [checking, setChecking] = React.useState(false)
  const [statusFailed, setStatusFailed] = React.useState(false)
  const [verifiedAbsent, setVerifiedAbsent] = React.useState(false)
  /** 同步成功后的平台草稿 ID；发布审批的 targetId 必须是它，不能是本地 content-draft ID。 */
  const [remoteDraftId, setRemoteDraftId] = React.useState('')
  const [publishNotice, setPublishNotice] = React.useState('')
  React.useEffect(() => {
    let active = true
    void Promise.all([window.electronAPI.paa.newMedia.content.getDirectorDesignPreview(draftId), window.electronAPI.paa.newMedia.accounts.list()])
      .then(([image, all]) => { if (active) { setPreview(image); setAccounts(all.filter(account => account.platform === 'wechat-official-account' && account.status === 'connected' && account.credentialProtection === 'encrypted')) } })
      .catch(() => { if (active) setNotice('无法读取封面或账号，请刷新后重试。') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [draftId])
  React.useEffect(() => {
    let active = true
    if (!accountId) return
    setChecking(true)
    void window.electronAPI.paa.newMedia.content.getWechatSyncDetail({ draftId, accountId })
      .then(value => { if (active) { setStatus(value?.status ?? null); setRemoteDraftId(value?.remoteDraftId ?? '') } })
      .catch(() => { if (active) { setStatusFailed(true); setNotice('同步状态读取失败，请刷新后重试。') } })
      .finally(() => { if (active) setChecking(false) })
    return () => { active = false }
  }, [accountId, draftId])
  const chooseAccount = (id: string): void => {
    setAccountId(id)
    setChecking(Boolean(id))
    setStatus(null)
    setStatusFailed(false)
    setVerifiedAbsent(false)
    setRemoteDraftId('')
    setNotice('')
    setPublishNotice('')
  }
  const confirmAbsent = async (): Promise<void> => {
    if (!verifiedAbsent || !accountId) return
    setBusy(true)
    try {
      await window.electronAPI.paa.newMedia.content.confirmWechatNotCreated({ draftId, accountId, confirmed: true })
      setStatus('not_created')
      setVerifiedAbsent(false)
      setNotice('已记录核对结果，可以重新同步。')
    } catch { setNotice('未能记录核对结果，请刷新后重试。') }
    finally { setBusy(false) }
  }
  const syncDisabled = loading || checking || statusFailed || busy || status === 'creating' || status === 'synced' || !preview || !accountId
  const sync = async (): Promise<void> => {
    if (syncDisabled || !preview) return
    setBusy(true)
    setNotice('')
    try {
      const record = await window.electronAPI.paa.newMedia.content.syncWechatDraft({ draftId, accountId, assetId: preview.assetId })
      setStatus(record.status === 'synced' && record.platformMediaId ? 'synced' : 'creating')
      setRemoteDraftId(record.platformMediaId ? record.id : '')
      setNotice(record.status === 'synced' && record.platformMediaId ? '已同步到公众号草稿箱，尚未发布。请在公众号后台检查后确认发布。' : '同步结果未确认，请前往公众号草稿箱核对。')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '同步结果未确认，请先到公众号草稿箱核对。')
      try {
        const detail = await window.electronAPI.paa.newMedia.content.getWechatSyncDetail({ draftId, accountId })
        setStatus(detail?.status ?? null)
        setRemoteDraftId(detail?.remoteDraftId ?? '')
      } catch { setStatusFailed(true) }
    }
    finally { setBusy(false) }
  }
  const approval = remoteDraftId && accountId ? actions.reduce<NewMediaControlledAction | undefined>((latest, action) =>
    action.kind === 'publish' && action.platform === 'wechat-official-account' && action.targetId === remoteDraftId &&
    action.accountId === accountId && (!latest || action.requestedAt > latest.requestedAt) ? action : latest, undefined) : undefined
  const canRequestApproval = !approval || approval.status === 'rejected'

  /**
   * 创建发布审批。
   *
   * targetId 必须是 wechat-draft 记录 ID（remoteDraftId），
   * 传本地 content-draft ID 会让执行器 draft_not_found。
   * 这里只创建待审批记录，不会发布；真正发布需要到「外发」页再次确认。
   */
  const requestPublish = async (): Promise<void> => {
    if (busy || checking || statusFailed || status !== 'synced' || !remoteDraftId || !accountId || !canRequestApproval) return
    setBusy(true)
    setPublishNotice('')
    try {
      const created = await window.electronAPI.paa.newMedia.controlledOutbound.request({
        kind: 'publish',
        platform: 'wechat-official-account',
        targetId: remoteDraftId,
        accountId,
        summary: '公众号草稿发布',
      })
      onApprovalCreated(created)
      setPublishNotice('已创建待审批的发布请求，请到「外发」页确认后执行。')
    } catch (error) {
      setPublishNotice(error instanceof Error ? error.message : '创建发布请求失败')
    } finally { setBusy(false) }
  }

  const selectedAccount = accounts.find(account => account.id === accountId)
  const receipt = status === 'synced' && remoteDraftId
  const receiptStatus = checking ? '正在读取同步记录…'
    : statusFailed ? '同步记录读取失败。'
    : status ? SYNC_RECEIPT_STATUS[status] : '暂无同步回执。'

  return <div className="mt-3 space-y-3">
    <SegmentedControl label="公众号草稿流程" options={DRAFT_VIEWS} value={view} onChange={setView} />
    {view === 'input' && <div className="space-y-2">
      <label className="block text-xs">选择公众号账号 <select disabled={loading || busy} value={accountId} onChange={event => chooseAccount(event.target.value)} className="ml-2 rounded bg-background px-2 py-1"><option value="">请选择</option>{accounts.map(account => <option key={account.id} value={account.id}>{account.displayName}</option>)}</select></label>
      {!loading && accounts.length === 0 && <p className="text-xs text-muted-foreground">请先在「账号」中安全连接公众号。</p>}
    </div>}
    {view === 'preview' && <div className="space-y-2 text-sm">
      {preview && <img src={preview.dataUrl} alt="待审核的公众号封面" className="max-h-56 rounded-lg object-contain" />}
      {!loading && !preview && <p className="text-xs text-amber-700 dark:text-amber-300">尚无封面，请先让总监制作并保存封面。</p>}
      <h4 className="font-medium">{copy.title}</h4>
      <p className="whitespace-pre-wrap break-words text-muted-foreground">{copy.body}</p>
      {copy.hashtags.length > 0 && <p className="break-words text-xs text-muted-foreground">{copy.hashtags.join(' ')}</p>}
    </div>}
    {view === 'check' && <div className="space-y-2">
      <dl className="space-y-1 text-xs">
        <div className="flex gap-2"><dt className="text-muted-foreground">公众号账号</dt><dd>{selectedAccount?.displayName ?? '请在「输入」选择账号'}</dd></div>
        <div className="flex gap-2"><dt className="text-muted-foreground">封面</dt><dd>{loading ? '正在读取…' : preview ? '已保存，可在「预览」核对' : '尚未保存'}</dd></div>
      </dl>
      {checking && <p role="status" className="text-xs text-muted-foreground">正在读取同步记录…</p>}
      {status === 'creating' && <div className="rounded-lg bg-amber-500/10 p-2 text-xs text-amber-700 dark:text-amber-300">
        <p>上次草稿提交结果不明。请先在公众号草稿箱检查，避免重复创建。</p>
        <label><input type="checkbox" checked={verifiedAbsent} onChange={event => setVerifiedAbsent(event.target.checked)} /> 我已核对，确认没有创建该草稿</label>
        <button type="button" disabled={!verifiedAbsent || busy} onClick={() => void confirmAbsent()} className="ml-2 text-primary disabled:opacity-50">记录核对并允许重试</button>
      </div>}
      {status === 'synced'
        ? <button type="button" className="text-xs text-primary underline" onClick={() => setView('receipts')}>查看同步回执</button>
        : <button type="button" disabled={syncDisabled} onClick={() => void sync()} className="text-xs text-primary hover:underline disabled:opacity-50">{busy ? '正在处理…' : '核对后同步到公众号草稿箱'}</button>}
    </div>}
    {view === 'receipts' && <div className="space-y-2 text-xs">
      {receipt ? <>
        <p>已同步到公众号草稿箱。</p>
        <p className="break-all text-muted-foreground">同步记录 {receipt}</p>
        {approval?.receipt && <p>{approval.receipt.summary}</p>}
        <div className="flex flex-wrap gap-3">
          {approval && <button type="button" className="text-primary hover:underline" onClick={() => onOpenApproval(approval.id)}>查看审批与回执</button>}
          {canRequestApproval && <button type="button" disabled={busy || checking || statusFailed} onClick={() => void requestPublish()} className="text-primary hover:underline disabled:opacity-50">{approval ? '重新创建发布审批' : '创建发布审批'}</button>}
        </div>
        {canRequestApproval && <p className="text-muted-foreground">发布后微信侧无法撤回，需在「外发」页二次确认。</p>}
      </> : <p className="text-muted-foreground">{receiptStatus}</p>}
      {publishNotice && <p role="status" className="text-muted-foreground">{publishNotice}</p>}
    </div>}
    {notice && <p role="status" className="text-xs text-muted-foreground">{notice}</p>}
  </div>
}

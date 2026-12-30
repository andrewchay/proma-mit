import * as React from 'react'
import { atom, useAtom, useAtomValue } from 'jotai'
import { ArrowRight, Clapperboard, ImageIcon, RefreshCw } from 'lucide-react'
import type {
  EditorialCopy, EditorialCopyReference, EditorialImageInput, EditorialTopic, EditorialTopicView, EditorialVideoOption, EditorialVideoVersion, NewMediaConnectedAccount,
} from '@gravitas/shared'
import { channelsAtom } from '@/atoms/chat-atoms'
import { PLATFORM_LABEL } from './labels'
import { EditorialVideoOwnerReview } from './EditorialVideoOwnerReview'
import { EditorialVideoTasks } from './EditorialVideoTasks'
import { SeedanceBudgetSettings } from './SeedanceBudgetSettings'

const inputClass = 'w-full rounded-lg bg-muted px-3 py-2 text-sm focus-visible:outline focus-visible:outline-ring'
const button = 'rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-45'
const quietButton = 'inline-flex items-center gap-1.5 rounded-lg bg-muted px-3 py-2 text-sm font-medium hover:bg-muted/70 disabled:opacity-45'
const selectedTopicAtom = atom('')
const emptyFeedback = { busy: false, message: '', error: '' }

function copyReference(topic: EditorialTopic, copy: EditorialCopy): EditorialCopyReference | undefined {
  if (!copy.fingerprint) return undefined
  return { topicId: topic.id, platform: copy.platform, fingerprint: copy.fingerprint }
}

function coverPrompt(topic: EditorialTopic, copy: EditorialCopy): string {
  return `为「${copy.title ?? topic.title}」设计封面。画面清晰聚焦，适合${PLATFORM_LABEL[copy.platform]}。主题材料：${topic.brief.slice(0, 1000)}`
}

function imagePrompt(topic: EditorialTopic, copy: EditorialCopy): string {
  return `为「${copy.title ?? topic.title}」创作一张解释核心观点的内容配图。请使用具体场景帮助读者理解。主题材料：${topic.brief.slice(0, 1000)}`
}

interface AssetPreviewProps {
  reference: EditorialCopyReference
  assetId: string
  label: string
  video?: boolean
  evidence?: EditorialCopy['shotEvidence']
}

function AssetPreview({ reference, assetId, label, video, evidence }: AssetPreviewProps): React.ReactElement {
  const player = React.useRef<HTMLVideoElement>(null)
  const [preview, setPreview] = useAtom(React.useMemo(() => atom({ url: '', error: '' }), []))
  const { topicId, platform, fingerprint } = reference
  React.useEffect(() => {
    let active = true
    setPreview({ url: '', error: '' })
    void window.electronAPI.paa.newMedia.editorial.assetUrl({ topicId, platform, fingerprint }, assetId)
      .then(url => { if (active) setPreview({ url, error: '' }) })
      .catch(() => { if (active) setPreview({ url: '', error: '素材暂不可读，请刷新成稿' }) })
    return () => { active = false }
  }, [topicId, platform, fingerprint, assetId, setPreview])

  if (preview.error) return <p role="alert" className="text-xs text-destructive">{preview.error}</p>
  if (!preview.url) return <p role="status" className="text-xs text-muted-foreground">正在读取{label}…</p>
  if (video) return <>
    <video ref={player} aria-label={label} src={preview.url} controls playsInline preload="metadata" className="max-h-[30rem] w-full rounded-xl bg-black" />
    {evidence && <div className="flex flex-wrap gap-2">
      {evidence.map((item, i) => <button key={i} className={quietButton} title={item.quote} onClick={() => {
        const start = Number(item.timeRange.split('-')[0])
        if (player.current && Number.isFinite(start) && start >= 0) player.current.currentTime = start
      }}>定位镜头 {i + 1} · {item.timeRange}</button>)}
    </div>}
  </>
  return <img src={preview.url} alt={label} className="max-h-60 rounded-lg object-contain" />
}

const publishedLabels = { preparing: '等待查询发布结果', submitted: '等待平台回执', published: '已发布', failed: '发布需核对' }
const metricLabels: Record<string, string> = {
  int_page_read_user: '图文阅读人数', int_page_read_count: '图文阅读次数',
  share_user: '分享人数', share_count: '分享次数', add_to_fav_user: '收藏人数', add_to_fav_count: '收藏次数',
  play_count: '播放量', view_count: '浏览量', digg_count: '点赞', like_count: '点赞',
  comment_count: '评论', collect_count: '收藏', download_count: '下载次数', forward_count: '转发次数',
}

function editorialStatus(copy: EditorialCopy): string {
  if (copy.publication) return publishedLabels[copy.publication.status]
  if (copy.review?.verdict === 'changes-requested') return '待修改'
  if (copy.review?.verdict === 'approved') return '已审定'
  return copy.title ? '待审稿' : '待生成文案'
}

interface PublicationProps {
  reference: EditorialCopyReference
  publication: EditorialCopy['publication']
  accounts: NewMediaConnectedAccount[]
  busy: boolean
  run: (label: string, work: () => Promise<unknown>) => Promise<void>
}

function PlatformPublication({ reference, publication, accounts, busy, run }: PublicationProps): React.ReactElement {
  const api = window.electronAPI.paa.newMedia.editorial
  const wechat = reference.platform === 'wechat-official-account'
  const label = wechat ? '公众号' : '抖音'
  const eligibleAccounts = accounts.filter(account => account.platform === reference.platform &&
    account.status === 'connected' && account.capabilities.publish && account.credentialProtection === 'encrypted')
  const publicationAccount = accounts.find(account => account.id === publication?.accountId)
  const showSubmit = !publication || publication.status === 'failed' || publication.status === 'preparing'
  const canSubmit = publication ? eligibleAccounts.some(account => account.id === publication.accountId) : eligibleAccounts.length > 0
  const url = publication?.url

  function publish(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    if (data.get('confirmed') !== 'on') return
    const accountId = publication?.accountId ?? String(data.get('accountId') ?? '')
    const input = { ...reference, accountId, confirmed: true as const }
    void run('正在提交' + label, () => wechat ? api.publishWechat(input) : api.publishDouyin(input))
  }

  return <section className="mt-4 space-y-3 border-t border-border/60 pt-3">
    {publication?.message && <p className="text-sm text-muted-foreground">{publication.message}</p>}
    {showSubmit && <form onSubmit={publish} className="space-y-2">
      {publication ? (
        <p className="text-xs text-muted-foreground">发布账号 {publicationAccount?.displayName ?? '不可用'}</p>
      ) : (
        <select name="accountId" aria-label={label + '发布账号'} required className={inputClass} defaultValue="">
          <option value="">选择有发布权限的{label}账号</option>
          {eligibleAccounts.map(account => <option key={account.id} value={account.id}>{account.displayName}</option>)}
        </select>
      )}
      <label className="flex items-start gap-2 text-sm">
        <input name="confirmed" type="checkbox" required className="mt-1" />
        确认把已批准版本发布到这个{label}账号
      </label>
      <button className={button} disabled={!canSubmit || busy}>{publication ? '检查并继续发布' : '发布到' + label}</button>
    </form>}
    {publication && !publication.needsReconciliation && <button className={quietButton} disabled={busy} onClick={() => void run('正在查询平台反馈', () => api.refreshFeedback(reference.topicId))}>刷新回执与反馈</button>}
    {!wechat && publication?.needsReconciliation && <form className="grid gap-2" onSubmit={event => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      const itemId = String(data.get('itemId') ?? '').trim()
      if (itemId) void run('正在核对已发布作品', () => api.reconcileDouyin(reference.topicId, itemId))
    }}>
      <input name="itemId" className={inputClass} aria-label="待核对的抖音作品 ID" placeholder="填入确认属于该稿件的开放平台作品 ID" required maxLength={2048} />
      <button className={quietButton} disabled={busy}>核对抖音回执</button>
    </form>}
    {url && <button className="block text-sm text-primary hover:underline" onClick={() => void window.electronAPI.openExternal(url)}>查看{label}原文</button>}
    {publication?.lastFeedbackError && <p className="text-xs text-muted-foreground">{publication.lastFeedbackError}</p>}
  </section>
}

const xhsMetricFields = ['view_count', 'like_count', 'comment_count', 'collect_count', 'share_count'] as const

function XiaohongshuPublication({ reference, publication, accounts, busy, run }: PublicationProps): React.ReactElement {
  const api = window.electronAPI.paa.newMedia.editorial
  const eligible = accounts.filter(account => account.platform === 'xiaohongshu')
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const accountId = publication?.accountId ?? String(data.get('accountId') ?? '')
    const url = String(data.get('url') ?? '')
    const metrics = Object.fromEntries(xhsMetricFields.flatMap(key => {
      const value = String(data.get(key) ?? '')
      return value === '' ? [] : [[key, Number(value)]]
    }))
    const commentTexts = String(data.get('comments') ?? '').split('\n').map(item => item.trim()).filter(Boolean)
    void run('正在记录小红书反馈', () => api.recordXiaohongshu({ ...reference, accountId, url, metrics, commentTexts }))
  }
  return <form onSubmit={submit} className="mt-4 space-y-3 border-t border-border/60 pt-3">
    {publication ? <button type="button" className="block text-sm text-primary hover:underline" onClick={() => publication.url && void window.electronAPI.openExternal(publication.url)}>查看小红书原文</button> :
      <div className="space-y-2">
        <select name="accountId" required className={inputClass} aria-label="小红书发布账号" defaultValue="">
          <option value="">选择小红书账号</option>
          {eligible.map(account => <option key={account.id} value={account.id}>{account.displayName}</option>)}
        </select>
        <button type="button" className={quietButton} disabled={busy || !eligible.length} onClick={event => {
          const form = event.currentTarget.form
          const accountId = form ? String(new FormData(form).get('accountId') ?? '') : ''
          if (accountId) void run('正在打开小红书创作平台', () => api.prepareXiaohongshu({ ...reference, accountId }))
        }}>打开官方发布交接</button>
        <button type="button" className={quietButton} disabled={busy || !eligible.length} onClick={event => {
          const form = event.currentTarget.form
          const accountId = form ? String(new FormData(form).get('accountId') ?? '') : ''
          if (accountId) void run('正在填写已审图文', () => api.prepareXiaohongshu({ ...reference, accountId, fill: true }))
        }}>上传图片并填写已审文案</button>
      </div>}
    <details className="text-sm" open={Boolean(publication)}>
      <summary className="cursor-pointer">{publication ? '更新创作后台反馈' : '登记发布回执与反馈'}</summary>
      <div className="mt-2 grid gap-2">
        <input name="url" aria-label="笔记原文链接" type="url" required defaultValue={publication?.url} readOnly={Boolean(publication)} placeholder="笔记原文链接" className={inputClass} />
        <div className="grid grid-cols-2 gap-2">
          {xhsMetricFields.map(key => <label className="grid gap-1 text-xs" key={key}>{metricLabels[key]}<input name={key} type="number" min={0} step={1} className={inputClass} /></label>)}
        </div>
        <textarea name="comments" aria-label="评论摘录" placeholder="评论摘录，每行一条（可选）" className={inputClass} rows={3} maxLength={12000} />
        <button className={quietButton} disabled={busy}>{publication ? '保存反馈' : '确认已在小红书发布'}</button>
      </div>
    </details>
  </form>
}

function FeedbackPanel({ feedback, report }: { feedback?: EditorialCopy['feedback']; report?: NonNullable<EditorialCopy['publication']>['report'] }): React.ReactElement | null {
  if (!feedback && !report) return null
  const metrics = feedback?.metrics ?? report?.metrics ?? {}
  return <section className="mt-3 space-y-2 rounded-lg bg-muted/40 p-3 text-sm" aria-label="作品反馈">
    <p className="text-xs font-medium">{feedback?.source === 'creator-input' ? '创作后台人工记录' : '平台反馈'}{feedback?.metricDate ? ' · ' + feedback.metricDate : ''}</p>
    <dl className="grid grid-cols-2 gap-2">
      {Object.entries(metrics).map(([key, count]) => <div key={key}><dt className="text-xs text-muted-foreground">{metricLabels[key] ?? key}</dt><dd className="font-semibold">{count.toLocaleString()}</dd></div>)}
    </dl>
    {feedback?.commentError && <p className="text-xs text-muted-foreground">{feedback.commentError}</p>}
    {feedback?.comments.length ? <details>
      <summary className="cursor-pointer">评论 · {feedback.comments.length}</summary>
      <ul className="mt-2 max-h-44 space-y-2 overflow-y-auto break-words">
        {feedback.comments.map(comment => <li key={comment.id}>{comment.text}</li>)}
      </ul>
    </details> : null}
  </section>
}

function videoOptionKey(option: EditorialVideoOption): string {
  return JSON.stringify([option.engine, option.channelId, option.model, option.channelUpdatedAt])
}

function VideoChannelSelect({ label, options }: { label: string; options: EditorialVideoOption[] }): React.ReactElement {
  return <select key={JSON.stringify(options.map(videoOptionKey))} aria-label={label} name="videoOption" className={inputClass} defaultValue="" required disabled={!options.length}>
    <option value="" disabled>{options.length ? '选择视频渠道' : '无可用视频渠道'}</option>
    {options.map(option => {
      const key = videoOptionKey(option)
      return <option key={key} value={key}>{option.label} · {option.model}</option>
    })}
  </select>
}

function ownerAcceptanceLabel(acceptance: EditorialCopy['videoOwnerAcceptance'], pending: string): string {
  if (!acceptance) return pending
  return acceptance.verdict === 'approved' ? 'Owner 验收通过' : 'Owner 要求返工'
}

function HistoricalVideo({ version, reference, busy, onExport }: {
  version: EditorialVideoVersion
  reference: EditorialCopyReference
  busy: boolean
  onExport: (assetId: string) => void
}): React.ReactElement {
  const [open, setOpen] = useAtom(React.useMemo(() => atom(false), []))
  const title = [
    version.createdAt ? new Date(version.createdAt).toLocaleString() : '旧版成片',
    version.revisedShotIndex === undefined ? undefined : '重做镜头 ' + (version.revisedShotIndex + 1),
    version.hasNarration ? '本地配音' : version.hasAudio === undefined ? undefined : version.hasAudio ? '含音轨' : '无音轨',
  ].filter(Boolean).join(' · ')
  return <details className="rounded-lg bg-muted/40 px-3 py-2 text-sm" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer">{title} · {ownerAcceptanceLabel(version.ownerAcceptance, '未验收')}</summary>
    {open && <div className="mt-2 space-y-2">
      <AssetPreview reference={reference} assetId={version.assetId} label={'历史成片 · ' + title} video />
      <p className="break-all text-xs text-muted-foreground">版本 <code>{version.assetId}</code></p>
      {version.ownerAcceptance?.note && <p className="whitespace-pre-wrap break-words text-xs">{version.ownerAcceptance.note}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={quietButton} disabled={busy} onClick={() => onExport(version.assetId)}>导出此版本</button>
        <EditorialVideoOwnerReview key={reference.fingerprint + ':' + version.assetId} reference={reference} assetId={version.assetId} disabled={busy} />
      </div>
    </div>}
  </details>
}

interface EditorialCardProps {
  topic: EditorialTopic
  copy: EditorialCopy
  accounts: NewMediaConnectedAccount[]
  productionRunning: boolean
  videoOptions: EditorialVideoOption[]
  refresh: () => Promise<void>
  onDirector: (topic: EditorialTopic, revise?: { platform: EditorialCopy['platform']; note: string }) => Promise<void>
  onHandoff: (platform: EditorialCopy['platform']) => void
}

function EditorialCard({ topic, copy, accounts, productionRunning, videoOptions, refresh, onDirector, onHandoff }: EditorialCardProps): React.ReactElement {
  const api = window.electronAPI.paa.newMedia.editorial
  const [operation, setOperation] = useAtom(React.useMemo(() => atom<{ busy: boolean; label: string; error: string; cancelSeedance?: boolean }>({ busy: false, label: '', error: '' }), []))
  const reference = copyReference(topic, copy)
  const { draftId, publication } = copy
  const hasNarration = copy.videoVersions?.find(version => version.assetId === copy.videoAssetId)?.hasNarration
  const previousVideos = copy.videoVersions?.filter(version => version.assetId !== copy.videoAssetId) ?? []
  const approved = copy.review?.verdict === 'approved'
  const reviewNote = copy.review?.verdict === 'changes-requested' ? copy.review.note : undefined
  const editableReference = publication ? undefined : reference
  const defaultImageSlot = copy.coverAssetId && copy.platform !== 'douyin' ? 'illustration' : 'cover'
  const supportsFirstFrame = videoOptions.some(option => option.engine === 'seedance' && !!option.channelId && option.operations.includes('frames'))

  async function run(label: string, work: () => Promise<unknown>, cancelSeedance = false): Promise<void> {
    setOperation({ busy: true, label, error: '', cancelSeedance })
    try {
      await work()
      await refresh()
      setOperation({ busy: false, label: '', error: '' })
    } catch (error) {
      setOperation({ busy: false, label: '', error: error instanceof Error ? error.message : '操作失败' })
    }
  }

  function generateImage(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    if (!reference) return
    const data = new FormData(event.currentTarget)
    const slot = data.get('slot') === 'illustration' ? 'illustration' : 'cover'
    const input: EditorialImageInput = { ...reference, prompt: String(data.get('prompt')), slot }
    if (slot === 'illustration') input.illustrationIndex = Number(data.get('index'))
    void run('正在生图', () => api.generateImage(input))
  }

  function copyShotInstruction(form: HTMLFormElement | null): void {
    if (!form || !editableReference || !copy.videoAssetId) return
    const data = new FormData(form)
    void run('正在复制单镜返工指令', async () => {
      const visual = String(data.get('visual') ?? '').trim()
      if (!visual) throw new Error('请填写要重做的画面描述')
      if (data.has('firstFrame') || String(data.get('subtitle') ?? '').trim()) {
        throw new Error('首帧或字幕变更请直接在工作台重做')
      }
      const target = {
        topicId: editableReference.topicId, fingerprint: editableReference.fingerprint,
        baseAssetId: copy.videoAssetId, shotNumber: Number(data.get('shotIndex')) + 1, visual,
      }
      await navigator.clipboard.writeText('仅重做指定镜头，保留字幕。用 ListEditorialVideoOptions 查询渠道，等我选定后用 GenerateEditorialSeedanceVideo 制作。参数 ' + JSON.stringify(target))
    })
  }

  function generateVideo(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    if (!reference) return
    const data = new FormData(event.currentTarget)
    const option = videoOptions.find(candidate => videoOptionKey(candidate) === data.get('videoOption'))
    if (!option) return
    const { engine, model, channelId, channelUpdatedAt } = option
    const shotIndex = String(data.get('shotIndex') ?? '')
    const revision = shotIndex ? {
      index: Number(shotIndex),
      visual: String(data.get('visual') ?? '').trim() || undefined,
      subtitle: String(data.get('subtitle') ?? '').trim() || undefined,
    } : undefined
    const seedance = engine === 'seedance'
    const firstFrame = data.has('firstFrame')
    void run(revision ? '正在重做镜头并合成成片' : '正在生成成片', async () => {
      try {
        if (firstFrame && (!seedance || !channelId || !option.operations.includes('frames'))) throw new Error('首帧图生请选择支持该功能的方舟渠道')
        await api.generateVideo(reference, { engine, model, channelId, channelUpdatedAt }, revision, firstFrame || undefined)
      } catch (error) {
        if (seedance) await refresh().catch(() => undefined)
        throw error
      }
    }, seedance && !!channelId)
  }

  function putReview(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    if (!reference) return
    const note = String(new FormData(event.currentTarget).get('note') ?? '').trim()
    void run('正在记录修改意见', () => api.review({ ...reference, verdict: 'changes-requested', note }))
  }

  return <article className="min-w-0 rounded-2xl bg-background p-4 shadow-sm lg:p-5">
    <header className="flex flex-wrap items-start justify-between gap-2">
      <span className="text-xs font-semibold tracking-wide text-primary">{PLATFORM_LABEL[copy.platform]}</span>
      <span className="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">{editorialStatus(copy)}</span>
    </header>
    {copy.title && <h3 className="mt-3 break-words text-lg font-semibold leading-snug">{copy.title}</h3>}
    {copy.shotEvidence && <details className="mt-3 rounded-lg bg-muted/40 p-3 text-sm">
      <summary className="cursor-pointer font-medium">逐镜核对字幕出处</summary>
      {copy.shotEvidence.map((item, i) => <div key={i} className="mt-3 space-y-1 break-words">
        <strong>镜头 {i + 1} · {item.timeRange}</strong>
        <blockquote>{item.quote}</blockquote>
        <p className="text-xs text-muted-foreground">{item.label} · {item.location} · {item.version.slice(0, 12)} · {new Date(item.capturedAt).toLocaleString()}</p>
        {item.missingReasons.length > 0 && <p className="text-xs">{item.missingReasons.join('，')}</p>}
      </div>)}
    </details>}
    {copy.body && <details className="mt-3 rounded-lg bg-muted/40 p-3 text-sm">
      <summary className="cursor-pointer font-medium">阅读文案{copy.script ? '与脚本' : ''}</summary>
      <div className="mt-3 max-h-80 space-y-3 overflow-y-auto whitespace-pre-wrap break-words text-foreground/75">
        <p>{copy.body.replace(/!\[[^\]]*\]\(nm-img:\d+\)/g, '')}</p>
        {copy.hashtags?.length ? <p>{copy.hashtags.join(' ')}</p> : null}
        {copy.script && <p className="border-t border-border pt-3">{copy.script}</p>}
      </div>
    </details>}
    {reference && <div className="mt-3 space-y-2">
      {copy.coverAssetId && <AssetPreview reference={reference} assetId={copy.coverAssetId} label="封面" />}
      {copy.illustrationAssetIds.length > 0 && <div className="grid grid-cols-2 gap-2">
        {copy.illustrationAssetIds.map((assetId, index) => <AssetPreview key={assetId} reference={reference} assetId={assetId} label={'配图 ' + (index + 1)} />)}
      </div>}
      {copy.videoAssetId && <>
        <AssetPreview reference={reference} assetId={copy.videoAssetId} label="抖音成片" evidence={copy.shotEvidence} video />
        <p className="break-all text-xs text-muted-foreground">版本 <code>{copy.videoAssetId}</code></p>
      </>}
    </div>}
    {copy.platform === 'douyin' && copy.draftId && <EditorialVideoTasks key={topic.id} topicId={topic.id} currentAssetId={copy.videoAssetId} />}
    {reference && previousVideos.length > 0 && <section className="mt-3 space-y-2">
      <h4 className="text-sm font-medium">历史成片</h4>
      {previousVideos.map(version => <HistoricalVideo
        key={version.assetId} reference={reference} version={version} busy={operation.busy}
        onExport={assetId => void run('正在导出历史成片', () => api.exportVideo(reference, assetId))}
      />)}
    </section>}
    {editableReference && <div className="mt-3 space-y-3">
      <details className="rounded-lg bg-muted/40 p-3 text-sm">
        <summary className="flex cursor-pointer items-center gap-2 font-medium"><ImageIcon size={14} />生成或替换图片</summary>
        <form onSubmit={generateImage} className="mt-3 space-y-2">
          <select aria-label="图片用途" name="slot" className={inputClass} defaultValue={defaultImageSlot}>
            <option value="cover">封面</option>
            {copy.platform !== 'douyin' && <option value="illustration">配图</option>}
          </select>
          {copy.platform !== 'douyin' && <label className="grid gap-1">配图序号<input name="index" type="number" min={1} max={6} defaultValue={1} className={inputClass} required /></label>}
          <textarea name="prompt" aria-label="图片画面描述" className={inputClass} rows={3} required maxLength={3000} defaultValue={defaultImageSlot === 'illustration' ? imagePrompt(topic, copy) : coverPrompt(topic, copy)} />
          <button className={quietButton} disabled={operation.busy || productionRunning}>生成图片</button>
        </form>
      </details>
      {reference && operation.cancelSeedance && <button className={quietButton} onClick={() => {
        void api.revokeSeedance(reference).then(
          () => setOperation(current => current.busy ? { ...current, cancelSeedance: false, label: '已撤销授权，正在核对已发送任务' } : current),
          () => setOperation(current => ({ ...current, error: '撤销 Seedance 授权失败' })),
        )
      }}>撤销 Seedance 授权</button>}
      {copy.videoRecovery === 'needs-reconciliation' && <p role="status" className="text-sm text-amber-700 dark:text-amber-300">Seedance 提交结果待对账。请先在供应商后台核对任务。</p>}
      {copy.videoRecovery === 'resumable' && <p role="status" className="text-sm text-muted-foreground">有已受理的 Seedance 任务。用原渠道、分镜和首帧图片（如有）再次操作可恢复原任务。</p>}
      {copy.videoRecovery === 'unavailable' && <p role="status" className="text-sm text-muted-foreground">暂时无法读取 Seedance 恢复记录。</p>}
      {copy.platform === 'douyin' && <form onSubmit={generateVideo} className="flex flex-wrap items-center gap-2">
        <VideoChannelSelect label="视频渠道" options={videoOptions} />
        {supportsFirstFrame && copy.storyboardShotCount === 1 && <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" name="firstFrame" disabled={operation.busy || productionRunning} />选择本地首帧图片
        </label>}
        <button className={quietButton} disabled={!videoOptions.length || !copy.hasStoryboard || operation.busy || productionRunning}><Clapperboard size={14} />{copy.videoAssetId ? '重新生成成片' : '生成带字幕的 MP4'}</button>
        {editableReference && copy.hasStoryboard && videoOptions.some(option => option.engine === 'seedance' && !!option.channelId)
          && <button type="button" className={quietButton} disabled={operation.busy || productionRunning} onClick={() => {
            const target = JSON.stringify({ topicId: editableReference.topicId, fingerprint: editableReference.fingerprint })
            void run('正在复制 Agent 制作指令', () => navigator.clipboard.writeText(
              '请按当前抖音分镜使用 Seedance 制作视频。用 ListEditorialVideoOptions 查询渠道，等我选定后用 GenerateEditorialSeedanceVideo 发起制作。选题与成稿版本：' + target,
            ))
          }}>复制 Agent 制作指令</button>}
        {!copy.hasStoryboard && <p className="text-xs text-muted-foreground">等待总监保存分镜</p>}
      </form>}
      {copy.platform === 'douyin' && !!copy.videoShotCount && <details className="rounded-lg bg-muted/40 p-3 text-sm">
        <summary className="cursor-pointer font-medium">只重做一个镜头</summary>
        <form onSubmit={generateVideo} className="mt-3 grid gap-2">
          <select name="shotIndex" aria-label="要重做的镜头" className={inputClass} defaultValue="0">
            {Array.from({ length: copy.videoShotCount }, (_, index) => <option key={index} value={index}>镜头 {index + 1}</option>)}
          </select>
          <textarea name="visual" aria-label="镜头的新画面描述" className={inputClass} placeholder="新画面描述（可选）" rows={2} maxLength={1500} />
          {copy.shotEvidence ? <p className="text-xs text-muted-foreground">事实字幕随出处锁定，重做仅调整画面。</p>
            : <input name="subtitle" aria-label="镜头的新字幕" className={inputClass} placeholder="新字幕（可选）" maxLength={60} />}
          <VideoChannelSelect label="单镜头视频渠道" options={videoOptions} />
          {supportsFirstFrame && <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" name="firstFrame" disabled={operation.busy || productionRunning} />选择本地首帧图片
          </label>}
          <button className={quietButton} disabled={!videoOptions.length || operation.busy || productionRunning}>重做选中镜头</button>
          {editableReference && videoOptions.some(option => option.engine === 'seedance' && !!option.channelId)
            && <button type="button" className={quietButton} disabled={operation.busy || productionRunning}
              onClick={event => copyShotInstruction(event.currentTarget.form)}>复制 Agent 单镜返工指令</button>}
        </form>
      </details>}
    </div>}
    {reference && copy.videoAssetId && <div className="mt-3 flex flex-wrap gap-2">
      <p className="w-full text-xs text-muted-foreground">
        {ownerAcceptanceLabel(copy.videoOwnerAcceptance, '待 Owner 验收')}
      </p>
      {copy.videoOwnerAcceptance?.note && <p className="w-full whitespace-pre-wrap break-words text-xs">{copy.videoOwnerAcceptance.note}</p>}
      <button className={quietButton} disabled={operation.busy} onClick={() => void run('正在导出成片', () => api.exportVideo(reference))}>导出 MP4</button>
      <EditorialVideoOwnerReview key={reference.fingerprint + ':' + copy.videoAssetId} reference={reference} assetId={copy.videoAssetId} disabled={operation.busy} />
      {editableReference && <button
        className={quietButton}
        disabled={operation.busy || productionRunning}
        title="使用本地音频替换成片音轨并保存新版本"
        onClick={() => void run('正在制作配音版', () => api.replaceVideoNarration(editableReference))}
      >{hasNarration ? '更换本地配音' : '选择本地配音'}</button>}
    </div>}

    {editableReference && <section className="mt-4 space-y-3 border-t border-border/60 pt-3">
      {copy.missing.length > 0 && <p className="text-xs text-muted-foreground">待补齐 {copy.missing.join('、')}</p>}
      <button className={button} disabled={approved || copy.missing.length > 0 || operation.busy} onClick={() => void run('正在保存审稿结论', () => api.review({ ...editableReference, verdict: 'approved' }))}>{approved ? '已批准当前版本' : '批准当前版本'}</button>
      <details className="text-sm">
        <summary className="cursor-pointer font-medium">退回修改</summary>
        <form onSubmit={putReview} className="mt-2 grid gap-2">
          <textarea name="note" aria-label="修改意见" defaultValue={copy.review?.note} className={inputClass} rows={2} required maxLength={3000} />
          <button className={quietButton} disabled={operation.busy}>保存修改意见</button>
        </form>
      </details>
      {reviewNote && <button className={quietButton} onClick={() => void onDirector(topic, { platform: copy.platform, note: reviewNote })}>请总监按意见修改</button>}
    </section>}

    {reference && approved && draftId && copy.platform !== 'wechat-official-account' && !publication && <button className={quietButton + ' mt-3'} onClick={() => onHandoff(copy.platform)}>查看{PLATFORM_LABEL[copy.platform]}交付包或登记 <ArrowRight size={14} /></button>}

    {reference && (approved || publication) && (copy.platform === 'xiaohongshu'
      ? <XiaohongshuPublication reference={reference} publication={publication} accounts={accounts} busy={operation.busy} run={run} />
      : <PlatformPublication reference={reference} publication={publication} accounts={accounts} busy={operation.busy} run={run} />)}
    <FeedbackPanel feedback={copy.feedback} report={publication?.report} />
    {operation.busy && <p role="status" className="mt-3 text-sm text-muted-foreground">{operation.label}…</p>}
    {operation.error && <p role="alert" className="mt-3 break-words text-sm text-destructive">{operation.error}</p>}
  </article>
}

interface EditorialWorkbenchProps {
  accounts: NewMediaConnectedAccount[]
  openingDirector: boolean
  onDirector: EditorialCardProps['onDirector']
  onHandoff: EditorialCardProps['onHandoff']
}

export function EditorialWorkbench({ accounts, openingDirector, onDirector, onHandoff }: EditorialWorkbenchProps): React.ReactElement {
  const api = window.electronAPI.paa.newMedia.editorial
  const channels = useAtomValue(channelsAtom)
  const [videoOptions, setVideoOptions] = useAtom(React.useMemo(() => atom<{ options: EditorialVideoOption[]; error: boolean }>({ options: [], error: false }), []))
  React.useEffect(() => {
    let active = true
    setVideoOptions({ options: [], error: false })
    void api.listVideoOptions().then(options => {
      if (active) setVideoOptions({ options, error: false })
    }).catch(() => {
      if (active) setVideoOptions({ options: [], error: true })
    })
    return () => { active = false }
  }, [api, channels, setVideoOptions])

  const [topicId, setTopicId] = useAtom(selectedTopicAtom)
  const [topics, setTopics] = useAtom(React.useMemo(() => atom<EditorialTopic[]>([]), []))
  const [view, setView] = useAtom(React.useMemo(() => atom<EditorialTopicView | null>(null), []))
  const [feedback, setFeedback] = useAtom(React.useMemo(() => atom(emptyFeedback), []))
  const activeSelection = React.useRef({ topicId })
  const latestViewRequest = React.useRef(0)
  const titleInput = React.useRef<HTMLInputElement>(null)
  const briefInput = React.useRef<HTMLTextAreaElement>(null)

  function selectTopic(nextTopicId: string): void {
    if (activeSelection.current.topicId === nextTopicId) return
    activeSelection.current = { topicId: nextTopicId }
    setFeedback(emptyFeedback)
    setTopicId(nextTopicId)
  }

  React.useEffect(() => {
    let active = true
    void api.listTopics().then(next => {
      if (!active) return
      const listedIds = new Set(next.map(topic => topic.id))
      setTopics(current => [...current.filter(topic => !listedIds.has(topic.id)), ...next])
    }).catch(() => {
      if (active) setFeedback(current => ({ ...current, error: '选题列表读取失败' }))
    })
    return () => { active = false }
  }, [api, setTopics, setFeedback])

  const loadTopicView = React.useCallback(async (id: string): Promise<void> => {
    const selection = activeSelection.current
    if (selection.topicId !== id) return
    const request = ++latestViewRequest.current
    if (!id) {
      setView(null)
      return
    }
    try {
      const next = await api.getTopic(id)
      if (selection === activeSelection.current && request === latestViewRequest.current) setView(next)
    } catch (error) {
      if (selection === activeSelection.current && request === latestViewRequest.current) throw error
    }
  }, [api, setView])

  React.useEffect(() => {
    const selection = activeSelection.current
    void loadTopicView(topicId).catch(() => {
      if (selection === activeSelection.current) setFeedback(current => ({ ...current, error: '选题读取失败，请刷新后重试' }))
    })
    return () => {
      if (selection === activeSelection.current) activeSelection.current = { topicId }
    }
  }, [loadTopicView, topicId, setFeedback])

  function reloadTopic(): Promise<void> {
    return loadTopicView(topicId)
  }

  async function create(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    setFeedback({ busy: true, message: '正在保存选题', error: '' })
    try {
      const topic = await api.createTopic({
        title: String(data.get('title') ?? ''), brief: String(data.get('brief') ?? ''),
        autoProduce: data.get('autoProduce') === 'on',
      })
      setTopics(previous => [topic, ...previous])
      selectTopic(topic.id)
      form.reset()
      await onDirector(topic)
      setFeedback(emptyFeedback)
    } catch (error) {
      setFeedback({ busy: false, message: '', error: error instanceof Error ? error.message : '选题创建失败' })
    }
  }

  const selected = view?.topic.id === topicId ? view : null
  const production = selected?.production
  const productionRunning = production?.status === 'running'
  const waitingForDirector = selected?.topic.autoProduce && !production && Date.now() - selected.topic.createdAt < 30 * 60_000
  const watchingFeedback = selected?.copies.some(copy => copy.platform !== 'xiaohongshu' && copy.publication)
  const canStartProduction = selected?.copies.every(copy => copy.draftId) && selected.copies.some(copy => copy.hasStoryboard) &&
    selected.copies.some(copy => copy.missing.length > 0 && !copy.publication)

  React.useEffect(() => {
    if (!productionRunning && !waitingForDirector && !watchingFeedback) return
    const interval = window.setInterval(() => { void loadTopicView(topicId).catch(() => {}) }, productionRunning || waitingForDirector ? 5000 : 30000)
    return () => window.clearInterval(interval)
  }, [loadTopicView, productionRunning, waitingForDirector, watchingFeedback, topicId])

  async function produceMissing(topic: EditorialTopic): Promise<void> {
    const selection = activeSelection.current
    setFeedback({ busy: true, message: '正在提交素材制作', error: '' })
    try {
      await api.startProduction(topic.id)
      await loadTopicView(topic.id)
      if (selection === activeSelection.current) setFeedback(emptyFeedback)
    } catch (error) {
      if (selection === activeSelection.current) {
        setFeedback({ ...emptyFeedback, error: error instanceof Error ? error.message : '无法开始制作' })
      }
    }
  }

  async function createVideoSample(): Promise<void> {
    setFeedback({ busy: true, message: '正在准备一镜样片', error: '' })
    try {
      const topic = await api.createVideoSample()
      setTopics(current => [topic, ...current])
      selectTopic(topic.id)
    } catch (error) {
      setFeedback({ ...emptyFeedback, error: error instanceof Error ? error.message : '无法创建一镜样片' })
    }
  }

  function useRecapForNextTopic(): void {
    if (!selected?.recap || !briefInput.current || !titleInput.current) return
    const prior = selected.topic
    const recap = selected.recap
    const brief = ['基于上一期「' + prior.title + '」继续创作。', ...recap.observations, ...recap.nextActions].join('\n')
    titleInput.current.value ||= ('跟进 · ' + prior.title).slice(0, 200)
    briefInput.current.value = [briefInput.current.value, brief].filter(Boolean).join('\n\n').slice(0, 10000)
    briefInput.current.focus()
  }

  return <div className="mx-auto max-w-[90rem] space-y-5">
    <header className="grid gap-4 rounded-2xl bg-background p-5 shadow-sm lg:grid-cols-[1fr_2fr]">
      <div>
        <h2 className="text-2xl font-semibold tracking-tight">选题工作台</h2>
        <button type="button" className={quietButton + ' mt-3'} disabled={feedback.busy || openingDirector}
          onClick={() => void createVideoSample()}>创建一镜视频样片</button>
        <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted-foreground">把一个想法制作成公众号文章、小红书图文和抖音短视频。在同一页审稿，确认后交给对应的发布流程。</p>
      </div>
      <form onSubmit={event => void create(event)} className="grid gap-2">
        <input ref={titleInput} name="title" aria-label="选题标题" className={inputClass} placeholder="选题标题" maxLength={200} required />
        <textarea ref={briefInput} name="brief" aria-label="想法和事实材料" className={inputClass} rows={3} placeholder="输入想法、受众和要使用的事实材料" maxLength={10000} required />
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input name="autoProduce" type="checkbox" defaultChecked /> 成稿后用已配置的模型自动生图和制作短视频
        </label>
        <div><button className={button} disabled={feedback.busy || openingDirector}>创建选题并交给总监</button></div>
      </form>
    </header>

    {topics.length > 0 && <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex min-w-48 items-center gap-2 text-sm">选题
          <select aria-label="切换选题" className={inputClass} value={topicId} onChange={event => selectTopic(event.target.value)}>
            <option value="">选择已有选题</option>
            {topics.map(topic => <option key={topic.id} value={topic.id}>{topic.title}</option>)}
          </select>
        </label>
        {selected && <div className="flex flex-wrap items-center gap-2">
          <button className={quietButton} disabled={openingDirector} onClick={() => void onDirector(selected.topic)}>继续制作</button>
          <button className={quietButton} disabled={productionRunning || feedback.busy || !canStartProduction} onClick={() => void produceMissing(selected.topic)}>生成缺少的图片和成片</button>
          <button className={quietButton} onClick={() => void reloadTopic().catch(() => setFeedback(current => ({ ...current, error: '刷新成稿失败' })))}><RefreshCw size={14} />刷新成稿</button>
        </div>}
      </div>
      {production && <aside className="rounded-xl bg-muted/60 px-4 py-3 text-sm">
        <p role="status">{production.message}</p>
        {production.errors.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
          {production.errors.map((error, index) => <li key={index}>{error}</li>)}
        </ul>}
      </aside>}
      {selected?.copies.some(copy => copy.platform === 'douyin') && <SeedanceBudgetSettings options={videoOptions.options} />}
      {selected && <div className="grid items-start gap-3 xl:grid-cols-3">
        {videoOptions.error && selected.copies.some(copy => copy.platform === 'douyin') && <p role="alert" className="text-sm text-destructive">视频渠道读取失败，请重新打开工作台</p>}
        {selected.copies.map(copy => <EditorialCard videoOptions={videoOptions.options} key={selected.topic.id + ':' + copy.platform} topic={selected.topic} copy={copy} accounts={accounts}
          productionRunning={productionRunning} refresh={reloadTopic} onDirector={onDirector} onHandoff={onHandoff} />)}
      </div>}
      {selected?.recap && <section className="space-y-3 rounded-2xl bg-background p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">选题复盘</h3>
          {selected.recap.nextActions.length > 0 && <button className={quietButton} onClick={useRecapForNextTopic}>用复盘起草下一条</button>}
        </div>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {selected.recap.observations.map(item => <li key={item}>{item}</li>)}
        </ul>
        {selected.recap.nextActions.length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          {selected.recap.nextActions.map(item => <li key={item}>{item}</li>)}
        </ul>}
      </section>}
    </section>}
    {feedback.busy && <p role="status" className="text-sm text-muted-foreground">{feedback.message}…</p>}
    {feedback.error && <p role="alert" className="break-words text-sm text-destructive">{feedback.error}</p>}
  </div>
}

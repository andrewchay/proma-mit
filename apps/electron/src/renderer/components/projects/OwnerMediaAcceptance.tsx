import { useEffect, useMemo } from 'react'
import { atom, useAtom } from 'jotai'
import type {
  EditorialVideoOwnerAcceptance, EditorialVideoOwnerReviewMessage, EditorialVideoOwnerReviewView, OwnerMessageFile,
} from '@gravitas/shared'

const button = 'rounded-lg bg-muted px-3 py-1.5 text-sm hover:bg-muted/70 disabled:opacity-45'

export function hasOwnerMediaReviewFile(files?: readonly OwnerMessageFile[]): boolean {
  return files?.some(file => /^视频审阅-[a-f0-9-]{36}\.md$/.test(file.filename)) === true
}

export function OwnerMediaAcceptance({ projectId, messageId }: EditorialVideoOwnerReviewMessage) {
  const [load, setLoad] = useAtom(useMemo(() => atom({ reviews: null as EditorialVideoOwnerReviewView[] | null, error: '' }), []))

  useEffect(() => {
    let active = true
    setLoad({ reviews: null, error: '' })
    const api = window.electronAPI.paa.newMedia.editorial
    void api.getVideoOwnerReviews({ projectId, messageId }).then(reviews => {
      if (active) setLoad({ reviews, error: '' })
    }).catch(() => {
      if (active) setLoad({ reviews: null, error: '暂时无法读取成片验收记录' })
    })
    return () => { active = false }
  }, [projectId, messageId, setLoad])

  return <>
    {load.error && <p className="text-xs text-destructive" role="alert">{load.error}</p>}
    {load.reviews?.length === 0 && <p className="text-xs text-muted-foreground">请从媒体工作台重新提交这个版本的审阅清单，关联正式验收。</p>}
    {load.reviews?.map(review => <MediaReviewCard key={review.assetId} review={review} projectId={projectId} messageId={messageId} />)}
  </>
}

function MediaReviewCard({ review, projectId, messageId }: EditorialVideoOwnerReviewMessage & { review: EditorialVideoOwnerReviewView }) {
  const [state, setState] = useAtom(useMemo(() => atom({
    url: '', note: '', busy: false, error: '', acceptance: undefined as EditorialVideoOwnerAcceptance | undefined,
  }), []))
  const api = window.electronAPI.paa.newMedia.editorial
  const acceptance = state.acceptance ?? review.acceptance
  const status = acceptance ? acceptance.verdict === 'approved' ? '验收通过' : '要求返工'
    : review.decided ? '此版本已有验收结论' : review.current ? '待验收' : '未验收'
  const canDecide = review.current && !review.decided && !acceptance

  async function preview() {
    if (!review.reference || state.busy) return
    setState(value => ({ ...value, busy: true, error: '' }))
    try {
      const url = await api.assetUrl(review.reference, review.assetId)
      setState(value => ({ ...value, url, busy: false }))
    } catch {
      setState(value => ({ ...value, busy: false, error: '无法打开此成片，请刷新后核对版本' }))
    }
  }

  async function decide(verdict: EditorialVideoOwnerAcceptance['verdict']) {
    if (!canDecide || !state.url || state.busy) return
    setState(value => ({ ...value, busy: true, error: '' }))
    try {
      const acceptance = await api.decideVideoOwnerReview({ projectId, messageId, assetId: review.assetId, verdict, note: state.note.trim() || undefined })
      setState(value => ({ ...value, acceptance, busy: false }))
    } catch (error) {
      setState(value => ({ ...value, busy: false, error: error instanceof Error ? error.message : '无法保存成片验收结论' }))
    }
  }

  return <section className="my-2 space-y-2 rounded-lg bg-background/80 p-3" aria-label="成片正式验收">
    <p className="font-medium" role="status">{review.current ? '当前成片' : '历史成片'} · {status}</p>
    <p className="break-all text-xs text-muted-foreground">版本 <code>{review.assetId}</code></p>
    <p className="break-all text-xs text-muted-foreground">SHA-256 <code>{review.sha256}</code></p>
    {acceptance?.note && <p className="whitespace-pre-wrap break-words text-sm">{acceptance.note}</p>}
    {!review.current && <p className="text-xs text-muted-foreground">请用当前成片重新发起验收。</p>}
    {review.reference && !state.url && <button type="button" className={button} disabled={state.busy} onClick={() => void preview()}>预览此成片</button>}
    {state.url && <video aria-label="待核对的准确成片" controls playsInline preload="metadata" className="max-h-80 w-full rounded-lg bg-black"
      src={state.url} onError={() => setState(value => ({ ...value, url: '', error: '无法播放此成片' }))} />}
    {canDecide && state.url && <div className="space-y-2">
      <label className="block text-xs text-muted-foreground">
        验收备注（要求返工时必填）
        <textarea className="mt-1 block w-full rounded-md bg-muted p-2 text-sm text-foreground" rows={2} maxLength={2000}
          value={state.note} disabled={state.busy} onChange={event => {
            const note = event.currentTarget.value
            setState(value => ({ ...value, note }))
          }} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={state.busy} onClick={() => void decide('approved')}>通过此版本</button>
        <button type="button" className={button} disabled={state.busy || !state.note.trim()} onClick={() => void decide('changes-requested')}>要求返工</button>
      </div>
    </div>}
    {state.error && <p role="alert" className="text-xs text-destructive">{state.error}</p>}
  </section>
}

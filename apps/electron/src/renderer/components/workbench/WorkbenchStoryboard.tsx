import * as React from 'react'
import { atom, useAtom } from 'jotai'
import type { WorkbenchStoryboardInput } from '@gravitas/shared'

interface Citation { label: string; location: string; text: string }
type Shot = WorkbenchStoryboardInput['shots'][number]
const field = 'block w-full rounded-md bg-background px-2 py-1.5 ring-1 ring-border/60'

/** 这里只编辑本地分镜。切换选区后父组件卸载草稿，不能沿用旧的引用序号。 */
export function WorkbenchStoryboard({ citations, comparisonId, save }: {
  citations: Citation[]
  comparisonId: string
  save: (input: WorkbenchStoryboardInput, complete: (title: string) => void) => void
}) {
  const [draft, setDraft] = useAtom(React.useMemo(() => atom<{ title: string; shots: Shot[]; saved?: string }>({
    title: '', shots: [],
  }), []))
  const makeShot = (citation: number): Shot => ({
    citation, seconds: 10, visual: '竖屏信息卡，背景简洁，留出字幕区域',
    subtitle: citations[citation - 1]!.text.split('\n')[0]!.slice(0, 60).replace(/[\uD800-\uDBFF]$/, ''),
  })
  if (draft.saved) return <p role="status">已保存到本机「新媒体运营 → 选题工作台」的《{draft.saved}》。尚未生成视频。</p>
  if (!draft.shots.length) return <button className="text-primary" onClick={() => setDraft({
    title: '', shots: citations.slice(0, 3).map((_, i) => makeShot(i + 1)),
  })}>用引用起草分镜</button>
  const update = (index: number, patch: Partial<Shot>) => setDraft({
    ...draft, shots: draft.shots.map((shot, i) => i === index ? { ...shot, ...patch } : shot),
  })
  const valid = draft.title.trim() && draft.shots.every(shot => shot.visual.trim() && shot.subtitle.trim()
    && citations[shot.citation - 1]!.text.includes(shot.subtitle.trim()))
  let end = 0
  return <section className="space-y-3 border-t border-border pt-3" aria-label="分镜草稿">
    <strong>本机分镜 · 最多 3 镜</strong>
    <input className={field} aria-label="分镜选题" placeholder="填写选题标题" maxLength={200} value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} />
    {draft.shots.map((shot, i) => {
      const row = citations[shot.citation - 1]!
      const start = end
      end += shot.seconds
      const name = '镜头 ' + (i + 1)
      return <div key={i} className="space-y-2 rounded-lg bg-muted/60 p-2">
        <div className="flex items-center justify-between">
          <strong>{name} · {start}–{end} 秒</strong>
          <select aria-label={name + ' 时长'} value={shot.seconds} onChange={e => update(i, { seconds: Number(e.target.value) })}>
            {[5, 6, 7, 8, 9, 10].map(seconds => <option key={seconds} value={seconds}>{seconds} 秒</option>)}
          </select>
          <button onClick={() => setDraft({ ...draft, shots: draft.shots.filter((_, j) => j !== i) })}>删除该镜</button>
        </div>
        <select className={field} aria-label={name + ' 引用'} value={shot.citation} onChange={e => {
          const citation = Number(e.target.value)
          update(i, { citation, subtitle: makeShot(citation).subtitle })
        }}>
          {citations.map((item, j) => <option key={j} value={j + 1}>[{j + 1}] {item.label} · {item.location}</option>)}
        </select>
        <blockquote className="max-h-24 overflow-auto whitespace-pre-wrap break-words text-muted-foreground">{row.text}</blockquote>
        <label className="block">事实字幕 · 取自上方原文
          <input className={field} aria-label={name + ' 字幕'} maxLength={60} value={shot.subtitle} onChange={e => update(i, { subtitle: e.target.value })} />
        </label>
        {(!shot.subtitle.trim() || !row.text.includes(shot.subtitle.trim())) && <p role="alert">请选择原文中连续的 1–60 个字符。</p>}
        <label className="block">画面描述
          <textarea className={field} aria-label={name + ' 画面'} maxLength={1500} value={shot.visual} onChange={e => update(i, { visual: e.target.value })} />
        </label>
      </div>
    })}
    {draft.shots.length < 3 && <button className="text-primary" onClick={() => setDraft({ ...draft, shots: [...draft.shots, makeShot(1)] })}>添加镜头</button>}
    <p className="leading-5">标题、画面、字幕和所用出处将保存到本机共享的新媒体选题。移除原资料不会删除已保存副本。生成和发布需另行操作。</p>
    <div className="flex gap-3">
      <button className="rounded-md bg-primary px-3 py-2 text-primary-foreground disabled:opacity-40" disabled={!valid}
        onClick={() => save({ comparisonId, title: draft.title, shots: draft.shots }, saved => setDraft({ ...draft, saved }))}>确认保存本机分镜</button>
      <button onClick={() => setDraft({ title: '', shots: [] })}>取消</button>
    </div>
  </section>
}

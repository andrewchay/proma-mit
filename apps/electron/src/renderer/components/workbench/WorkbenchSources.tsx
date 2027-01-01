import { workbenchAdapters } from '@gravitas/shared'
import { useOpenSession } from '../../hooks/useOpenSession'
import { PageWatch } from './WorkbenchControls'
import { WorkbenchStoryboard } from './WorkbenchStoryboard'
import * as React from 'react'
import { atom, useAtom } from 'jotai'
import { workbenchNumbers, type Snapshot, type WorkbenchComparison, type WorkbenchFileQuestion, type WorkbenchLibrary, type WorkbenchLibraryAction, type WorkbenchPick, type WorkbenchReading, type WorkbenchResource } from '@gravitas/shared'

interface Selection extends WorkbenchPick { document: WorkbenchReading; included: boolean; search?: string }
const selectStyle = 'w-full min-w-0 rounded-md bg-background px-2 py-1.5 ring-1 ring-border/60'

function useLocal<T>(initial: T) {
  const saved = React.useRef(initial)
  return useAtom(React.useMemo(() => atom<T>(saved.current), []))
}

function matchesSource(row: WorkbenchReading['rows'][number], search: string) {
  if (!search.trim()) return true
  return (row.location + ' ' + row.text).toLowerCase().includes(search.trim().toLowerCase())
}

function needsSelection(item: Selection) {
  return !matchesSource(item.document.rows[item.row]!, item.search ?? '')
}

function SourceCard({ item, onChange, remove, verify, inspect, questions, children }: {
  questions: () => void; children?: React.ReactNode
  item: Selection; onChange: (item: Selection) => void; remove: () => void; verify: () => void; inspect: () => void
}) {
  const { document: doc, row, numberIndex } = item
  const paused = needsSelection(item)
  const search = item.search ?? ''
  const chooseRow = (index: number) => onChange({ ...item, row: index, numberIndex: undefined, search: '' })
  const current = doc.rows[row]!
  const numbers = workbenchNumbers(current.text, current.locator?.kind === 'csv')
  const matches = doc.rows.map((r, i) => ({ ...r, i })).filter(r => matchesSource(r, search))
  const shown = matches.slice(0, 100)
  const currentShown = shown.some(r => r.i === row)
  return <article id={'source-' + item.snapshotId} tabIndex={-1} className="space-y-2 rounded-xl bg-card p-3 shadow-sm focus:ring-2 focus:ring-primary">
    <div className="flex items-center gap-2">
      <label className="flex min-w-0 flex-1 items-center gap-2 font-medium">
        <input type="checkbox" checked={item.included} onChange={e => onChange({ ...item, included: e.target.checked })} />
        <span className="truncate" title={doc.label}>{doc.label}</span>
      </label>
      <button className="text-muted-foreground hover:text-destructive" aria-label={'移除 ' + doc.label} onClick={remove}>移除</button>
    </div>
    <p className="text-[11px] text-muted-foreground">{new Date(doc.snapshot.capturedAt).toLocaleTimeString()} · {doc.snapshot.version.slice(0, 8)} · {doc.rows.length} 条</p>
    <div className="flex justify-between gap-2">
      <span>有效至 {new Date(doc.snapshot.capturedAt + 600_000).toLocaleTimeString()}</span>
      {doc.kind === 'file' && <button className="text-primary" onClick={verify}>重选并核对版本</button>}
    </div>
    {doc.kind === 'file' && <button className="text-primary" onClick={inspect}>检查此版对成片的影响</button>}
    {(doc.kind === 'webpage' || (doc.kind === 'file' && !doc.snapshot.sourceId?.startsWith('sqlite-'))) && <div>
      <button className="text-primary" onClick={questions}>{doc.kind === 'webpage' ? '追溯网页提问' : '追溯关联提问'}</button>
      {children}
    </div>}
    {doc.snapshot.missingReasons.length > 0 && <p className="text-amber-700 dark:text-amber-400">{doc.snapshot.missingReasons.join('，')}</p>}
    {doc.rows.length > 1 && <>
      <input className={selectStyle} type="search" aria-label={'查找 ' + doc.label} placeholder="查找原文、页码或单元格" value={search} onChange={e => onChange({ ...item, search: e.target.value })} />
      <select className={selectStyle} aria-label={'原文位置 ' + doc.label} value={paused ? '' : row} onChange={e => chooseRow(Number(e.target.value))}>
        {paused ? <option disabled value="">请选择匹配的原文</option> : !currentShown && <option value={row}>当前 · {current.location}</option>}
        {shown.map(r => <option key={r.i} value={r.i}>{r.location} · {r.text.slice(0, 48)}</option>)}
      </select>
      {search.trim() && <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span role="status">{matches.length ? `找到 ${matches.length} 条` : '没有匹配项'}{paused && '，原引用已暂停'}</span>
          <button type="button" className="shrink-0 text-primary" onClick={() => onChange({ ...item, search: '' })}>清除查找</button>
        </div>
        {paused && shown.slice(0, 3).map(r => <button key={r.i} type="button" aria-label={'选用' + r.location}
          className="block w-full truncate rounded-md bg-primary/10 px-2 py-1.5 text-left text-primary" onClick={() => chooseRow(r.i)}>
          {r.location} · {r.text}
        </button>)}
      </div>}
      {matches.length > 100 && <p>显示前 100 条，可继续缩小搜索范围</p>}
    </>}
    {paused ? <p className="text-muted-foreground">清除查找可恢复{current.location}</p> : <>
      <p className="text-muted-foreground">{current.location}</p>
      <blockquote className="max-h-32 overflow-auto whitespace-pre-wrap break-words border-l-2 border-primary/40 pl-2 leading-5">{current.text}</blockquote>
      {numbers.length > 0 && <select aria-label={'比较数值 ' + doc.label} className={selectStyle} value={numberIndex ?? ''} onChange={e => onChange({ ...item, numberIndex: e.target.value === '' ? undefined : Number(e.target.value) })}>
        <option value="">只引用原文</option>
        {numbers.map(({ raw, metric }, i) => <option key={i} value={i}>比较 {raw}{metric.denominator ? ' ≈ ' + Number(metric.value.toFixed(3)) + '%' : ''}</option>)}
      </select>}
    </>}
  </article>
}

function describePick(pick: Pick<WorkbenchPick, 'row' | 'numberIndex'>) {
  return '第 ' + (pick.row + 1) + ' 条 · ' + (pick.numberIndex === undefined ? '原文' : '数值 ' + (pick.numberIndex + 1))
}

const stateLabel = {
  same: '同一版本', unchanged: '文件换版，原位置摘录未变',
  changed: '原文变化，需复核', unresolved: '原位置无法确认，需复核',
}

export function WorkbenchSources({ sessionId, snapshot, busy, onUse, invalidate, corrections, refresh }: {
  corrections: WorkbenchLibrary['corrections']
  refresh: (action?: WorkbenchLibraryAction) => Promise<void>
  sessionId: string; snapshot: Snapshot | null; busy: boolean
  onUse: (result: WorkbenchComparison) => void; invalidate: (removed?: string) => void
}) {
  const api = window.electronAPI.workbenchBrowser
  const { openSession } = useOpenSession()
  const [history, setHistory] = useLocal<{ key: string; entries: WorkbenchFileQuestion[] } | null>(null)
  const [items, setItems] = useLocal<Selection[]>([])
  const [basis, setBasis] = useLocal<{ id: string; picks: WorkbenchPick[] } | null>(null)
  const [result, setResult] = useLocal<WorkbenchComparison | null>(null)
  const [error, setError] = useLocal('')
  const [notice, setNotice] = useLocal('')
  const [pending, setPending] = useLocal(false)
  const [servers, setServers] = useLocal<WorkbenchResource[] | null>(null)
  const [resources, setResources] = useLocal<WorkbenchResource[] | null>(null)
  const [data, setData] = useLocal<import('@gravitas/shared').WorkbenchDataStatus | null>(null)
  const [server, setServer] = useLocal('')
  const [resource, setResource] = useLocal('')
  const selected = items.filter(item => item.included)
  const awaitingSelection = selected.some(needsSelection)
  const picks = selected.map(({ snapshotId, row, numberIndex }) => ({ snapshotId, row, numberIndex }))
  const canCorrect = !awaitingSelection && basis && basis.picks.length === picks.length &&
    picks.every((pick, i) => pick.snapshotId === basis.picks[i]!.snapshotId) &&
    picks.some((pick, i) => pick.row !== basis.picks[i]!.row || pick.numberIndex !== basis.picks[i]!.numberIndex)
  const run = async (task: () => Promise<void>) => {
    setError('')
    setNotice('')
    setPending(true)
    try { await task() }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setPending(false) }
  }
  const compare = async (corrects?: string) => {
    if (awaitingSelection) throw new Error('请先选用匹配的原文或清除查找')
    setResult(null)
    invalidate()
    const next = await api.compare(sessionId, picks, corrects)
    setResult(next)
    setBasis({ id: next.snapshot.snapshotId, picks })
    if (corrects) {
      setHistory(null)
      setNotice('已替换原预览。历史答复和已保存的分镜不会自动改写。')
      await refresh()
    }
  }
  const replace = (next: Selection[]) => {
    setNotice('')
    if (next.length !== items.length || next.some((item, i) => item.included !== items[i]?.included)) setBasis(null)
    setHistory(null)
    setItems(next)
    setResult(null)
    invalidate()
  }
  const add = (doc: WorkbenchReading | null) => {
    if (!doc) return
    replace([...items, { document: doc, snapshotId: doc.snapshot.snapshotId, row: 0, included: true }])
  }
  return <aside className="h-[560px] overflow-auto bg-muted/40 p-3 text-xs" aria-label="资料对照">
    <fieldset disabled={busy || pending} className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <strong className="mr-auto">资料对照 · {items.length}/6</strong>
        <button className="text-primary" onClick={() => void run(async () => add(await api.read(sessionId, { kind: 'file' })))}>选择文件</button>
        <button className="text-primary disabled:opacity-40" disabled={!snapshot} onClick={() => snapshot && void run(async () => add(await api.read(sessionId, { kind: 'webpage', snapshotId: snapshot.snapshotId })))}>加入页面摘录</button>
        <button className="text-primary" onClick={() => void run(async () => {
          setServer(''); setResource(''); setResources(null)
          setServers(servers ? null : await api.resources(sessionId))
        })}>MCP 资源</button>
        <button type="button" className="text-primary" onClick={() => void run(async () => {
          setData(data ? null : await api.data(sessionId, 'status'))
        })}>只读数据库</button>
      </div>
      {data && <div className="space-y-2 rounded-lg bg-card p-2">
        <p>{workbenchAdapters.sqlite.name} 只读插件 · v{workbenchAdapters.sqlite.version} · 本机独立线程，仅读取手动选取的静态副本。卸载后本窗口保留引用名称和版本，不能再发送。</p>
        <button type="button" className="text-primary" onClick={() => void run(async () => {
          const next = await api.data(sessionId, data.enabled ? workbenchAdapters.sqlite.unload : 'load')
          setData(next)
          if (!next.enabled) replace(items.filter(item => !item.document.snapshot.sourceId.startsWith('sqlite-')))
        })}>{data.enabled ? '卸载并撤销引用' : '启用只读插件'}</button>
        {data.enabled && <form className="space-y-2" onSubmit={event => {
          event.preventDefault()
          const values = new FormData(event.currentTarget)
          const table = String(values.get('table')).trim()
          const column = String(values.get('column')).trim()
          const value = String(values.get('value'))
          void run(async () => {
            if (!column && value) throw new Error('请指定筛选列')
            add(await api.read(sessionId, { kind: 'sqlite', table, ...(column ? { column, value } : {}) }))
            setData(await api.data(sessionId, 'status'))
          })
        }}>
          <input aria-label="数据表名" name="table" placeholder="数据表名" required maxLength={64} className={selectStyle} />
          <div className="flex gap-2">
            <input aria-label="筛选列" name="column" placeholder="精确筛选列（可选）" maxLength={64} className={selectStyle} />
            <input aria-label="筛选值" name="value" placeholder="等于" maxLength={256} className={selectStyle} />
          </div>
          <button className="text-primary" type="submit">选择副本并查询 · 最多 100 行 / 3 秒</button>
        </form>}
        {data.history.map(item => <p key={item.snapshotId} className="break-all text-muted-foreground">历史 · {item.label} · {item.version.slice(0, 10)} · {new Date(item.capturedAt).toLocaleTimeString()}</p>)}
      </div>}
      <PageWatch id={sessionId} targets={selected.filter(item => !needsSelection(item) && item.document.kind === 'webpage' && item.document.snapshot.coverage === 'complete')
        .map(item => ({ snapshotId: item.snapshotId, row: item.row, label: item.document.rows[item.row]!.text.slice(0, 80) }))} />
      {servers && <div className="space-y-2 rounded-lg bg-card p-2">
        {servers.length === 0 ? <p>当前工作区没有启用的 MCP 服务。</p> : <>
          <p>使用工作区服务账号，独立于浏览器登录。{workbenchAdapters.mcp.name} · v{workbenchAdapters.mcp.version}，只读选取的文字，不调用工具。协同不保存原文，结论可能复述摘录。</p>
          <button className="text-primary" onClick={()=>void run(async()=>{
            await api.data(sessionId,workbenchAdapters.mcp.unload)
            setResource(''); setResources(null); setServer('')
            replace(items.filter(i=>i.document.kind!=='connector'||i.document.snapshot.sourceId.startsWith('sqlite-')))
            setNotice('已断开 MCP，重新使用前请重新连接并选取资料')
          })}>断开 MCP 并撤销引用</button>
          <select aria-label="MCP 服务" className={selectStyle} value={server} onChange={e => { setServer(e.target.value); setResources(null); setResource('') }}>
            <option value="">选择当前工作区的服务</option>
            {servers.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          <button disabled={!server} className="text-primary disabled:opacity-40" onClick={() => void run(async () => {
            setResources(null); setResource('')
            setResources(await api.resources(sessionId, server))
          })}>连接并列出资源</button>
          {resources && (resources.length ? <>
            <select aria-label="MCP 资源名称" className={selectStyle} value={resource} onChange={e => setResource(e.target.value)}>
              <option value="">选择只读资源</option>
              {resources.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
            <button className="text-primary disabled:opacity-40" disabled={!resource} onClick={() => void run(async () => add(await api.read(sessionId, { kind: 'connector', resourceId: resource })))}>读取所选资源</button>
          </> : <p>未找到可读资源，请检查授权和服务状态。</p>)}
        </>}
      </div>}
      <details>
        <summary className="cursor-pointer">资料对照提问记录与隐私</summary>
        <p>确认单行网页选区提问或资料对照提问时，本机保留本范围最近 100 轮的会话编号、版本、位置和摘录摘要，不另存路径或正文。清空记录会保留原会话。</p>
        <button className="text-primary" onClick={() => void run(async () => {
          setHistory(null)
          await refresh({ kind: 'clear-file-questions' })
        })}>清空本范围资料提问记录</button>
      </details>
      {!items.length && <p className="leading-5 text-muted-foreground">先读取网页或选区，再加入摘录。也可选择 PDF、Word、Excel、PPT、CSV 或文本。每份资料选择一处原文，勾选后在本机核对。</p>}
      {items.map(item => <SourceCard key={item.snapshotId} item={item} questions={() => void run(async () => {
        setHistory(null)
        const key = item.snapshotId
        setHistory({ key, entries: await api.fileQuestions(sessionId, key) })
      })} inspect={() => void run(async () => {
        const impacts = await api.videoImpact(sessionId, item.snapshotId)
        setNotice(impacts.length ? impacts.map(impact => '《' + impact.title + '》' + impact.assetId.slice(0, 8) + ' 需复核 · ' +
          impact.shots.map(shot => '镜头 ' + (shot.index + 1) + (shot.state === 'changed' ? ' 原文变化' : ' 原位置未找到')).join('、')).join('；')
          : '在当前范围内，未发现同路径资料影响已绑定的成片。')
      })} verify={() => void run(async () => {
        setHistory(null)
        const verified = await api.read(sessionId, { kind: 'file', verifySnapshotId: item.snapshotId }).catch(error => {
          if (item.included) {
            setBasis(null)
            setResult(null)
            invalidate()
          }
          throw error
        })
        if (verified) setNotice(verified.label + ' 与原版一致')
      })} onChange={next => {
        const updated = items.map(other => other === item ? next : other)
        const onlyFiltering = next.search !== item.search && next.row === item.row && next.numberIndex === item.numberIndex
        if (onlyFiltering && (!next.included || !needsSelection(next))) setItems(updated)
        else replace(updated)
      }} remove={() => void run(async () => {
        invalidate(item.snapshotId)
        setResult(null)
        await api.remove(sessionId, item.snapshotId)
        replace(items.filter(other => other !== item))
      })}>
        {history?.key === item.snapshotId && <div className="mt-2 max-h-44 space-y-2 overflow-auto" aria-label="关联提问">
          <p>仅核对同文件路径或同网页和筛选条件下的摘录。确认提问不代表模型已作答或采用了该引用。</p>
          {!history.entries.length && <p>未找到可打开的关联提问。</p>}
          {history.entries.map((entry, i) => <div key={i}>
            <p>{new Date(entry.at).toLocaleString()} · {entry.comparison.slice(0, 8)} · [{entry.citation}] {describePick(entry)}</p>
            <p>{item.document.kind === 'webpage' && entry.state === 'unchanged' ? '网页换版，摘录未变' : stateLabel[entry.state]}{entry.corrected && ' · 原引用有修正记录，需复核'} <button className="text-primary" onClick={() => void run(async () => {
              const fresh = await api.fileQuestions(sessionId, item.snapshotId)
              if (!fresh.some(row => row.sessionId === entry.sessionId && row.at === entry.at && row.comparison === entry.comparison)) {
                setHistory(null)
                throw new Error('提问记录或会话已失效')
              }
              openSession('agent', entry.sessionId, '关联提问')
            })}>打开原会话</button></p>
            {entry.turnId ? <button className="text-primary" onClick={() => void run(async () => {
              setHistory(null)
              const entries = await api.fileQuestions(sessionId, item.snapshotId, entry.turnId, entry.citation)
              setHistory({ key: item.snapshotId, entries })
            })}>核对答复引用</button> : <p>旧记录缺少轮次，请打开原会话核对。</p>}
            {entry.excerpts && <div className="space-y-1">
              <p>{entry.excerpts.length ? '答复中标有该编号的正文（最多 20 行），请核对原文。' : '未找到可核对的正文标注，请查看原会话。'}</p>
              {entry.excerpts.map((line, j) => <p key={j} className="break-words">{line}</p>)}
              {!!entry.excerpts.length && item.document.kind === 'webpage' && entry.state === 'same' && entry.turnId &&
                <button className="text-primary" onClick={() => void run(async () => {
                  const result = await api.locateAnswer(sessionId, item.snapshotId, entry.turnId!, entry.citation)
                  setNotice(result === 'located' ? '已在当前页标出答复原文。' : '页面或引用已变化，请重新核对，未定位。')
                })}>[{entry.citation}] 在当前网页定位</button>}
              {!!entry.excerpts.length && entry.currentRow !== undefined && item.document.rows[entry.currentRow] && <details>
                <summary className="cursor-pointer text-primary">[{entry.citation}] {entry.state === 'changed' ? '查看新版位置（内容已变）' : '查看对应原文'}</summary>
                <p>{item.document.rows[entry.currentRow]!.location}</p>
                <blockquote className="whitespace-pre-wrap break-words">{item.document.rows[entry.currentRow]!.text}</blockquote>
              </details>}
            </div>}
          </div>)}
        </div>}
      </SourceCard>)}
      {items.length > 0 && <button className="rounded-md bg-primary px-3 py-2 text-primary-foreground disabled:opacity-40" disabled={awaitingSelection || !selected.length} onClick={() => void run(() => compare())}>本机核对已选资料（{selected.length}）</button>}
      {canCorrect && <div className="space-y-1">
        <button className="text-primary" onClick={() => void run(() => compare(basis.id))}>修正上次引用并重新核对</button>
        <p>替换上次预览，仅在本机记录版本和位置。要保留原预览，请另做一次本机核对。</p>
      </div>}
      {!!corrections?.length && <details>
        <summary className="cursor-pointer">本机修正记录（{corrections.length}）</summary>
        <p>仅保留最近 50 次。条目和数值序号按当时的资料列表计算。</p>
        {corrections.map((record, index) => <div key={index} className="my-2">
          <p>{new Date(record.at).toLocaleString()} · {record.from.slice(0, 8)} → {record.to.slice(0, 8)}</p>
          {record.changes.map(change => <p key={change.citation}>[{change.citation}] {describePick(change.before)} → {describePick(change.after)}</p>)}
        </div>)}
        <button className="text-primary" onClick={() => void run(() => refresh({ kind: 'clear-corrections' }))}>清空本机修正记录</button>
      </details>}
      {result && <div className="space-y-2 rounded-xl bg-card p-3 shadow-sm">
        <strong>引用预览 · {result.snapshot.version?.slice(0, 8)}</strong>
        <div className="flex flex-wrap gap-3 text-primary">
          {selected.map((item, index) => <button key={item.snapshotId} onClick={() => {
            const card = document.getElementById('source-' + item.snapshotId)
            card?.focus({ preventScroll: true })
            card?.scrollIntoView({ block: 'nearest' })
          }}>[{index + 1}] 查看原文</button>)}
        </div>
        <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words font-sans leading-5">{result.text}</pre>
        <div className="flex gap-4 text-primary">
          <button onClick={() => onUse(result)}>引用到提问</button>
          <button onClick={() => void run(() => navigator.clipboard.writeText(result.text))}>复制带出处原文</button>
        </div>
        <WorkbenchStoryboard key={result.snapshot.snapshotId} comparisonId={result.snapshot.snapshotId}
          citations={selected.map(item => ({ label: item.document.label, ...item.document.rows[item.row]! }))}
          save={(input, complete) => void run(async () => complete((await api.storyboard(sessionId, input)).title))} />
      </div>}
    </fieldset>
    {notice && <p role="status">{notice}</p>}
    {pending && <p role="status">正在读取资料…</p>}
    {error && <p className="py-2 text-destructive" role="alert">{error}</p>}
  </aside>
}

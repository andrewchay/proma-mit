import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { StudioHistoricalWork, StudioHistoryCandidate, StudioMaterial, StudioMaterialsResult, StudioWorkRequest, StudioWorkResult, StudioWorkSourceTarget, StudioWorkVerification, StudioWorkObservation, StudioWorkTask } from '@gravitas/shared'
import { Button } from '@/components/ui/button'
import { displayConversationTitle } from '../../../types/conversation-title'
import { historicalWorkPositionKey, rememberHistoricalWorkScope } from './workbench-model'

const reviewReasons: Record<StudioHistoryCandidate['review'][number], string> = {
  'work-link': '已有工作关联待核对',
  'shared-task': '任务涉及多条会话',
  'shared-file': '资料有多个会话来源',
  'attachment-unavailable': '未找到可访问的附件',
  'insufficient-evidence': '暂无可核对的任务或资料',
  'incomplete-scan': '部分历史资料未能核对',
}

type Scope = Pick<StudioWorkRequest, 'projectId' | 'workspaceId'>
type Mutation = Exclude<StudioWorkRequest, { kind: 'list' | 'source' | 'linked-source' }>
type WorkMutation = Mutation extends infer Command
  ? Command extends Mutation ? Omit<Command, keyof Scope | 'requestId'> : never
  : never
type OpenSource = (id: string, archived: boolean, target?: StudioWorkSourceTarget) => void

function toggle(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id]
}

export function StudioHistoryWork({ projectId, workspaceId, requested, openSource }: Scope & {
  requested?: StudioWorkSourceTarget; openSource: OpenSource
}) {
  const api = window.electronAPI.paa.project
  const position = historicalWorkPositionKey(projectId,workspaceId)
  const [registry, setRegistry] = useState<StudioWorkResult>()
  const [focused, setFocused] = useState<string>()
  const [result, setResult] = useState<StudioMaterialsResult>()
  const [selected, setSelected] = useState<string[]>([])
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [limit, setLimit] = useState(20)
  const [pending, setPending] = useState<{ key: string; id: string }>()
  const work = registry?.works.find(row => row.id === focused)
  const history = result?.history
  const candidates = history?.sessions.filter(row => !row.review.length) ?? []
  const review = history?.sessions.filter(row => row.review.length) ?? []

  useEffect(() => {
    let active = true
    api.studioHistoryWork({ projectId, workspaceId, kind:'list' }).then(data => {
      if (!active) return
      setRegistry(data)
      if (requested) {
        const match = data.works.find(row => row.id === requested.workId
          && row.sources.some(source => source.sessionId === requested.sessionId && source.available))
        if (match) {
          setFocused(match.id)
          localStorage.setItem(position, match.id)
        } else setError('原工作已失效或来源关系已变化，请从列表核对。')
        return
      }
      const remembered = localStorage.getItem(position)
      if (data.works.some(row => row.id === remembered)) setFocused(remembered!)
    }).catch(() => { if (active) setError('历史工作暂不可用，请重新打开。') })
    return () => { active = false }
  }, [api, position, projectId, workspaceId, requested])

  useEffect(() => {
    if (work && work.status !== 'archived' && work.sources.some(source=>source.available)) {
      rememberHistoricalWorkScope(projectId,workspaceId)
    }
  }, [work,projectId,workspaceId])

  function focus(id?: string) {
    setFocused(id)
    if (id) localStorage.setItem(position, id)
    else localStorage.removeItem(position)
  }

  async function scan() {
    setBusy(true)
    setError('')
    setSelected([])
    setLimit(20)
    try {
      setResult(await api.studioMaterials({ projectId, workspaceId, kind:'history' }))
    } catch (cause) { setError(cause instanceof Error ? cause.message : '历史资料暂不可用。') }
    finally { setBusy(false) }
  }

  async function mutate(command: WorkMutation) {
    const key = JSON.stringify(command)
    const id = pending?.key === key ? pending.id : crypto.randomUUID()
    setPending({ key, id })
    setBusy(true)
    setError('')
    try {
      const next = await api.studioHistoryWork({ ...command, projectId, workspaceId, requestId:id })
      setRegistry(next)
      setResult(undefined)
      setSelected([])
      setTitle('')
      setPending(undefined)
      if (next.focusedWorkId) focus(next.focusedWorkId)
    } catch (cause) { setError(cause instanceof Error ? cause.message : '历史工作操作失败。') }
    finally { setBusy(false) }
  }

  return <section aria-label="历史工作候选" className="grid gap-2 border-t pt-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">历史工作候选</h3>
      <Button variant="outline" disabled={busy || !registry} onClick={() => void scan()}>{history ? '重新查找' : '查找历史候选'}</Button>
    </div>
    {registry?.works.map(row => <Button key={row.id} variant="outline" aria-pressed={row.id === focused}
      disabled={busy} onClick={() => focus(row.id)}>{row.title}</Button>)}
    {work && registry && <WorkDetails key={work.id + ':' + work.revision} projectId={projectId} workspaceId={workspaceId}
      work={work} goals={registry.goals} tasks={registry.tasks ?? []} busy={busy} openSource={openSource} mutate={mutate} close={() => focus(undefined)}/>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {history && <>
      <p role="status" className="text-sm text-muted-foreground">
        {candidates.length} 条候选 · {review.length} 条待核对 · {history.registeredCount} 条已关联工作
        {history.rejectedCount ? ' · ' + history.rejectedCount + ' 条已拒绝' : ''}
      </p>
      {result?.notices.map(notice => <p key={notice} className="text-xs text-muted-foreground">{notice}</p>)}
      {[...candidates, ...review].slice(0,limit).map(row => <article key={row.sessionId} data-history-candidate={row.sessionId}
        className="rounded-lg bg-muted p-3 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={selected.includes(row.sessionId)} disabled={busy || row.review.includes('work-link')}
            onChange={() => setSelected(items => toggle(items,row.sessionId))}/>
          <strong>{displayConversationTitle(row.title)}</strong>
        </label>
        <p>{row.archived ? '归档 · ' : ''}{row.review.length ? '待核对' : '候选'} · {row.taskCount} 项任务 · {row.fileCount} 份资料</p>
        {(row.writtenFileCount > 0 || row.attachmentCount > 0) && <p>{row.writtenFileCount} 份写入产物 · {row.attachmentCount} 份附件</p>}
        {row.review.length > 0 && <p className="text-muted-foreground">{row.review.map(reason => reviewReasons[reason]).join(' · ')}</p>}
        <Button variant="ghost" disabled={busy} onClick={() => openSource(row.sessionId, row.archived)}>查看候选来源</Button>
      </article>)}
      {history.sessions.length > limit && <Button variant="ghost" onClick={() => setLimit(value => value + 20)}>显示更多历史会话</Button>}
      {!!selected.length && <div className="grid gap-2">
        <label className="text-sm">工作名称
          <input className="ml-2 rounded border bg-background p-1" maxLength={120} value={title} disabled={busy}
            onChange={event => setTitle(event.target.value)}/>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || !title.trim()} onClick={() => void mutate({ kind:'confirm', title, sessionIds:selected })}>确认历史工作</Button>
          {work && <Button variant="outline" disabled={busy}
            onClick={() => void mutate({ kind:'link', workId:work.id, revision:work.revision, sessionIds:selected })}>关联到当前工作</Button>}
          <Button variant="ghost" disabled={busy} onClick={() => void mutate({ kind:'reject', sessionIds:selected })}>拒绝所选候选</Button>
        </div>
      </div>}
    </>}
  </section>
}

function WorkDetails({ projectId, workspaceId, work, goals, tasks, busy, openSource, mutate, close }: Scope & {
  work: StudioHistoricalWork; goals: StudioHistoricalWork['goals']; tasks: StudioWorkTask[]; busy: boolean
  openSource: OpenSource; mutate: (request: WorkMutation) => Promise<void>; close: () => void
}) {
  const api = window.electronAPI.paa.project
  const [result, setResult] = useState<StudioMaterialsResult>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [preview, setPreview] = useState<{ id: string; text: string }>()
  const [reading, setReading] = useState(false)
  const [issue, setIssue] = useState(work.issue)
  const [status, setStatus] = useState(work.status)
  const [goalIds, setGoalIds] = useState(work.goals.map(goal => goal.id))
  const [taskIds, setTaskIds] = useState(work.tasks.map(task => task.id))
  const [splitIds, setSplitIds] = useState<string[]>([])
  const [splitTitle, setSplitTitle] = useState('')
  const choices = [...goals, ...work.goals.filter(goal => !goal.available)]
  const workId = work.id
  const remembered = 'gravitas:work-material:' + workId
  const open = useRef(false)

  useLayoutEffect(() => {
    open.current = true
    return () => { open.current = false }
  }, [])

  useEffect(() => {
    let active = true
    async function load() {
      const rows = await api.studioMaterials({ kind:'work', projectId, workspaceId, workId })
      if (!active) return
      setResult(rows)
      const preference = localStorage.getItem(remembered)
      if (!preference) return
      const [key, version] = preference.split(':')
      const material = rows.rows.find(row => row.resume?.key === key)
      if (!material || material.resume?.version !== version) {
        setNotice('上次查看的资料已变化或不可访问，请重新选择当前资料。')
        return
      }
      setReading(true)
      try {
        const read = await api.studioMaterials({ kind:'preview', projectId, id:material.id })
        if (active) setPreview({ id:material.id, text:read.preview ?? read.notices.join(' ') })
      } catch { if (active) setNotice('上次查看的资料已变化或不可访问，请重新选择当前资料。') }
      finally { if (active) setReading(false) }
    }
    void load().catch(() => { if (active) setError('工作资料不可用，请核对项目绑定。') })
    return () => { active = false }
  }, [api, projectId, workspaceId, workId, remembered])

  async function openMaterial(material: StudioMaterial) {
    setReading(true)
    setError('')
    setNotice('')
    const { id, resume } = material
    try {
      const read = await api.studioMaterials({ kind:'preview', projectId, id })
      if (!open.current) return
      setPreview({ id, text:read.preview ?? read.notices.join(' ') })
      if (resume) localStorage.setItem(remembered, resume.key + ':' + resume.version)
    } catch { if (open.current) setError('资料权限或版本已变化，请重新打开工作。') }
    finally { if (open.current) setReading(false) }
  }

  async function openLinkedSource(sessionId: string) {
    setReading(true)
    setError('')
    try {
      const { source } = await api.studioHistoryWork({ kind:'source', projectId, workspaceId, workId, sessionId })
      if (source && open.current) openSource(source.sessionId, source.archived, source)
    } catch (cause) { if (open.current) setError(cause instanceof Error ? cause.message : '来源会话暂不可用。') }
    finally { if (open.current) setReading(false) }
  }

  return <article data-historical-work={work.id} aria-label="历史 Work" className="grid gap-3 rounded-lg border p-3 text-sm">
    <div className="flex items-center justify-between gap-2">
      <h3 className="font-semibold">{work.title}</h3>
      <Button variant="ghost" disabled={busy} onClick={() => { open.current = false; close() }}>返回历史工作列表</Button>
    </div>
    <section aria-label="来源会话" className="grid gap-1">
      <h4 className="font-medium">来源会话</h4>
      {work.sources.map(source => <div key={source.sessionId} className="flex flex-wrap items-center gap-2">
        {work.sources.length > 1 && <input type="checkbox" aria-label={'拆分 ' + source.title} checked={splitIds.includes(source.sessionId)}
          disabled={busy || !source.available} onChange={() => setSplitIds(items => toggle(items,source.sessionId))}/>}
        <span>{displayConversationTitle(source.title)}</span>
        <Button variant="ghost" disabled={busy || reading || !source.available} onClick={() => void openLinkedSource(source.sessionId)}>
          {source.archived ? '查看归档来源' : '继续来源会话'}
        </Button>
      </div>)}
      {splitIds.length > 0 && <label>拆分后的工作名称
        <input className="ml-2 rounded border bg-background p-1" maxLength={120} value={splitTitle}
          onChange={event => setSplitTitle(event.target.value)}/>
        <Button variant="outline" disabled={busy || !splitTitle.trim() || splitIds.length === work.sources.length}
          onClick={() => void mutate({ kind:'split', workId, revision:work.revision, title:splitTitle, sessionIds:splitIds })}>确认拆分</Button>
      </label>}
    </section>
    <section aria-label="工作资料与成果" className="grid gap-1">
      <h4 className="font-medium">资料与成果</h4>
      {notice && <p role="status">{notice}</p>}
      {result?.rows.length === 0 && <p>暂未核对到可访问的来源资料。</p>}
      {result?.rows.map(file => <div key={file.id}>
        <Button variant="ghost" disabled={busy || reading} onClick={() => void openMaterial(file)}>{file.location}</Button>
        {file.sources?.some(source => source.versions.length > 0) && <details>
          <summary>历史写入版本</summary>
          {file.sources.filter(source => source.versions.length > 0).map(source => <div key={source.sessionId}>
            {displayConversationTitle(source.sessionTitle)}
            <ul>{source.versions.map(version => <li key={version.digest}>
              {new Date(version.recordedAt).toLocaleString()} · {version.digest.slice(0,12)}
            </li>)}</ul>
          </div>)}
        </details>}
        {preview?.id === file.id && <pre className="max-h-48 overflow-auto whitespace-pre-wrap">{preview.text}</pre>}
      </div>)}
      {result?.notices.map(notice => <p key={notice} className="text-muted-foreground">{notice}</p>)}
    </section>
    <section className="grid gap-2" aria-label="目标与待解决问题">
      <h4 className="font-medium">关联目标</h4>
      {!choices.length && <p>当前范围没有可关联的目标。</p>}
      {choices.map(goal => <div key={goal.id}>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={goalIds.includes(goal.id)} disabled={busy}
            onChange={() => setGoalIds(ids => toggle(ids,goal.id))}/>
          {goal.title}{goal.available && ' · 修订 ' + goal.revision}
        </label>
        {goalIds.includes(goal.id) && goal.objective && <p>{goal.objective}</p>}
        {goalIds.includes(goal.id) && !!goal.criteria?.length && <ul className="list-inside list-disc">
          {goal.criteria.map((criterion,index) => <li key={index}>{criterion}</li>)}
        </ul>}
      </div>)}
      <details aria-label="关联现有任务">
        <summary>关联现有任务（{taskIds.length}）</summary>
        {[...tasks, ...work.tasks.filter(task => !task.available)].map(task => <label key={task.id} className="flex items-center gap-2">
          <input type="checkbox" checked={taskIds.includes(task.id)} disabled={busy}
            onChange={() => setTaskIds(ids => toggle(ids,task.id))}/>
          {task.title}
        </label>)}
        {!tasks.length && !work.tasks.length && <p>当前执行环境没有可关联的任务。</p>}
      </details>
      <label className="grid gap-1">待解决问题
        <textarea className="rounded border bg-background p-2" maxLength={2000} value={issue} disabled={busy}
          onChange={event => setIssue(event.target.value)}/>
      </label>
      <label>工作状态
        <select className="ml-2 rounded border bg-background p-1" value={status} disabled={busy}
          onChange={event => setStatus(event.target.value as StudioHistoricalWork['status'])}>
          <option value="active">进行中</option><option value="paused">暂缓</option><option value="archived">已归档</option>
        </select>
      </label>
      <Button variant="outline" disabled={busy}
        onClick={() => void mutate({ kind:'review', workId, revision:work.revision, issue, goalIds, taskIds, status })}>保存目标与问题</Button>
    </section>
    {!!work.conflicts?.length && <section aria-label="待解决冲突" className="grid gap-2 border-t pt-3">
      <h4 className="font-medium">待解决冲突</h4>
      <p className="text-xs text-muted-foreground">以下修改基于过期版本提交。当前版本已保留，请选择采纳提案或保留当前。</p>
      {work.conflicts.map(conflict => <div key={conflict.id} data-work-conflict={conflict.id} className="grid gap-1 rounded border p-2">
        <p className="text-xs text-muted-foreground">
          基于修订 {conflict.baseRevision}，当前修订 {conflict.currentRevision} · {new Date(conflict.recordedAt).toLocaleString()}
        </p>
        {conflict.changedFields.includes('issue') && <p>待解决问题提案：{conflict.proposed.issue || '（清空）'}</p>}
        {conflict.changedFields.includes('goalIds') && <p>关联目标提案 {conflict.proposed.goalIds.length} 项</p>}
        {conflict.changedFields.includes('taskIds') && <p>关联任务提案 {(conflict.proposed.taskIds ?? []).length} 项</p>}
        {conflict.changedFields.includes('status') && conflict.proposed.status && <p>工作状态提案：{
          { active:'进行中', paused:'暂缓', archived:'已归档' }[conflict.proposed.status]}</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => void mutate({
            kind:'resolve-conflict', workId, revision:work.revision, conflictId:conflict.id, choice:'accept-proposal',
          })}>采纳提案</Button>
          <Button variant="ghost" disabled={busy} onClick={() => void mutate({
            kind:'resolve-conflict', workId, revision:work.revision, conflictId:conflict.id, choice:'keep-current',
          })}>保留当前</Button>
        </div>
      </div>)}
    </section>}
    {result?.observation && <WorkObservation result={result} disabled={busy || reading} openMaterial={openMaterial}
      refresh={async verification => {
        setReading(true)
        try {
          const next = await api.studioMaterials({ kind:'work', projectId, workspaceId, workId, verification })
          setResult(next)
          setPreview(undefined)
        } finally { setReading(false) }
      }}/>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </article>
}

const criterionState = { missing:'待核验', supported:'已有支持证据', gap:'复核发现差距', stale:'依据或目标已变化' }
const workPhase = { active:'进行中', paused:'暂缓', archived:'已归档' }

function WorkObservation({ result, disabled, refresh, openMaterial }: {
  result: StudioMaterialsResult; disabled: boolean
  refresh: (input?: StudioWorkVerification) => Promise<void>
  openMaterial: (material: StudioMaterial) => Promise<void>
}) {
  const [criterion, chooseCriterion] = useState('')
  const [material, chooseMaterial] = useState('')
  const [note, setNote] = useState('')
  const [verdict, setVerdict] = useState<StudioWorkVerification['verdict']>('supported')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState<{ fingerprint: string; id: string }>()
  const observation = result.observation!
  const candidates = observation.goals.flatMap(goal => goal.criteria.map((row,index) => ({
    id: JSON.stringify([goal.id,index]), goal, row, index,
  })))
  const target = candidates.find(candidate=>candidate.id===criterion)
  const file = result.rows.find(row=>row.resume?.key===material)
  async function save() {
    if (!target || !file?.resume || !note.trim()) return
    const input = { workRevision:observation.workRevision, goalId:target.goal.id, goalRevision:target.goal.revision,
      criterionIndex:target.index, artifact:file.resume, note, verdict }
    const fingerprint = JSON.stringify(input)
    const id = attempt?.fingerprint === fingerprint ? attempt.id : crypto.randomUUID()
    setAttempt({ fingerprint,id })
    setError('')
    try {
      await refresh({ ...input, requestId:id })
      setAttempt(undefined)
      setNote('')
    } catch (cause) { setError(cause instanceof Error ? cause.message : '人工核验暂未保存，请重试。') }
  }
  return <section aria-label="工作状态与观察" className="grid gap-2 border-t pt-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="font-medium">工作状态与观察</h4>
      <Button variant="ghost" disabled={disabled} onClick={() => {
        setError('')
        void refresh().catch(() => setError('无法更新观察，请检查项目绑定。'))
      }}>更新观察</Button>
    </div>
    <WorkObservationFacts observation={observation} materials={result.rows} openMaterial={openMaterial} disabled={disabled}/>
    {!!candidates.length && <details>
      <summary>记录人工核验</summary>
      <div className="grid gap-2 pt-2">
        <select aria-label="选择验收项" className="rounded border bg-background p-1" value={criterion} disabled={disabled}
          onChange={event => chooseCriterion(event.target.value)}>
          <option value="">选择验收项</option>
          {candidates.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.row.text}</option>)}
        </select>
        <select aria-label="选择核验资料" className="rounded border bg-background p-1" value={material} disabled={disabled}
          onChange={event => chooseMaterial(event.target.value)}>
          <option value="">选择核验资料</option>
          {result.rows.flatMap(row => row.resume ? [<option key={row.resume.key} value={row.resume.key}>{row.location}</option>] : [])}
        </select>
        <select aria-label="人工核验结果" className="rounded border bg-background p-1" value={verdict} disabled={disabled}
          onChange={event => setVerdict(event.target.value as StudioWorkVerification['verdict'])}>
          <option value="supported">依据支持</option><option value="gap">发现差距</option>
        </select>
        <textarea aria-label="人工核验说明" placeholder="补充可核对的观察" className="rounded border bg-background p-2"
          maxLength={600} value={note} disabled={disabled} onChange={event => setNote(event.target.value)}/>
        <Button variant="outline" disabled={disabled || !target || !file || !note.trim()} onClick={() => void save()}>保存人工核验</Button>
      </div>
    </details>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </section>
}

export function WorkObservationFacts({ observation, materials, openMaterial, disabled }: {
  observation: StudioWorkObservation
  materials?: StudioMaterial[]
  openMaterial?: (material: StudioMaterial) => Promise<void>
  disabled?: boolean
}) {
  return <>
    <p>状态 {workPhase[observation.workStatus]} · {observation.sourceCount} 条可用来源 · {observation.fileCount} 份可用资料</p>
    <p>关联任务 · 已完成 {observation.taskCounts.completed}/{observation.taskCounts.total}
      {observation.taskCounts.unknown ? ' · 状态未知 ' + observation.taskCounts.unknown : ''}</p>
    {observation.goals.map(goal => <div key={goal.id}>
      <p className="font-medium">{goal.title} {goal.available ? '· 修订 ' + goal.revision : '· 目标待核对'}</p>
      {!goal.criteria.length && <p className="text-muted-foreground">当前没有可核验的验收标准</p>}
      {goal.criteria.map((row,index) => {
        const evidence = row.evidence
        const file = evidence && materials?.find(material=>material.resume?.key===evidence.artifact.key
          && material.resume.version===evidence.artifact.version)
        return <div key={index}>
          <p>{row.text} · <span>{criterionState[row.state]}</span></p>
          {evidence && <div className="text-muted-foreground">
            {evidence.location} · {new Date(evidence.checkedAt).toLocaleString()} · {evidence.note}
            {file && openMaterial && <Button variant="ghost" disabled={disabled} onClick={()=>void openMaterial(file)}>
              查看核验原件
            </Button>}
          </div>}
        </div>
      })}
    </div>)}
    {!!observation.issue && <p>待解决问题　{observation.issue}</p>}
    {observation.issueChange && <p>人工{observation.issueChange.kind === 'resolved' ? '关闭问题' : '记录问题'} · {new Date(observation.issueChange.recordedAt).toLocaleString()}</p>}
    <p aria-label="只读检查建议" className="rounded bg-muted p-2">{observation.suggestion.text}</p>
    <p className="text-xs text-muted-foreground">核对时间 {new Date(observation.observedAt).toLocaleString()}</p>
  </>
}

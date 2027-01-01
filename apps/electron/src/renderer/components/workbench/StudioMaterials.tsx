import { useEffect, useMemo, useRef } from 'react'
import { atom, useAtom } from 'jotai'
import { BookOpen, FileText, FolderOpen, History, RefreshCw } from 'lucide-react'
import type { StudioMaterial, StudioMaterialsResult, StudioPassage } from '@gravitas/shared'
import { ConfigPage } from './StudioConfig'

const labels = {
  all: '全部', writes: '历史产物', session: '会话文件', attachment: '附件', shared: '工作区文件', local: '本地目录', knowledge: '知识库',
}
type Tab = keyof typeof labels
type Detail = { id: string; content?: string; message?: string }
const pageSize = 40
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

export function StudioMaterials({ projectId, knowledge, onSource, library, back }: {
  projectId: string; knowledge: boolean
  onSource: (row: Pick<StudioMaterial, 'workspaceId' | 'sessionId' | 'archived'>) => void
  library: () => void; back: () => void
}) {
  const [tab, select] = useAtom(useMemo(() => atom<Tab>('all'), []))
  const [query, edit] = useAtom(useMemo(() => atom(''), []))
  const [count, more] = useAtom(useMemo(() => atom(pageSize), []))
  const [version, refresh] = useAtom(useMemo(() => atom(0), []))
  const [data, set] = useAtom(useMemo(() => atom<(StudioMaterialsResult & { docs: StudioPassage[] }) | null>(null), []))
  const [detail, show] = useAtom(useMemo(() => atom<Detail | null>(null), []))
  const token = useRef(0)
  const local = tab === 'local'
  const api = window.electronAPI.paa.project
  function clear() {
    token.current++
    show(null)
    more(pageSize)
  }
  useEffect(() => {
    let live = true
    set(null)
    const reload = () => refresh(n => n + 1)
    const off = api.onProjectActivityChanged?.(reload)
    window.addEventListener('focus', reload)
    void Promise.allSettled([
      api.studioMaterials({ projectId, kind: 'list', local }),
      knowledge && !local ? api.studioLibrary({ projectId, kind: 'catalog' }) : Promise.resolve([]),
    ]).then(([files, index]) => {
      if (!live) return
      const result = files.status === 'fulfilled' ? files.value : { rows: [], notices: ['项目文件不可用，请检查绑定后刷新。'] }
      const docs = index.status === 'fulfilled' ? index.value : []
      if (index.status === 'rejected') result.notices.push('知识库索引暂不可用。')
      if (docs.length >= 2000) result.notices.push('仅展示前 2000 条知识库记录，可进入知识库检索全文。')
      set({ ...result, docs })
    })
    return () => {
      live = false
      token.current++
      show(null)
      off?.()
      window.removeEventListener('focus', reload)
    }
  }, [api, projectId, knowledge, local, version, refresh, set, show])

  async function inspect(row: StudioMaterial | StudioPassage, reveal = false) {
    const current = ++token.current
    const id = 'id' in row ? row.id : row.documentId
    show({ id, message: '正在核对权限和版本…' })
    try {
      let next: Detail
      if ('id' in row) {
        const result = await api.studioMaterials({ projectId, kind: reveal ? 'reveal' : 'preview', id })
        next = { id, content: result.preview, message: result.notices.join(' ') }
      } else {
        const [doc] = await api.studioLibrary({ ...row, projectId, kind: 'read' })
        next = { id, content: doc?.text, message: '知识库索引片段' }
      }
      if (token.current === current) show(reveal ? null : next)
    } catch {
      if (token.current === current) show({ id, message: '文件不可用或权限、版本已变化，请刷新。' })
    }
  }

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    const files = (data?.rows ?? []).filter(row => {
      if (!(row.location + ' ' + row.workspace).toLowerCase().includes(q)) return false
      if (tab === 'local') return row.inLocalDirectory
      if (tab === 'writes') return row.confirmedWrite
      return tab === 'all' || row.kind === tab
    })
    const docs = tab === 'all' || tab === 'knowledge' ? (data?.docs ?? []).filter(d => d.location.toLowerCase().includes(q)) : []
    return [...files, ...docs]
  }, [data, query, tab])

  return <ConfigPage path="项目工作台" title="项目资料" subtitle="汇集已绑定工作空间的会话文件、附件和共享资料。只读浏览，不会自动发送给模型。">
    <div className="gv-seg" aria-label="资料来源">
      {(Object.keys(labels) as Tab[]).filter(t => knowledge || t !== 'knowledge').map(t =>
        <button key={t} className="gv-button shrink-0" aria-pressed={t === tab}
          onClick={() => { clear(); select(t) }}>{labels[t]}</button>)}
    </div>
    <div className="flex items-center gap-2">
      <input className="min-w-0 flex-1" type="search" value={query} aria-label="搜索文件名或路径"
        placeholder="搜索文件名、路径或工作空间" onChange={e => { clear(); edit(e.target.value) }}/>
      <button className="gv-button gv-outline" aria-label="刷新项目资料" onClick={() => { clear(); refresh(n => n + 1) }}><RefreshCw size={15}/>刷新</button>
    </div>
    <div className="my-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span className="mr-auto" role="status">{data ? matches.length + ' 项' : '正在核对资料范围…'}</span>
      {knowledge && <button className="gv-button gv-link" onClick={library}>知识库全文检索与管理</button>}
      <button className="gv-button gv-link" onClick={back}>返回工作台</button>
    </div>
    {tab === 'writes' && <p className="gv-call gv-info">仅列入有成功写入记录的现存文件。早期文件可在「会话文件」中查找。</p>}
    {tab === 'all' && <p className="gv-caption">按最近修改排列，知识库列在文件之后。浏览其他仓库文件请选择「本地目录」。</p>}
    {data?.notices.map(note => <p key={note} className="gv-call gv-info">{note}</p>)}
    {data && !matches.length && <p className="py-6 text-sm text-muted-foreground">{query ? '没有匹配的资料，请更换关键词。' : '此范围暂时没有可查看的资料。'}</p>}
    {matches.slice(0,count).map(row => {
      const file = 'id' in row ? row : undefined
      const id = 'id' in row ? row.id : row.documentId
      const name = row.location.split('/').pop()!.trim()
      const expanded = detail?.id === id
      const origins = file?.sources ?? []
      return <section key={id} data-material={id} className="border-b border-border/60 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="gv-tile">{file ? <FileText size={16}/> : <BookOpen size={16}/>}</span>
          <div className="min-w-0 flex-1 basis-44">
            <button className="w-full truncate text-left text-sm font-medium hover:underline" title={row.location}
              aria-expanded={expanded} onClick={() => expanded ? (token.current++, show(null)) : void inspect(row)}>{name}</button>
            <div className="text-xs leading-5 text-muted-foreground">{file
              ? [file.confirmedWrite ? '有写入记录' : labels[file.kind], file.workspace, file.archived && '已归档', date.format(file.modified)].filter(Boolean).join(' · ')
              : '知识库'}</div>
            {row.location !== name && <div className="truncate text-xs text-muted-foreground" title={row.location}>{row.location}</div>}
          </div>
          {origins.length === 1 && <button className="gv-button gv-link" onClick={() => onSource(origins[0]!)}><History size={14}/>{origins[0]!.archived ? '查看归档' : '来源会话'}</button>}
          {file && <button className="gv-button gv-outline" title="在文件夹中显示原件" onClick={() => void inspect(file,true)}><FolderOpen size={14}/>定位</button>}
        </div>
        {(origins.length > 1 || origins.some(origin => origin.versions.length || origin.tasks.length)) &&
          <details className="mt-2 text-xs">
            <summary className="cursor-pointer">来源与关联任务 · {origins.length} 条会话</summary>
            <ul className="space-y-2 py-2">
              {origins.map(origin => <li key={origin.sessionId}>
                <button className="gv-button gv-link" onClick={() => onSource(origin)}>
                  {origin.sessionTitle}{origin.archived && '（归档）'}
                </button>
                <span>{[origin.attached && '附件', origin.inSessionDirectory && '会话文件',
                  origin.versions.length > 0 && `${origin.versions.length} 个历史写入版本`].filter(Boolean).join(' · ')}</span>
                {origin.tasks.length > 0 && <p>会话关联任务　{origin.tasks.map(task => task.title).join('、')}</p>}
                {origin.versions.length > 0 && <ul aria-label="历史写入版本">
                  {[...origin.versions].sort((a, b) => b.recordedAt - a.recordedAt).map(version =>
                    <li key={version.digest}><time>{date.format(version.recordedAt)}</time> · <code title={version.digest}>{version.digest.slice(0, 12)}</code></li>)}
                </ul>}
              </li>)}
            </ul>
            {file?.confirmedWrite && <p className="text-muted-foreground">历史版本用于核对写入记录。文件预览显示当前原件。</p>}
          </details>}
        {expanded && <div className="mt-2 rounded-lg bg-muted/60 p-3 text-xs">
          <p className="break-all">{row.location}{file && ' · ' + file.bytes.toLocaleString() + ' 字节'}</p>
          {detail.message && <p role="status">{detail.message}</p>}
          {detail.content !== undefined && <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words leading-5">{detail.content || '空文件'}</pre>}
        </div>}
      </section>
    })}
    {matches.length > count && <button className="gv-button gv-outline my-4" onClick={() => more(n => n + pageSize)}>加载更多</button>}
  </ConfigPage>
}

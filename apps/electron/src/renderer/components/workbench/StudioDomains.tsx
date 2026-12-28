import { Suspense, useEffect, useMemo, useRef } from 'react'
import { atom, useAtom, useAtomValue, useSetAtom, useStore } from 'jotai'
import type { StudioDomain } from '@gravitas/shared'
import { ArrowLeft, Pin } from 'lucide-react'
import { activeViewAtom, studioProjectIdAtom } from '@/atoms/active-view'
import { enabledDevModulesAtom, isViewVisible } from '@/atoms/dev-gate'
import { activeCapabilitiesAtom, enabledCapabilitiesAtom } from '@/atoms/marketing-atoms'
import { settingsOpenAtom, settingsTabAtom } from '@/atoms/settings-tab'
import { selectCanUseCapability, subscriptionStateAtom } from '@/atoms/subscription-atoms'
import { EXTENDED_WORK_MODULES, WORK_MODULE_VIEWS } from '@/atoms/work-module-registry'

const revisionAtom = atom(0)
export const studioModuleAtom = atom<{ projectId: string; view: StudioDomain | 'calendar' | 'knowledge' } | null>(null)
const button = 'rounded-lg bg-muted px-3 py-2 text-xs font-medium hover:bg-muted-foreground/15 disabled:opacity-50'
const hint = 'text-xs leading-5 text-muted-foreground'

export function StudioModule({ projectId }: { projectId: string }) {
  const [target, open] = useAtom(studioModuleAtom)
  const modules = useAtomValue(enabledDevModulesAtom)
  const active = useAtomValue(activeCapabilitiesAtom)
  useEffect(() => () => open(null), [open])
  if (!target || target.projectId !== projectId) return null
  const { view } = target
  const Component = WORK_MODULE_VIEWS[view]
  const allowed = isViewVisible(view, modules) && (view === 'calendar' || view === 'knowledge' || active.includes(view))
  return <section className="absolute inset-0 z-30 flex flex-col bg-background" aria-label="全局应用">
    <header className="flex shrink-0 items-center gap-3 border-b py-2 pl-24">
      <button className={button} onClick={() => open(null)}><ArrowLeft size={14} className="mr-1 inline"/>返回项目工作台</button>
      <span className={hint}>全局视图 · 沿用原有资料范围与权限</span>
    </header>
    <div className="min-h-0 flex-1 overflow-auto">
      {allowed && Component ? <Suspense fallback={<p role="status">加载中…</p>}><Component/></Suspense> : <p role="alert">权限已变更，请返回项目检查。</p>}
    </div>
  </section>
}

export function StudioDomains({ compact = false }: { compact?: boolean }) {
  const project = useAtomValue(studioProjectIdAtom)
  const studio = useAtomValue(activeViewAtom) === 'project-studio'
  if (!studio || !project) return compact ? null : <p className={hint}>在项目工作台打开「应用与能力」，可将领域应用固定到该项目。</p>
  return <DomainList key={project} projectId={project} compact={compact}/>
}

function DomainList({ projectId, compact }: { projectId: string; compact: boolean }) {
  const store = useStore()
  const modules = useAtomValue(enabledDevModulesAtom)
  const subscription = useAtomValue(subscriptionStateAtom)
  const active = useAtomValue(activeCapabilitiesAtom)
  const [revision, refresh] = useAtom(revisionAtom)
  const [pins, setPins] = useAtom(useMemo(() => atom<StudioDomain[] | null>(null), []))
  const [error, fail] = useAtom(useMemo(() => atom(''), []))
  const [busy, lock] = useAtom(useMemo(() => atom(false), []))
  const tab = useSetAtom(settingsTabAtom)
  const settings = useSetAtom(settingsOpenAtom)
  const live = useRef(false)
  useEffect(() => {
    let stale = false
    const current = () => !stale && store.get(revisionAtom) === revision
    live.current = true
    void window.electronAPI.paa.project.studioApps({ projectId, kind: 'list' }).then(rows => {
      if (current()) setPins(rows)
    }).catch(() => { if (current()) { setPins(null); fail('读取固定入口失败') } })
    return () => { stale = true; live.current = false }
  }, [projectId, revision, setPins, fail, store])

  async function apply(domain: StudioDomain, action: 'open' | 'pin' | 'enable' | 'disable') {
    if (busy || !pins) return
    fail('')
    lock(true)
    try {
      if (action === 'enable' || action === 'disable') {
        const enable = action === 'enable'
        const field = domain === 'influencer' || domain === 'paid-media' ? 'marketingCapabilities' : 'domainCapabilities'
        const current = await window.electronAPI.getSettings()
        const existing = current[field] ?? []
        const next = enable ? [...new Set([...existing, domain])] : existing.filter(id => id !== domain)
        const saved = await window.electronAPI.updateSettings({ [field]: next })
        if (Boolean(saved[field]?.includes(domain)) !== enable) throw new Error('保存失败，请检查应用设置')
        store.set(enabledCapabilitiesAtom, previous => enable ? [...new Set([...previous, domain])] : previous.filter(id => id !== domain))
      } else if (action === 'pin') {
        const rows = await window.electronAPI.paa.project.studioApps({ projectId, domain, kind: 'pin', pinned: !pins.includes(domain) })
        setPins(rows)
        refresh(n => n + 1)
      } else {
        await window.electronAPI.paa.project.studioApps({ projectId, domain, kind: 'open' })
        if (!live.current || store.get(activeViewAtom) !== 'project-studio' || store.get(studioProjectIdAtom) !== projectId) return
        settings(false)
        store.set(studioModuleAtom, { projectId, view: domain })
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : '操作失败，请重新检查订阅')
    } finally {
      lock(false)
    }
  }
  const rows = EXTENDED_WORK_MODULES.filter(m => isViewVisible(m.id, modules) && (!compact || pins?.includes(m.id as StudioDomain)))
  if (compact && !rows.length && !error) return null
  return <section className="space-y-2">
    <h3 className="text-sm font-semibold">{compact ? '项目固定应用' : '领域应用'}</h3>
    {!compact && <p className={hint}>固定只添加项目入口。启用会更改本机设置，打开后沿用应用原有范围。</p>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    {rows.map(({ id, label, icon: Icon, description }) => {
      const domain = id as StudioDomain
      const pinned = pins?.includes(domain)
      const entitled = selectCanUseCapability(subscription, domain)
      return <article key={id} className="flex flex-wrap items-center gap-2 rounded-xl border p-3">
        <Icon size={16}/>
        <div className="min-w-32 flex-1 text-sm font-medium">{label}
          {!compact && <p className={hint}>{description}</p>}
        </div>
        {!compact && <button className={button} disabled={!pins || busy} aria-pressed={!!pinned} onClick={() => void apply(domain, 'pin')}>
          <Pin className="mr-1 inline" size={12}/>{pinned ? '取消固定' : '固定到项目'}</button>}
        {!compact && active.includes(domain) && <button className={button} disabled={busy} onClick={() => void apply(domain, 'disable')}>在本机停用</button>}
        {!entitled ? <button className={button} onClick={() => { tab('account'); settings(true) }}>查看订阅</button>
          : <button className={button} disabled={!pins || busy} onClick={() => void apply(domain, active.includes(domain) ? 'open' : 'enable')}>
            {active.includes(domain) ? '打开应用 ↗' : '在本机启用'}</button>}
        {!compact && <DomainNote domain={domain} key={id} label={label} projectId={projectId}/>}
      </article>
    })}
  </section>
}

function DomainNote({ projectId, domain, label }: { domain: StudioDomain; projectId: string; label: string }) {
  const [text, edit] = useAtom(useMemo(() => atom(''), []))
  const [due, date] = useAtom(useMemo(() => atom(''), []))
  const [message, show] = useAtom(useMemo(() => atom(''), []))
  const [busy, lock] = useAtom(useMemo(() => atom(false), []))
  async function save() {
    if (busy || !text.trim()) return
    lock(true)
    try {
      await window.electronAPI.paa.project.studioApps({ projectId, domain, kind: 'note', text,
        dueDate: due ? new Date(due + 'T00:00:00').getTime() : undefined })
      edit('')
      date('')
      show('已添加到项目「任务与成果」')
    } catch { show('未能确认保存，请先检查项目待办。') } finally { lock(false) }
  }
  return <details className="w-full text-xs">
    <summary className="cursor-pointer text-muted-foreground">记录项目待办</summary>
    <p className={hint}>手动起草，仅保存到当前项目。不会调用模型或对外发布。</p>
    <textarea className="my-2 w-full rounded-lg border bg-background p-2" aria-label={label + '待办草稿'} maxLength={2000}
      value={text} disabled={busy} onChange={e => { edit(e.target.value); show('') }} placeholder="要跟进什么？"/>
    <label>截止日期 <input className="rounded border bg-background p-1" type="date" aria-label={label + '截止日期'} value={due}
      disabled={busy} onChange={e => date(e.target.value)}/></label>
    <button className={button + ' ml-2'} disabled={!text.trim() || busy} onClick={() => void save()}>转为项目待办</button>
    <p role="status" className={hint}>{message}</p>
  </details>
}

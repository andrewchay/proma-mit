import { useEffect, useMemo } from 'react'
import { atom, useAtom, useAtomValue } from 'jotai'
import { Bell, Blocks, CreditCard, Gauge, HardDrive, Info, Palette, Search, ShieldCheck, User, X } from 'lucide-react'
import { activeViewAtom, studioProjectIdAtom } from '@/atoms/active-view'
import { agentWorkspacesAtom, currentAgentWorkspaceIdAtom } from '@/atoms/agent-atoms'
import { channelFormDirtyAtom, settingsCloseRequestedAtom, settingsTabAtom, studioSettingsScopeAtom } from '@/atoms/settings-tab'
import { directory, groups, searchSettings, type SettingsTab } from '@/atoms/settings-directory'
import { hasUpdateAtom } from '@/atoms/updater'
import { hasEnvironmentIssuesAtom } from '@/atoms/environment'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { SettingsContent } from './SettingsContent'
import { settingsWorkspaceId } from './settings-scope'

const icons = [User, Palette, Bell, CreditCard, ShieldCheck, HardDrive, Info, Blocks, Gauge]
const nav = 'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-muted-foreground hover:bg-muted aria-pressed:bg-emerald-700/10 aria-pressed:font-semibold aria-pressed:text-emerald-800 dark:aria-pressed:text-emerald-300'
type Destination = SettingsTab | 'close'

export function SettingsPanel({ onClose }: { onClose?: () => void }) {
  const [id, select] = useAtom(settingsTabAtom)
  const [query, search] = useAtom(useMemo(() => atom(''), []))
  const [pending, defer] = useAtom(useMemo(() => atom<Destination | null>(null), []))
  const [closeRequested, requestClose] = useAtom(settingsCloseRequestedAtom)
  const dirty = useAtomValue(channelFormDirtyAtom)
  const update = useAtomValue(hasUpdateAtom)
  const issues = useAtomValue(hasEnvironmentIssuesAtom)
  const studio = useAtomValue(activeViewAtom) === 'project-studio'
  const workspaceId = settingsWorkspaceId(studio, useAtomValue(studioProjectIdAtom),
    useAtomValue(studioSettingsScopeAtom), useAtomValue(currentAgentWorkspaceIdAtom))
  const workspace = useAtomValue(agentWorkspacesAtom).find(w => w.id === workspaceId)
  const [, group, title] = directory.find(row => row[0] === id)!
  const results = searchSettings(query)
  function navigate(to: Destination, confirmed = false) {
    if (id === 'channels' && dirty && to !== id && !confirmed) {
      defer(to)
      return
    }
    search('')
    defer(null)
    if (to === 'close') onClose?.()
    else select(to)
  }
  useEffect(() => {
    if (!closeRequested) return
    requestClose(false)
    if (dirty) defer('close')
    else onClose?.()
  }, [closeRequested, dirty, defer, requestClose, onClose])

  return <div className="flex h-full min-h-0 flex-col bg-background text-foreground" data-settings-page={id}>
    <header className="flex h-12 shrink-0 items-center gap-3 border-b px-5 text-sm">
      <h2 className="font-semibold">设置与账户</h2><span className="text-muted-foreground">/</span>
      <span className="flex-1 truncate">{group} · {title}</span>
      {onClose && <button aria-label="关闭设置" className="rounded-md p-1.5 hover:bg-muted" onClick={() => navigate('close')}><X size={16}/></button>}
    </header>
    <div className="flex min-h-0 flex-1">
      <nav aria-label="设置目录" className="w-[204px] shrink-0 overflow-y-auto border-r bg-muted/20 p-3">
        <label className="mb-3 flex items-center gap-1.5 rounded-lg border bg-background px-2 py-2">
          <Search size={14} className="shrink-0 text-muted-foreground"/>
          <input type="search" className="min-w-0 flex-1 bg-transparent text-xs outline-none" aria-label="搜索新旧设置" placeholder="搜索旧名称、MCP、飞书" value={query}
            onChange={e => search(e.target.value)} onKeyDown={e => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter' && results[0]) navigate(results[0][0])
              if (e.key === 'Escape' && query) { e.stopPropagation(); search('') }
            }}/>
        </label>
        {query.trim() ? <>
          <button className="mb-2 px-2 text-xs text-muted-foreground" onClick={() => search('')}>返回全部设置</button>
          {results.length === 0 && <p className="p-2 text-xs">没有匹配项，请换个名称。</p>}
          {results.map(([target, section, label]) => <button key={target} className={nav} aria-pressed={target === id} onClick={() => navigate(target)}>
            <span>{label}<small className="block text-muted-foreground">{section}</small></span>
          </button>)}
        </> : groups.map((name, index) => {
          const Icon = icons[index]!
          return <div key={name} className={name === '应用与能力' ? 'mt-3 border-t pt-3' : ''}>
            <button className={nav} aria-pressed={group === name} onClick={() => navigate(directory.find(row => row[1] === name)![0])}>
              <Icon size={15}/>{name}
              {((name === '高级与关于' && update) || (name === '系统健康' && issues)) && <span className="size-2 rounded-full bg-red-500"/>}
            </button>
          </div>
        })}
      </nav>
      <section key={id} aria-label={title} className="min-w-0 flex-1 overflow-auto px-5 py-4">
        {group === '应用与能力' ? id !== 'apps' && <div className="mb-4 flex flex-wrap items-center gap-3 text-xs">
          <button className="rounded-lg bg-muted px-3 py-2" onClick={() => navigate('apps')}>返回应用目录</button>
          <button onClick={() => navigate('health')}>检查连接状态</button>
        </div> : <div className="mb-5 flex flex-wrap gap-1">
          {directory.filter(row => row[1] === group).map(([target, , label]) =>
            <button key={target} aria-pressed={target === id} className="rounded-lg px-3 py-2 text-xs hover:bg-muted aria-pressed:bg-[#19614f] aria-pressed:text-white"
              onClick={() => navigate(target)}>{label}</button>)}
        </div>}
        <SettingsContent workspace={workspace} id={id} open={navigate}/>
      </section>
    </div>
    <AlertDialog open={pending !== null} onOpenChange={open => { if (!open) defer(null) }}>
      <AlertDialogContent className="z-[120]">
        <AlertDialogHeader>
          <AlertDialogTitle>放弃未保存的更改？</AlertDialogTitle>
          <AlertDialogDescription>当前渠道配置尚未保存，确定要离开吗？</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>留在当前页</AlertDialogCancel>
          <AlertDialogAction onClick={() => { if (pending) navigate(pending, true) }}>放弃并离开</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}

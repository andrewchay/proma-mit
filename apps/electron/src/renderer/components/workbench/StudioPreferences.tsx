import { lazy, Suspense, useMemo, useRef } from 'react'
import { atom, useAtom, useAtomValue, useSetAtom } from 'jotai'
import { ArrowLeft, ChevronRight, Search, X } from 'lucide-react'
import { directory, preferences, searchSettings, type SettingsTab } from '@/atoms/settings-directory'
import { settingsOpenAtom, settingsTabAtom } from '@/atoms/settings-tab'
import { themeModeAtom } from '@/atoms/theme'
import { notificationsEnabledAtom } from '@/atoms/notifications'
import { agentModelIdAtom } from '@/atoms/agent-atoms'
import { groupIcons } from '../settings/settings-groups'
import { ConfigPage } from './StudioConfig'

const Detail = lazy(async () => ({ default: (await import('../settings/SettingsContent')).SettingsContent }))
type Group = typeof preferences[number]
type Row = typeof directory[number]
const preferenceRows = directory.filter((row): row is Extract<Row, readonly [string, Group, string, string]> =>
  preferences.some(group => group === row[1]))

export function StudioPreferences({ project, back, go }: {
  project?: boolean; back: () => void; go: (page: 'health' | 'catalog' | 'ledger') => void
}) {
  const [group, choose] = useAtom(useMemo(() => atom<Group>(preferences[0]), []))
  const [query, search] = useAtom(useMemo(() => atom(''), []))
  const [current, select] = useAtom(useMemo(() => atom<SettingsTab | null>(null), []))
  const tab = useSetAtom(settingsTabAtom)
  const show = useSetAtom(settingsOpenAtom)
  const input = useRef<HTMLInputElement>(null)
  const mode = useAtomValue(themeModeAtom)
  const alerts = useAtomValue(notificationsEnabledAtom)
  const model = useAtomValue(agentModelIdAtom)
  const searching = !!query.trim()
  const rows = searching ? searchSettings(query) : preferenceRows.filter(row => row[1] === group)
  const detail = preferenceRows.find(row => row[0] === current)
  const open = (id: SettingsTab) => {
    const row = preferenceRows.find(item => item[0] === id)
    // 渠道草稿的离开确认，以及需要核对工作空间的配置，沿用已有受控面板。
    if (!row || id === 'channels' || id === 'snapshots' || id === 'policy') {
      tab(id)
      show(true)
      return
    }
    choose(row[1])
    select(id)
    search('')
  }
  const close = () => { select(null); input.current?.focus() }
  const quick = [
    ['appearance', '外观', groupIcons.通用与外观, mode === 'special' ? '自选主题' : { light:'原型绿 · 浅色', dark:'深色', system:'跟随系统' }[mode]],
    ['notifications', '桌面通知', groupIcons.通知与提醒, alerts ? '已开启' : '已关闭'],
    ['channels', '模型配置', groupIcons.模型与费用, model || '选择渠道与模型'],
  ] as const
  return <ConfigPage path={project ? 'Gravitas　 /　 项目工作台' : 'Gravitas　 /　 个人空间'} title="设置与账户"
    subtitle="偏好在这台设备上生效。工作空间相关设置会标明所属环境。">
    <div className="gv-preferences">
      <label className="gv-find"><Search size={17}/>
        <input ref={input} type="search" aria-label="搜索设置" placeholder="搜索设置、颜色、模型、MCP…" value={query}
          onChange={e => search(e.target.value)} onKeyDown={e => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter' && searching && rows[0]) { e.preventDefault(); open(rows[0][0]) }
            if (e.key === 'Escape' && searching) { e.preventDefault(); e.stopPropagation(); search('') }
          }}/>
        {searching && <button aria-label="清空搜索" className="gv-button" onClick={() => { search(''); input.current?.focus() }}><X size={15}/></button>}
      </label>
      {!searching && !detail && <div className="gv-quick" aria-label="常用设置">
        {quick.map(([id, name, Icon, value]) => <button key={id} aria-label={'快速调整' + name} onClick={() => open(id)}>
          <span className="gv-tile"><Icon size={18}/></span>
          <span className="min-w-0"><b>{name}</b><small className="truncate" title={value}>{value}</small></span>
        </button>)}
      </div>}
      {!searching && <nav aria-label="偏好分组" className="gv-topic">{preferences.map(label => {
        const Icon = groupIcons[label]
        return <button className="gv-button" key={label} aria-pressed={group === label}
          onClick={() => { select(null); choose(label) }}><Icon size={16}/>{label}</button>
      })}</nav>}
      {!searching && detail ? <section data-settings-page={detail[0]} key={detail[0]} aria-label={detail[2]}>
        <div className="gv-detail-head">
          <button className="gv-button gv-link" aria-label="关闭设置" onClick={close}><ArrowLeft size={15}/>{group}</button>
          <ChevronRight size={13}/><b>{detail[2]}</b>
        </div>
        <Suspense fallback={<p role="status">正在载入设置…</p>}><Detail id={detail[0]} open={open}/></Suspense>
      </section> : <section className="gv-panel" aria-label={searching ? '搜索结果' : group}>
        <h2>{searching ? '搜索结果 · ' + rows.length : group}</h2>
        {searching && !rows.length && <p role="status">没有匹配的设置。试试「外观」「通知」或「模型」。</p>}
        {rows.map(([id, category, name, description]) =>
          <button key={id} className="gv-option" aria-label={'打开 ' + name} onClick={() => open(id)}>
            <span><b>{name}</b><small>{searching ? category : description}</small></span><ChevronRight size={16}/>
          </button>)}
        {!searching && group === '高级与关于' && <button className="gv-button gv-link" onClick={() => go('ledger')}>查阅台账</button>}
      </section>}
    </div>
    <div className="gv-actions">
      <button className="gv-button gv-outline" onClick={back}>{project ? '返回工作台' : '返回首页'}</button>
      <button className="gv-button gv-link" onClick={() => go('catalog')}>管理应用与能力</button>
      <button className="gv-button gv-link" onClick={() => go('health')}>查看系统健康</button>
    </div>
  </ConfigPage>
}

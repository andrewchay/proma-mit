import { useEffect, useMemo, useRef } from 'react'
import { atom, useAtom } from 'jotai'
import { ArrowRight, RefreshCw } from 'lucide-react'
import type { AgentWorkspace } from '@gravitas/shared'
import type { SettingsTab } from '@/atoms/settings-tab'
import { boundedRead, mcpInventory } from './settings-scope'

type Open = (id: SettingsTab) => void
const link = 'rounded-lg px-2 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50'
const line = 'flex flex-wrap items-center gap-2 border-b border-border/50 py-3 last:border-0'
const detail = 'text-xs leading-5 text-muted-foreground'

function bots(state: { bots: Record<string, { status: string }> }) {
  const all = Object.values(state.bots)
  if (!all.length) return '暂无机器人状态'
  const connected = all.filter(b => b.status === 'connected').length
  const errors = all.filter(b => b.status === 'error').length
  return '已连接 ' + connected + '/' + all.length + (errors ? ' · 异常 ' + errors : '')
}

const sources = [
  ['运行环境', 'about', async () => {
    const runtime = await window.electronAPI.getRuntimeStatus()
    if (!runtime) return '尚未完成检测'
    return (['node', 'bun', 'git'] as const).map(k => k + (runtime[k].available ? ' 可用' : ' 未找到')).join(' · ')
  }],
  ['模型渠道', 'channels', async () => {
    const enabled = (await window.electronAPI.listChannels()).filter(c => c.enabled)
    return enabled.length + ' 个已启用 · ' + enabled.reduce((n, c) => n + c.models.filter(m => m.enabled).length, 0) + ' 个模型 · 未测试连通性'
  }],
  ['飞书', 'feishu', async () => bots(await window.electronAPI.getFeishuMultiStatus())],
  ['钉钉', 'dingtalk', async () => bots(await window.electronAPI.getDingTalkMultiStatus())],
  ['微信', 'bots', async () => {
    const state = await window.electronAPI.getWeChatStatus()
    return state.status === 'connected' ? '已连接' : state.status === 'error' ? '连接异常' : '未连接或连接中'
  }],
] as const

function Reading({ label, read, edit }: { label: string; read: () => Promise<string>; edit: () => void }) {
  const [message, set] = useAtom(useMemo(() => atom(''), []))
  useEffect(() => {
    let live = true
    void boundedRead(read).then(value => { if (live) set(value) })
      .catch(() => { if (live) set('状态读取失败，请刷新或打开配置检查') })
    return () => { live = false }
  }, [read, set])
  return <div className={line}>
    <div className="flex-1"><strong className="font-medium">{label}</strong><p className={detail}>{message || '读取中…'}</p></div>
    <button className={link} onClick={edit}>打开配置 <ArrowRight className="inline" size={12}/></button>
  </div>
}

type Server = ReturnType<typeof mcpInventory>[number]
function Service({ slug, server, edit }: { slug: string; server: Server; edit: () => void }) {
  const { name, type, enabled } = server
  const local = type === 'stdio'
  const [message, set] = useAtom(useMemo(() => atom(''), []))
  const running = useRef(false)
  async function probe() {
    if (running.current || !enabled) return
    running.current = true
    set('检查中…')
    try {
      const api = window.electronAPI
      const fresh = await boundedRead(() => api.getWorkspaceMcpConfig(slug))
      const entry = Object.hasOwn(fresh.servers, name) && fresh.servers[name]
      if (!entry || entry.type !== type || !entry.enabled) {
        set('配置已变化，请刷新')
      } else if (local) {
        const result = await api.testMcpServer(name, { enabled, type, command: entry.command })
        set(result.success ? '命令检查通过，未启动服务' : '命令检查失败，请核对路径')
      } else {
        const result = await api.connectMcpServer(slug, name)
        set(result.status === 'connected' ? '本次连接成功' : result.status === 'authorization_required'
          ? '需要授权，请在 MCP 配置中连接' : '连接失败，请检查服务地址或授权后重试')
      }
    } catch { set('检查失败，请核对配置后重试') }
    finally { running.current = false }
  }
  return <div className={line}>
    <div className="min-w-32 flex-1 break-all">
      <strong className="font-medium">{name}</strong> <span className={detail}>{type}</span>
      <p role="status" className={detail}>{message || (enabled ? '已启用 · 未检查' : '已停用')}</p>
    </div>
    {enabled && <button className={link} aria-label={(local ? '检查命令 ' : '测试连接 ') + name}
      disabled={message === '检查中…'} onClick={probe}>{local ? '检查命令' : message ? '重新测试' : '测试连接'}</button>}
    <button className={link} onClick={edit}>管理 MCP</button>
  </div>
}

function Services({ slug, edit }: { slug: string; edit: () => void }) {
  const [servers, set] = useAtom(useMemo(() => atom<Server[] | 'error' | null>(null), []))
  useEffect(() => {
    let live = true
    void boundedRead(() => window.electronAPI.getWorkspaceMcpConfig(slug))
      .then(config => { if (live) set(mcpInventory(config).filter(s => s.name !== 'memos-cloud')) })
      .catch(() => { if (live) set('error') })
    return () => { live = false }
  }, [slug, set])
  if (!servers) return <p>读取中…</p>
  if (servers === 'error') return <p role="alert">MCP 配置读取失败。可继续使用其他设置。</p>
  if (!servers.length) return <p className="py-3">当前环境没有 MCP 服务。</p>
  return servers.map(server => <Service key={server.name} server={server} slug={slug} edit={edit}/>)
}

export function SystemHealth({ workspace, open }: { workspace?: AgentWorkspace; open: Open }) {
  const [revision, refresh] = useAtom(useMemo(() => atom(0), []))
  return <div className="space-y-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className={detail}>刷新只读取本机状态。不会请求模型、发送消息或重启会话。</p>
      <button className={link} onClick={() => refresh(n => n + 1)}><RefreshCw className="mr-1 inline" size={13}/>刷新状态</button>
    </div>
    <div key={revision} className="space-y-4">
      <section className="rounded-xl bg-muted/30 p-4">
        <div className="flex items-center justify-between"><h3 className="font-semibold">MCP · {workspace?.name ?? '未选择执行环境'}</h3>
          <button className={link} onClick={() => open('mcp')}>MCP 配置</button>
        </div>
        {workspace && <>
          <p className={detail}>仅测试指定服务。远程测试会使用已保存的连接信息，完成后断开。命令检查不会启动本地进程。</p>
          <Services key={workspace.id} slug={workspace.slug} edit={() => open('mcp')}/>
        </>}
      </section>
      <section>{sources.map(([label, id, read]) => <Reading key={id} label={label} read={read} edit={() => open(id)}/>)}</section>
    </div>
  </div>
}

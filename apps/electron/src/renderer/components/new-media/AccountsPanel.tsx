import * as React from 'react'
import { atom, useAtom } from 'jotai'
import { DOUYIN_CREATOR_CENTER_URL } from '@gravitas/shared'
import type {
  NewMediaAccountAuditEntry,
  NewMediaConnectedAccount,
  NewMediaPlatform,
  WechatDirectAccountProfile,
  WechatDirectCapabilityState,
} from '@gravitas/shared'
import { WechatConnectionGuide } from './WechatConnectionGuide'
import { PLATFORM_LABEL } from './labels'

const STATUS_LABEL: Record<NewMediaConnectedAccount['status'], string> = {
  disconnected: '未连接',
  authorization_pending: '等待授权',
  connected: '已连接',
  expired: '已过期',
  revoked: '已撤销',
  error: '连接异常',
}

const douyinHandleAtom = atom('')
export const newMediaAccountPlatformAtom = atom<NewMediaPlatform>('xiaohongshu')

export function AccountsPanel(): React.ReactElement {
  const [accounts, setAccounts] = React.useState<NewMediaConnectedAccount[]>([])
  const [platform, setPlatform] = useAtom(newMediaAccountPlatformAtom)
  const [displayName, setDisplayName] = React.useState('')
  const [douyinHandle, setDouyinHandle] = useAtom(douyinHandleAtom)
  const [notice, setNotice] = React.useState('')
  const [audit, setAudit] = React.useState<Record<string, NewMediaAccountAuditEntry[]>>({})
  const [wechat, setWechat] = React.useState<Record<string, { capabilities: WechatDirectCapabilityState[]; profile: WechatDirectAccountProfile | null }>>({})

  const refresh = React.useCallback(async () => {
    const next = await window.electronAPI.paa.newMedia.accounts.list()
    setAccounts(next)
    // 微信公众号账号额外读取能力协商结果与档案（只读，不含凭据）。
    const wechatAccounts = next.filter((account) => account.platform === 'wechat-official-account')
    const entries = await Promise.all(wechatAccounts.map(async (account) => [account.id, await window.electronAPI.paa.newMedia.accounts.getCapabilities(account.id)] as const))
    setWechat(Object.fromEntries(entries))
  }, [])
  React.useEffect(() => { void refresh() }, [refresh])

  const create = async (): Promise<void> => {
    if (!displayName.trim()) return
    try {
      await window.electronAPI.paa.newMedia.accounts.create({
        platform, displayName, ...(platform === 'douyin' && douyinHandle.trim() ? { douyinHandle } : {}),
      })
      setDisplayName('')
      setDouyinHandle('')
      setNotice(platform === 'douyin' ? '已登记抖音账号。可在「抖音」页安排该账号的作品。' : '账号占位已创建，尚未连接真实平台。')
      await refresh()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '账号保存失败')
    }
  }

  const beginAuthorization = async (account: NewMediaConnectedAccount): Promise<void> => {
    const result = await window.electronAPI.paa.newMedia.accounts.beginAuthorization(account.id)
    setNotice(result.description)
    await refresh()
  }

  const importDouyinAuthorization = async (accountId: string): Promise<void> => {
    try {
      const imported = await window.electronAPI.paa.newMedia.editorial.importDouyinAuthorization(accountId)
      if (imported) {
        setNotice('抖音已连接。可用能力以账号实际授权为准。')
        await refresh()
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '抖音授权导入失败')
    }
  }

  const showAudit = async (accountId: string): Promise<void> => {
    const entries = await window.electronAPI.paa.newMedia.accounts.audit(accountId)
    setAudit((current) => ({ ...current, [accountId]: entries }))
  }

  const updateDouyin = async (event: React.FormEvent<HTMLFormElement>, accountId: string): Promise<void> => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    try {
      await window.electronAPI.paa.newMedia.accounts.updateDouyin(accountId, {
        displayName: String(data.get('displayName') ?? ''),
        douyinHandle: String(data.get('handle') ?? '').trim() || undefined,
      })
      setNotice('已更新抖音账号档案。')
      await refresh()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '账号档案更新失败')
    }
  }

  return <div className="mx-auto max-w-5xl space-y-5">
    <section className="rounded-2xl bg-background p-4 shadow-sm">
      <h2 className="font-medium">账号连接模型</h2>
      <p className="mt-1 text-sm text-foreground/55">账号与授权边界在这里管理。公众号凭据由主进程读取并加密保存，连接成功后仍需平台实际授予相关接口权限。</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <select value={platform} onChange={(event) => setPlatform(event.target.value as NewMediaPlatform)} className="rounded-lg bg-muted px-3 py-2 text-sm">
          <option value="xiaohongshu">小红书</option><option value="wechat-official-account">微信公众号</option>
          <option value="douyin">抖音</option>
        </select>
        <input value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="账号备注名称" className="min-w-56 flex-1 rounded-lg bg-muted px-3 py-2 text-sm outline-none ring-primary/30 focus:ring-2" />
        {platform === 'douyin' && <input value={douyinHandle} onChange={(event) => setDouyinHandle(event.target.value)} placeholder="抖音号（可选）" maxLength={128} className="rounded-lg bg-muted px-3 py-2 text-sm" />}
        <button onClick={() => void create()} className="rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground">{platform === 'douyin' ? '登记抖音账号' : '添加账号占位'}</button>
      </div>
      {notice && <div className="mt-3 rounded-lg bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-300">{notice}</div>}
    </section>

    <section className="grid gap-3 md:grid-cols-2">
      {accounts.map((account) => <article key={account.id} className="rounded-2xl bg-background p-4 shadow-sm">
        <div className="flex items-start justify-between gap-3"><div><div className="font-medium">{account.displayName}</div><div className="mt-1 text-xs text-foreground/45">{PLATFORM_LABEL[account.platform]}{account.douyinHandle && ` · ${account.douyinHandle}`}</div></div><span className="rounded-full bg-muted px-2 py-1 text-xs">{account.platform === 'douyin' && account.status !== 'connected' ? '本地档案' : STATUS_LABEL[account.status]}</span></div>
        {(account.platform !== 'douyin' || account.status === 'connected') && <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-foreground/60">
          <span>本地草稿：{account.capabilities.localDraft ? '可用' : '不可用'}</span><span>真实发布：{account.capabilities.publish ? '可用' : '未开放'}</span>
          <span>互动读取：{account.capabilities.readEngagements ? '可用' : '未开放'}</span><span>凭据保护：{account.credentialProtection === 'none' ? '无凭据' : account.credentialProtection}</span>
        </div>}
        {account.platform === 'wechat-official-account' && <WechatConnectionGuide
          accountId={account.id}
          profile={wechat[account.id]?.profile ?? null}
          capabilities={wechat[account.id]?.capabilities ?? []}
          credentialProtection={account.credentialProtection}
          status={account.status}
          onRefresh={refresh}
        />}
        {account.platform === 'douyin' && <details className="mt-3 text-sm">
          <summary className="cursor-pointer font-medium">编辑抖音账号档案</summary>
          <form className="mt-2 grid gap-2" onSubmit={(event) => void updateDouyin(event, account.id)}>
            <label className="grid gap-1">备注名称<input name="displayName" required maxLength={200} defaultValue={account.displayName} className="rounded-lg bg-muted px-3 py-2" /></label>
            <label className="grid gap-1">抖音号（可选）<input name="handle" maxLength={128} defaultValue={account.douyinHandle} className="rounded-lg bg-muted px-3 py-2" /></label>
            <div><button className="rounded-lg bg-primary px-3 py-1.5 text-primary-foreground">保存账号档案</button></div>
          </form>
        </details>}
        <div className="mt-4 flex justify-end gap-2">
          <button onClick={() => void showAudit(account.id)} className="rounded-lg px-3 py-1.5 text-xs hover:bg-muted">查看审计</button>
          {account.platform === 'douyin' ? (
            <>
              <button title="从抖音开放平台授权流程取得含 client_key、refresh_token 的 JSON 文件" onClick={() => void importDouyinAuthorization(account.id)} className="rounded-lg bg-primary/10 px-3 py-1.5 text-xs text-primary">导入抖音开放平台授权</button>
              {account.status === 'connected' && <button onClick={async () => { await window.electronAPI.paa.newMedia.accounts.disconnect(account.id); await refresh() }} className="rounded-lg bg-muted px-3 py-1.5 text-xs">断开授权</button>}
              <button onClick={() => void window.electronAPI.openExternal(DOUYIN_CREATOR_CENTER_URL).catch(() => setNotice('无法打开抖音创作者中心。'))} className="rounded-lg bg-primary/10 px-3 py-1.5 text-xs text-primary">打开抖音创作者中心</button>
            </>
          ) : account.status === 'connected' || account.credentialProtection !== 'none' ? <button onClick={async () => { await window.electronAPI.paa.newMedia.accounts.disconnect(account.id); await refresh() }} className="rounded-lg bg-destructive/10 px-3 py-1.5 text-xs text-destructive">断开</button> : <button onClick={() => void beginAuthorization(account)} className="rounded-lg bg-primary/10 px-3 py-1.5 text-xs text-primary">开始授权</button>}
        </div>
        {audit[account.id] && <div className="mt-3 space-y-1 border-t border-border/40 pt-3">{(audit[account.id] ?? []).map((entry) => <div key={entry.id} className="text-xs text-foreground/55">{new Date(entry.createdAt).toLocaleString()} · {entry.detail}</div>)}</div>}
      </article>)}
      {accounts.length === 0 && <div className="col-span-full rounded-2xl bg-background p-8 text-center text-sm text-foreground/45 shadow-sm">尚未创建账号占位</div>}
    </section>
  </div>
}

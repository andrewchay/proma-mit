import { useEffect, useState, type FormEvent } from 'react'
import type { OwnerExternalObservation, OwnerExternalPlatform, OwnerExternalSourceInput, OwnerExternalSourcesView } from '@gravitas/shared'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

const platformLabel = { feishu: '飞书', dingtalk: '钉钉' }
const stateLabel = { queued: '待分析', waiting: '等待授权', unavailable: '已失效', processing: '分析中', reviewed: '已分析', failed: '分析失败' }

export function OwnerExternalSourcesPanel({ projectId }: { projectId: string }) {
  const api = window.electronAPI.paa.project
  const [view, setView] = useState<OwnerExternalSourcesView>()
  const [platform, setPlatform] = useState<OwnerExternalPlatform>('feishu')
  const [kind, setKind] = useState<'document' | 'chat'>('document')
  const [botId, setBotId] = useState('')
  const [url, setUrl] = useState('')
  const [chatId, setChatId] = useState('')
  const [senderId, setSenderId] = useState('')
  const [operatorId, setOperatorId] = useState('')
  const [observation, setObservation] = useState<OwnerExternalObservation | null>(null)
  const [webhook, setWebhook] = useState<{ url: string; token: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const bots = (view?.bots ?? []).filter(bot => bot.platform === platform)
  const selectedBotId = bots.some(bot => bot.id === botId) ? botId : bots[0]?.id ?? ''

  useEffect(() => {
    let current = true
    api.getOwnerExternalSources(projectId)
      .then(value => { if (current) setView(value) })
      .catch(reason => { if (current) setError(reason instanceof Error ? reason.message : String(reason)) })
    return () => { current = false }
  }, [api, projectId])

  async function update(action: () => Promise<unknown>) {
    setBusy(true)
    setError('')
    try {
      await action()
      setView(await api.getOwnerExternalSources(projectId))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  function add(event: FormEvent) {
    event.preventDefault()
    const target = kind === 'document' ? { kind, url: url.trim(), ...(platform === 'dingtalk' ? { operatorId: operatorId.trim() } : {}) } as const : { kind, chatId: chatId.trim(), senderId: senderId.trim() } as const
    const input: OwnerExternalSourceInput = { platform, botId: selectedBotId, ...target }
    void update(async () => {
      const id = await api.addOwnerExternalSource(projectId, input)
      setUrl('')
      setChatId('')
      setSenderId('')
      setOperatorId('')
      if (input.kind === 'document') await api.checkOwnerExternalDocument(projectId, id)
    })
  }

  return <div className="mx-auto max-w-3xl space-y-6">
    <form className="space-y-3 rounded-lg border p-4" onSubmit={add}>
      <h2 className="text-sm font-semibold">绑定 Owner 外部来源</h2>
      <fieldset className="space-y-3" disabled={busy}>
        <div className="flex flex-wrap gap-2 text-sm">
          <select aria-label="平台" className="rounded-md border bg-background px-2 py-1" value={platform} onChange={event => setPlatform(event.target.value as OwnerExternalPlatform)}>
            <option value="feishu">飞书</option>
            <option value="dingtalk">钉钉</option>
          </select>
          <select aria-label="来源类型" className="rounded-md border bg-background px-2 py-1" value={kind} onChange={event => setKind(event.target.value as typeof kind)}>
            <option value="document">文档</option>
            <option value="chat">项目消息</option>
          </select>
          <select aria-label="Bot" className="rounded-md border bg-background px-2 py-1" value={selectedBotId} onChange={event => setBotId(event.target.value)}>
            {!bots.length && <option value="">无已启用 Bot</option>}
            {bots.map(bot => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
          </select>
        </div>
        {kind === 'document' ? <>
          <Input aria-label="文档链接" placeholder={platform === 'feishu' ? '飞书新版文档或知识库文档链接' : '钉钉在线文档链接'} value={url} onChange={event => setUrl(event.target.value)} required />
          {platform === 'dingtalk' && <Input aria-label="操作人 Union ID" placeholder="有文档读取权限的钉钉用户 Union ID" value={operatorId} onChange={event => setOperatorId(event.target.value)} required />}
          <p className="text-xs text-muted-foreground">首次读取建立基线。后续检查只在正文变化后交给 Owner 分析。</p>
        </> : <>
          <Input aria-label="会话 ID" placeholder="会话 ID" value={chatId} onChange={event => setChatId(event.target.value)} required />
          <Input aria-label="发送者 ID" placeholder="发送者 ID" value={senderId} onChange={event => setSenderId(event.target.value)} required />
          <p className="text-xs text-muted-foreground">在会话向 Bot 发送 /owner-id 查看这两个 ID。绑定后发送「/owner 项目消息」。飞书群聊需要同时 @Bot。</p>
        </>}
        <Button type="submit" size="sm" disabled={!selectedBotId}>绑定来源</Button>
      </fieldset>
    </form>

    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {webhook && <section className="space-y-2 rounded-lg border p-3">
      <p className="text-sm">在自动化中向该地址发送 POST，将密钥作为 Bearer token 放入 Authorization 请求头。密钥只在生成时显示。</p>
      <Input aria-label="Webhook 地址" readOnly value={webhook.url} />
      <Input aria-label="Webhook 密钥" readOnly value={webhook.token} />
      <Button variant="ghost" size="sm" onClick={() => setWebhook(null)}>关闭</Button>
    </section>}
    {view?.sources.map(source => <div key={source.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-medium">{platformLabel[source.platform]} · {source.title ?? (source.kind === 'document' ? '文档' : '项目会话')}</p>
        <p className="break-all text-xs text-muted-foreground">{source.kind === 'document' ? source.url : source.chatId}</p>
        {source.checkedAt !== null && <p className="text-xs text-muted-foreground">上次检查 {new Date(source.checkedAt).toLocaleString()}</p>}
        {source.error && <p role="alert" className="text-xs text-destructive">{source.error}</p>}
      </div>
      <div className="flex gap-2">
        {source.kind === 'document' && <Button size="sm" variant="outline" disabled={busy} onClick={() => void update(() => api.checkOwnerExternalDocument(projectId, source.id))}>检查更新</Button>}
        {source.kind === 'document' && <>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void update(async () => setWebhook(await api.setOwnerDocumentWebhook(projectId, source.id, true)))}>
            {source.webhookEnabled ? '更换 Webhook 密钥' : '启用 Webhook'}
          </Button>
          {source.webhookEnabled && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void update(async () => setWebhook(await api.setOwnerDocumentWebhook(projectId, source.id, false)))}>关闭 Webhook</Button>}
        </>}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void update(async () => {
          await api.removeOwnerExternalSource(projectId, source.id)
          setWebhook(null)
        })}>解绑</Button>
      </div>
    </div>)}

    <section className="space-y-2">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">最近的外部事件</h2>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void update(async () => {})}>刷新</Button>
      </div>
      {view?.observations.length === 0 && <p className="text-sm text-muted-foreground">暂无事件。</p>}
      {view?.observations.map(item => <div key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-sm">
        <span className="min-w-0 flex-1 break-words">{item.label}</span>
        <span className="text-xs text-muted-foreground">{new Date(item.observedAt).toLocaleString()}</span>
        <span className="text-xs">{stateLabel[item.state]}</span>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void update(async () => {
          const detail = await api.getOwnerExternalObservation(projectId, item.id)
          if (!detail) throw new Error('外部事件已不可用')
          setObservation(detail)
        })}>查看证据</Button>
      </div>)}
      {observation && <div className="space-y-2 rounded-md border p-3 text-sm">
        <div className="flex items-center justify-between">
          <h3 className="font-medium">{observation.label}</h3>
          <Button size="sm" variant="ghost" onClick={() => setObservation(null)}>关闭证据</Button>
        </div>
        {observation.url && <p className="break-all text-xs text-muted-foreground">{observation.url}</p>}
        {observation.truncated && <p className="text-xs text-muted-foreground">变化超过摘录上限，请打开原文核对。</p>}
        {observation.previousText !== undefined && <div>
          <p className="text-xs font-medium">原摘录</p>
          <p className="whitespace-pre-wrap break-words text-xs">{observation.previousText || '（空）'}</p>
        </div>}
        <p className="text-xs font-medium">{observation.kind === 'document' ? '新摘录' : '收到的消息'}</p>
        <p className="whitespace-pre-wrap break-words text-xs">{observation.text || '（空）'}</p>
      </div>}
    </section>
  </div>
}

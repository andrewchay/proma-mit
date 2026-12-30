import { useEffect, useMemo } from 'react'
import { atom, useAtom, useSetAtom } from 'jotai'
import type { EditorialSeedanceBudgetMode, EditorialSeedanceBudgetStatus, EditorialVideoOption } from '@gravitas/shared'
import { settingsOpenAtom, settingsTabAtom } from '@/atoms/settings-tab'

const button = 'rounded-lg bg-muted px-3 py-2 text-sm disabled:opacity-45'
const field = 'mt-1 block w-full rounded-lg bg-muted px-3 py-2 text-sm'

function toFen(value: FormDataEntryValue | null): number {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return 0
  const [yuan, fen = ''] = text.split('.')
  return Number(yuan + fen.padEnd(2, '0'))
}

function budgetKey(option: EditorialVideoOption): string {
  return JSON.stringify([option.channelId, option.model])
}

export function SeedanceBudgetSettings({ options }: { options: EditorialVideoOption[] }) {
  const seedance = options.filter(option => option.engine === 'seedance' && option.channelId)
  const [selection, setSelection] = useAtom(useMemo(() => atom(''), []))
  const [budgetMode, setBudgetMode] = useAtom(useMemo(() => atom<EditorialSeedanceBudgetMode>('text'), []))
  const setSettingsTab = useSetAtom(settingsTabAtom)
  const openSettings = useSetAtom(settingsOpenAtom)
  const selected = seedance.find(option => budgetKey(option) === selection) ?? seedance[0]
  const frames = selected?.operations.includes('frames')
  const mode = frames ? budgetMode : 'text'

  return <section className="space-y-2 rounded-lg bg-muted/40 p-3 text-sm" aria-label="Seedance 视频设置">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="font-medium">Seedance 视频设置</h4>
      <button type="button" className={button} onClick={() => { setSettingsTab('channels'); openSettings(true) }}>
        {selected ? '管理视频渠道' : '配置火山方舟渠道'}
      </button>
    </div>
    {selected ? <>
      {seedance.length > 1 && <label className="block text-xs">
        Seedance 渠道
        <select aria-label="Seedance 渠道" className={field} value={budgetKey(selected)} onChange={event => setSelection(event.currentTarget.value)}>
          {seedance.map(option => <option key={budgetKey(option)} value={budgetKey(option)}>{option.label} · {option.model}</option>)}
        </select>
      </label>}
      {frames && <label className="block text-xs">
        生成方式
        <select className={field} value={mode} onChange={event => setBudgetMode(event.currentTarget.value === 'first-frame' ? 'first-frame' : 'text')}>
          <option value="text">文生视频</option>
          <option value="first-frame">首帧图生视频</option>
        </select>
      </label>}
      <BudgetForm key={JSON.stringify([selected.channelId, selected.channelUpdatedAt, selected.model, mode])} option={selected} mode={mode} />
    </> : <p className="text-xs text-muted-foreground">添加并启用带 Seedance 模型的火山方舟渠道后，即可配置生成预算。</p>}
  </section>
}

function BudgetForm({ option, mode }: { option: EditorialVideoOption; mode: EditorialSeedanceBudgetMode }) {
  const [state, setState] = useAtom(useMemo(() => atom({
    policy: null as EditorialSeedanceBudgetStatus | null, editing: false, busy: false, error: '',
  }), []))
  const api = window.electronAPI.paa.newMedia.editorial
  useEffect(() => {
    let active = true
    void api.getSeedanceBudget(option, mode === 'text' ? undefined : mode).then(policy => {
      if (active) setState({ policy, editing: policy.status !== 'ready', busy: false, error: '' })
    }).catch(() => {
      if (active) setState({ policy: null, editing: true, busy: false, error: '无法读取费用配置，请核对渠道后重试' })
    })
    return () => { active = false }
  }, [api, mode, option, setState])

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (state.busy) return
    const data = new FormData(event.currentTarget)
    const perShotFen = toFen(data.get('perShot'))
    const operationLimitFen = toFen(data.get('limit'))
    if (!Number.isSafeInteger(perShotFen) || !Number.isSafeInteger(operationLimitFen) || perShotFen <= 0 || operationLimitFen < perShotFen) {
      setState(current => ({ ...current, error: '单作业上限至少应覆盖一个镜头，金额最多保留两位小数' }))
      return
    }
    setState(current => ({ ...current, busy: true, error: '' }))
    try {
      const policy = await api.saveSeedanceBudget(option, { perShotFen, operationLimitFen }, mode === 'text' ? undefined : mode)
      setState({ policy, editing: false, busy: false, error: '' })
    } catch (error) {
      setState(current => ({ ...current, busy: false, error: error instanceof Error ? error.message : '无法保存费用配置' }))
    }
  }

  const ready = state.policy?.status === 'ready' ? state.policy : undefined
  return <>
    {ready && <div className="flex flex-wrap items-center gap-2 text-xs">
      <p role="status">每镜头预留 ¥{(ready.perShotFen / 100).toFixed(2)} · 单作业上限 ¥{(ready.operationLimitFen / 100).toFixed(2)} · {new Date(ready.expiresAt).toLocaleString()} 到期</p>
      {!state.editing && <button type="button" className={button} onClick={() => setState(current => ({ ...current, editing: true }))}>修改费用配置</button>}
    </div>}
    {state.editing && <form className="grid gap-2 sm:grid-cols-2" onSubmit={event => void save(event)}>
      {state.policy?.status === 'needs-review' && <p className="text-xs sm:col-span-2">现有配置已过期或与当前渠道不匹配，请重新核对。</p>}
      <label className="text-xs">每镜头估算（人民币元）
        <input className={field} name="perShot" type="number" min="0.01" step="0.01" required disabled={state.busy} defaultValue={ready ? ready.perShotFen / 100 : undefined} />
      </label>
      <label className="text-xs">单作业预算上限（人民币元）
        <input className={field} name="limit" type="number" min="0.01" step="0.01" required disabled={state.busy} defaultValue={ready ? ready.operationLimitFen / 100 : undefined} />
      </label>
      <p className="text-xs text-muted-foreground sm:col-span-2">按方舟账户费率填写，费用配置有效期 24 小时。提交前仍需确认外发与本次占额。</p>
      <button className={button} disabled={state.busy}>保存 Seedance 费用配置</button>
    </form>}
    {state.error && <p role="alert" className="text-xs text-destructive">{state.error}</p>}
  </>
}

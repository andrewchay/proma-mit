import type { Batch, Plan } from './plan'
import type { Receipt } from './rehearse'

const el = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T
const button = (id: string) => el<HTMLButtonElement>(id)
const input = (id: string) => el<HTMLInputElement>(id)
const node = (tag: string, text: string, css = '') => {
  const n = document.createElement(tag)
  n.textContent = text
  n.className = css
  return n
}
const { plan, results }: { plan: Plan; results: Receipt[] } = JSON.parse(
  el('snapshot').textContent!,
)
const groups = plan.batches.filter((b) => !b.excluded)
const projects = [...new Set(groups.map((b) => b.title))]
const checks: HTMLInputElement[] = []
const source = el<HTMLSelectElement>('source')
const stage = el<HTMLSelectElement>('stage')
const dialog = el<HTMLDialogElement>('dialog')
const candidates = (b: Batch) => b.entries.filter((e) => e.state === '候选')
const label = (b: Batch) => (b.legacy ? '旧版 ' : '现版 ') + b.name
const selected = () => groups.filter((_, i) => checks[i]!.checked)
const mask = () => checks.reduce((n, c, i) => n + (c.checked ? 2 ** i : 0), 0)
const receipt = () => results[mask()]!
const formatCount = (n: number) => n.toLocaleString('en-US')
const all = plan.batches.flatMap((b) => b.entries)
let confirmed: { key: string; at: string } | undefined
let reviewing = ''
for (const [name, count] of [
  ['试点记录', all.length],
  ['可以演练', all.filter((e) => e.state === '候选').length],
  ['已有归属', all.filter((e) => e.state === '保留').length],
  ['暂缓处理', all.filter((e) => e.state === '待核').length],
] as const) {
  const tile = node('span', name)
  tile.append(node('b', formatCount(count)))
  el('stats').append(tile)
}
el('hashes').textContent =
  'M01 ' + plan.sourceHash + '  /  M02 ' + plan.fingerprint
for (const title of projects) {
  const box = node('div', '', 'group')
  box.append(node('h3', title))
  for (const b of plan.batches.filter((b) => b.title === title)) {
    source.add(new Option(label(b), b.source))
    if (b.excluded) {
      box.append(
        node(
          'p',
          label(b) +
            ' · ' +
            b.entries.length +
            ' 条隔离。' +
            b.basis +
            '，不并入此项目。',
          'warning',
        ),
      )
      continue
    }
    const card = node('label', '', 'choice')
    const check = document.createElement('input')
    check.type = 'checkbox'
    check.autocomplete = 'off'
    check.checked = false
    check.disabled = candidates(b).length === 0
    check.onchange = refresh
    checks.push(check)
    const heading = node('span', label(b) + ' → ' + title)
    const kept = b.entries.filter((e) => e.state === '保留').length
    const held = b.entries.filter((e) => e.state === '待核').length
    heading.append(
      node(
        'small',
        b.basis +
          ' · ' +
          b.entries.length +
          ' 条中保留 ' +
          kept +
          '，待核 ' +
          held,
      ),
    )
    card.append(
      check,
      heading,
      node('span', candidates(b).length + ' 条', 'qty'),
    )
    box.append(card)
    if (!b.legacy && b.needsBinding)
      box.append(
        node(
          'p',
          '当前授权给“' +
            b.bindings.join('、') +
            '”。选择本组任一来源将模拟新增同名项目绑定，原授权保留。',
          'warning',
        ),
      )
  }
  el('groups').append(box)
}
function showRows() {
  const q = input('search').value.trim().toLowerCase()
  const active = selected()
  const rows = document.createDocumentFragment()
  let n = 0
  for (const b of plan.batches) {
    if (source.value && source.value !== b.source) continue
    for (const e of b.entries) {
      const status = e.state === '候选' && active.includes(b) ? '已选' : e.state
      if (stage.value && stage.value !== status && stage.value !== e.state)
        continue
      if (
        q &&
        ![e.id, e.root, e.reason, b.name, b.title].some((v) =>
          v.toLowerCase().includes(q),
        )
      )
        continue
      const tr = node('tr', '', status === '待核' ? 'held' : '')
      for (const [i, t] of [
        status,
        label(b),
        b.excluded ? '隔离保留' : b.title,
        e.reason,
        e.id,
        e.root === e.id ? '本条' : e.root,
      ].entries()) {
        const cell = node('td', '', i >= 3 ? 'wide' : '')
        cell.append(node(i >= 4 ? 'code' : 'span', t))
        tr.append(cell)
      }
      rows.append(tr)
      n++
    }
  }
  el('rows').replaceChildren(rows)
  el('count').textContent = n + ' / ' + all.length + ' 条'
}
function refresh() {
  confirmed = undefined
  el('error').textContent = ''
  const active = selected(),
    r = receipt()
  button('confirm').disabled = !active.length
  button('save').disabled = true
  el('state').textContent = active.length ? '待确认' : '尚未选择'
  el('sub').textContent =
    '已选 ' + active.length + ' 组 · 以下为对应组合的实测结果'
  const bill = el('bill')
  bill.replaceChildren()
  function line(values: string[]) {
    const row = node('div', '', 'bill')
    row.append(...values.map((v) => node('span', v)))
    bill.append(row)
  }
  line(['指标', '原始', '演练后', '回滚后'])
  for (const [i, name] of [
    ...projects,
    '现版会话总数',
    '有效归属总数',
    '正式绑定数',
    '旧版索引数',
  ].entries()) {
    line([
      name,
      ...[r.before, r.after, r.restored].map((v) =>
        formatCount(
          [...v.perProject, v.current, v.assigned, v.bindings, v.legacy][i]!,
        ),
      ),
    ])
  }
  el('impact').textContent =
    '补归属 ' +
    r.updated +
    ' 条，导入旧记录 ' +
    r.imported +
    ' 条。重复执行写入 ' +
    r.replayWrites +
    ' 条。中断恢复、重开对账与回滚均通过。'
  el('binding').textContent =
    r.after.bindings > r.before.bindings
      ? '副本新增 1 条授权关系，原绑定全部保留。'
      : '本组合不增加授权关系。'
  el('proof').replaceChildren()
  for (const [k, v] of [
    ['演练前', r.hashes.before],
    ['演练后', r.hashes.after],
    ['回滚后', r.hashes.restored],
    ['组合指纹', r.fingerprint],
  ] as const)
    el('proof').append(node('p', k, 'note'), node('code', v))
  showRows()
}
function choose(ids: string[]) {
  checks.forEach((c, i) => {
    c.checked = !c.disabled && ids.includes(groups[i]!.source)
  })
  refresh()
}
function updateAccept() {
  button('accept').disabled =
    !input('scope').checked || (!el('extra').hidden && !input('grant').checked)
}
button('confirm').onclick = () => {
  const r = receipt()
  reviewing = r.fingerprint
  const sum = el('summary')
  sum.replaceChildren()
  for (const b of selected())
    sum.append(
      node(
        'p',
        label(b) + ' → ' + b.title + ' · ' + candidates(b).length + ' 条',
      ),
    )
  sum.append(
    node(
      'p',
      '本次合计 ' +
        (r.updated + r.imported) +
        ' 条。原有归属不变，待核记录不参与。',
      'summary',
    ),
  )
  el('extra').hidden = r.after.bindings === r.before.bindings
  el('extra').style.display = el('extra').hidden ? 'none' : 'flex'
  el('notice').textContent =
    '我已核对新增的模拟绑定 ' +
    [
      ...new Set(
        selected()
          .filter((b) => b.needsBinding)
          .map((b) => b.environment + ' → ' + b.title),
      ),
    ].join('、') +
    '，保留原授权。'
  input('grant').checked = input('scope').checked = false
  updateAccept()
  dialog.showModal()
}
input('scope').onchange = input('grant').onchange = updateAccept
button('cancel').onclick = () => dialog.close()
function exportMappings(sourceGroups: Batch[]) {
  return sourceGroups.map((b) => ({
    source: b.source,
    legacy: b.legacy,
    workspace: b.workspace,
    project: b.target,
    simulateNewBinding: b.needsBinding,
    sessions: candidates(b).map((e) => e.id),
  }))
}
function download() {
  const r = receipt()
  if (!confirmed || r.fingerprint !== confirmed.key || !selected().length)
    return
  const result = {
    version: 1,
    scope: 'rehearsal-only',
    productionAuthorized: false,
    plan: plan.fingerprint,
    sourceHash: plan.sourceHash,
    confirmedAt: confirmed.at,
    receipt: r,
    mappings: exportMappings(selected()),
  }
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = 'Gravitas-M02-' + r.fingerprint.slice(0, 10) + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 3000)
}
button('accept').onclick = () => {
  updateAccept()
  if (button('accept').disabled || receipt().fingerprint !== reviewing) return
  confirmed = { key: reviewing, at: new Date().toISOString() }
  dialog.close()
  el('state').textContent = '本页已确认'
  button('save').disabled = false
  download()
}
button('save').onclick = download
button('load').onclick = () => input('file').click()
input('file').onchange = async () => {
  const f = input('file').files?.[0]
  input('file').value = ''
  if (!f) return
  try {
    if (f.size > 300000) throw Error()
    const obj = JSON.parse(await f.text())
    const r = results.find((r) => r.fingerprint === obj.receipt?.fingerprint)
    if (
      !r ||
      !r.ids.length ||
      obj.version !== 1 ||
      obj.scope !== 'rehearsal-only' ||
      obj.productionAuthorized !== false ||
      obj.plan !== plan.fingerprint ||
      obj.sourceHash !== plan.sourceHash ||
      JSON.stringify(r) !== JSON.stringify(obj.receipt)
    )
      throw Error()
    const mappings = exportMappings(
      groups.filter((b) => r.ids.includes(b.source)),
    )
    if (JSON.stringify(mappings) !== JSON.stringify(obj.mappings)) throw Error()
    choose(r.ids)
  } catch {
    choose([])
    el('error').textContent = '确认单与本次快照或映射不一致。已清空选择。'
  }
}
button('reset').onclick = () => choose([])
button('demo').onclick = () => choose(groups.map((b) => b.source))
el('inspect').onclick = () => {
  stage.value = '待核'
  source.value = ''
  input('search').value = ''
  showRows()
}
input('search').oninput = showRows
stage.onchange = source.onchange = showRows
refresh()

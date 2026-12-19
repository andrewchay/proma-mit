import { readFileSync } from 'node:fs'
import { blocks, esc, model } from './components.js'
import { defaults, preferences } from './design.js'
import { inspectHtml } from '../check.js'

const read = name => readFileSync(import.meta.dir+'/'+name,'utf8')
const css = read('layout.css')
const runtime = read('runtime.js')
const text = s=>typeof s==='string' && s.trim().length>0
const list = a=>Array.isArray(a) && a.length>0
export function validate(spec) {
  const {version,mode,title,source,unit,periods,rows,pages}=spec
  if (version!==2 || !['workspace','interactive','document','presentation'].includes(mode)) throw Error('契约版本或模式错误')
  if (![title,source,unit].every(text) || !list(periods) || periods.length<2 || !periods.every(text)) throw Error('需要标题、来源、可累加单位和至少两期')
  if (!list(rows) || rows.some(r=>![r.label,r.group,r.note].every(text) || !list(r.values) || r.values.length!==periods.length || !r.values.every(n=>Number.isSafeInteger(n)&&n>=0))) throw Error('明细字段缺失或非负整数计数与期数不匹配')
  if (!Number.isSafeInteger(rows.reduce((s,r)=>r.values.reduce((a,b)=>a+b,s),0))) throw Error('累计数超出安全范围')
  if (!list(pages) || pages.some(p=>!text(p.title)||!list(p.blocks)||!p.blocks.every(k=>text(k)&&Object.hasOwn(blocks,k)))) throw Error('页面缺失或组件未知')
  for (const keys of [periods,rows.map(r=>r.label),pages.map(p=>p.title),...pages.map(p=>p.blocks)]) {
    if (new Set(keys).size!==keys.length) throw Error('名称或组件重复')
  }
}
function assemble(spec,tokens) {
  const groups=[...new Set(spec.rows.map(r=>r.group))]
  const scopes=[model(spec,spec.rows),...groups.map(g=>model(spec,spec.rows.filter(r=>r.group===g)))]
  const names=spec.pages.map(p=>p.title)
  const buttons=(items,key)=>items.map((v,i)=>`<button data-${key}="${i}">${esc(v)}</button>`).join('')
  const pages=spec.pages.map((page,i)=>{
    const content=scopes.map((m,j)=>{
      const cards=page.blocks.map(k=>`<article class="${k}">${blocks[k](m)}</article>`).join('')
      return `<div data-scope="${j}" ${j?'hidden':''}><div class="grid">${cards}</div></div>`
    }).join('')
    return `<section data-page="${i}" data-title="${esc(page.title)}"><h2>${esc(page.title)}</h2>${content}</section>`
  }).join('')
  const details=spec.rows.map((r,i)=>`<div data-detail="${i}" data-group="${groups.indexOf(r.group)+1}"><h2>${esc(r.label)}</h2><p>${esc(r.note)}</p><ol>${r.values.map((n,j)=>'<li>'+esc(spec.periods[j])+' · '+n+esc(spec.unit)+'</li>').join('')}</ol></div>`).join('')
  const variables=Object.entries(tokens).map(([k,v])=>'--'+k+':'+v).join(';')
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(spec.title)}</title><style>:root{${variables}}
${css}</style></head>
<body class="${spec.mode}">
<aside><nav aria-label="视图">${buttons(names,'go')}</nav><output aria-live="polite"></output></aside>
<main><header><h1>${esc(spec.title)}</h1><small>${esc(spec.source)}</small></header>
<nav class="filters" aria-label="分类">${buttons(['全部',...groups],'filter')}</nav>
${pages}</main>
<dialog aria-label="项目详情">${details}<button data-close>关闭详情</button></dialog>
<script>${runtime}</script></body></html>`
}
export function build(spec, prefs={}) {
  validate(spec)
  const tokens={...defaults,...preferences(prefs).tokens,...preferences(spec).tokens}
  const html=assemble(spec,tokens)
  const errors=inspectHtml(html)
  if (errors.length) throw Error(errors.join('、'))
  return {html,tokens}
}

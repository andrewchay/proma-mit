export const esc = value => Bun.escapeHTML(String(value))
const number = value => value.toLocaleString('zh-CN')
const colors = ['blue','green','violet','amber','cyan','rose']
const paint = i => 'var(--'+colors[i%colors.length]+')'
const sum = values => values.reduce((a,b)=>a+b,0)
export function model(spec, rows) {
  const items = rows.map(row=>({...row, index:spec.rows.indexOf(row), total:sum(row.values)}))
  const series = spec.periods.map((_,i)=>sum(items.map(row=>row.values[i])))
  return {...spec,items,series,total:sum(series),unit:esc(spec.unit)}
}
function select(row, label=esc(row.label)) {
  return `<button type="button" data-pick="${row.index}" style="--dot:${paint(row.index)}">${label}</button>`
}
const svg = (w,h,label,body) => `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}">${body}</svg>`
function kpi({total,items,series,unit,periods}) {
  const cards = [['累计',number(total)+unit],['项目数',items.length],[esc(periods.at(-1)),number(series.at(-1))+unit]]
  return cards.map(([title,value])=>`<div><small>${title}</small><strong>${value}</strong></div>`).join('')
}
function compass({total,items,unit}) {
  let offset=0
  const parts = items.map(row=>{
    const share=total ? 100*row.total/total : 0
    const part=`<circle cx="120" cy="120" r="90" pathLength="100" stroke="${paint(row.index)}" stroke-dasharray="${share} ${100-share}" stroke-dashoffset="${-offset}" data-pick="${row.index}"><title>${esc(row.label)} · ${number(row.total)}${unit}</title></circle>`
    offset+=share
    return part
  })
  const ring = svg(240,240,'累计构成，明细见图例',`<g transform="rotate(-90 120 120)" fill="none" stroke-width="26"><circle cx="120" cy="120" r="112" stroke="#c1cee5" stroke-width="7" stroke-dasharray="1 6"/>${parts.join('')}</g>`)
  return `<h2>累计构成</h2><div class="ring">${ring}<b>${number(total)}<small>${unit}</small></b></div><div class="legend">${items.map(r=>select(r,esc(r.label)+' · '+number(r.total))).join('')}</div>`
}
function interval(series,periods,unit) {
  const options=periods.map((name,i)=>'<option value="'+i+'">'+esc(name)+'</option>').join('')
  return `<fieldset data-range hidden data-values="${series.join(',')}" data-unit="${unit}">
    <legend>区间合计</legend>
    <label>从 <select>${options}</select></label>
    <label>到 <select>${options}</select></label>
    <output aria-live="polite"></output>
  </fieldset>`
}
function trend({series,periods,unit}) {
  const max=Math.max(1,...series)
  const points=series.map((v,i)=>[20+320*i/(series.length-1),165-136*v/max])
  const ticks=[0,.5,1].map(k=>`<path d="M20 ${165-136*k}h320" stroke="#ccd6eb" stroke-dasharray="3 4"/>`).join('')
  const dots=points.map(([x,y],i)=>`<circle cx="${x}" cy="${y}" r="5" stroke="white" stroke-width="2" fill="var(--blue)"><title>${esc(periods[i])} · ${number(series[i])}</title></circle>`).join('')
  const line=svg(360,190,'各期总量，纵轴从 0 到 '+max,ticks+`<polygon points="20,165 ${points.join(' ')} 340,165" fill="var(--blue)" opacity=".12"/><polyline points="${points.join(' ')}" stroke="var(--blue)" stroke-width="3" fill="none"/>`+dots)
  return `<h2>分期变化 · ${unit}</h2>${line}<small>纵轴 0 – ${number(max)}</small><div class="legend">${series.map((v,i)=>`<span>${esc(periods[i])} <b>${number(v)}</b></span>`).join('')}</div>${interval(series,periods,unit)}`
}
function table({items,periods,unit}, heat=false) {
  const max=Math.max(1,...items.map(r=>Math.max(...r.values)))
  const body=items.map(r=>`<tr><th scope="row">${select(r)}</th>${r.values.map(v=>`<td style="background:rgba(95,131,227,${heat ? .35*v/max : 0})">${number(v)}</td>`).join('')}<td>${number(r.total)}</td></tr>`).join('')
  return `<h2>${heat?'分期热力矩阵':'明细'} · ${unit}</h2><div class="scroll" tabindex="0"><table><thead><tr><th>项目</th>${periods.map(p=>'<th>'+esc(p)+'</th>').join('')}<th>累计</th></tr></thead><tbody>${body}</tbody></table></div>`
}
function bars({items,unit}) {
  const max=Math.max(1,...items.map(r=>r.total))
  return '<h2>累计排名</h2>'+items.toSorted((a,b)=>b.total-a.total).map(r=>`<div class="bar">${select(r)}<b>${number(r.total)}${unit}</b><meter min="0" max="${max}" value="${r.total}" aria-label="${esc(r.label)}"></meter></div>`).join('')
}
function timeline({periods,series,unit}) {
  return '<h2>逐期变化</h2><ol>'+series.map((v,i)=>{
    const diff=v-series[i-1]
    return `<li>${esc(periods[i])}　<b>${number(v)}${unit}</b>　${i?'较上期 '+(diff>0?'+':'')+number(diff):'起点'}</li>`
  }).join('')+'</ol>'
}
export const blocks = {kpi,compass,trend,table,matrix:m=>table(m,true),bars,timeline,scatter,flow}

// 每个项目流向各期，线宽与该项计数严格成比例。
function flow({items,series,total,periods,unit}) {
  if (!total) return '<h2>项目与分期</h2><p>所有计数为零，无流量。</p>'
  const height=240+Math.max(items.length,series.length)*12
  const scale=220/total
  let left=8, right=8
  const targets=series.map(n=>{const start=right; right+=12+n*scale;return start})
  const paths=[]
  for (const row of items) {
    row.values.forEach((v,i)=>{
      const size=v*scale
      if (size) paths.push(`<path d="M10 ${left+size/2} C160 ${left+size/2} 160 ${targets[i]+size/2} 310 ${targets[i]+size/2}" stroke="${paint(row.index)}" stroke-width="${size}" data-pick="${row.index}"><title>${esc(row.label)} → ${esc(periods[i])} · ${v}${unit}</title></path>`)
      left+=size
      targets[i]+=size
    })
    left+=12
  }
  return '<h2>项目 → 分期</h2>'+svg(320,height,'按明细表顺序从上至下，线宽表示计数','<g fill="none" opacity=".72">'+paths.join('')+'</g>')+
    '<div class="legend">'+items.map(r=>select(r)).join('')+'</div><p>右侧从上至下 · '+periods.map(esc).join('、')+'</p>'
}
function scatter({items,periods,unit}) {
  const max=Math.max(1,...items.flatMap(r=>[r.values[0],r.values.at(-1)]))
  const points=items.map(r=>`<circle data-pick="${r.index}" cx="${18+260*r.values[0]/max}" cy="${280-260*r.values.at(-1)/max}" r="7" fill="${paint(r.index)}"><title>${esc(r.label)} · ${r.values[0]} → ${r.values.at(-1)}</title></circle>`)
  return '<h2>首末期对照</h2>'+svg(300,300,'虚线上方表示增长','<path d="M18 20V280H278 M18 280L278 20" stroke="#6b7d99" fill="none" stroke-dasharray="4 3"/>'+points.join(''))+
    `<p>横轴 ${esc(periods[0])}，纵轴 ${esc(periods.at(-1))}。两轴均为 0 – ${max}${unit}。</p><div class="legend">${items.map(r=>select(r)).join('')}</div>`
}

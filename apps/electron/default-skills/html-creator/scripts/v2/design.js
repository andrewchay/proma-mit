// 从两个参考设计归纳的基础值。仅允许可验证的样式值流入内联 CSS。
export const defaults = {
  bg:'#edf1f9', ink:'#24304a', blue:'#5f83e3', violet:'#8b7ce8',
  green:'#34b98c', amber:'#eba23d', rose:'#e2688f', cyan:'#3fa9c9',
  glass:'rgba(255,255,255,.58)', radius:'22px', sidebar:'208px',
  blur:'20px', gap:'20px', font:'system-ui', number:'system-ui'
}
const color = /^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i
function accepts(key, value) {
  if (typeof value !== 'string' || !Object.hasOwn(defaults,key)) return false
  if (['radius','sidebar','blur','gap'].includes(key)) {
    return /^\d{1,3}px$/.test(value) && (key==='sidebar' ? parseInt(value)>=140 && parseInt(value)<=300 : parseInt(value)<=40)
  }
  if (key === 'font' || key === 'number') return ['system-ui','serif','sans-serif','monospace'].includes(value)
  return color.test(value) || key==='glass' && /^rgba\(255,\s*255,\s*255,\s*(?:0?\.\d+|1)\)$/.test(value)
}
export function preferences(input) {
  const tokens = {}
  for (const [key,value] of Object.entries(input.tokens ?? {})) {
    if (!accepts(key,value)) throw Error('无效设计参数：'+key)
    tokens[key]=value
  }
  return {tokens}
}
export function extract(source) {
  const nested = source.match(/const\s+screens\s*=\s*(\{.*\});\s*$/m)
  if (nested) {
    try { source = Object.values(JSON.parse(nested[1])).filter(v=>typeof v==='string').join('\n') }
    catch { throw Error('内嵌页面不是有效 JSON，未执行脚本') }
  }
  const tokens = {}
  for (const [,css] of source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    for (const [,name,raw] of css.matchAll(/--([\w-]+)\s*:\s*([^;}]+)/g)) {
      const key = name==='text'?'ink':name==='blur-card'?'blur':name
      const value = key==='blur' ? raw.match(/\d+px/)?.[0] : raw.trim()
      if (accepts(key,value)) tokens[key] ??= value
    }
  }
  const signals = {
    sidebar:/sidebar|<aside/i, glass:/backdrop-filter|--glass/, compass:/compass/i,
    matrix:/matrix|heatmap/i, timeline:/timeline|gantt/i, dialog:/<dialog|openDialog/,
    routing:/hashchange|switchView/, linked:/selectCat|updateLegend|setCovFilter/,
    motion:/prefers-reduced-motion/, references:/queueReference|queuedReferences/
  }
  return {tokens,features:Object.keys(signals).filter(key=>signals[key].test(source))}
}

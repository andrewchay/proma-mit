import { test, expect } from 'bun:test'
import { build, validate } from './v2/build.js'
import { extract, preferences } from './v2/design.js'
import { inspectHtml } from './check.js'
const sample = await Bun.file(import.meta.dir+'/../examples/workspace.json').json()

test('同一契约生成同一页面，四种交付模式保留静态数据', () => {
  for (const mode of ['workspace','document','presentation','interactive']) {
    const input = {...sample, mode}
    const {html} = build(input)
    expect(build(input).html).toBe(html)
    expect(inspectHtml(html)).toEqual([])
    expect(html.split('<script>')[0]).toContain(sample.rows[0].label)
  }
})
test('无效数据、未知组件与敏感信息阻止交付', () => {
  for (const change of [{rows:[]},{pages:[sample.pages[0],sample.pages[0]]},{rows:[{...sample.rows[0],values:[-1]}]},{title:'API_KEY = "synthetic-credential-12345"' }]) {
    expect(()=>build({...sample,...change})).toThrow()
  }
  expect(()=>validate({...sample,pages:[{title:'x',blocks:['raw']}]})).toThrow()
})
test('只从参考页提取允许的设计值，支持嵌套 screens', () => {
  const source = '<style>:root{--bg:#edf1f9;--radius:22px;--blue:url(evil);--glass:rgba(255,255,255,.58)}</style><script>throw Error("业务数据")</script>'
  const ref = extract('const screens='+JSON.stringify({overview:source})+';')
  expect(ref.tokens.bg).toBe('#edf1f9')
  expect(ref.tokens.radius).toBe('22px')
  expect(JSON.stringify(ref)).not.toMatch(/evil|业务数据/)
  expect(preferences({...ref,rows:sample.rows})).toEqual({tokens:ref.tokens})
})

import { verify } from './v2/verify.js'
import { model } from './v2/components.js'
import { runInNewContext } from 'node:vm'
test('自动修复只改布局，失败重试有上限，视觉差异不自动覆盖', async()=>{
  const {html}=build(sample)
  let calls=0
  const repaired=await verify(html,{},async()=>++calls<3?['375px 页面横向溢出']:[])
  expect(calls).toBe(3)
  expect(repaired.html.split('</style>')[1]).toBe(html.split('</style>')[1])
  await expect(verify(html,{},async()=>['视觉基准不一致'])).rejects.toThrow('视觉基准')
  await expect(verify(html,{},async()=>['图形超出容器'])).rejects.toThrow('图形')
})
test('总量与分期一致，空计数无非法坐标，输入不能注入标签或样式',()=>{
  const activity=model(sample,sample.rows.slice(-2))
  expect(activity.series).toEqual([180,240,280,390])
  expect(activity.total).toBe(1090)
  const {html}=build({...sample,title:'</title><script>alert(1)</script>', rows:sample.rows.map(r=>({...r,values:[0,0,0,0]}))})
  expect(html).not.toMatch(/NaN|Infinity|<script>alert/)
  expect(()=>build({...sample,tokens:{bg:'url(x)'}})).toThrow()
})
test('工作台点击、下钻、取消、历史与无效位置回退使用同一状态',()=>{
  const callbacks={}
  const nodes={}
  const {html}=build(sample)
  for(const key of ['go','filter','scope','detail','page']){
    const matches=html.matchAll(new RegExp('<[^>]+data-'+key+'="([0-9]+)"[^>]*>','g'))
    nodes['[data-'+key+']']=[...matches].map(([tag,value])=>({
      dataset:{[key]:value,group:tag.match(/data-group="(\d+)"/)?.[1]},
      setAttribute(k,v){this[k]=v}
    }))
  }
  const fields=[{},{}]
  const dots=[{style:{}},{style:{}},{style:{}}]
  const output={}
  const listen=(name,fn)=>callbacks[name]=fn
  fields[0].selectedIndex=0
  nodes['[data-range]']=[{
    dataset:{values:'2,3,4',unit:'次'},querySelectorAll:()=>fields,
    closest:()=>({querySelectorAll:()=>dots}),querySelector:()=>output,addEventListener:listen
  }]
  const dialog={addEventListener:listen,showModal(){this.open=true},close(){this.open=false}}
  const location={hash:''}
  const document={
    documentElement:{classList:{add(){}}},body:{classList:{contains:()=>false}},
    querySelectorAll:key=>nodes[key],querySelector:key=>key==='dialog'?dialog:{},addEventListener:listen
  }
  runInNewContext(html.split('<script>')[1].split('</script>')[0],{document,window:{addEventListener:listen},location})
  function click(dataset){
    const target={dataset,closest:key=>key==='[data-page]'?null:target,hasAttribute:()=>false}
    Object.defineProperty(location,'hash',{configurable:true,get:()=>location.value??'',set:v=>location.value='#'+v})
    callbacks.click({target})
  }
  expect(output.textContent).toBe('9次')
  fields[1].selectedIndex=1
  callbacks.change({target:fields[1]})
  expect(output.textContent).toBe('5次')
  expect(dots[2].style.opacity).toBe('.2')
  click({go:'1'})
  click({filter:'3'})
  expect(nodes['[data-page]'].map(e=>e.hidden)).toEqual([true,false,true])
  expect(nodes['[data-scope]'].filter(e=>!e.hidden).every(e=>e.dataset.scope==='3')).toBe(true)
  click({pick:'4'})
  expect(dialog.open).toBe(true)
  const saved=location.hash
  callbacks.cancel({preventDefault(){}})
  expect(dialog.open).toBe(false)
  location.value=saved
  callbacks.hashchange()
  expect(nodes['[data-detail]'][4].hidden).toBe(false)
  location.value='#99/3/1'
  callbacks.hashchange()
  expect(dialog.open).toBe(false)
  expect(nodes['[data-page]'][0].hidden).toBe(false)
})

test('仓库演示始终能由合成契约逐字节复现', async()=>{
  const demo=await Bun.file(import.meta.dir+'/../examples/Frosted-Analytics.html').text()
  expect(build(sample).html===demo).toBe(true)
  expect(build(sample,preferences(extract(demo))).html===demo).toBe(true)
})

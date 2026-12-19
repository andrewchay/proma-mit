// 仅用数字索引保存浏览位置，不在 URL 或浏览器存储中写入原始数据。
const all = selector => [...document.querySelectorAll(selector)]
const pages = all('[data-page]')
const filters = all('[data-filter]')
const details = all('[data-detail]')
const dialog = document.querySelector('dialog')
const valid = (n,items) => Number.isInteger(n) && n>=0 && n<items.length
function readState() {
  const [page,filter,pick] = location.hash.slice(1).split('/').map(Number)
  const group = valid(filter,filters) ? filter : 0
  const allowed = valid(pick,details) && (!group || Number(details[pick].dataset.group)===group)
  return [valid(page,pages)?page:0,group,allowed?pick:-1]
}
function render() {
  const [page,filter,pick] = readState()
  const continuous=document.body.classList.contains('document') || (document.body.classList.contains('presentation') && innerWidth<760)
  pages.forEach((node,i)=>node.hidden=!continuous && i!==page)
  all('[data-scope]').forEach(node=>node.hidden=Number(node.dataset.scope)!==filter)
  for (const [buttons,active] of [[filters,filter],[all('[data-go]'),page]]) {
    buttons.forEach((btn,i)=>btn.setAttribute('aria-pressed',String(i===active)))
  }
  details.forEach((node,i)=>node.hidden=i!==pick)
  if (pick>=0 && !dialog.open) dialog.showModal()
  if (pick<0 && dialog.open) dialog.close()
  document.querySelector('output').textContent=pages[page].dataset.title+' · '+filters[filter].textContent
}
function route(page,group,pick=-1) {
  location.hash=[page,group,pick].join('/')
  render()
}
document.addEventListener('click',event=>{
  const el=event.target.closest('[data-go],[data-filter],[data-pick],[data-close]')
  if (!el) return
  const [page,group]=readState()
  const target=Number(el.dataset.go??el.closest('[data-page]')?.dataset.page??page)
  route(target, Number(el.dataset.filter??group),Number(el.dataset.pick??-1))
  if (el.hasAttribute('data-go') && pages.filter(p=>!p.hidden).length>1) pages[target].scrollIntoView()
})
dialog.addEventListener('cancel',event=>{
  event.preventDefault()
  const [page,group]=readState()
  route(page,group)
})
// 局部区间仅用于趋势图读数，其他面板始终显示全部期间。
for (const field of all('[data-range]')) {
  const values=field.dataset.values.split(',').map(Number)
  const [from,to]=field.querySelectorAll('select')
  to.selectedIndex=values.length-1
  function update(event) {
    if (from.selectedIndex>to.selectedIndex) {
      if (event.target===from) to.selectedIndex=from.selectedIndex
      else from.selectedIndex=to.selectedIndex
    }
    const sum=values.slice(from.selectedIndex,to.selectedIndex+1).reduce((a,b)=>a+b,0)
    field.querySelector('output').textContent=sum.toLocaleString('zh-CN')+field.dataset.unit
    const dots=field.closest('article').querySelectorAll('circle')
    dots.forEach((dot,i)=>dot.style.opacity=i<from.selectedIndex||i>to.selectedIndex?'.2':'1')
  }
  field.addEventListener('change',update)
  update()
  field.hidden=false
}
window.addEventListener('hashchange',render)
window.addEventListener('resize',render)
document.addEventListener('keydown',event=>{
  if (!document.body.classList.contains('presentation') || dialog.open || event.target.matches('select,input,textarea')) return
  const [page,group]=readState()
  const next=page+Number(event.key==='ArrowRight')-Number(event.key==='ArrowLeft')
  if (next!==page && valid(next,pages)) route(next,group)
})
render()
document.documentElement.classList.add('ready')

/** 固定脚本在独立 JS 上下文运行。读取完全落在框内的文本片段，边界不扩张到整段。 */
export const regionPicker = `new Promise(resolve => {
  const mask = document.createElement('div')
  mask.style.cssText = 'position:fixed;inset:0;z-index:2147483647;cursor:crosshair;background:#2563eb11;touch-action:none;user-select:none'
  const box = document.createElement('div')
  box.style.cssText = 'position:fixed;outline:2px solid #2563eb;background:#2563eb22;pointer-events:none'
  mask.append(box)
  document.documentElement.append(mask)
  let origin
  const cancel = () => finish('')
  const key = e => { if (e.key === 'Escape') cancel() }
  const timer = setTimeout(cancel, 30000)
  function finish(text) {
    clearTimeout(timer)
    mask.remove()
    window.removeEventListener('keydown', key, true)
    window.removeEventListener('scroll', cancel, true)
    window.removeEventListener('resize', cancel)
    resolve(text)
  }
  window.addEventListener('keydown', key, true)
  window.addEventListener('scroll', cancel, true)
  window.addEventListener('resize', cancel)
  mask.onpointercancel = cancel
  mask.onpointerdown = e => {
    if (e.button !== 0) return cancel()
    origin = [e.clientX, e.clientY]
    mask.setPointerCapture(e.pointerId)
    e.preventDefault()
  }
  function draw(e) {
    const [x,y] = origin
    Object.assign(box.style, {
      left: Math.min(x,e.clientX)+'px', top: Math.min(y,e.clientY)+'px',
      width: Math.abs(x-e.clientX)+'px', height: Math.abs(y-e.clientY)+'px',
    })
  }
  mask.onpointermove = e => { if (origin) draw(e) }
  mask.onpointerup = e => {
    if (!origin) return cancel()
    draw(e)
    const area = box.getBoundingClientRect()
    mask.remove()
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    const lines = []
    let count = 0
    for (let node = walker.nextNode(); node && count <= 1000; node = walker.nextNode()) {
      const parent = node.parentElement
      if (!parent || parent.closest('script,style,textarea,select,input,[hidden],[aria-hidden="true"],[contenteditable]')) continue
      if (!parent.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
      range.selectNodeContents(node)
      const r = range.getBoundingClientRect()
      if (!r.width || !r.height || r.bottom < area.top || r.top > area.bottom || r.right < area.left || r.left > area.right) continue
      let part = ''
      let offset = 0
      for (const ch of node.data) {
        range.setStart(node,offset)
        offset += ch.length
        range.setEnd(node,offset)
        const rect = range.getBoundingClientRect()
        if (!rect.width || rect.left < area.left || rect.right > area.right || rect.top < area.top || rect.bottom > area.bottom) continue
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        if (hit !== parent || getComputedStyle(hit).opacity === '0') continue
        part += ch
        count += ch.length
        if (count > 1000) break
      }
      if (part.trim()) lines.push(part.trim())
    }
    finish(lines.join('\\n'))
  }
})`

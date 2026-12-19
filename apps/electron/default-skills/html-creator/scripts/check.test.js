import { test, expect } from 'bun:test'
import { inspectHtml } from './check.js'

const page = body => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>验收</title></head><body>${body}</body></html>`
test('静态结论和有效锚点可独立阅读', () => {
  expect(inspectHtml(page('<a href="#result">查看</a><p id="result">已经完成复核。</p>'))).toEqual([])
})
test('脚本里的正文无法通过静态验收', () => {
  expect(inspectHtml(page('<script>document.write("示例正文")</script>')).join()).toContain('静态正文')
})
test('隐藏区域不计作正文，中文文献序号不当作占位符', () => {
  expect(inspectHtml(page('<p hidden>隐藏数据</p>')).join()).toContain('静态正文')
  expect(inspectHtml(page('<p>文献［1］</p>'))).toEqual([])
})
test('同时报告断链、重复编号和未替换内容', () => {
  const issues = inspectHtml(page('<a href="#gone">链接</a><p id="a">［填入：标题］</p><p id="a">第二段</p>')).join()
  for (const item of ['#gone','重复','占位']) expect(issues).toContain(item)
})
test('所有风格与模板均能从入口到达，替换内容后通过静态检查', async () => {
  const root = import.meta.dir + '/../'
  const entry = await Bun.file(root + 'SKILL.md').text()
  const paths = new Set()
  for (const [,path] of entry.matchAll(/\((references\/styles\/[^)]+)\)/g)) {
    const card = await Bun.file(root + path).text()
    for (const [,name] of card.matchAll(/\(\.\.\/templates\/([^)]+)\)/g)) {
      expect(await Bun.file(root + 'references/templates/' + name).exists()).toBe(true)
      paths.add(name)
    }
  }
  const templates = Array.from(new Bun.Glob('*.html').scanSync(root + 'references/templates'))
  expect(paths.size).toBeGreaterThanOrEqual(8)
  for (const name of templates) {
    expect(paths.has(name)).toBe(true)
    const html = await Bun.file(root + 'references/templates/' + name).text()
    if (html.includes('［填入：')) expect(inspectHtml(html).join()).toContain('占位')
    expect(inspectHtml(html.replace(/［[^］]+］/g, '合成内容'))).toEqual([])
  }
  for (const path of new Bun.Glob('references/styles/*.md').scanSync(root)) expect(entry).toContain('(' + path + ')')
})

// 运行模板实际脚本，DOM 替身只核对事件与数据，不模拟浏览器排版。
async function runTemplate(name, document, globals = {}) {
  const html = await Bun.file(import.meta.dir + '/../references/templates/' + name + '.html').text()
  const source = html.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1]
  const { runInNewContext } = await import('node:vm')
  runInNewContext(source, { document, ...globals })
}

test('看板筛选仅显示匹配项，清空后恢复全部', async () => {
  const rows = [{ textContent:'Alpha' },{ textContent:'Beta' }]
  const field = { value:'', addEventListener(_, listener) { this.input = listener } }
  const nodes = { '#search': field, '#count': {}, '[data-controls]': {} }
  await runTemplate('web-dashboard', { querySelector: key => nodes[key], querySelectorAll: () => rows })
  for (const [term, count] of [['ALPHA',1],['缺失',0],['',2]]) {
    field.value = term
    field.input()
    expect(rows.filter(row => !row.hidden)).toHaveLength(count)
    expect(nodes['#count'].textContent).toContain(count + ' / 2')
  }
})

test('滑块端点、默认值和中间点与解析公式一致', async () => {
  const slider = { addEventListener(_, fn) { this.input = fn } }
  const point = { setAttribute(key,value) { this[key] = value } }
  const nodes = { input:slider, '#point':point, '#result':{}, '[data-controls]':{} }
  await runTemplate('web-science-lab', { querySelector: key => nodes[key] })
  for (const n of [1,4,8,16]) {
    slider.valueAsNumber = n
    slider.input()
    expect(point.cx).toBe(36 + 18 * (n - 1))
    expect(point.cy).toBeCloseTo(160 - 140/n)
    expect(nodes['#result'].textContent).toContain((1/n).toFixed(4))
  }
})

for (const name of ['deck-dense-research-report','deck-institutional-swiss-minimal']) {
  test(name + ' 翻页不越界，窄屏恢复连续阅读', async () => {
    const box = () => ({ classList: { toggle(key,on) { this[key] = on } } })
    const slides = [box(),box(),box()]
    const controls = { output:{}, '[data-prev]':{}, '[data-next]':{} }
    const nav = { querySelector: key => controls[key] }
    const main = box()
    const wide = { matches:true, addEventListener(_,fn) { this.resize = fn } }
    await runTemplate(name, {
      querySelector: key => key === 'nav' ? nav : main,
      querySelectorAll: () => slides, addEventListener() {},
    }, { matchMedia: () => wide })
    expect(controls['[data-prev]'].disabled).toBe(true)
    for (let i=0; i<4; i++) controls['[data-next]'].onclick()
    expect(slides.map(slide => slide.classList.current)).toEqual([false,false,true])
    expect(controls['[data-next]'].disabled).toBe(true)
    controls['[data-prev]'].onclick()
    expect(controls.output.textContent).toBe('2 / 3')
    wide.matches = false
    wide.resize()
    expect(nav.hidden).toBe(true)
    expect(main.classList.play).toBe(false)
  })
}

test('打印仅在顶层页面启用', async () => {
  for (const embedded of [true,false]) {
    const button = { hidden:true, addEventListener() {} }
    const top = {}
    await runTemplate('web-teal-research-report', { getElementById: () => button }, { window:{ top, self:embedded ? {} : top } })
    expect(button.hidden).toBe(embedded)
  }
})

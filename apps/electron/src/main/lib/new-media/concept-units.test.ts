/**
 * 概念单元提取。
 *
 * 重点覆盖：
 * - 只有 <h2> 是单元边界，blockquote.core 与 <strong> 是章节内标注；
 * - nav/header/script/style 不能混进正文；
 * - 超长章节按段落边界切分，不切断句子。
 */
import { describe, expect, test } from 'bun:test'
import { extractConceptUnits, fingerprintSource } from './concept-units'

function wrap(body: string): string {
  return `<html><body>${body}</body></html>`
}

describe('extractConceptUnits 章节边界', () => {
  test('按 h2 切成多个单元', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2><p>第一节正文。</p>
      <h2 id="ch2">第二章</h2><p>第二节正文。</p>
    `))
    expect(units).toHaveLength(2)
    expect(units[0]?.headingPath).toEqual(['第一章'])
    expect(units[0]?.text).toBe('第一节正文。')
  })

  test('h2 里的 span.chn 作为章节编号，其余作为标题', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch5"><span class="chn">第五章</span>三条成本曲线</h2><p>正文。</p>
    `))
    expect(units[0]?.headingPath).toEqual(['第五章', '三条成本曲线'])
  })

  test('首个 h2 之前的内容自成一个单元，且没有章节路径', () => {
    const units = extractConceptUnits(wrap(`
      <section id="abstract"><p class="lab">提 要</p><p>摘要正文。</p></section>
      <h2 id="ch1">第一章</h2><p>正文。</p>
    `))
    expect(units).toHaveLength(2)
    // 摘要段在第一个 h2 之前，不属于任何章节，headingPath 为空。
    expect(units[0]?.headingPath).toEqual([])
    expect(units[0]?.text).toContain('摘要正文')
    expect(units[1]?.headingPath).toEqual(['第一章'])
  })

  test('nav 与 header 整块丢弃', () => {
    const units = extractConceptUnits(wrap(`
      <header class="doc-header"><h1>标题</h1><div class="kicker">KICKER</div></header>
      <nav class="toc"><ol><li>目录项</li></ol></nav>
      <h2 id="ch1">第一章</h2><p>正文。</p>
    `))
    expect(units).toHaveLength(1)
    expect(units[0]?.text).toBe('正文。')
  })

  test('script 与 style 不进入正文', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2><p>正文。</p><script>alert(1)</script><style>.a{}</style>
    `))
    expect(units[0]?.text).toBe('正文。')
  })

  test('没有任何 h2 时整个正文是一个单元', () => {
    const units = extractConceptUnits(wrap('<p>只有一段。</p>'))
    expect(units).toHaveLength(1)
    expect(units[0]?.headingPath).toEqual([])
    expect(units[0]?.text).toBe('只有一段。')
  })
})

describe('extractConceptUnits 行内内容不丢失', () => {
  test('容器内的行内内容聚合成段落，不静默丢弃', () => {
    // 真实原文的形态：<div class="neg"><strong>反向清单</strong>：正文…</div>
    const units = extractConceptUnits(wrap(`
      <h2 id="ch8">第八章</h2><div class="neg"><strong>反向清单（慎入）</strong>：纯生成应用——变现慢。</div>
    `))
    expect(units[0]?.text).toContain('反向清单（慎入）')
    expect(units[0]?.text).toContain('纯生成应用')
  })

  test('svg 里的图表标签不算正文', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2><p>正文。</p><svg viewBox="0 0 10 10"><text x="1" y="1">查表区</text><g><text>预测区</text></g></svg>
    `))
    expect(units[0]?.text).toBe('正文。')
    expect(units[0]?.text).not.toContain('查表区')
  })

  test('footer 与 header 同样整块丢弃', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2><p>正文。</p>
      <footer><p>电池经济学 · 学术改写版</p><p>2026 年 11 月 · 个人知识库归档</p></footer>
    `))
    expect(units[0]?.text).toBe('正文。')
  })
})

describe('extractConceptUnits 标注', () => {
  test('blockquote.core 进入 thesis，同时也算正文', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2>
      <p>前文。</p>
      <blockquote class="core"><p>复用 × 被避免的生成成本 ＞ 存储成本 ＋ 变质代价</p></blockquote>
      <p>后文。</p>
    `))
    expect(units[0]?.thesis).toEqual(['复用 × 被避免的生成成本 ＞ 存储成本 ＋ 变质代价'])
    expect(units[0]?.text).toContain('复用')
    expect(units[0]?.text).toContain('前文')
    expect(units[0]?.text).toContain('后文')
  })

  test('普通 blockquote 不算 thesis', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2><blockquote><p>普通引用</p></blockquote>
    `))
    expect(units[0]?.thesis).toEqual([])
    expect(units[0]?.text).toContain('普通引用')
  })

  test('strong 进入 terms，去重且保序', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2>
      <p>这叫<strong>生成成本</strong>，另一样叫<strong>存储成本</strong>。</p>
      <p>再说一次<strong>生成成本</strong>。</p>
    `))
    expect(units[0]?.terms).toEqual(['生成成本', '存储成本'])
  })

  test('terms 不跨章节串台', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2><p><strong>甲</strong></p>
      <h2 id="ch2">第二章</h2><p><strong>乙</strong></p>
    `))
    expect(units[0]?.terms).toEqual(['甲'])
    expect(units[1]?.terms).toEqual(['乙'])
  })

  test('空白 strong 不进入 terms', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2><p>正文<strong>   </strong>结束。</p>
    `))
    expect(units[0]?.terms).toEqual([])
  })

  test('容器内行内聚合出的 strong 也进入 terms', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2><div><strong>术语甲</strong>：说明。</div>
    `))
    expect(units[0]?.terms).toEqual(['术语甲'])
  })
})

describe('extractConceptUnits 超长切分', () => {
  /** 生成恰好 n 个汉字的一段。 */
  function para(ch: string, n: number): string {
    return `<p>${ch.repeat(n)}</p>`
  }

  test('超过上限的章节被切成多个单元', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch4">第四章</h2>${para('甲', 600)}${para('乙', 600)}
    `), { maxChars: 900 })
    expect(units).toHaveLength(2)
    expect(units[0]?.charCount).toBeLessThanOrEqual(900)
    expect(units[1]?.charCount).toBeLessThanOrEqual(900)
  })

  test('切分点落在段落边界，不切断段落', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch4">第四章</h2>${para('甲', 600)}${para('乙', 600)}
    `), { maxChars: 900 })
    expect(units[0]?.text).toBe('甲'.repeat(600))
    expect(units[1]?.text).toBe('乙'.repeat(600))
  })

  test('切分出的多个单元共享同一 headingPath', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch4"><span class="chn">第四章</span>基础设施</h2>${para('甲', 600)}${para('乙', 600)}
    `), { maxChars: 900 })
    expect(units[0]?.headingPath).toEqual(['第四章', '基础设施'])
    expect(units[1]?.headingPath).toEqual(['第四章', '基础设施'])
  })

  test('切分出的多个单元 id 不重复', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch4">第四章</h2>${para('甲', 600)}${para('乙', 600)}
    `), { maxChars: 900 })
    expect(units[0]?.id).not.toBe(units[1]?.id)
  })

  test('单个段落本身超限时独占一个单元，不再硬切', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch4">第四章</h2>${para('甲', 1200)}
    `), { maxChars: 900 })
    expect(units).toHaveLength(1)
    expect(units[0]?.text).toBe('甲'.repeat(1200))
  })

  test('未超限的章节不切分', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2>${para('甲', 100)}${para('乙', 100)}
    `), { maxChars: 900 })
    expect(units).toHaveLength(1)
    expect(units[0]?.charCount).toBe(200)
  })

  test('默认上限是 900', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2>${para('甲', 600)}${para('乙', 600)}
    `))
    expect(units).toHaveLength(2)
  })

  test('尾块过小时合并回前一块，不留孤儿', () => {
    // 第七章的真实形态：893 + 31，31 字独立成篇没有意义。
    const units = extractConceptUnits(wrap(`
      <h2 id="ch7">第七章</h2>${para('甲', 893)}${para('乙', 31)}
    `), { maxChars: 900 })
    expect(units).toHaveLength(1)
    expect(units[0]?.charCount).toBe(924)
  })

  test('尾块足够大时保持独立', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch7">第七章</h2>${para('甲', 600)}${para('乙', 500)}
    `), { maxChars: 900 })
    expect(units).toHaveLength(2)
    expect(units[1]?.charCount).toBe(500)
  })

  test('只有一个大段落时不合并（没有前一块可并）', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch7">第七章</h2>${para('甲', 1200)}
    `), { maxChars: 900 })
    expect(units).toHaveLength(1)
    expect(units[0]?.charCount).toBe(1200)
  })

  test('切分后 thesis 跟随其所在块，不重复到每一块', () => {
    // 第一段正好占满上限，核心论断只能落进第二块。
    const units = extractConceptUnits(wrap(`
      <h2 id="ch4">第四章</h2>
      ${para('甲', 900)}
      <blockquote class="core"><p>核心论断</p></blockquote>
      ${para('乙', 600)}
    `), { maxChars: 900 })
    expect(units).toHaveLength(2)
    expect(units[0]?.thesis).toEqual([])
    expect(units[1]?.thesis).toEqual(['核心论断'])
  })
})

describe('fingerprintSource', () => {
  test('相同输入得到相同指纹', () => {
    expect(fingerprintSource('<p>甲</p>')).toBe(fingerprintSource('<p>甲</p>'))
  })

  test('内容不同则指纹不同', () => {
    expect(fingerprintSource('<p>甲</p>')).not.toBe(fingerprintSource('<p>乙</p>'))
  })

  test('空白差异不影响指纹', () => {
    expect(fingerprintSource('<p>甲</p>\n\n  ')).toBe(fingerprintSource('<p>甲</p>'))
  })

  test('指纹是固定长度十六进制串', () => {
    expect(fingerprintSource('<p>任意内容</p>')).toMatch(/^[0-9a-f]{16}$/)
  })
})

describe('extractConceptUnits 异常输入', () => {
  test('空字符串报错而不是返回空数组', () => {
    expect(() => extractConceptUnits('')).toThrow('未找到可提取的正文结构')
  })

  test('只有空白报错', () => {
    expect(() => extractConceptUnits('   \n\t  ')).toThrow('未找到可提取的正文结构')
  })

  test('只有 script/style 报错', () => {
    expect(() => extractConceptUnits('<html><body><script>alert(1)</script></body></html>'))
      .toThrow('未找到可提取的正文结构')
  })

  test('只有 nav 报错', () => {
    expect(() => extractConceptUnits('<html><body><nav class="toc"><ol><li>目录</li></ol></nav></body></html>'))
      .toThrow('未找到可提取的正文结构')
  })

  test('正常内容不报错', () => {
    expect(() => extractConceptUnits('<html><body><p>正文</p></body></html>')).not.toThrow()
  })
})

describe('extractConceptUnits 审查修复', () => {
  test('title 不进正文', () => {
    const units = extractConceptUnits('<html><head><title>页面标题</title></head><body><p>正文。</p></body></html>')
    expect(units).toHaveLength(1)
    expect(units[0]?.text).toBe('正文。')
    expect(units[0]?.text).not.toContain('页面标题')
  })

  test('空 body 只有 title 时必须报错，不能产出一个垃圾单元', () => {
    // 这正是「前端动态渲染」的形态：<title> 有值但 body 是空的。
    // 不修的话默认守卫会被 title 骗过去。
    expect(() => extractConceptUnits('<html><head><title>某动态页面</title></head><body></body></html>'))
      .toThrow('未找到可提取的正文结构')
  })

  test('sourceAnchor 在缺少 id 时按序号区分', () => {
    const units = extractConceptUnits(wrap(`
      <h2>甲</h2><p>一</p><h2>乙</h2><p>二</p><h2>丙</h2><p>三</p>
    `))
    expect(units).toHaveLength(3)
    expect(new Set(units.map((unit) => unit.sourceAnchor)).size).toBe(3)
  })

  test('有 id 时 sourceAnchor 仍用 id', () => {
    const units = extractConceptUnits(wrap(`<h2 id="ch9">第九章</h2><p>正文。</p>`))
    expect(units[0]?.sourceAnchor).toBe('ch9')
  })

  test('p 内嵌的 script 不泄漏到正文', () => {
    const units = extractConceptUnits(wrap(`<p>正文<script>alert("泄漏")</script>后文</p>`))
    expect(units[0]?.text).toBe('正文后文')
  })

  test('p 内嵌的 svg 不泄漏到正文', () => {
    const units = extractConceptUnits(wrap(`<p>正文<svg viewBox="0 0 1 1"><text>坐标轴</text></svg>后文</p>`))
    expect(units[0]?.text).toBe('正文后文')
  })

  test('maxChars 非法时明确报错', () => {
    const html = wrap('<p>甲</p>')
    expect(() => extractConceptUnits(html, { maxChars: 0 })).toThrow('maxChars')
    expect(() => extractConceptUnits(html, { maxChars: -5 })).toThrow('maxChars')
    expect(() => extractConceptUnits(html, { maxChars: Number.NaN })).toThrow('maxChars')
  })
})

describe('extractConceptUnits 未知行内标签', () => {
  test('未知行内标签不切断句子', () => {
    // <font> 不在白名单里，但它显然不是块级元素，不应把一句话拆成三段。
    const units = extractConceptUnits(wrap(`<p>句子前半<font color="red">重点</font>句子后半</p>`))
    expect(units).toHaveLength(1)
    expect(units[0]?.text).toBe('句子前半重点句子后半')
  })

  test('未知行内标签在容器里也不切断', () => {
    // 断言完整文本，不能只 contain——被拆成三块再用 \n 拼起来也能通过 contain。
    const units = extractConceptUnits(wrap(`<div>前半<ruby>汉<rt>han</rt></ruby>后半</div>`))
    expect(units).toHaveLength(1)
    expect(units[0]?.text).toBe('前半汉han后半')
  })

  test('含块级后代的标签仍然分段，但同一章节内合成一个单元', () => {
    // 分段发生在 Block 层，单元是章节级；这里验证 \n 分段保住了边界。
    const units = extractConceptUnits(wrap(`<div>前<div>块</div>后</div>`))
    expect(units).toHaveLength(1)
    expect(units[0]?.text).toBe('前\n块\n后')
  })
})

describe('extractConceptUnits 丢弃集合优先于行内判定', () => {
  test('容器里的 svg 不因为是「无块级后代」就被当成行内', () => {
    // 回归：isEffectivelyInline 曾把 <svg> 判成行内，导致坐标轴标签漏进正文。
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2>
      <div>正文前<svg viewBox="0 0 10 10"><text>查表区</text><text>预测区</text></svg>正文后</div>
    `))
    // svg 两侧是独立的 block，用 \n 分隔；关键是 svg 里的文字不能出现。
    expect(units[0]?.text).toBe('正文前\n正文后')
    expect(units[0]?.text).not.toContain('查表区')
    expect(units[0]?.text).not.toContain('预测区')
  })

  test('容器里的 script 不泄漏', () => {
    const units = extractConceptUnits(wrap(`<div>前<script>alert(1)</script>后</div>`))
    expect(units[0]?.text).toBe('前后')
  })
})

describe('extractConceptUnits 硬切模式', () => {
  test('硬切模式下超长单段被强制切开', () => {
    // 真实场景：第三章 1031 字、第六章 1128 字，都是单个长段落。
    // 不硬切的话它们永远无法变成 ≤1000 字的笔记。
    const units = extractConceptUnits(wrap(`<h2 id="ch3">第三章</h2><p>${'字'.repeat(1200)}</p>`), {
      maxChars: 900,
      hardSplit: true,
    })
    expect(units.length).toBeGreaterThan(1)
    expect(units.every((unit) => unit.charCount <= 900)).toBe(true)
  })

  test('硬切后总字数不丢', () => {
    const units = extractConceptUnits(wrap(`<h2 id="ch3">第三章</h2><p>${'字'.repeat(1200)}</p>`), {
      maxChars: 900,
      hardSplit: true,
    })
    expect(units.reduce((sum, unit) => sum + unit.charCount, 0)).toBe(1200)
  })

  test('硬切后各单元 id 不重复', () => {
    const units = extractConceptUnits(wrap(`<h2 id="ch3">第三章</h2><p>${'字'.repeat(1200)}</p>`), {
      maxChars: 900,
      hardSplit: true,
    })
    expect(new Set(units.map((unit) => unit.id)).size).toBe(units.length)
  })

  test('默认不硬切（保持原有行为）', () => {
    const units = extractConceptUnits(wrap(`<h2 id="ch3">第三章</h2><p>${'字'.repeat(1200)}</p>`), { maxChars: 900 })
    expect(units).toHaveLength(1)
    expect(units[0]?.charCount).toBe(1200)
  })
})

describe('hardSplit 阈值独立于打包粒度', () => {
  test('950 字段落不被硬切——它本来就装得进 1000 字的一篇', () => {
    const units = extractConceptUnits(wrap(`<h2 id="ch1">第一章</h2><p>${'字'.repeat(950)}</p>`), {
      maxChars: 900,
      hardSplit: true,
      hardSplitMaxChars: 1000,
    })
    expect(units).toHaveLength(1)
    expect(units[0]?.charCount).toBe(950)
  })

  test('超过 hardSplitMaxChars 才切', () => {
    const units = extractConceptUnits(wrap(`<h2 id="ch1">第一章</h2><p>${'字'.repeat(1200)}</p>`), {
      maxChars: 900,
      hardSplit: true,
      hardSplitMaxChars: 1000,
    })
    expect(units.length).toBeGreaterThan(1)
    expect(units.every((unit) => unit.charCount <= 1000)).toBe(true)
  })

  test('不传 hardSplitMaxChars 时退回 maxChars', () => {
    const units = extractConceptUnits(wrap(`<h2 id="ch1">第一章</h2><p>${'字'.repeat(950)}</p>`), {
      maxChars: 900,
      hardSplit: true,
    })
    expect(units.length).toBeGreaterThan(1)
  })
})

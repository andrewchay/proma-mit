/**
 * 概念单元提取。
 *
 * 重点覆盖：
 * - 只有 <h2> 是单元边界，blockquote.core 与 <strong> 是章节内标注；
 * - nav/header/script/style 不能混进正文；
 * - 超长章节按段落边界切分，不切断句子。
 */
import { describe, expect, test } from 'bun:test'
import { extractConceptUnits } from './concept-units'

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

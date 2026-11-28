/**
 * HTML 文章解析。
 *
 * 重点覆盖：
 * - 白名单：script/style/nav 与 on* 属性绝不能进正文；
 * - 版式容器（文档头、目录）整块丢弃，避免和公众号自己的标题重复；
 * - 内联 SVG 提取与补点（原文的点由脚本绘制，静态 SVG 是空的）；
 * - 脚本数据数组的内容要能提取出来，否则会静默丢内容。
 */
import { describe, expect, test } from 'bun:test'
import {
  assertHtmlSize,
  assertSafeInlineSvg,
  extractScriptDataItems,
  injectSvgDots,
  parseHtmlArticle,
  renderDirectionItems,
} from './wechat-html'

const OPTIONS = { title: 'fallback.html' }

describe('parseHtmlArticle 白名单', () => {
  test('剥离 script 与 style 的整棵子树', () => {
    const parsed = parseHtmlArticle(
      '<html><body><p>正文</p><script>alert(1)</script><style>.a{}</style></body></html>',
      OPTIONS,
    )
    expect(parsed.body).toBe('<p>正文</p>')
    expect(parsed.body).not.toContain('alert')
  })

  test('丢弃文档头与目录容器', () => {
    const parsed = parseHtmlArticle(
      '<html><body><header class="doc-header"><h1>标题</h1><div class="kicker">KICKER</div></header><nav class="toc"><ol><li>目录</li></ol></nav><p>正文</p></body></html>',
      OPTIONS,
    )
    expect(parsed.body).toBe('<p>正文</p>')
    expect(parsed.body).not.toContain('KICKER')
    expect(parsed.body).not.toContain('目录')
  })

  test('保留白名单标签，丢弃属性', () => {
    const parsed = parseHtmlArticle(
      '<html><body><p class="x" style="color:red" onclick="evil()">文字<strong>加粗</strong></p></body></html>',
      OPTIONS,
    )
    expect(parsed.body).toBe('<p>文字<strong>加粗</strong></p>')
  })

  test('未知标签只保留文本', () => {
    const parsed = parseHtmlArticle('<html><body><custom-el>内容</custom-el></body></html>', OPTIONS)
    expect(parsed.body).toBe('内容')
  })

  test('正文 h1 降级为 h2，避免与公众号标题重复', () => {
    const parsed = parseHtmlArticle('<html><body><h1>小节</h1></body></html>', OPTIONS)
    expect(parsed.body).toBe('<h2>小节</h2>')
  })

  test('只放行 http(s) 链接，其余降级为纯文本', () => {
    const ok = parseHtmlArticle('<html><body><a href="https://a.com">链接</a></body></html>', OPTIONS)
    expect(ok.body).toContain('<a href="https://a.com">链接</a>')
    const bad = parseHtmlArticle('<html><body><a href="javascript:alert(1)">坏链</a></body></html>', OPTIONS)
    expect(bad.body).toBe('坏链')
  })

  test('img 不进入正文并给出提示', () => {
    const parsed = parseHtmlArticle('<html><body><img src="a.png"><p>正文</p></body></html>', OPTIONS)
    expect(parsed.body).toBe('<p>正文</p>')
    expect(parsed.problems[0]).toContain('a.png')
  })

  test('列表与引用块正常保留', () => {
    const parsed = parseHtmlArticle(
      '<html><body><ol><li>一</li><li>二</li></ol><blockquote class="core"><p>核心句</p></blockquote></body></html>',
      OPTIONS,
    )
    expect(parsed.body).toContain('<ol><li>一</li><li>二</li></ol>')
    expect(parsed.body).toContain('<blockquote><p>核心句</p></blockquote>')
  })
})

describe('标题提取', () => {
  test('优先取 title', () => {
    const parsed = parseHtmlArticle('<html><head><title>文档标题</title></head><body><h1>小节</h1></body></html>', OPTIONS)
    expect(parsed.title).toBe('文档标题')
  })

  test('没有 title 时回退 h1', () => {
    const parsed = parseHtmlArticle('<html><body><h1>主标题</h1></body></html>', OPTIONS)
    expect(parsed.title).toBe('主标题')
  })

  test('都没有时回退文件名并去扩展名', () => {
    const parsed = parseHtmlArticle('<html><body><p>正文</p></body></html>', { title: '/tmp/我的文章.html' })
    expect(parsed.title).toBe('我的文章')
  })
})

describe('内联 SVG', () => {
  const SVG = '<svg viewBox="0 0 100 100"><line x1="0" y1="0" x2="10" y2="10"/><g id="dots"></g></svg>'

  test('提取为图片占位', () => {
    const parsed = parseHtmlArticle(`<html><body><p>前</p>${SVG}<p>后</p></body></html>`, OPTIONS)
    expect(parsed.images).toHaveLength(1)
    expect(parsed.body).toContain('![](nm-img:1)')
  })

  test('补点写入 dots 容器', () => {
    const dots = [{ id: 1, name: 'a', tag: '', tier: 't1', logic: '', money: '', moat: '', risk: '', x: 0.5, y: 0.5 }]
    const parsed = parseHtmlArticle(`<html><body>${SVG}</body></html>`, { ...OPTIONS, svgDots: dots })
    expect(parsed.images[0]?.svg).toContain('<circle')
  })

  test('缺少 viewBox 时跳过并提示', () => {
    const parsed = parseHtmlArticle('<html><body><svg><line x1="0" y1="0" x2="1" y2="1"/></svg></body></html>', OPTIONS)
    expect(parsed.images).toHaveLength(0)
    expect(parsed.problems[0]).toContain('viewBox')
  })

  test('含脚本的 SVG 被拒绝', () => {
    const parsed = parseHtmlArticle('<html><body><svg viewBox="0 0 1 1"><script>alert(1)</script></svg></body></html>', OPTIONS)
    expect(parsed.images).toHaveLength(0)
    expect(parsed.problems[0]).toContain('动态内容')
  })
})

describe('injectSvgDots', () => {
  const SVG = '<svg viewBox="0 0 480 400"><g id="dots"></g></svg>'

  test('按归一化坐标换算到轴区', () => {
    const result = injectSvgDots(SVG, [{ id: 1, name: 'a', tag: '', tier: 't1', logic: '', money: '', moat: '', risk: '', x: 0, y: 1 }])
    // x=0 → cx=40；y=1 → cy=380-360=20
    expect(result).toContain('cx="40.0"')
    expect(result).toContain('cy="20.0"')
  })

  test('没有 dots 容器时追加到 svg 末尾', () => {
    const result = injectSvgDots('<svg viewBox="0 0 10 10"></svg>', [
      { id: 1, name: 'a', tag: '', tier: 't1', logic: '', money: '', moat: '', risk: '', x: 0.5, y: 0.5 },
    ])
    expect(result).toContain('<circle')
    expect(result.endsWith('</svg>')).toBe(true)
  })

  test('缺少坐标的点被跳过', () => {
    const result = injectSvgDots(SVG, [{ id: 1, name: 'a', tag: '', tier: 't1', logic: '', money: '', moat: '', risk: '' }])
    expect(result).toBe(SVG)
  })
})

describe('extractScriptDataItems', () => {
  test('提取含 name 与 logic 的对象数组', () => {
    const script = `<script>
      var DIRS = [
        { id: 1, tier: "t1", name: "方向一", tag: "标签", x: 0.78, y: 0.48,
          logic: "逻辑一", money: "赚钱一", moat: "护城河一", risk: "风险一" }
      ];
    </script>`
    const data = extractScriptDataItems(script)
    expect(data?.items).toHaveLength(1)
    expect(data?.items[0]).toMatchObject({ id: 1, name: '方向一', tier: 't1', x: 0.78, y: 0.48 })
  })

  test('普通脚本不误判', () => {
    expect(extractScriptDataItems('<script>console.log("hi")</script>')).toBeUndefined()
  })

  test('无脚本时返回 undefined', () => {
    expect(extractScriptDataItems('<p>纯文本</p>')).toBeUndefined()
  })
})

describe('renderDirectionItems', () => {
  test('渲染四段分析', () => {
    const html = renderDirectionItems({
      heading: '清单',
      items: [{ id: 1, name: '方向', tag: '标签', tier: 't1', logic: '逻辑', money: '赚钱', moat: '护城河', risk: '风险' }],
    })
    expect(html).toContain('<h3>1. 方向</h3>')
    expect(html).toContain('<strong>逻辑</strong>逻辑')
    expect(html).toContain('<strong>风险</strong>风险')
    expect(html).toContain('第一梯队')
  })

  test('转义危险字符', () => {
    const html = renderDirectionItems({
      heading: '清单',
      items: [{ id: 1, name: '<script>', tag: '', tier: 't1', logic: '', money: '', moat: '', risk: '' }],
    })
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })
})

describe('中文引号归一化', () => {
  test('成对直引号转中文引号', () => {
    const parsed = parseHtmlArticle('<html><body><p>所谓"电池"就是</p></body></html>', OPTIONS)
    expect(parsed.body).toContain('“电池”')
    expect(parsed.body).not.toContain('&quot;')
  })

  test('不处理标签属性里的引号', () => {
    const parsed = parseHtmlArticle('<html><body><a href="https://a.com">x</a></body></html>', OPTIONS)
    expect(parsed.body).toContain('href="https://a.com"')
  })
})

describe('assertSafeInlineSvg', () => {
  test('合法 SVG 通过', () => {
    expect(() => assertSafeInlineSvg('<svg viewBox="0 0 1 1"><line x1="0" y1="0" x2="1" y2="1"/></svg>')).not.toThrow()
  })

  test('缺 viewBox 拒绝', () => {
    expect(() => assertSafeInlineSvg('<svg><line/></svg>')).toThrow('viewBox')
  })

  test('事件属性拒绝', () => {
    expect(() => assertSafeInlineSvg('<svg viewBox="0 0 1 1" onload="evil()"></svg>')).toThrow('动态内容')
  })

  test('外部 href 拒绝', () => {
    expect(() => assertSafeInlineSvg('<svg viewBox="0 0 1 1"><a href="https://x.com">x</a></svg>')).toThrow('动态内容')
  })
})

describe('assertHtmlSize', () => {
  test('空文件拒绝', () => {
    expect(() => assertHtmlSize(0)).toThrow('为空')
  })

  test('超过 5MB 拒绝', () => {
    expect(() => assertHtmlSize(6 * 1024 * 1024)).toThrow('超过')
  })

  test('正常大小通过', () => {
    expect(() => assertHtmlSize(1024)).not.toThrow()
  })
})

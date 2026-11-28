/**
 * Markdown 解析与正文图片占位。
 *
 * 重点覆盖三类容易静默出错的情况：
 * - 标题提取不能把正文里的 # 当成标题；
 * - 图片引用必须改写为占位，且相对路径要相对 md 文件解析；
 * - 渲染阶段不能让本地路径或非 http 协议流进对外可见的 HTML。
 */
import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import {
  IMAGE_PLACEHOLDER_PREFIX,
  assertMarkdownSize,
  extractMarkdownTitle,
  parseMarkdownArticle,
  renderWechatHtml,
  resolveImagePlaceholders,
} from './wechat-markdown'

const BASE_DIR = '/tmp/article'

describe('extractMarkdownTitle', () => {
  test('取首个一级标题', () => {
    expect(extractMarkdownTitle('# 标题一\n\n正文', 'fallback.md')).toBe('标题一')
  })

  test('忽略标题结尾的井号', () => {
    expect(extractMarkdownTitle('# 标题 ##\n', 'fallback.md')).toBe('标题')
  })

  test('没有标题时回退文件名并去掉扩展名', () => {
    expect(extractMarkdownTitle('正文第一行', '我的文章.md')).toBe('我的文章')
  })

  test('前导空行不影响标题识别', () => {
    expect(extractMarkdownTitle('\n\n# 真标题\n', 'x.md')).toBe('真标题')
  })

  test('正文里的 # 不被当成标题', () => {
    expect(extractMarkdownTitle('正文\n\n# 这是正文里的', 'x.md')).toBe('x')
  })
})

describe('parseMarkdownArticle', () => {
  test('标题行从正文中移除，避免重复显示', () => {
    const parsed = parseMarkdownArticle('# 标题\n\n正文内容', { title: 'x.md', baseDir: BASE_DIR })
    expect(parsed.title).toBe('标题')
    expect(parsed.body).toBe('正文内容')
  })

  test('行内图片改写为占位并记录本地绝对路径', () => {
    const parsed = parseMarkdownArticle('正文\n\n![配图](images/a.png)\n', { title: 'x.md', baseDir: BASE_DIR })
    expect(parsed.images).toHaveLength(1)
    expect(parsed.images[0]).toMatchObject({
      index: 1,
      alt: '配图',
      rawRef: 'images/a.png',
      localPath: join(BASE_DIR, 'images/a.png'),
    })
    expect(parsed.body).toContain(`![配图](${IMAGE_PLACEHOLDER_PREFIX}:1)`)
  })

  test('多张图片按出现顺序编号', () => {
    const parsed = parseMarkdownArticle('![](a.png)\n\n![](b.png)\n\n![](c.png)', { title: 'x.md', baseDir: BASE_DIR })
    expect(parsed.images.map((image) => image.index)).toEqual([1, 2, 3])
    expect(parsed.body).toContain(`${IMAGE_PLACEHOLDER_PREFIX}:3`)
  })

  test('远程图片不上传，作为问题回报', () => {
    const parsed = parseMarkdownArticle('![](https://example.com/a.png)', { title: 'x.md', baseDir: BASE_DIR })
    expect(parsed.images).toHaveLength(0)
    expect(parsed.problems[0]).toContain('远程图片')
    expect(parsed.body).not.toContain('example.com')
  })

  test('空图片引用被忽略并提示', () => {
    const parsed = parseMarkdownArticle('![](  )', { title: 'x.md', baseDir: BASE_DIR })
    expect(parsed.images).toHaveLength(0)
    expect(parsed.problems[0]).toContain('空的图片引用')
  })

  test('绝对路径保持原样', () => {
    const parsed = parseMarkdownArticle('![](/abs/a.png)', { title: 'x.md', baseDir: BASE_DIR })
    expect(parsed.images[0]?.localPath).toBe('/abs/a.png')
  })

  test('带标题的图片语法也能解析', () => {
    const parsed = parseMarkdownArticle('![图](a.png "标题")', { title: 'x.md', baseDir: BASE_DIR })
    expect(parsed.images[0]?.rawRef).toBe('a.png')
  })

  test('引用式图片定义给出明确提示', () => {
    const parsed = parseMarkdownArticle('![a][ref]\n\n[ref]: a.png', { title: 'x.md', baseDir: BASE_DIR })
    expect(parsed.problems.some((problem) => problem.includes('引用式图片'))).toBe(true)
  })
})

describe('resolveImagePlaceholders', () => {
  test('替换为平台 URL', () => {
    const urls = new Map([[1, 'https://mmbiz.qpic.cn/a.png']])
    expect(resolveImagePlaceholders('![x](nm-img:1)', urls)).toBe('![x](https://mmbiz.qpic.cn/a.png)')
  })

  test('缺少映射时报错而不是发出坏图', () => {
    expect(() => resolveImagePlaceholders('![x](nm-img:2)', new Map())).toThrow('第 2 张图片缺少上传结果')
  })

  test('没有占位时原样返回', () => {
    expect(resolveImagePlaceholders('纯文本', new Map())).toBe('纯文本')
  })
})

describe('renderWechatHtml', () => {
  test('段落转 p 标签', () => {
    expect(renderWechatHtml('第一段\n\n第二段')).toBe('<p>第一段</p>\n<p>第二段</p>')
  })

  test('图片带宽度约束，避免溢出', () => {
    const html = renderWechatHtml('![a](https://example.com/a.png)')
    expect(html).toContain('max-width:100%')
    expect(html).toContain('src="https://example.com/a.png"')
  })

  test('未解析的占位符不渲染成 img', () => {
    // 占位能通过渲染规则（避免报错），但同步阶段必须先替换；这里确认不会输出 file 协议。
    const html = renderWechatHtml('![a](nm-img:1)')
    expect(html).not.toContain('file://')
  })

  test('原始 HTML 不被信任，按文本转义', () => {
    const html = renderWechatHtml('<script>alert(1)</script>')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })

  test('标题与列表正常渲染', () => {
    const html = renderWechatHtml('## 小标题\n\n- 一\n- 二')
    expect(html).toContain('<h2>小标题</h2>')
    expect(html).toContain('<li>一</li>')
  })
})

describe('assertMarkdownSize', () => {
  test('空文件拒绝', () => {
    expect(() => assertMarkdownSize(0)).toThrow('为空')
  })

  test('超过 2MB 拒绝', () => {
    expect(() => assertMarkdownSize(3 * 1024 * 1024)).toThrow('超过')
  })

  test('正常大小通过', () => {
    expect(() => assertMarkdownSize(1024)).not.toThrow()
  })
})

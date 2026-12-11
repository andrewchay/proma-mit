import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MessageResponse } from './message'
import { collectMessageFilePaths, getMessageFilePath } from './message-file-links'

test('Given 助手发送本地 Markdown 链接 When 渲染消息 Then 文件显示为预览按钮，网页保留外链', () => {
  const body = [
    '[报告](<sandbox:/workspace/研究 报告.docx>)',
    '[工作表](file:///workspace/results.xlsx)',
    '[摘要](./output/summary.pdf)',
    '[官网](https://example.test/docs.html)',
    '[脚本](javascript:alert%281%29)',
  ].join('\n\n')
  const markup = renderToStaticMarkup(createElement(MessageResponse, { children: body, basePath: '/workspace' }))
  expect(markup.match(/<button\b/g)).toHaveLength(3)
  expect(markup).toContain('title="/workspace/研究 报告.docx"')
  expect(markup).toContain('title="/workspace/results.xlsx"')
  expect(markup).toContain('href="https://example.test/docs.html"')
  expect(markup).not.toContain('href="javascript:')
})

test('Given 文件地址使用编码、平台盘符或行号 When 解析链接 Then 保留可打开的本地路径', () => {
  expect(getMessageFilePath('sandbox:/workspace/%E6%8A%A5%E5%91%8A%20A.pdf')).toBe('/workspace/报告 A.pdf')
  expect(getMessageFilePath('file:///C:/Work/report.docx')).toBe('C:/Work/report.docx')
  expect(getMessageFilePath('report.md:12')).toBe('report.md:12')
  expect(getMessageFilePath('/workspace/report.md#L12-L14')).toBe('/workspace/report.md')
  expect(getMessageFilePath('file://server/share/report.pdf')).toBeUndefined()
  expect(getMessageFilePath('//server/share/report.pdf')).toBeUndefined()
  expect(getMessageFilePath('https://example.test/report.pdf')).toBeUndefined()
})

test('Given 回复包含脚本交付链接、引用式链接和代码示例 When 收集产物 Then 只取正文里的本地文件', () => {
  const body = [
    '[报告][report]，见 `output/slides.pptx`。',
    '[文件](file:///workspace/sheet.xlsx)',
    '[网页](https://example.test/report.pdf)',
    '',
    '[report]: <sandbox:/workspace/研究 报告.docx>',
    '',
    '```markdown',
    '[示例](./sample.pdf)',
    '```',
  ].join('\n')
  expect(collectMessageFilePaths(body)).toEqual(['/workspace/研究 报告.docx', 'output/slides.pptx', '/workspace/sheet.xlsx'])
})

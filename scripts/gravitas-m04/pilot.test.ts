import { test, expect } from 'bun:test'
import {
  mkdtempSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  linkSync,
  realpathSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { inside, remap } from './pilot'

test('同时重定位用户上传标记和结构化附件，不改普通文本或工具内容', () => {
  const text =
    '原始路径 /old/a.txt\n<attached_files>\n- a.txt: /old/a.txt\n- b.png: /old/b.png\n</attached_files>'
  const msg = {
    type: 'user',
    message: {
      content: [
        { type: 'text', text },
        { type: 'tool_result', localPath: '/old/other' },
      ],
    },
    _attachments: [{ localPath: '/old/b.png' }],
  }
  const out = JSON.parse(
    remap(JSON.stringify(msg), (path) => path.replace('/old/', '/copy/')),
  )
  expect(out.message.content[0].text).toBe(
    text.replaceAll(': /old/', ': /copy/'),
  )
  expect(out.message.content[1]).toEqual(msg.message.content[1])
  expect(out._attachments[0].localPath).toBe('/copy/b.png')
})
test('归档和主记录使用相同解析规则，遇到越界路径终止', () => {
  const msg = {
    type: 'user',
    message: {
      content: '<attached_files>\n- a: /external/file\n</attached_files>',
    },
  }
  expect(() =>
    remap(JSON.stringify(msg), () => {
      throw new Error('越界')
    }),
  ).toThrow('越界')
  const other = JSON.stringify({ ...msg, type: 'assistant' })
  expect(
    remap(other, () => {
      throw new Error('错误重定位')
    }),
  ).toBe(other)
})
test('副本附件拒绝目录外文件、软链接和硬链接', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'm04-')))
  try {
    const file = join(dir, 'a')
    writeFileSync(file, 'data')
    expect(inside(dir, file)).toBe(file)
    expect(() => inside(dir, join(dir, '..', 'x'))).toThrow()
    symlinkSync(file, join(dir, 'symlink'))
    expect(() => inside(dir, join(dir, 'symlink'))).toThrow()
    linkSync(file, join(dir, 'hardlink'))
    expect(() => inside(dir, file)).toThrow()
  } finally {
    rmSync(dir, { recursive: true })
  }
})

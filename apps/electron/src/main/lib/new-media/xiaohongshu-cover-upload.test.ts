/**
 * 封面上传的纯逻辑。
 *
 * 不测 CDP 本身（需要真实 Electron），只测路径校验与错误信息——
 * 这两处错了会静默传错文件，或者报一个看不懂的错。
 */
import { describe, expect, test } from 'bun:test'
import { assertCoverFileUsable, assertCoverPath, describeCdpFailure, isCoverUploadPage, writeCoverTempFile } from './xiaohongshu-cover-upload'

describe('assertCoverPath', () => {
  test('接受绝对路径的 PNG', () => {
    expect(() => assertCoverPath('/tmp/cover.png')).not.toThrow()
  })

  test('接受大写扩展名', () => {
    expect(() => assertCoverPath('/tmp/cover.PNG')).not.toThrow()
  })

  test('拒绝相对路径', () => {
    expect(() => assertCoverPath('cover.png')).toThrow('绝对路径')
  })

  test('拒绝非图片扩展名', () => {
    expect(() => assertCoverPath('/tmp/cover.txt')).toThrow('PNG')
    expect(() => assertCoverPath('/tmp/cover')).toThrow('PNG')
  })

  test('拒绝空路径', () => {
    expect(() => assertCoverPath('  ')).toThrow('不能为空')
  })
})

describe('describeCdpFailure', () => {
  test('找不到 file input 时给出可操作的提示', () => {
    const message = describeCdpFailure('no_file_input')
    expect(message).toContain('上传')
    // 必须告诉用户下一步做什么，而不是只说失败了。
    expect(message).toMatch(/页面|重试|手动/)
  })

  test('CDP 连接失败时给出不同提示', () => {
    const message = describeCdpFailure('debugger_unavailable')
    expect(message).toContain('调试')
    expect(message).not.toBe(describeCdpFailure('no_file_input'))
  })

  test('未知错误原样返回', () => {
    expect(describeCdpFailure('something_else', '底层错误')).toContain('底层错误')
  })
})

describe('URL 守卫', () => {
  test('图文发布页放行', () => {
    expect(isCoverUploadPage('https://creator.xiaohongshu.com/publish/publish?target=image')).toBe(true)
  })

  test('其他小红书页面拒绝——避免把封面上传到头像控件', () => {
    expect(isCoverUploadPage('https://creator.xiaohongshu.com/home')).toBe(false)
    expect(isCoverUploadPage('https://creator.xiaohongshu.com/publish/publish?target=video')).toBe(false)
  })

  test('非小红书域名拒绝', () => {
    expect(isCoverUploadPage('https://evil.example.com/publish/publish?target=image')).toBe(false)
  })

  test('非法 URL 拒绝而不是抛错', () => {
    expect(isCoverUploadPage('not a url')).toBe(false)
  })
})

describe('writeCoverTempFile 路径安全', () => {
  test('拒绝空标识', () => {
    expect(() => writeCoverTempFile(Buffer.from('x'), '../..')).toThrow('交接标识无效')
    expect(() => writeCoverTempFile(Buffer.from('x'), '')).toThrow('交接标识无效')
  })

  test('清洗后的文件名不含路径分隔符', () => {
    const path = writeCoverTempFile(Buffer.from('x'), '../../evil')
    expect(path).toContain('gravitas-xhs-cover-')
    expect(path.split('/').pop()).not.toContain('..')
  })
})

describe('assertCoverFileUsable', () => {
  test('文件不存在时报错', () => {
    expect(() => assertCoverFileUsable('/tmp/definitely-not-here-' + Date.now() + '.png')).toThrow('不存在')
  })
})

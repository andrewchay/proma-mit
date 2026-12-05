import { expect, test } from 'bun:test'
import { DingTalkDocFetcher } from './dingtalk-doc-fetcher'

test('钉钉项目文档使用操作人读取相邻的块区间，按索引保留正文', async () => {
  const originalFetch = globalThis.fetch
  const ranges: string[][] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.pathname === '/v1.0/oauth2/accessToken') {
      expect(init?.method).toBe('POST')
      return Response.json({ accessToken: 'fixture-token' })
    }
    expect(url.pathname).toBe('/v1.0/doc/suites/documents/example/blocks')
    expect(url.searchParams.get('operatorId')).toBe('test-union')
    expect(new Headers(init?.headers).get('x-acs-dingtalk-access-token')).toBe('fixture-token')
    const start = url.searchParams.get('startIndex')!, end = url.searchParams.get('endIndex')!
    ranges.push([start, end])
    const blocks = start === '0'
      ? Array.from({ length: 100 }, (_, index) => ({ index, paragraph: { text: '段落 ' + index } })).reverse()
      : [{ index: 100, heading: { text: '额外验收要求' } }]
    return Response.json({ success: true, result: { data: blocks } })
  }) as typeof fetch
  try {
    const result = await new DingTalkDocFetcher({ appKey: 'test', appSecret: 'unused' })
      .fetchDoc('https://alidocs.dingtalk.com/i/nodes/example', 'test-union')
    expect(ranges).toEqual([['0', '99'], ['100', '199']])
    expect(result.content.split('\n')).toHaveLength(101)
    expect(result.content.startsWith('段落 0\n段落 1')).toBeTrue()
    expect(result.content.endsWith('段落 99\n额外验收要求')).toBeTrue()
  } finally {
    globalThis.fetch = originalFetch
  }
})

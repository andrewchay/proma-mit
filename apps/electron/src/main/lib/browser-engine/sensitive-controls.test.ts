import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { hasSensitiveControls } from './sensitive-controls'

test('只接受完整的非敏感结果，命中、错误和空回执一律阻断并释放引用', async () => {
  for (const verdict of [false, true, undefined, 'false', 'exception']) {
    const commands: string[] = []
    const result = hasSensitiveControls(async (method): Promise<Record<string, unknown>> => {
      commands.push(method)
      if (method === 'DOM.performSearch') return { resultCount: 1, searchId: 'qa' }
      if (method === 'DOM.getSearchResults') return { nodeIds: [1] }
      if (method === 'DOM.resolveNode') return { object: { objectId: 'synthetic' } }
      if (method === 'Runtime.callFunctionOn') {
        if (verdict === 'exception') throw new Error('断开')
        return { result: { value: verdict } }
      }
      return {}
    })
    if (verdict === 'exception') await assert.rejects(result, /断开/)
    else assert.equal(await result, verdict !== false)
    assert.deepEqual(commands.slice(-2), ['Runtime.releaseObject', 'DOM.discardSearchResults'])
  }
})

test('搜索数量异常、结果丢失或超过上限时停止取证', async () => {
  for (const count of [0, 1, 65, -1, NaN, undefined]) {
    const blocked = await hasSensitiveControls(async () => ({ resultCount: count, searchId: 'qa' }))
    assert.equal(blocked, count !== 0)
  }
})

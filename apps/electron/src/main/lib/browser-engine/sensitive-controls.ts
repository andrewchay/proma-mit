type Send = (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>

// 只搜索控件，主进程不索取整棵 DOM、表单值、页面文本或截图。
const selector = [
  'input[type="password" i]', 'input[autocomplete~="one-time-code" i]',
  'input[autocomplete~="current-password" i]', 'input[autocomplete~="new-password" i]', 'iframe', 'frame',
].join(',')
const checkControl = `function () {
  if (!this.isConnected) return true
  if (!this.getClientRects().length || getComputedStyle(this).visibility === 'hidden') return false
  if (this.localName === 'input') return true
  return !this.contentDocument || this.getRootNode().mode === 'closed'
}`

/** CDP 检查闭合组件内的可见登录控件。检查失败或控件过多时停止本次取证。 */
export async function hasSensitiveControls(send: Send): Promise<boolean> {
  await send('DOM.getDocument', { depth: 0 })
  const { searchId, resultCount } = await send('DOM.performSearch', { query: selector, includeUserAgentShadowDOM: false })
  if (typeof searchId !== 'string' || !searchId) throw new Error('无法核对页面登录状态')
  try {
    if (typeof resultCount !== 'number' || !Number.isInteger(resultCount) || resultCount < 0 || resultCount > 64) return true
    if (!resultCount) return false
    const { nodeIds } = await send('DOM.getSearchResults', { searchId, fromIndex: 0, toIndex: resultCount })
    if (!Array.isArray(nodeIds) || nodeIds.length !== resultCount) return true
    for (const nodeId of nodeIds) {
      if (!Number.isInteger(nodeId) || nodeId <= 0) return true
      const { object } = await send('DOM.resolveNode', { nodeId })
      const objectId = (object as {objectId?: string} | undefined)?.objectId
      if (!objectId) return true
      try {
        const res = await send('Runtime.callFunctionOn', { objectId, functionDeclaration: checkControl, returnByValue: true })
        if (res.exceptionDetails || (res.result as {value?: unknown} | undefined)?.value !== false) return true
      } finally {
        await send('Runtime.releaseObject', { objectId })
      }
    }
    return false
  } finally {
    await send('DOM.discardSearchResults', { searchId })
  }
}

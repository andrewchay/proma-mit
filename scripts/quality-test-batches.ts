import ts from 'typescript'

/** 只读取顶层声明，不加载测试模块，也不求值 each 参数或 skipIf 条件。 */
export function qualityTestBatches(source: string): string[] {
  const file = ts.createSourceFile('quality.test.ts', source, ts.ScriptTarget.Latest)
  const names: string[] = []
  for (const statement of file.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue
    const call = statement.expression
    const callee = call.expression
    const target = ts.isCallExpression(callee) ? callee.expression : callee
    const owner = ts.isPropertyAccessExpression(target) ? target.expression : target
    if (!ts.isIdentifier(owner) || owner.text !== 'test') continue
    const title = call.arguments[0]
    if (!title || !ts.isStringLiteralLike(title)) continue
    const each = ts.isPropertyAccessExpression(target) && target.name.text === 'each'
    const parts = each ? title.text.split('%s') : [title.text]
    names.push(parts.map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\S]*'))
  }
  if (new Set(names).size !== names.length) throw new Error('质量测试名称重复，无法安全分组')
  const isolated = names.filter(name => /缺少公众号原文时只暂停竞品分析|最终手册经中间步骤依赖原始时间表/.test(name))
  const remaining = names.filter(name => !isolated.includes(name))
  const batches = isolated.map(name => [name])
  for (let start = 0; start < remaining.length; start += 8) batches.push(remaining.slice(start, start + 8))

  // 切换全局时钟的到期用例单独运行，其他用例保留原分组。
  const expiryCase = remaining.find(name => name.startsWith('Given已恢复的accept尚未执行而验证随后过期'))
  if (expiryCase) {
    const batch = batches.find(group => group.includes(expiryCase))!
    batch.splice(batch.indexOf(expiryCase), 1)
    batches.push([expiryCase])
  }

  // 先匹配的分组优先，避免参数模板与另一批的固定标题重叠。动态标题落在补集。
  const seen: string[] = []
  const patterns: string[] = []
  const excludeSeen = () => seen.length ? '(?!(?:' + seen.join('|') + ')$)' : ''
  for (const batch of batches) {
    if (!batch.length) continue
    patterns.push('^' + excludeSeen() + '(?:' + batch.join('|') + ')$')
    seen.push(...batch)
  }
  patterns.push('^' + excludeSeen() + '[\\s\\S]*$')
  return patterns
}

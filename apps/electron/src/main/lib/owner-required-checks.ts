import type { DevelopmentValidationCheck } from '@gravitas/shared'
import { BROWSER_CASE_PREFIX, parseOwnerBrowserCase } from './owner-runtime-browser-case'

/** 断言来自冻结命令。多文件的每份目标都必须独立满足整组断言。 */
export function ownerBrowserCoverageIssue(command: string, checks: readonly Pick<DevelopmentValidationCheck, 'id' | 'status'>[], targets?: readonly string[]): string | undefined {
  let ids: string[]
  try {
    if (!command.startsWith('browser:')) return '浏览器断言命令不符'
    ids = command.startsWith(BROWSER_CASE_PREFIX)
      ? ['case.' + parseOwnerBrowserCase(command).id]
      : command.slice('browser:'.length).split('+').map(id => id.trim())
  } catch { return '冻结的浏览器用例无法核对' }
  if (ids.some(id => !id) || new Set(ids).size !== ids.length) return '冻结断言为空或重复'
  // 独立读取旧回执时只能核对已有文件组。实跑及重新绑定快照时始终传入权威目标。
  const files = targets ?? [...new Set(checks.flatMap(({ id }) => id.includes('#') ? [id.slice(0, id.lastIndexOf('#'))] : []))]
  if (targets && !targets.length) return '缺少冻结的浏览器目标'
  const required = files.length > 1 || (!targets && files.length)
    ? files.flatMap(file => ids.map(id => file + '#' + id)) : ids
  const actual = new Map(checks.map(check => [check.id, check.status]))
  const missing = required.filter(id => !actual.has(id))
  if (missing.length) return '缺少必需断言：' + missing.join('、').slice(0, 500)
  if (actual.size !== checks.length || actual.size !== required.length) return '断言重复或不属于冻结命令'
  const incomplete = required.filter(id => actual.get(id) !== 'passed')
  if (incomplete.length) return '必需断言未通过：' + incomplete.join('、').slice(0, 500)
}

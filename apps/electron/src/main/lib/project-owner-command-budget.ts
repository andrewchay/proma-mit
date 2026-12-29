import type { OwnerExecutionRoleBudgetCap } from '@gravitas/shared'
import { ownerExecutionObject } from './project-owner-execution-input'

function fail(message: string): never {
  throw new Error('Owner命令：' + message)
}

export function parseRoleBudgetCaps(raw: unknown, maxCostMicros: number): OwnerExecutionRoleBudgetCap[] {
  let value: unknown
  try { value = typeof raw === 'string' ? JSON.parse(raw) : raw } catch { fail('授权岗位预算格式无效，保留原件核查') }
  if (!Array.isArray(value) || value.length > 200) fail('授权岗位预算格式无效，保留原件核查')
  const caps = value.map((item) => {
    const cap = ownerExecutionObject(item, ['roleKey', 'maxCostMicros'])
    if (typeof cap.roleKey !== 'string' || !cap.roleKey.trim() || !Number.isSafeInteger(cap.maxCostMicros) || Number(cap.maxCostMicros) <= 0 || Number(cap.maxCostMicros) > maxCostMicros) fail('授权岗位预算值无效，保留原件核查')
    return { roleKey: cap.roleKey, maxCostMicros: Number(cap.maxCostMicros) }
  }).sort((left, right) => left.roleKey < right.roleKey ? -1 : left.roleKey > right.roleKey ? 1 : 0)
  if (new Set(caps.map((cap) => cap.roleKey)).size !== caps.length) fail('授权岗位预算roleKey重复，保留原件核查')
  return caps
}

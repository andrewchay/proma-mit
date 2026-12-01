import { decideOwnerIntervention, scoreOwnerInterventions, type OwnerInterventionSample } from '../apps/electron/src/main/lib/project-owner-intervention-policy'

const path = process.argv[2]
if (!path) throw new Error('用法：bun scripts/replay-owner-interventions.ts <脱敏标注.jsonl>')
const decisions = new Set(['ask', 'continue', 'wait'])
const known = new Set<string>()
const content = await Bun.file(path).text()
const samples = content.split(/\r?\n/u).filter(line => line.trim()).map((line, index) => {
  const row: unknown = JSON.parse(line)
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`第 ${index + 1} 条记录格式无效`)
  const value = row as Record<string, unknown>
  const allowedFields = ['id', 'expected', 'actual', 'eligibleAt', 'askedAt', 'deadlineMs', 'providerStateKnown', 'budgetCheckpoint', 'prerequisite']
  const prerequisite = value.prerequisite
  const replay = typeof value.providerStateKnown === 'boolean'
  const actual = typeof value.providerStateKnown === 'boolean' ? decideOwnerIntervention({
    providerStateKnown: value.providerStateKnown, budgetCheckpoint: value.budgetCheckpoint === true,
    prerequisite: prerequisite === 'tool' || prerequisite === 'source' ? { kind: prerequisite, requirement: '' } : null,
  }) : value.actual
  if (Object.keys(value).some(key => !allowedFields.includes(key))
    || typeof value.id !== 'string' || !/^[a-zA-Z0-9._-]{1,100}$/u.test(value.id) || known.has(value.id)
    || !decisions.has(String(value.expected)) || !decisions.has(String(actual))
    || (replay && value.actual !== undefined)
    || (!replay && ('providerStateKnown' in value || 'budgetCheckpoint' in value || 'prerequisite' in value))
    || (value.budgetCheckpoint !== undefined && typeof value.budgetCheckpoint !== 'boolean')
    || (prerequisite !== undefined && prerequisite !== 'source' && prerequisite !== 'tool')
    || ['eligibleAt', 'askedAt', 'deadlineMs'].some(key => value[key] !== undefined && (!Number.isSafeInteger(value[key]) || Number(value[key]) < 0))) {
    throw new Error(`第 ${index + 1} 条记录包含重复 ID、未知字段或无效时刻`)
  }
  if (typeof value.eligibleAt === 'number' && typeof value.askedAt === 'number' && value.askedAt < value.eligibleAt) {
    throw new Error(`第 ${index + 1} 条记录的提问时刻早于可判断时刻`)
  }
  known.add(value.id)
  return { ...value, actual } as unknown as OwnerInterventionSample
})
const score = scoreOwnerInterventions(samples)
console.log(JSON.stringify(score, null, 2))
if (process.argv.includes('--strict') && score.correct !== score.total) process.exitCode = 1

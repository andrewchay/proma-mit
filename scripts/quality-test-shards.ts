import timings from './quality-test-timings.json'

interface TestShard {
  files: string[]
  milliseconds: number
}

const historicalMilliseconds: Readonly<Record<string, number>> = timings.milliseconds

function estimatedMilliseconds(path: string): number {
  return historicalMilliseconds[path] ?? timings.defaultMilliseconds
}

export function selectQualityTestShard(files: readonly string[], spec: string): string[] {
  const match = spec.match(/^([1-9]\d*)\/([1-9]\d*)$/)
  if (!match) throw new Error('测试分片格式应为 --shard=序号/总数，例如 --shard=1/3')
  const index = Number(match[1])
  const count = Number(match[2])
  if (index > count || count > files.length) {
    throw new Error('测试分片序号或总数超出可用范围')
  }

  // 长测试优先放到预计耗时最短的分片。只为慢文件保存历史耗时，新文件仍然参与测试。
  const ordered = [...files].sort((left, right) => estimatedMilliseconds(right) - estimatedMilliseconds(left)
    || (left < right ? -1 : left > right ? 1 : 0))
  const shards = Array.from({ length: count }, (): TestShard => ({ files: [], milliseconds: 0 }))
  for (const file of ordered) {
    const shard = shards.reduce((least, current) => current.milliseconds < least.milliseconds ? current : least)
    shard.files.push(file)
    shard.milliseconds += estimatedMilliseconds(file)
  }
  // 保留每个分片内部的原执行次序，文件内的专项测试批次仍由原运行器处理。
  return shards[index - 1]!.files.sort()
}

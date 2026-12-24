/** G49：跨源计算前，逐来源复用 G43 的实时权限与版本门禁。 */
import type { SourceContractAuthority, SourceContractScope } from './source-contract-service'
import { resolveSourceContract } from './source-contract-service'
import { compareSourceMetrics, type SourceComparisonResult, type SourceMetricSet } from '@gravitas/shared'

export function compareAuthorizedSourceMetrics(
  inputs: readonly SourceMetricSet[],
  scope: SourceContractScope,
  authorityFor: (sourceId: string) => SourceContractAuthority,
): SourceComparisonResult {
  for (const input of inputs) {
    resolveSourceContract(
      { source: input.source, snapshot: input.snapshot },
      scope,
      authorityFor(input.source.sourceId),
    )
  }
  return compareSourceMetrics(inputs)
}

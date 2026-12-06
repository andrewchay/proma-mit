import * as React from 'react'
import { DefaultResultRenderer } from './default-result'

const CostAuditSurface = React.lazy(() => import('./cost-audit-surface'))

const breakdowns = [
  { id: 'models', label: '按模型', prefix: '按模型: ' },
  { id: 'workspaces', label: '按工作区', prefix: '按工作区: ' },
  { id: 'sessions', label: '高费用会话', prefix: 'Top 会话: ' },
] as const

interface AuditSection {
  id: string
  label: string
  text: string
}

export interface CostAuditView {
  summary: string
  sections: [AuditSection, ...AuditSection[]]
}

/** 读取现有 RunCostAudit 文本协议，保留金额、标识和告警原文。 */
export function parseCostAuditResult(result: string): CostAuditView | null {
  if (result.length > 32_768) return null
  const lines = result.trimEnd().split(/\r?\n/)
  const [heading, current, previous] = lines
  if (!heading?.startsWith('费用审计（') || !current?.startsWith('本次总费用: ') || !previous?.startsWith('上一窗口费用: ')) return null

  const sections: AuditSection[] = []
  let nextLine = 3
  for (const { id, label, prefix } of breakdowns) {
    const line = lines[nextLine]
    if (!line?.startsWith(prefix)) continue
    sections.push({ id, label, text: line.slice(prefix.length) })
    nextLine++
  }
  const [status, ...alerts] = lines.slice(nextLine)
  const normal = status === '✓ 费用处于正常区间，无异常告警' && alerts.length === 0
  const alerted = status === '⚠ 告警:' && alerts.length > 0 && alerts.every(line => line.startsWith(' - '))
  if (!normal && !alerted) return null

  const alertSection = { id: 'alerts', label: '告警', text: normal ? status : alerts.join('\n') }
  return { summary: [heading, current, previous].join('\n'), sections: sections[0] ? [sections[0], ...sections.slice(1), alertSection] : [alertSection] }
}

class CostAuditSurfaceBoundary extends React.Component<{ fallback: React.ReactNode; children: React.ReactNode }, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  override render(): React.ReactNode {
    if (this.state.failed) {
      return <>
        <p role="status" className="mb-2 text-xs text-muted-foreground">交互视图暂不可用，已显示原始结果。</p>
        {this.props.fallback}
      </>
    }
    return this.props.children
  }
}

export function CostAuditResultRenderer({ result }: { result: string }): React.ReactElement {
  const view = React.useMemo(() => parseCostAuditResult(result), [result])
  const [interactive, setInteractive] = React.useState(false)
  const baseline = <DefaultResultRenderer result={result} isError={false} />
  if (!view || view.sections.length < 2) return baseline

  return <div className="min-w-0 space-y-2">
    <button
      type="button"
      className="rounded border px-2 py-1 text-xs text-foreground hover:bg-muted focus-visible:outline focus-visible:outline-2"
      onClick={() => setInteractive(!interactive)}
    >
      {interactive ? '查看原始结果' : '试用交互视图'}
    </button>
    {interactive ? (
      <CostAuditSurfaceBoundary key={result} fallback={baseline}>
        <React.Suspense fallback={baseline}>
          <CostAuditSurface view={view} />
        </React.Suspense>
      </CostAuditSurfaceBoundary>
    ) : baseline}
  </div>
}

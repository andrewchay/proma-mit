import type { OwnerReviewHistory } from '@gravitas/shared'

const validationKinds = { browser: '浏览器', endpoint: '真实接口', other: '本机验证' }
const endpointOutcomes = {
  passed: '响应符合约定', contract_mismatch: '响应字段不符合约定',
  request_failed: '请求失败', file_origin_denied: '响应缺少本地文件需要的跨域许可',
}
const states: Record<string, string> = {
  allowed: '已授权', denied: '已拒绝', invalidated: '已失效', expired: '已过期', pending: '待确认',
  queued: '排队中', running: '运行中或待恢复', completed: '已结束', failed: '失败',
  passed: '通过', missing: '待验证', stale: '范围已变化', timeout: '超时', unknown: '待核对',
  settled: '已结算', reserved: '已预留', released: '已释放', needs_reconcile: '待对账', not_started: '请求发送前撤销',
}
const time = (value: number) => new Date(value).toLocaleString('zh-CN')

export function OwnerRunAudit({ audit }: { audit: NonNullable<OwnerReviewHistory['audit']> }) {
  return (
    <details className="mt-3 rounded-lg bg-muted/40 p-3 text-xs">
      <summary className="cursor-pointer font-medium">运行证据</summary>
      <dl className="mt-2 space-y-2 break-all">
        <div><dt className="font-medium">授权</dt><dd>{time(audit.grantIssuedAt)} 至 {time(audit.grantExpiresAt)}</dd><dd className="font-mono">{audit.grantId}</dd></div>
        <div><dt className="font-medium">工作区与冻结来源</dt><dd className="font-mono">{audit.workspaceId} · {audit.sourceHash}</dd></div>
        {audit.artifactHash && <div><dt className="font-medium">成果版本</dt><dd className="font-mono">{audit.artifactHash}</dd></div>}
        {audit.workers.map(worker => <div key={worker.commandId}>
          <dt className="font-medium">{worker.role === 'executor' ? '执行员工' : '独立评审员'} · {states[worker.state] ?? worker.state}{worker.startedAt ? ` · ${time(worker.startedAt)}` : ''}</dt>
          <dd className="font-mono">员工 {worker.employeeId} · 命令 {worker.commandId}{worker.executionId && ` · 运行 ${worker.executionId}`}</dd>
        </div>)}
        {audit.controls.length > 0 && <div><dt className="font-medium">派工控制</dt>
          {audit.controls.map((item, index) => <dd key={index}>{item.paused ? '暂停' : '恢复'} · {time(item.at)}</dd>)}
        </div>}
        {audit.approvals.length > 0 && <div><dt className="font-medium">敏感动作授权</dt>
          {audit.approvals.map((item, index) => <dd key={index}>
            {item.toolName} · {item.reason === 'approval_expired' ? '已过期' : (states[item.status] ?? item.status)} · 请求 {time(item.requestedAt)}
            {item.decidedAt ? ` · 决定 ${time(item.decidedAt)}` : ''}{item.consumedAt ? ` · 认领 ${time(item.consumedAt)}` : ''} <code>{item.fingerprint}</code>
          </dd>)}
        </div>}
        {audit.validations.length > 0 && <div><dt className="font-medium">验证回执</dt>
          {audit.validations.map(item => <dd key={item.id}>
            {validationKinds[item.kind]} · {states[item.state] ?? item.state}
            {item.approvedAt ? ` · 本机用户确认 ${time(item.approvedAt)}` : ''}
            {item.at ? ` · 回执 ${time(item.at)}` : ''} <code>{item.id}</code>{item.digest && <> · <code>{item.digest}</code></>}
            {item.endpoint && <p>{item.endpoint.httpStatus === null ? '' : `HTTP ${item.endpoint.httpStatus} · `}{endpointOutcomes[item.endpoint.outcome]}
              {item.endpoint.failedFields.length > 0 && ` · ${item.endpoint.failedFields.join('、')}`}</p>}
            {item.interruptedBeforeStart?.length ? <p>此前确认后未发送请求 · {item.interruptedBeforeStart.map(time).join('、')}</p> : null}
          </dd>)}
        </div>}
      </dl>
    </details>
  )
}

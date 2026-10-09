/** Owner逐请求出口：derive→reserve→verify→fetch→settle五步镜像；Owner出口一律redirect:'error'；默认fake transport。 */
import { randomUUID } from 'node:crypto'
import * as store from './project-sqlite-store'
import { derivePilotRequestEnvelope, getPilotReviewedPriceEvidence } from './project-pilot-request-evidence'
import { PILOT_DEFAULT_PRICE_EVIDENCE_ID } from './project-pilot-request-exit'

const REQUEST_EVIDENCE_PATTERN = /^[a-f0-9]{64}$/
function injectStreamUsage(body: string): string {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>
    if (parsed && typeof parsed === 'object' && !('stream' in parsed) && !parsed.stream_options) return body
    if (parsed.stream === true || (parsed.stream_options as Record<string, unknown>)?.include_usage === true) {
      return JSON.stringify({ ...parsed, stream_options: { ...(parsed.stream_options as Record<string, unknown> | undefined), include_usage: true } })
    }
    return body
  } catch { return body }
}
export interface OwnerRequestFetchInput {
  commandId: string
  executionId: string
  sessionId: string
  priceEvidenceId?: string
  baseFetch: typeof globalThis.fetch
}
function reserveOwnerRequest(input: { requestId: string; commandId: string; executionId: string; sessionId: string; envelope: ReturnType<typeof derivePilotRequestEnvelope> }) {
  if ([input.requestId, input.commandId, input.executionId, input.sessionId].some(id => typeof id !== 'string' || !id.trim())
    || !REQUEST_EVIDENCE_PATTERN.test(input.envelope?.requestEvidenceId ?? '')
    || !Number.isSafeInteger(input.envelope?.inputTokenCeiling) || input.envelope.inputTokenCeiling <= 0
    || !Number.isSafeInteger(input.envelope?.outputTokenCeiling) || input.envelope.outputTokenCeiling <= 0) {
    throw new Error('Owner请求身份或包络无效')
  }
  const evidence = getPilotReviewedPriceEvidence(input.envelope.priceEvidenceId)
  if (!evidence) throw new Error('Owner价格证据未审核，拒绝预留')
  if (input.envelope.inputRateMicrosPerMillion !== evidence.inputMicrosPerMillion
    || input.envelope.outputRateMicrosPerMillion !== evidence.outputMicrosPerMillion
    || input.envelope.extraCostCeilingMicros !== evidence.extraCostCeilingMicros
    || input.envelope.inputTokenCeiling > evidence.maxModelInputTokens
    || input.envelope.outputTokenCeiling > evidence.maxModelOutputTokens) {
    throw new Error('Owner请求包络与价格证据不一致')
  }
  const database = store.getProjectDb()
  let reserved = 0
  database.transaction(() => {
    const command = database.prepare("SELECT project_id, grant_id, state, reserved_cost_micros FROM project_owner_execution_commands WHERE id=? AND execution_id=?").get(input.commandId, input.executionId) as { project_id: string; grant_id: string; state: string; reserved_cost_micros: number } | undefined
    const execution = store.getAgentExecution(input.executionId)
    const grant = command && database.prepare("SELECT state, expires_at FROM project_owner_execution_grants WHERE id=? AND project_id=?").get(command.grant_id, command.project_id) as { state: string; expires_at: number } | undefined
    if (!command || !execution || !grant || command.state !== 'running' || grant.state !== 'active'
      || grant.expires_at <= Date.now() || execution.status !== 'running'
      || execution.ownerCommandId !== input.commandId || execution.sessionId !== input.sessionId) {
      throw new Error('Owner请求归属或活动授权无法核验')
    }
    if (database.prepare('SELECT 1 FROM project_owner_execution_request_reservations WHERE request_id=?').get(input.requestId)) throw new Error('Owner请求ID已预留，不得重复发送')
    if (database.prepare('SELECT 1 FROM project_owner_execution_request_reservations WHERE execution_id=? AND request_evidence_id=?').get(input.executionId, input.envelope.requestEvidenceId)) throw new Error('Owner请求体指纹已预留，不得重复发送')
    reserved = Math.ceil(input.envelope.inputTokenCeiling * evidence.inputMicrosPerMillion / 1_000_000)
      + Math.ceil(input.envelope.outputTokenCeiling * evidence.outputMicrosPerMillion / 1_000_000)
      + input.envelope.extraCostCeilingMicros
    const alreadyReserved = database.prepare(`SELECT COALESCE(SUM(CASE WHEN state='settled' THEN settled_cost_micros ELSE reserved_cost_micros END), 0) AS total
      FROM project_owner_execution_request_reservations WHERE command_id=?`).get(input.commandId) as { total: number }
    if (!Number.isSafeInteger(command.reserved_cost_micros) || command.reserved_cost_micros <= 0
      || !Number.isSafeInteger(alreadyReserved.total) || alreadyReserved.total + reserved > command.reserved_cost_micros) {
      throw new Error('Owner请求预留超过命令授权额度，拒绝发送')
    }
    database.prepare(`INSERT INTO project_owner_execution_request_reservations
      (request_id, command_id, execution_id, session_id, request_evidence_id, price_evidence_id, reserved_cost_micros, settled_cost_micros, state, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'reserved', ?)`).run(input.requestId, input.commandId, input.executionId, input.sessionId, input.envelope.requestEvidenceId, input.envelope.priceEvidenceId, reserved, Date.now())
  })()
  return reserved
}
function verifyOwnerRequestBody(requestId: string, body: string, priceEvidenceId: string): void {
  const evidenceId = derivePilotRequestEnvelope({ body, priceEvidenceId }).requestEvidenceId
  const row = store.getProjectDb().prepare('SELECT request_evidence_id FROM project_owner_execution_request_reservations WHERE request_id=?').get(requestId) as { request_evidence_id: string } | undefined
  if (!row || row.request_evidence_id !== evidenceId) throw new Error('Owner请求体与预留指纹不一致，拒绝发送')
}
async function settleOwnerAfterResponse(requestId: string, response: Response): Promise<Response> {
  const row = store.getProjectDb().prepare('SELECT reserved_cost_micros FROM project_owner_execution_request_reservations WHERE request_id=?').get(requestId) as { reserved_cost_micros: number } | undefined
  if (!response.ok) {
    store.getProjectDb().prepare("UPDATE project_owner_execution_request_reservations SET state='needs_reconcile' WHERE request_id=? AND state='reserved'").run(requestId)
    return response
  }
  store.getProjectDb().prepare("UPDATE project_owner_execution_request_reservations SET state='settled', settled_cost_micros=? WHERE request_id=? AND state='reserved'").run(row?.reserved_cost_micros ?? 0, requestId)
  return response
}
/** Owner受控出口：字符串body fail-closed、include_usage注入、预留→核验→发送→结算。 */
export function createOwnerRequestFetch(input: OwnerRequestFetchInput): typeof globalThis.fetch {
  const ownerFetch = async (rawInput: Parameters<typeof globalThis.fetch>[0], rawInit?: Parameters<typeof globalThis.fetch>[1]): Promise<Response> => {
    const init = rawInit ?? {}
    if (typeof init.body !== 'string' || init.body.length === 0) throw new Error('Owner受控出口无法核验请求体，拒绝发送')
    const finalBody = injectStreamUsage(init.body)
    const envelope = derivePilotRequestEnvelope({ body: finalBody, priceEvidenceId: input.priceEvidenceId ?? PILOT_DEFAULT_PRICE_EVIDENCE_ID })
    const requestId = `owner-${randomUUID()}`
    reserveOwnerRequest({ requestId, commandId: input.commandId, executionId: input.executionId, sessionId: input.sessionId, envelope })
    verifyOwnerRequestBody(requestId, finalBody, input.priceEvidenceId ?? PILOT_DEFAULT_PRICE_EVIDENCE_ID)
    // Owner出口一律redirect:'error'：发送前核验出口origin属冻结渠道（调用方在参数比对集内完成）。
    const response = await input.baseFetch(rawInput, { ...init, body: finalBody, redirect: 'error' })
    return settleOwnerAfterResponse(requestId, response)
  }
  return Object.assign(ownerFetch, { preconnect: () => {} })
}
export function getOwnerRequestReservation(requestId: string): { state: string; settledCostMicros: number | null } | null {
  const row = store.getProjectDb().prepare('SELECT state, settled_cost_micros FROM project_owner_execution_request_reservations WHERE request_id=?').get(requestId) as { state: string; settled_cost_micros: number | null } | undefined
  return row ? { state: row.state, settledCostMicros: row.settled_cost_micros } : null
}

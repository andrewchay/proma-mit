import { getProject, listProjects } from './project-sqlite-store'
import { reconcilePilotOverview } from './project-pilot-intent-store'
import { dispatchReadyPilotIntents } from './project-pilot-dispatch'
import { getPilotControlSnapshot } from './project-pilot-control'
import type { PilotDispatchDependencies } from './project-pilot-dispatch'
import { onTaskChange } from './project-service'
import { onProjectChainChange } from './project-chain-service'

const RECONCILE_INTERVAL_MS = 30_000
let requestActivePilotReconcile: (() => void) | null = null

/** 系统唤醒后通过同一串行入口立即重读所有项目状态。 */
export function reconcilePilotProjectsAfterWake(): void {
  requestActivePilotReconcile?.()
}

/** 后台对账的可注入面：生产默认走受控出口与控制面快照；测试注入以避免 mock.module 的进程级泄漏。 */
export interface PilotBackgroundDependencies {
  inspectReadiness?: PilotDispatchDependencies['inspectReadiness']
  startExecution?: PilotDispatchDependencies['startExecution']
  inspectGrantStatus?: (projectId: string) => string
}

export async function reconcileAllPilotProjects(signal?: AbortSignal, dependencies?: PilotBackgroundDependencies): Promise<void> {
  const inspectGrantStatus = dependencies?.inspectGrantStatus
    ?? ((projectId: string) => getPilotControlSnapshot(projectId).grantStatus)
  const dispatchDependencies = dependencies
    ? {
        inspectReadiness: dependencies.inspectReadiness!,
        startExecution: dependencies.startExecution!,
      }
    : undefined
  for (const project of listProjects(false)) {
    if (signal?.aborted) break
    if (getProject(project.id)?.archivedAt != null) continue
    try {
      const snapshot = await reconcilePilotOverview(project.id, signal)
      if (signal?.aborted) break
      // ready_candidate：待派发的执行/手工评审候选；review_candidate：交付提交后的自动评审/返工环路（A03）。
      const dispatchableIntentIds = snapshot.intents
        .filter((intent) => intent.kind === 'ready_candidate' || intent.kind === 'review_candidate')
        .map((intent) => intent.id)
      if (dispatchableIntentIds.length > 0 && getProject(project.id)?.archivedAt == null && inspectGrantStatus(project.id) === 'active') {
        await dispatchReadyPilotIntents(project.id, dispatchableIntentIds, signal, dispatchDependencies)
      }
    } catch (error) {
      if (signal?.aborted) break
      console.warn(`[Pilot] 项目对账或受控派发失败 project=${project.id}`, error)
    }
  }
}

/** 应用存活期间定期对账；仅在活动授权和全部硬门禁通过后进入唯一受控派发入口。 */
export function startPilotBackgroundReconcile(dependencies?: PilotBackgroundDependencies): () => void {
  let stopped = false
  const controller = new AbortController()
  let running: Promise<void> | null = null
  let rerunRequested = false
  const reconcile = (): Promise<void> => {
    if (stopped) return Promise.resolve()
    if (running) {
      rerunRequested = true
      return running
    }
    running = (async () => {
      do {
        rerunRequested = false
        try {
          await reconcileAllPilotProjects(controller.signal, dependencies)
        } catch (error) {
          // 扫描失败时仍兑现运行期间收到的任务事件；没有补跑请求则交给调用方记录错误。
          if (!rerunRequested || stopped) throw error
          console.warn('[Pilot] 对账失败，收到任务变化后重试', error)
        }
      } while (rerunRequested && !stopped)
    })().finally(() => { running = null })
    return running
  }
  // 任务事件即时唤醒；运行中的扫描只追加一次补跑，周期扫描继续补偿删除等缺项目身份的事件。
  const unsubscribe = onTaskChange((task) => {
    if (!task || stopped || getProject(task.projectId)?.archivedAt != null) return
    void reconcile().catch((error) => {
      if (!controller.signal.aborted) console.warn(`[Pilot] 任务事件对账或受控派发失败 project=${task.projectId}`, error)
    })
  })
  const unsubscribeChain = onProjectChainChange((projectId) => {
    if (stopped || getProject(projectId)?.archivedAt != null) return
    void reconcile().catch((error) => {
      if (!controller.signal.aborted) console.warn(`[Pilot] 项目链事件对账或受控派发失败 project=${projectId}`, error)
    })
  })
  const requestReconcile = (): void => {
    void reconcile().catch((error) => {
      if (!controller.signal.aborted) console.warn('[Pilot] 唤醒后项目对账或受控派发失败', error)
    })
  }
  requestActivePilotReconcile = requestReconcile
  // 启动时补偿上次关闭后的变更，后续周期性重读权威数据。
  requestReconcile()
  const timer = setInterval(() => {
    requestReconcile()
  }, RECONCILE_INTERVAL_MS)
  timer.unref()
  return () => {
    stopped = true
    if (requestActivePilotReconcile === requestReconcile) requestActivePilotReconcile = null
    controller.abort()
    clearInterval(timer)
    unsubscribe()
    unsubscribeChain()
  }
}

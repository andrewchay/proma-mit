/** 本地只读复核。输入仅限用户选定、已获授权的脱敏导出，结果不回写正式项目。 */
import { readFileSync } from 'node:fs'
import { outcomeBaseline, replayFollow } from '../apps/electron/src/main/lib/owner-outcomes'
import { replayDenominator, decideTrial, denominatorReminder } from '../apps/electron/src/main/lib/owner-correction-trial'
import type { Mandate, Claim, FollowEvent } from '../apps/electron/src/main/lib/owner-outcomes'
import type { CorrectionSample, TrialDecision } from '../apps/electron/src/main/lib/owner-correction-trial'

interface ExportData {
  window?: { start: number; end: number; mandates: Mandate[]; claims: Claim[] }
  ci?: { authorized: boolean; events: FollowEvent[] }
  trial?: {
    project: string
    samples: (Omit<CorrectionSample,'read'> & { pair?: ReturnType<CorrectionSample['read']> })[]
    history?: TrialDecision[]
    decision?: TrialDecision
    draft?: { version: number; task: string; text: string }
  }
}
export function reviewExport({ window, ci, trial }: ExportData) {
  const metrics = window && outcomeBaseline(window.start,window.end,window.mandates,window.claims)
  const follow = ci && replayFollow(ci.events,ci.authorized === true)
  if (!trial) return { metrics, follow }
  const replay = replayDenominator(trial.project,trial.samples.map(s=>({
    id:s.id, project:s.project, authorized:s.authorized, difficulty:s.difficulty, source:s.source,
    read:()=>{
      if (!s.pair) throw Error('缺少原稿')
      return s.pair
    },
  })))
  const { draft, decision } = trial
  const prior = trial.history ?? []
  const history = decision ? decideTrial(prior,decision,replay) : prior
  const reminder = draft && denominatorReminder(history,replay,draft.version,draft.task,draft.text)
  return { metrics, follow, replay, history, reminder }
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw Error('用法 bun scripts/owner-verification-pilot.ts <脱敏导出.json>')
  console.log(JSON.stringify(reviewExport(JSON.parse(readFileSync(process.argv[2]!, 'utf8'))),null,2))
}

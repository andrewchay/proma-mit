import type { InspectionReplay } from '@gravitas/shared'

/** 基线关闭提醒。按同一批样例计数，采纳仍以主进程重新核验为准。 */
export function replayScores(rows: InspectionReplay['rows']) {
  const controls = rows.filter(row => row.sample === 'control')
  const ratio = (correct: number, total: number) => total ? correct + '/' + total : '无样本'
  return {
    previous: ratio(rows.filter(row => row.sample !== 'before').length, rows.length),
    candidate: ratio(rows.filter(row => row.flagged === (row.sample === 'before')).length, rows.length),
    controls: ratio(controls.filter(row => !row.flagged).length, controls.length),
  }
}

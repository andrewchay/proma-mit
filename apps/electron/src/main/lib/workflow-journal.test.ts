import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { getWorkflowRunPath, getWorkflowRunEventsPath } from './config-paths'
import { listWorkflowRunEvents, listWorkflowRunCheckpoints } from './workflow-journal'

// 只给临时副本插入进程终止点，不给正式安装包增加任何故障开关。
for (const [window, marker] of [
  ['意向', '  recoverTransition(workflowId, run.id)'],
  ['快照', '  append(eventPath,'],
  ['事件', '  if (latest?.id !== checkpoint.id) append('],
  ['回执', '  rmSync(pending)'],
] as const) {
  test('Given 已写入' + window + ' When 子进程被强杀 Then 恢复同一回执和事件且不重复', () => {
    const root = mkdtempSync(join(tmpdir(), 'ar12-workflow-'))
    const before = process.env.PROMA_TEST_CONFIG_DIR
    process.env.PROMA_TEST_CONFIG_DIR = root
    try {
      const file = join(root, 'fault.test.ts')
      const src = readFileSync(join(import.meta.dir, 'workflow-journal.ts'), 'utf8')
      expect(src.split(marker)).toHaveLength(2)
      const code = src.replaceAll("from './", "from '" + import.meta.dir + "/")
        .replace(marker, "  process.kill(process.pid, 'SIGKILL')\n" + marker)
      writeFileSync(file, code + `
        commitTransition('wf', {id:'run',snapshot:{definitionId:'wf'},status:'blocked'},
          {id:'evt',runId:'run',occurredAt:1,type:'run_blocked'},[])
      `)
      const path = getWorkflowRunPath('wf','run')
      appendFileSync(getWorkflowRunEventsPath('wf','run'), '{"broken":')
      const child = spawnSync(process.execPath, ['test', file], { env: process.env, timeout: 10000 })
      expect(child.signal, child.stderr.toString()).toBe("SIGKILL")
      expect(existsSync(path + '.pending')).toBe(true)
      for (let pass = 0; pass < 2; pass++) {
        expect(listWorkflowRunEvents('wf','run').map(e => e.id)).toEqual(['evt'])
        expect(listWorkflowRunCheckpoints('wf','run').map(c => c.id)).toEqual(['evt'])
        expect(JSON.parse(readFileSync(path, 'utf8')).status).toBe('blocked')
        expect(existsSync(path + '.pending')).toBe(false)
      }
      writeFileSync(path + '.pending', '{"invalid":1}')
      expect(() => listWorkflowRunEvents('wf','run')).toThrow('意向无法核对')
      expect(existsSync(path + '.pending')).toBe(true)
    } finally {
      if (before === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
      else process.env.PROMA_TEST_CONFIG_DIR = before
      rmSync(root, { recursive: true, force: true })
    }
  })
}

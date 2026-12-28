/** 仅由隔离测试打包运行，每个进程只操作一个测试项目。 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, writeSync } from 'node:fs'
import { closeProjectDb, getProjectDb, initProjectDb } from '../project-sqlite-store'
import { reserveAndQueueAutonomousOwnerCommand } from '../project-owner-execution-command'
import { claimOwnerCommandStart, recordOwnerCommandHandoffIntent, recordOwnerRuntimeStarted } from '../project-owner-execution-start'
import { recoverInterruptedOwnerRuntimeExecutions } from '../project-owner-execution-stop'
import { readOwnerGrantUsage } from '../project-owner-execution-settlement'

const [, , stage, request, log] = process.argv
function checkpoint(name: string) {
  if (stage !== name) return
  writeSync(1, 'READY ' + name + '\n')
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000)
  throw Error('未收到强杀信号')
}

async function run() {
  assert(process.env.PROMA_TEST_CONFIG_DIR && request && log)
  const { subject, input } = JSON.parse(request)
  await initProjectDb()
  const db = getProjectDb()
  assert.equal(db.constructor.name, 'NativeSqliteCompat')
  if (stage === 'initialize') return
  const queue = () => reserveAndQueueAutonomousOwnerCommand(subject, input)
  const commands = () => db.prepare(`SELECT c.state, c.id, c.execution_id, c.reserved_cost_micros, c.actual_cost_micros,
    e.status,e.session_id,g.state AS grantState FROM project_owner_execution_commands c
    JOIN agent_executions e ON e.id=c.execution_id JOIN project_owner_execution_grants g ON g.id=c.grant_id
    WHERE c.project_id=?`).all(subject.projectId) as Array<{id:string; execution_id:string; session_id:string; status:string}>
  if (stage === 'recover') {
    const before = commands()
    const row = before[0]
    if (row?.status === 'running') {
      const recovered = recoverInterruptedOwnerRuntimeExecutions(Date.now(), row.execution_id)
      assert.equal(recovered.length, 1)
      assert.deepEqual(recoverInterruptedOwnerRuntimeExecutions(Date.now(), row.execution_id), [])
      assert.throws(queue, /不自动重试/)
      assert.throws(() => recordOwnerRuntimeStarted(row.execution_id, row.id, subject.projectId, row.session_id, 'late', Date.now(), null), /不匹配/)
      writeSync(1, 'RESULT ' + JSON.stringify({ before, after: commands(), recovery: recovered[0], usage: readOwnerGrantUsage(input.grantId) }) + '\n')
    } else {
      const queued = queue()
      assert.equal(queue().executionId, queued.executionId)
      writeSync(1, 'RESULT ' + JSON.stringify({ before, after: commands(), usage: readOwnerGrantUsage(input.grantId) }) + '\n')
    }
    return
  }

  // 截在真实 SQL 写入之后、事务提交之前，不能给生产代码加测试开关。
  if (stage === 'reserved' || stage === 'receipt-pending') {
    const sqlPart = stage === 'reserved' ? 'INSERT INTO project_owner_execution_commands' : 'INSERT INTO project_owner_execution_start_receipts'
    const prepare = db.prepare.bind(db)
    db.prepare = sql => {
      const statement = prepare(sql)
      if (sql.includes(sqlPart)) {
        const execute = statement.run.bind(statement)
        statement.run = (...args) => {
          const result = execute(...args)
          assert(db.isTransactionActive())
          checkpoint(stage)
          return result
        }
      }
      return statement
    }
  }
  // 两个独立连接均就绪后由父进程同时放行。
  if (stage === 'race') {
    writeSync(1, 'ARMED\n')
    const flag = new Int32Array(new SharedArrayBuffer(4))
    while (!existsSync(log + '.go')) Atomics.wait(flag, 0, 0, 2)
  }
  const { executionId, commandId } = queue()
  checkpoint('queued')
  const session = randomUUID()
  claimOwnerCommandStart(executionId, commandId, input.expectedRevalidationRevision, session)
  checkpoint('claimed')
  const send = () => {
    recordOwnerCommandHandoffIntent(executionId, commandId, session)
    checkpoint('intent')
    // 接收端故意不去重，每次调用都写一条。发送进程重启不会清空。
    execFileSync(process.execPath, ['-e', 'require("node:fs").appendFileSync(process.argv[1], process.argv[2]+"\\n")', log, commandId])
  }
  send()
  if (stage === 'race') {
    writeSync(1, 'ACCEPTED\n')
    return
  }
  if (stage === 'duplicate') {
    try { send() } catch (error) { assert.match(String(error), /交接意向状态已变化/) }
    return
  }
  checkpoint('sent')
  recordOwnerRuntimeStarted(executionId, commandId, subject.projectId, session, 'synthetic', Date.now(), process.pid)
  checkpoint('receipt')
  throw Error('未命中预期窗口')
}
run().catch(error => {
  if (stage !== 'race' || !/已有终态|24 小时|状态已变化|非释放命令|无法核验|已有活动|已有.*命令/.test(String(error))) throw error
  writeSync(1, 'REJECTED ' + String(error) + '\n')
}).finally(() => closeProjectDb())

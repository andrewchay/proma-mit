import { expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SEEDANCE_RECONCILIATION_REQUIRED, SEEDANCE_SOURCE_CHANGED } from './editorial-seedance-dispatch'
import { createHash } from 'node:crypto'

const fixture = join(import.meta.dir, '../testing/editorial-seedance-crash-child.ts')
const crashTest = process.platform === 'win32' ? test.skip : test

function launch(root: string, stage: string, mode = 'original') {
  return Bun.spawn([process.execPath, fixture, stage, mode], {
    env: { ...process.env, PROMA_TEST_CONFIG_DIR: root, PROMA_ALLOW_MULTI_INSTANCE: '0' },
    stdout: 'pipe', stderr: 'inherit',
  })
}

async function configureBudget(root: string, limit: number, expiresAt = Date.now() + 600_000) {
  await writeFile(join(root, 'editorial-seedance-budget.json'), JSON.stringify({
    channelId: 'fixture-channel', channelUpdatedAt: 1, model: 'fixture-seedance', baseUrl: 'https://provider.invalid/api/v3',
    version: 'synthetic-v1', expiresAt, perShotFen: 100, operationLimitFen: limit,
  }))
}

async function forceKillAt(root: string, stage: string, mode = 'original') {
  await configureBudget(root, 250)
  const child = launch(root, stage, mode)
  const reader = child.stdout.getReader()
  const decoder = new TextDecoder()
  let received = ''
  try {
    await Promise.race([
      (async () => {
        while (!received.includes('G30_CRASH_POINT')) {
          const chunk = await reader.read()
          if (chunk.done) throw new Error('子进程未到达强杀点：' + received)
          received += decoder.decode(chunk.value, { stream: true })
        }
      })(),
      Bun.sleep(5000).then(() => { throw new Error('等待 Seedance 强杀点超时') }),
    ])
  } finally {
    child.kill('SIGKILL')
    await child.exited
    reader.releaseLock()
  }
  expect(child.signalCode).toBe('SIGKILL')
}

async function configureFrameBudget(root: string) {
  const key = createHash('sha256').update(JSON.stringify(['fixture-channel', 'fixture-seedance', 'first-frame'])).digest('hex')
  await writeFile(join(root, 'editorial-seedance-budget-' + key + '.json'), JSON.stringify({
    channelId: 'fixture-channel', channelUpdatedAt: 1, model: 'fixture-seedance', baseUrl: 'https://provider.invalid/api/v3',
    version: 'synthetic-frame-v1', expiresAt: Date.now() + 600_000, perShotFen: 184, operationLimitFen: 184, mode: 'first-frame',
  }))
}

test('图生预算独立，拒绝外发或图片不符时不派发，原图只提交一次', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gravitas-seedance-frame-'))
  try {
    await configureBudget(root, 250)
    expect((await runFixture(root, 'fresh', 'frame')).result.error).toContain('配置首帧图生预算')
    await configureFrameBudget(root)
    const declined = await runFixture(root, 'fresh', 'frame-decline')
    expect(declined.confirmation).toMatchObject({ additionalFen: 184, firstFrame: { width: 720, height: 1280 } })
    expect(declined.result.error).toContain('未确认外发')
    expect((await runFixture(root, 'fresh', 'frame-mismatch')).result.error).toContain('与授权图片不符')
    expect(await Bun.file(join(root, 'synthetic-provider.jsonl')).exists()).toBe(false)
    const accepted = await runFixture(root, 'fresh', 'frame')
    expect(accepted.result.status).toBe('success')
    expect(accepted.receipts[0]).toMatchObject({ firstFrame: accepted.confirmation.firstFrame, reservation: { estimatedFen: 184 } })
    const recovered = await runFixture(root, 'restart', 'frame')
    expect(recovered.result.status).toBe('success')
    expect(recovered.confirmation).toBeUndefined()
    expect((await providerCalls(root)).map(call => call.method)).toEqual(['POST', 'GET', 'GET'])
    expect(await readFile(join(root, 'unknown-actions.jsonl'), 'utf8')).not.toMatch(/data:image|fixture-private-prompt|fixture-secret/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

crashTest('首帧提交窗口强杀，未知回执阻止换图重提，已落盘只查询原任务', async () => {
  for (const stage of ['before-receipt', 'after-receipt']) {
    const root = await mkdtemp(join(tmpdir(), 'gravitas-seedance-frame-crash-'))
    try {
      await configureFrameBudget(root)
      await forceKillAt(root, stage, 'frame')
      if (stage === 'before-receipt') {
        expect((await runFixture(root, 'fresh', 'frame-other')).result.error).toBe(SEEDANCE_RECONCILIATION_REQUIRED)
        expect((await checkRestart(root, 'frame')).recovery).toBe('needs-reconciliation')
        expect((await providerCalls(root)).map(call => call.method)).toEqual(['POST'])
      } else {
        expect((await checkRestart(root, 'frame')).result.status).toBe('success')
        expect((await providerCalls(root)).map(call => call.method)).toEqual(['POST', 'GET', 'GET'])
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
}, 15_000)

async function runFixture(root: string, stage: string, mode?: string) {
  const child = launch(root, stage, mode)
  const output = await new Response(child.stdout).text()
  expect(await child.exited).toBe(0)
  const lines = output.split('\n')
  const read = (tag: string) => {
    const line = lines.find(item => item.startsWith(tag + ' '))
    return line && JSON.parse(line.slice(tag.length + 1))
  }
  return {
    recovery: read('G30_RECOVERY'),
    result: read('G30_RESULT'),
    confirmation: read('G30_CONFIRM'),
    receipts: read('G30_RECEIPTS'),
  }
}

async function checkRestart(root: string, mode?: string) {
  const { recovery, result } = await runFixture(root, 'restart', mode)
  return { recovery, result }
}

async function providerCalls(root: string) {
  const text = await readFile(join(root, 'synthetic-provider.jsonl'), 'utf8')
  return text.trim().split('\n').map(line => JSON.parse(line) as { method: string; taskId: string })
}

crashTest('供应商已受理、本机尚无回执时强杀，重启进入待对账且只创建一次', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gravitas-seedance-crash-'))
  try {
    await forceKillAt(root, 'before-receipt')
    for (const mode of ['original', 'changed']) {
      expect(await checkRestart(root, mode)).toEqual({
        recovery: 'needs-reconciliation',
        result: { status: 'failed', taskId: '', error: SEEDANCE_RECONCILIATION_REQUIRED },
      })
    }
    expect(await providerCalls(root)).toEqual([{ method: 'POST', taskId: 'fixture-accepted-original' }])
    const pending = await readFile(join(root, 'unknown-actions.jsonl'), 'utf8')
    expect(pending).toContain('"type":"interrupted"')
    expect(pending).toContain('"estimatedFen":100')
    expect(pending).toContain('"actualFen":null')
    expect(pending.match(/"type":"dispatched"/g)).toHaveLength(1)
    for (const forbidden of ['fixture-secret', 'fixture-private-prompt', 'fixture-url-secret']) {
      expect(pending).not.toContain(forbidden)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 15_000)

test('升级后复用旧提示词格式的已受理任务，照原渠道只查询一次', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gravitas-seedance-wire-upgrade-'))
  try {
    await configureBudget(root, 250)
    const taskId = 'fixture-accepted-original'
    expect((await runFixture(root, 'legacy')).result).toEqual({ status: 'success', taskId })
    expect(await checkRestart(root)).toEqual({
      recovery: 'resumable', result: { status: 'success', taskId },
    })
    expect(await providerCalls(root)).toEqual([{ method: 'POST', taskId }, { method: 'GET', taskId }])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 15_000)

crashTest('已落盘任务号后强杀，重启只查询原任务，渠道凭据切换时拒绝查询', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gravitas-seedance-crash-'))
  try {
    await forceKillAt(root, 'after-receipt')
    for (const mode of ['changed', 'different-channel']) {
      expect(await checkRestart(root, mode)).toEqual({
        recovery: 'resumable',
        result: { status: 'failed', taskId: '', error: SEEDANCE_SOURCE_CHANGED },
      })
    }
    await configureBudget(root, 250, Date.now() - 1)
    expect(await checkRestart(root)).toEqual({
      recovery: 'resumable',
      result: { status: 'success', taskId: 'fixture-accepted-original' },
    })
    const replay = await runFixture(root, 'restart')
    expect(replay.confirmation).toBeUndefined()
    expect(replay.receipts).toEqual([expect.objectContaining({
      reservation: expect.objectContaining({ estimatedFen: 100, actualFen: null, unit: 'CNY-fen' }),
    })])
    expect((await readFile(join(root, 'unknown-actions.jsonl'), 'utf8')).match(/"type":"dispatched"/g)).toHaveLength(1)
    expect(await providerCalls(root)).toEqual(['POST', 'GET', 'GET', 'GET'].map(method => ({
      method, taskId: 'fixture-accepted-original',
    })))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 15_000)

test('未授权、拒绝、超额或费率过期时不提交，也不占额', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gravitas-seedance-budget-'))
  try {
    await configureBudget(root, 150)
    const denied = await runFixture(root, 'fresh', 'no-approval')
    expect(denied.result.error).toContain('需要在工作台确认')
    const over = await runFixture(root, 'multi-first')
    expect(over.result.error).toContain('超出已配置的预算上限')
    expect(over.confirmation).toBeUndefined()

    const declined = await runFixture(root, 'fresh', 'decline')
    expect(declined.confirmation).toMatchObject({ shotCount: 1, additionalFen: 100, committedFen: 0, limitFen: 150 })
    expect(declined.result.error).toContain('未确认外发')
    const image = await runFixture(root, 'fresh', 'image')
    expect(image.result.error).toContain('仅允许所选 Seedance 模型接收镜头提示词')
    await configureBudget(root, 250, Date.now() - 1)
    const expired = await runFixture(root, 'fresh')
    expect(expired.result.error).toContain('已过期')
    expect(expired.receipts).toEqual([])
    expect(await Bun.file(join(root, 'unknown-actions.jsonl')).exists()).toBe(false)
    expect(await Bun.file(join(root, 'synthetic-provider.jsonl')).exists()).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 15_000)

test('落盘派发意图后撤权会释放占额且不提交，重新明确授权后可提交', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gravitas-seedance-revoke-'))
  try {
    await configureBudget(root, 250)
    const revoked = await runFixture(root, 'fresh', 'revoke')
    expect(revoked.result.error).toContain('授权或对应费率已失效')
    expect(revoked.receipts).toEqual([])
    const journal = await readFile(join(root, 'unknown-actions.jsonl'), 'utf8')
    expect(journal).toContain('释放本次费用预留')
    expect(await Bun.file(join(root, 'synthetic-provider.jsonl')).exists()).toBe(false)

    const authorized = await runFixture(root, 'fresh')
    expect(authorized.recovery).toBeNull()
    expect(authorized.result).toMatchObject({ status: 'success' })
    expect(authorized.receipts).toHaveLength(1)
    expect((await providerCalls(root)).map(call => call.method)).toEqual(['POST', 'GET'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 15_000)

test('部分完成后重开同一作业，新镜头仍受旧占额约束', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gravitas-seedance-cumulative-'))
  try {
    await configureBudget(root, 250)
    const first = await runFixture(root, 'multi-first')
    expect(first.confirmation).toMatchObject({ shotCount: 2, additionalFen: 200, committedFen: 0 })
    expect(first.result).toMatchObject({ status: 'success' })
    const changed = await runFixture(root, 'multi-second', 'changed')
    expect(changed.result.error).toContain('已受理镜头绑定原渠道与凭据')
    await configureBudget(root, 150)
    const over = await runFixture(root, 'multi-second')
    expect(over.result.error).toContain('超出已配置的预算上限')
    expect(over.receipts).toHaveLength(1)
    expect((await providerCalls(root)).map(call => call.method)).toEqual(['POST', 'GET'])
    await configureBudget(root, 250)
    const second = await runFixture(root, 'multi-second')
    expect(second.confirmation).toMatchObject({ shotCount: 1, additionalFen: 100, committedFen: 100 })
    expect(second.receipts).toHaveLength(2)
    expect((await providerCalls(root)).map(call => call.method)).toEqual(['POST', 'GET', 'POST', 'GET'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 15_000)

crashTest('旧作业回执已落盘时可以核对旧动作并授权明确发起的新作业', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gravitas-seedance-new-operation-'))
  try {
    await forceKillAt(root, 'after-receipt')
    const next = await runFixture(root, 'fresh', 'new-operation')
    expect(next.confirmation).toMatchObject({ shotCount: 1, additionalFen: 100, committedFen: 0 })
    expect(next.result).toMatchObject({ status: 'success', taskId: 'fixture-accepted-second' })
    expect(next.receipts).toHaveLength(2)
    expect(await providerCalls(root)).toEqual([
      { method: 'POST', taskId: 'fixture-accepted-original' },
      { method: 'GET', taskId: 'fixture-accepted-original' },
      { method: 'POST', taskId: 'fixture-accepted-second' },
      { method: 'GET', taskId: 'fixture-accepted-second' },
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 15_000)

test('Given 成功回执缺少模型 When 重启取得完整回执 Then 只重查原任务且不再付费创建', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gravitas-seedance-model-'))
  try {
    await configureBudget(root, 100)
    const taskId = 'fixture-accepted-original'
    const first = await runFixture(root, 'fresh', 'missing-model')
    expect(first.result).toMatchObject({ status: 'failed', taskId })
    expect(first.result.error).toContain('任务或模型不匹配')
    expect(first.receipts).toMatchObject([{ taskId, reservation: { estimatedFen: 100 } }])
    expect(await checkRestart(root)).toEqual({ recovery: 'resumable', result: { status: 'success', taskId } })
    expect(await providerCalls(root)).toEqual(['POST', 'GET', 'GET'].map(method => ({ method, taskId })))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

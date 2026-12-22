import { expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SEEDANCE_RECONCILIATION_REQUIRED, SEEDANCE_SOURCE_CHANGED } from './editorial-seedance-dispatch'

const fixture = join(import.meta.dir, '../testing/editorial-seedance-crash-child.ts')
const crashTest = process.platform === 'win32' ? test.skip : test

function launch(root: string, stage: string, mode = 'original') {
  return Bun.spawn([process.execPath, fixture, stage, mode], {
    env: { ...process.env, PROMA_TEST_CONFIG_DIR: root, PROMA_ALLOW_MULTI_INSTANCE: '0' },
    stdout: 'pipe', stderr: 'inherit',
  })
}

async function forceKillAt(root: string, stage: string) {
  const child = launch(root, stage)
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

async function checkRestart(root: string, mode?: string) {
  const child = launch(root, 'restart', mode)
  const output = await new Response(child.stdout).text()
  expect(await child.exited).toBe(0)
  const lines = output.split('\n')
  return {
    recovery: JSON.parse(lines.find(line => line.startsWith('G30_RECOVERY '))!.slice('G30_RECOVERY '.length)),
    result: JSON.parse(lines.find(line => line.startsWith('G30_RESULT '))!.slice('G30_RESULT '.length)),
  }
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
    for (const forbidden of ['fixture-secret', 'fixture-private-prompt', 'fixture-url-secret']) {
      expect(pending).not.toContain(forbidden)
    }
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
    expect(await checkRestart(root)).toEqual({
      recovery: 'resumable',
      result: { status: 'success', taskId: 'fixture-accepted-original' },
    })
    expect(await providerCalls(root)).toEqual(['POST', 'GET', 'GET'].map(method => ({
      method, taskId: 'fixture-accepted-original',
    })))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 15_000)

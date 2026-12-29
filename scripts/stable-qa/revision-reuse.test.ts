import { expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildElectronMock } from '../../apps/electron/src/main/lib/testing/electron-mock'

mock.module('electron', () => buildElectronMock())

test('局部修订先采纳再退回，复读不沿用旧批准', async () => {
  const prior = process.env.PROMA_TEST_CONFIG_DIR
  const dir = mkdtempSync(join(tmpdir(), 'qa-revision-'))
  process.env.PROMA_TEST_CONFIG_DIR = dir
  const store = await import('../../apps/electron/src/main/lib/project-sqlite-store')
  try {
    await store.initProjectDb()
    const { checkRevisionReuse } = await import('./revision-reuse.mjs')
    const rows: unknown[] = []
    for (const restart of [false, true]) checkRevisionReuse(dir, (row: unknown) => rows.push(row), restart)
    expect(rows).toHaveLength(2)
  } finally {
    store.closeProjectDb()
    if (prior === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
    else process.env.PROMA_TEST_CONFIG_DIR = prior
    rmSync(dir, { recursive: true, force: true })
  }
})

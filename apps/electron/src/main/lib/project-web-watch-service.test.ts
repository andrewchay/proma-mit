import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isProjectWebWatchDue, selectChangedWebSources, shouldNotifyFailure, shouldNotifySuccess } from './project-web-watch-policy'
import type { ProjectWebWatchRun } from './project-web-watch-service'

describe('项目每日外网扫描调度（BDD）', () => {
  const config = { projectId: 'project-1', enabled: true, topics: ['供应链风险'], localTime: '09:00', updatedAt: 0 }

  test('Given 今天计划时间未到 When 检查调度 Then 不启动扫描', () => {
    expect(isProjectWebWatchDue(config, new Date(2026, 9, 28, 8, 59))).toBe(false)
  })

  test('Given 今天计划时间已到且当天未尝试 When 启动调度 Then 补跑一次', () => {
    expect(isProjectWebWatchDue(config, new Date(2026, 9, 28, 9, 0))).toBe(true)
  })

  test('Given 当天已有一次尝试 When 轮询再次检查 Then 不重复扫描', () => {
    expect(isProjectWebWatchDue({ ...config, lastAttemptAt: new Date(2026, 9, 28, 9, 0).getTime() }, new Date(2026, 9, 28, 10, 0))).toBe(false)
  })

  test('Given 扫描已错过一天且前次尝试在前一天 When 应用重启检查 Then 只判定一次到期', () => {
    expect(isProjectWebWatchDue({ ...config, lastAttemptAt: new Date(2026, 9, 26, 9, 0).getTime() }, new Date(2026, 9, 28, 10, 0))).toBe(true)
  })

  test('Given 扫描已停用 When 时间到达 Then 不执行', () => {
    expect(isProjectWebWatchDue({ ...config, enabled: false }, new Date(2026, 9, 28, 10, 0))).toBe(false)
  })
})

describe('项目外网扫描通知收敛（BDD）', () => {
  const morning = new Date(2026, 10, 1, 9, 0).getTime()
  const evening = new Date(2026, 10, 1, 20, 0).getTime()
  const nextDay = new Date(2026, 10, 2, 9, 0).getTime()

  test('Given 今天还没有提醒 When 判定成功提醒 Then 允许一次', () => {
    expect(shouldNotifySuccess({}, morning)).toBe(true)
  })

  test('Given 今天已经提醒过 When 同一天再提醒 Then 合并为不提醒', () => {
    expect(shouldNotifySuccess({ lastNotifiedAt: morning }, evening)).toBe(false)
  })

  test('Given 昨天提醒过 When 新的一天再提醒 Then 允许', () => {
    expect(shouldNotifySuccess({ lastNotifiedAt: morning }, nextDay)).toBe(true)
  })

  test('Given 24 小时内已提醒失败 When 再次失败 Then 不重复提醒', () => {
    expect(shouldNotifyFailure({ lastFailureNotifiedAt: morning }, 2, morning + 60_000)).toBe(false)
  })

  test('Given 超过 24 小时前提醒过失败 When 再次失败 Then 允许提醒一次', () => {
    expect(shouldNotifyFailure({ lastFailureNotifiedAt: morning }, 2, nextDay)).toBe(true)
  })

  test('Given 连续失败达到 3 次 When 再次失败 Then 不再弹系统通知', () => {
    expect(shouldNotifyFailure({ lastFailureNotifiedAt: morning }, 3, nextDay)).toBe(false)
  })

  test('Given 失败次数无效 When 判定 Then 一律不提醒', () => {
    expect(shouldNotifyFailure({}, 0, morning)).toBe(false)
  })
})

test('外网复扫只比较最新已判断版本，排版变化不触发判断，失败版本仍可重试', () => {
  const source = { url: 'https://example.invalid/source', title: '项目更新', snippet: '新版本' }
  const old = { ...source, snippet: '旧版本' }
  const latest: ProjectWebWatchRun = { id: 'latest', projectId: 'project-1', startedAt: 2, endedAt: 3,
    coverageFrom: 1, coverageTo: 3, status: 'success', queries: [], sources: [source], newSources: [source], analysisState: 'analyzed' }
  const earlier: ProjectWebWatchRun = { ...latest, id: 'earlier', startedAt: 1, endedAt: 2, sources: [old], newSources: [old] }
  expect(selectChangedWebSources([{ ...source, snippet: ' 新版本\n' }], [latest, earlier])).toEqual([])
  expect(selectChangedWebSources([old], [latest, earlier])).toEqual([old])
  expect(selectChangedWebSources([source], [{ ...latest, analysisState: 'needs_retry' }, earlier])).toEqual([source])
  expect(selectChangedWebSources([source], [])).toEqual([source])
})

test('外网巡检跑完采集后没有新证据时，缺少 AI 渠道也能成功安静结束', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'owner-web-watch-p1-'))
  const previous = process.env.PROMA_TEST_CONFIG_DIR
  process.env.PROMA_TEST_CONFIG_DIR = directory
  const store = await import('./project-sqlite-store')
  const service = await import('./project-web-watch-service')
  const { getProjectWebWatchRunsPath } = await import('./project-web-watch-store')
  const { setAgentReachProbe, setAgentReachSpawnRunner } = await import('./project-web-watch-agent-reach')
  const url = 'https://example.invalid/source'
  try {
    await store.initProjectDb()
    const project = store.createProject({ title: '扫描验证', description: '' })
    await service.saveProjectWebWatchConfig({
      projectId: project.id, enabled: true, topics: [], localTime: '09:00',
      sources: [{ id: 'source-1', label: '读取来源', enabled: true, channel: 'github', action: 'search',
        params: { query: 'example', limit: 5 }, addedAt: 0 }],
    })
    const source = { url, title: '项目更新', snippet: '已判断的内容' }
    const analyzed: ProjectWebWatchRun = { id: 'previous', projectId: project.id, startedAt: 1, endedAt: 2,
      coverageFrom: 0, coverageTo: 2, status: 'success', queries: [], sources: [source], newSources: [source], analysisState: 'analyzed' }
    writeFileSync(getProjectWebWatchRunsPath(project.id), JSON.stringify(analyzed) + '\n')
    setAgentReachProbe('agent-reach')
    let snippet = source.snippet
    setAgentReachSpawnRunner(async () => ({
      timedOut: false, stdout: JSON.stringify({ ok: true, items: [{ url, title: source.title, text: snippet }] }),
    }))
    const unchanged = await service.runProjectWebWatch(project.id, { notify: true })
    expect(unchanged).toMatchObject({ status: 'success', analysisState: 'no_change', newSources: [] })
    expect(unchanged.observationId).toBeUndefined()
    snippet = '这次有真实变化'
    await expect(service.runProjectWebWatch(project.id)).rejects.toThrow('发现新来源，请先启用一个包含可用模型的 AI 渠道')
  } finally {
    setAgentReachSpawnRunner(null)
    setAgentReachProbe(null)
    store.closeProjectDb()
    if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
    else process.env.PROMA_TEST_CONFIG_DIR = previous
    rmSync(directory, { recursive: true, force: true })
  }
})

test('Given 扫描在途 When 暂停并更换监控源 Then 丢弃旧回执、不再请求下一源且不覆盖新计划', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'owner-watch-cancel-'))
  const previous = process.env.PROMA_TEST_CONFIG_DIR
  process.env.PROMA_TEST_CONFIG_DIR = directory
  const store = await import('./project-sqlite-store')
  const service = await import('./project-web-watch-service')
  const { setAgentReachProbe, setAgentReachSpawnRunner } = await import('./project-web-watch-agent-reach')
  try {
    await store.initProjectDb()
    const { id: projectId } = store.createProject({ title: '暂停验证', description: '' })
    const source = { label: '公开来源', enabled: true, channel: 'github' as const, action: 'search' as const, params: { query: 'example', limit: 5 }, addedAt: 0 }
    let calls = 0
    setAgentReachProbe('agent-reach')
    for (const fail of [false, true]) {
      await service.saveProjectWebWatchConfig({
        projectId, enabled: true, topics: [], localTime: '09:00',
        sources: [{ ...source, id: 'a' }, { ...source, id: 'b' }],
      })
      const paused = { projectId, enabled: false, topics: ['新主题'], sources: [], localTime: '12:00' }
      setAgentReachSpawnRunner(async () => {
        calls++
        await service.saveProjectWebWatchConfig(paused)
        if (fail) throw new Error('旧源迟到失败')
        return { timedOut: false, stdout: JSON.stringify({ ok: true, items: [{ url: 'https://example.invalid/old', title: '旧回执', text: '已过时' }] }) }
      })
      const run = await service.runProjectWebWatch(projectId, { notify: true })
      expect(run).toMatchObject({ status: 'skipped', skipReason: 'config_changed', sources: [], newSources: [] })
      expect(service.getProjectWebWatchConfig(projectId)).toMatchObject(paused)
      expect(service.getProjectWebWatchConfig(projectId).lastAttemptAt).toBeUndefined()
    }
    const selected = await service.saveProjectWebWatchConfig({
      projectId, enabled: true, topics: [], localTime: '10:05', sources: [{ ...source, id: 'c' }],
    })
    setAgentReachSpawnRunner(async () => {
      const paused = await service.saveProjectWebWatchConfig({ projectId, pauseOnly: true })
      expect(paused.enabled).toBe(false)
      expect(paused.sources).toEqual(selected.sources)
      await service.saveProjectWebWatchConfig({ ...selected, enabled: true })
      return { timedOut: false, stdout: JSON.stringify({ ok: true, items: [] }) }
    })
    expect((await service.runProjectWebWatch(projectId)).skipReason).toBe('config_changed')
    expect(service.getProjectWebWatchConfig(projectId).enabled).toBe(true)
    expect(service.getProjectWebWatchConfig(projectId).revision).not.toBe(selected.revision)
    expect(calls).toBe(2)
    expect(service.listProjectWebWatchRuns(projectId)).toHaveLength(3)
    expect(JSON.stringify(service.listProjectWebWatchRuns(projectId))).not.toContain('旧回执')
  } finally {
    setAgentReachSpawnRunner(null)
    setAgentReachProbe(null)
    store.closeProjectDb()
    if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
    else process.env.PROMA_TEST_CONFIG_DIR = previous
    rmSync(directory, { recursive: true, force: true })
  }
})

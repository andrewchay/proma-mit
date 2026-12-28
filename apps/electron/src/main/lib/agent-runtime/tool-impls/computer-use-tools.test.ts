import { describe, expect, mock, test, beforeAll, afterAll, spyOn } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bindTestToolContext } from '../../testing/bound-tool-context'
import { buildElectronMock } from '../../testing/electron-mock'


mock.module('electron', () => buildElectronMock())

/** 工具入口要求已绑定会话身份：测试显式按 Runtime 的方式绑定。 */
const cuCtx = (sessionId: string, extra: Record<string, unknown> = {}) => bindTestToolContext({ cwd: '/tmp', sessionId, ...extra })

const {
  createComputerUseStatusToolDefinition,
  createComputerUseClickToolDefinition,
  createComputerUseMoveToolDefinition,
  createComputerUseDoubleClickToolDefinition,
  createComputerUseDragToolDefinition,
  createComputerUseKeyComboToolDefinition,
  createComputerUseRequestTakeoverToolDefinition,
  executeComputerUseCapabilitiesTool,
  executeComputerUseRequestPermissionsTool,
  executeComputerUseScreenshotTool,
  executeComputerUseClickTool,
  executeComputerUseTypeTool,
  executeComputerUseScrollTool,
  executeComputerUseRequestTakeoverTool,
} = await import('./computer-use-tools')

const { computerUseService } = await import('../../computer-use-service')
const front = spyOn(computerUseService, 'getFrontmostApplication').mockReturnValue({ name: 'QA', bundleId: 'test.qa', pid: 17 })
let title = '测试窗口'
const focus = spyOn(computerUseService, 'getFrontmostWindow').mockImplementation(() => ({ title, x: 0, y: 0, width: 800, height: 600 }))
const displays = spyOn(computerUseService, 'getDisplays').mockReturnValue([
  { id: '1', label: 'QA', primary: true, x: 0, y: 0, width: 800, height: 600, scaleFactor: 1 },
])
const directory = mkdtempSync(join(tmpdir(), 'computer-tool-db-')), previous = process.env.PROMA_TEST_CONFIG_DIR
beforeAll(async () => { process.env.PROMA_TEST_CONFIG_DIR = directory; await (await import('../../project-sqlite-store')).initProjectDb() })
afterAll(async () => {
  front.mockRestore()
  focus.mockRestore()
  displays.mockRestore()
  const { closeProjectDb } = await import('../../project-sqlite-store')
  closeProjectDb()
  if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR; else process.env.PROMA_TEST_CONFIG_DIR = previous
  rmSync(directory, { recursive: true, force: true })
})

describe('Computer Use 工具', () => {
  test('工具定义将桌面控制标记为显式授权操作', () => {
    expect(createComputerUseStatusToolDefinition().name).toBe('ComputerUseStatus')
    expect(createComputerUseClickToolDefinition().description).toContain('必须向用户')
    expect(createComputerUseMoveToolDefinition().name).toBe('ComputerUseMove')
    expect(createComputerUseDoubleClickToolDefinition().name).toBe('ComputerUseDoubleClick')
    expect(createComputerUseDragToolDefinition().name).toBe('ComputerUseDrag')
    expect(createComputerUseKeyComboToolDefinition().name).toBe('ComputerUseKeyCombo')
    expect(createComputerUseRequestTakeoverToolDefinition().description).toContain('暂停')
  })

  test('Given 普通会话 When 查询桌面能力 Then 进入能力服务', async () => {
    const capabilities = spyOn(computerUseService, 'getCapabilities')
    try {
      const result = await executeComputerUseCapabilitiesTool({}, bindTestToolContext({ cwd: directory, sessionId: 'ordinary-computer-session' }))
      expect(result.isError).toBeFalsy()
      expect(capabilities).toHaveBeenCalled()
    } finally { capabilities.mockRestore() }
  })

  test('无效参数不访问系统桌面', async () => {
    const ctx = cuCtx('computer-use-test')
    const click = await executeComputerUseClickTool({ x: 1 }, ctx)
    const scroll = await executeComputerUseScrollTool({ direction: 'left' }, ctx)
    expect(click.isError).toBe(true)
    expect(scroll.isError).toBe(true)
  })

  test('用户接管明确取消时返回错误', async () => {
    const result = await executeComputerUseRequestTakeoverTool(
      { reason: '需要输入验证码', instruction: '请完成后选择继续' },
      cuCtx('computer-use-test', {
        abortSignal: new AbortController().signal,
        onAskUser: async () => ({ behavior: 'allow', answers: { '完成敏感操作后继续吗？': '取消' } }),
      }),
    )
    expect(result.isError).toBe(true)
    expect(result.content).toContain('取消')
  })
})

describe('Computer Use 动作结果分类', () => {
  // 每个用例独立 sessionId：结果未知会登记在执行入口，同会话同指纹会被拦截。

  test('Given 服务超时 When 点击 Then 标记结果未知并禁止自动重试', async () => {
    const ctx = cuCtx('cu-outcome-timeout')
    const click = spyOn(computerUseService, 'click').mockImplementation(() => {
      const error = new Error('operation timed out')
      error.name = 'TimeoutError'
      return Promise.reject(error)
    })
    try {
      const result = await executeComputerUseClickTool({ x: 10, y: 20 }, ctx)
      expect(result.isError).toBe(true)
      expect(result.content).toContain('结果未知')
      expect(result.content).toContain('禁止自动重试')
      expect(result.content).toContain('ComputerUseScreenshot')
      const { listPendingUnknownActions } = await import('../unknown-action-store')
      expect((await listPendingUnknownActions(ctx.sessionId))[0]?.reason).toBe('operation timed out')
    } finally { click.mockRestore() }
  })

  test('Given 服务报权限错误 When 点击 Then 不能推断动作未生效', async () => {
    const ctx = cuCtx('cu-outcome-denied')
    const click = spyOn(computerUseService, 'click').mockRejectedValue(Object.assign(new Error('not permitted'), { code: 'EPERM' }))
    try {
      const result = await executeComputerUseClickTool({ x: 10, y: 20 }, ctx)
      expect(result.isError).toBe(true)
      expect(result.content).toContain('结果未知')
      expect(result.content).not.toContain('未执行')
    } finally { click.mockRestore() }
  })

  test('Given 未知异常 When 输入 Then 保守判为结果未知', async () => {
    const ctx = cuCtx('cu-outcome-type')
    const type = spyOn(computerUseService, 'type').mockRejectedValue(new Error('CGEventPost failed'))
    try {
      const result = await executeComputerUseTypeTool({ text: 'hello' }, ctx)
      expect(result.isError).toBe(true)
      expect(result.content).toContain('结果未知')
    } finally { type.mockRestore() }
  })

  test('Given 成功 When 点击 Then 结果标记 applied 且保留原始 message', async () => {
    const ctx = cuCtx('cu-outcome-success')
    const click = spyOn(computerUseService, 'click').mockResolvedValue('已点击 (10, 20)')
    try {
      const result = await executeComputerUseClickTool({ x: 10, y: 20 }, ctx)
      expect(result.isError).toBeFalsy()
      expect(result.content).toContain('已点击')
      expect(result.content).toContain('applied')
    } finally { click.mockRestore() }
  })
})

describe('动作派发前登记', () => {
  test('Given 桌面动作派发 When 服务开始执行 Then 登记已写入且成功后解除', async () => {
    const { listPendingUnknownActions } = await import('../unknown-action-store')
    const ctx = cuCtx('cu-predispatch')
    let observed = false
    const click = spyOn(computerUseService, 'click').mockImplementation(async () => {
      observed = (await listPendingUnknownActions(ctx.sessionId)).length === 1
      return '已点击'
    })
    try {
      const result = await executeComputerUseClickTool({ x: 5, y: 6 }, ctx)
      expect(result.isError).toBeFalsy()
      expect(observed).toBe(true)
      expect(await listPendingUnknownActions(ctx.sessionId)).toHaveLength(0)
    } finally { click.mockRestore() }
  })
})

describe('未知结果的执行约束', () => {
  test('Given 上次点击结果未知 When 再点同一坐标 Then 入口直接拒绝直到解除', async () => {
    const { resolveUnknownAction } = await import('../unknown-action-store')
    const ctx = cuCtx('cu-block-e2e')
    const click = spyOn(computerUseService, 'click').mockRejectedValue(new Error('operation timed out'))
    try {
      const first = await executeComputerUseClickTool({ x: 3, y: 4 }, ctx)
      expect(first.isError).toBe(true)
      expect(first.content).toContain('结果未知')

      // 同一个动作再来一次：不应到达服务层，直接被拦截。
      click.mockClear()
      const second = await executeComputerUseClickTool({ x: 3, y: 4 }, ctx)
      expect(second.isError).toBe(true)
      expect(second.content).toContain('拒绝执行')
      expect(click).not.toHaveBeenCalled()

      // 同一操作链结果未知，不能改坐标绕过。
      const other = await executeComputerUseClickTool({ x: 9, y: 9 }, ctx)
      expect(other.content).toContain('拒绝执行')
      expect(click).not.toHaveBeenCalled()

      // 解除后才允许重试。
      await resolveUnknownAction({ sessionId: 'cu-block-e2e', actionKey: 'computer-use:click:3,4@primary', resolution: '用户截图确认未生效' })
      click.mockClear()
      click.mockResolvedValue('已点击 (3, 4)')
      expect((await executeComputerUseClickTool({ x: 3, y: 4 }, ctx)).content).toContain('重新观察')
      const shot = spyOn(computerUseService, 'screenshot').mockResolvedValue({
        displayId: '1', data: 'AA==', mediaType: 'image/png', width: 100, height: 100, scaleFactor: 1, coordinateScale: 1,
      })
      try { expect((await executeComputerUseScreenshotTool({}, ctx)).isError).toBeFalsy() } finally { shot.mockRestore() }
      const third = await executeComputerUseClickTool({ x: 3, y: 4 }, ctx)
      expect(third.isError).toBeFalsy()
      expect(click).toHaveBeenCalledTimes(1)
    } finally { click.mockRestore() }
  })
})

describe('G52 桌面接管和焦点', () => {
  const point = { x: 12, y: 12 }
  const request = { reason: '合成接管', instruction: '请确认' }
  const answer = (choice: string) => ({ behavior: 'allow', answers: { '完成敏感操作后继续吗？': choice } })

  test('桌面操作在途切窗后迟到成功仍需对账，人工接管时禁止跨会话操作', async () => {
    const { manualControl } = await import('./controlled-interaction')
    const { listPendingUnknownActions } = await import('../unknown-action-store')
    const ctx = cuCtx('g52-post-focus')
    const click = spyOn(computerUseService, 'click').mockImplementation(async () => {
      title = '焦点变化'
      return '迟到成功'
    })
    try {
      expect((await executeComputerUseClickTool(point, ctx)).content).toContain('结果未知')
      expect(await listPendingUnknownActions(ctx.sessionId)).toHaveLength(1)
      expect(manualControl('take')).toBe(true)
      expect((await executeComputerUseRequestPermissionsTool({}, cuCtx('user-taking'))).isError).toBe(true)
      expect((await executeComputerUseClickTool(point, cuCtx('user-taking'))).isError).toBe(true)
      expect(click).toHaveBeenCalledTimes(1)
      expect(manualControl('return')).toBe(false)
      expect((await executeComputerUseClickTool({ x: 2, y: 2 }, ctx)).isError).toBe(true)
      expect(click).toHaveBeenCalledTimes(1)
    } finally { manualControl('return'); click.mockRestore(); title = '测试窗口' }
  })

  test('全局接管打断在途点击，交还并重启后仍拦截跨工具重试', async () => {
    const { manualControl } = await import('./controlled-interaction')
    const { __resetUnknownActionCacheForTest, listPendingUnknownActions } = await import('../unknown-action-store')
    const { executeWebBridgeNewTabTool } = await import('./web-bridge-tools')
    const ctx = cuCtx('g52-manual-flight')
    let release!: () => void
    const receipt = new Promise<void>(resolve => { release = resolve })
    let entered!: () => void
    const dispatched = new Promise<void>(resolve => { entered = resolve })
    const click = spyOn(computerUseService, 'click').mockImplementation(async () => {
      entered()
      await receipt
      return '迟到成功'
    })
    const shot = spyOn(computerUseService, 'screenshot')
    try {
      const pending = executeComputerUseClickTool(point, ctx)
      await Promise.race([dispatched, pending.then(() => { throw new Error('点击未派发') })])
      expect(manualControl('take')).toBe(true)
      expect((await executeComputerUseScreenshotTool({}, cuCtx('g52-secondary'))).isError).toBe(true)
      expect(shot).not.toHaveBeenCalled()
      expect(manualControl('return')).toBe(false)
      release()
      expect((await pending).content).toContain('结果未知')
      __resetUnknownActionCacheForTest()
      expect(await listPendingUnknownActions(ctx.sessionId)).toHaveLength(1)
      expect((await executeWebBridgeNewTabTool({}, cuCtx(ctx.sessionId))).content).toContain('拒绝执行')
      expect(click).toHaveBeenCalledTimes(1)
    } finally { release(); manualControl('return'); click.mockRestore(); shot.mockRestore() }
  })

  test('Given 登记时切窗 When 点击 Then 不派发且不遗留未知动作', async () => {
    const { listPendingUnknownActions } = await import('../unknown-action-store')
    const ctx = cuCtx('g52-window')
    const click = spyOn(computerUseService, 'click').mockResolvedValue('clicked')
    try {
      const result = executeComputerUseClickTool(point, ctx)
      title = '另一个窗口'
      expect((await result).content).toContain('未执行')
      expect(click).not.toHaveBeenCalled()
      expect(await listPendingUnknownActions(ctx.sessionId)).toHaveLength(0)
    } finally { title = '测试窗口'; click.mockRestore() }
  })

  test('Given 用户接管 When 取消后继续点击 Then 明确交还前拒绝截图与写入', async () => {
    const id = 'g52-takeover'
    const ctx = cuCtx(id)
    const click = spyOn(computerUseService, 'click').mockResolvedValue('clicked')
    const shot = spyOn(computerUseService, 'screenshot')
    const signal = new AbortController().signal
    try {
      const old = executeComputerUseClickTool(point, ctx)
      const take = executeComputerUseRequestTakeoverTool(request, cuCtx(id, {
        abortSignal: signal, onAskUser: async () => {
          expect((await executeComputerUseScreenshotTool({}, cuCtx('g52-other'))).isError).toBe(true)
          return answer('取消')
        },
      }))
      expect((await take).isError).toBe(true)
      expect((await old).isError).toBe(true)
      expect((await executeComputerUseClickTool(point, ctx)).isError).toBe(true)
      expect(click).not.toHaveBeenCalled()
      expect(shot).not.toHaveBeenCalled()
      const back = await executeComputerUseRequestTakeoverTool(request, cuCtx(id, {
        abortSignal: signal, onAskUser: async () => answer('我已完成，可继续'),
      }))
      expect(back.isError).toBeFalsy()
      expect((await executeComputerUseClickTool(point, ctx)).content).toContain('重新观察')
      expect(click).not.toHaveBeenCalled()
      shot.mockResolvedValue({ displayId: '1', data: 'AA==', mediaType: 'image/png', width: 100, height: 100, scaleFactor: 1, coordinateScale: 1 })
      expect((await executeComputerUseScreenshotTool({}, ctx)).isError).toBeFalsy()
      expect((await executeComputerUseClickTool(point, ctx)).isError).toBeFalsy()
      expect(click).toHaveBeenCalledTimes(1)
    } finally { click.mockRestore(); shot.mockRestore() }
  })

  test('Given 点击在途 When 另一会话写桌面或同会话跨到网页 Then 不得并发且取消后保留未知记录', async () => {
    const { executeWebBridgeNewTabTool } = await import('./web-bridge-tools')
    const { listPendingUnknownActions } = await import('../unknown-action-store')
    const controller = new AbortController()
    const ctx = cuCtx('g52-flight', { abortSignal: controller.signal })
    const click = spyOn(computerUseService, 'click').mockImplementation(async () => {
      expect((await executeComputerUseTypeTool({ text: 'test' }, cuCtx('g52-other'))).content).toContain('在途')
      expect((await executeWebBridgeNewTabTool({}, ctx)).content).toContain('在途')
      controller.abort()
      return '迟到回执'
    })
    try {
      expect((await executeComputerUseClickTool(point, ctx)).content).toContain('结果未知')
      expect(controller.signal.aborted).toBe(true)
      expect(await listPendingUnknownActions(ctx.sessionId)).toHaveLength(1)
      expect((await executeWebBridgeNewTabTool({}, cuCtx(ctx.sessionId))).content).toContain('拒绝执行')
    } finally { click.mockRestore() }
  })
})

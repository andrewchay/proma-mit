import { expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { BROWSER_CASE_PREFIX, browserCaseFixtureScript, browserCaseStepsScript, OWNER_BROWSER_CASE_REQUEST_COUNT, parseOwnerBrowserCase, type OwnerBrowserCase } from './owner-runtime-browser-case'

const fixture = { url: 'https://rates.example.test/2026-01-15', body: { rates: { CNY: 7.2, USD: 1 } } }
const steps: OwnerBrowserCase['steps'] = [['set', 'amount', '100'], ['eq', 'result', '13.89 USD']]
const encode = (value: object) => BROWSER_CASE_PREFIX + JSON.stringify(value)

test('Given用例来自冻结安排 When包含脚本、链接选择器、未核验结果或凭据 Then不生成可运行的脚本', () => {
  const command = { id: 'convert', steps, fixture }
  expect(parseOwnerBrowserCase(encode(command))).toEqual(command)
  for (const invalid of [
    { ...command, script: 'alert(1)' },
    { ...command, steps: [['click', '#amount'], ...steps] },
    { ...command, steps: [['eq', 'result', '13.89 USD'], ['has', 'result', 'USD']] },
    { ...command, fixture: { ...fixture, url: fixture.url + '?access_key=secret' } },
    { ...command, fixture: { ...fixture, url: 'file:///tmp/private' } },
    { ...command, steps: [...steps, ['reload', 'failure'], ['click', 'save']] },
  ]) expect(() => parseOwnerBrowserCase(encode(invalid))).toThrow('格式无效')
})

test('Given已冻结合成汇率 When页面尝试其他地址或模拟请求失败 Then隔离响应不回退到实际网络', async () => {
  const load = (fail: boolean) => {
    const window: { setTimeout: typeof setTimeout; fetch?: typeof fetch } = { setTimeout }
    runInNewContext(browserCaseFixtureScript(fixture, fail), { window, URL, Request, Response, location: { href: 'file:///tmp/index.html' } })
    return window as typeof window & Record<typeof OWNER_BROWSER_CASE_REQUEST_COUNT, number>
  }
  const success = load(false)
  await expect(success.fetch!(fixture.url)).resolves.toBeInstanceOf(Response)
  await expect(success.fetch!(fixture.url, { method: 'POST' })).rejects.toThrow('未命中')
  await expect(success.fetch!('https://other.example.test/')).rejects.toThrow('未命中')
  expect(success[OWNER_BROWSER_CASE_REQUEST_COUNT]).toBe(1)
  const offline = load(true)
  await expect(offline.fetch!(fixture.url)).rejects.toThrow('模拟网络不可用')
  expect(offline[OWNER_BROWSER_CASE_REQUEST_COUNT]).toBe(1)
})

test('Given验证员输入金额 When实际输出与预期不同 Then本地用例失败', async () => {
  class Input extends EventTarget {
    private input = ''
    get value() { return this.input }
    set value(value: string) { this.input = value }
    getClientRects() { return [1] }
    matches() { return false }
  }
  const amount = new Input()
  const result = { innerText: '', getClientRects: () => [1] }
  amount.addEventListener('input', () => { result.innerText = amount.value === '100' ? '13.89 USD' : '0 USD' })
  const execute = (expected: string) => runInNewContext(browserCaseStepsScript([['set', 'amount', '100'], ['eq', 'result', expected]]), {
    document: { getElementById: (id: string) => id === 'amount' ? amount : result },
    HTMLInputElement: Input, Event, getComputedStyle: () => ({ visibility: 'visible' }),
    setTimeout: queueMicrotask,
  }) as Promise<{ passed: boolean; detail: string }>
  await expect(execute('13.89 USD')).resolves.toMatchObject({ passed: true })
  await expect(execute('0 USD')).resolves.toMatchObject({ passed: false })
})

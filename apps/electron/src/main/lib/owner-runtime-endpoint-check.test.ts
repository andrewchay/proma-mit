import { expect, mock, test } from 'bun:test'
import { executeOwnerEndpointCheck, isOwnerPublicAddress, parseOwnerEndpointCheck } from './owner-runtime-endpoint-check'

const checkCommand = (url: string, auth = 'none') => 'endpoint:json:' + JSON.stringify({
  url, auth, checks: [{ path: 'rates.HKD', type: 'positive_number' }],
})

test('Given公开接口约定 When目标包含凭据或受限地址 Then预检拒绝', () => {
  for (const url of [
    'http://rates.example.com', 'https://rates.example.com:1234', 'https://127.0.0.1',
    'https://rates.internal', 'https://user:pass@rates.example.com', 'https://rates.example.com?api%5Fkey=secret',
  ]) expect(() => parseOwnerEndpointCheck(checkCommand(url))).toThrow('公开 HTTPS GET')
  for (const address of ['127.0.0.1', '10.1.1.1', '100.64.1.1', '169.254.169.254', '172.18.0.1',
    '192.168.1.4', '192.0.2.20', '192.88.99.10', '198.51.100.1', '203.0.113.1', '224.1.1.1', '::1']) {
    expect(isOwnerPublicAddress(address)).toBe(false)
  }
  expect(isOwnerPublicAddress('1.1.1.1')).toBe(true)
})

test('Given一次性凭据 When接口返回结果 Then只留下JSON字段断言和状态', async () => {
  const check = parseOwnerEndpointCheck(checkCommand('https://rates.example.com/latest', 'bearer'))
  const secret = 'secret-only-for-this-test'
  const authorize = mock(() => {})
  const transport = mock(async (url: URL, credential: string | undefined, authorizeBeforeRequest: () => void) => {
    authorizeBeforeRequest()
    expect(url.href).toBe('https://rates.example.com/latest')
    expect(credential).toBe(secret)
    return { status: 200, body: { rates: { HKD: 7.8 }, unrelated: secret } }
  })
  await expect(executeOwnerEndpointCheck(check, undefined, authorize, transport)).rejects.toThrow('Bearer')
  expect(transport).not.toHaveBeenCalled()
  const result = await executeOwnerEndpointCheck(check, secret, authorize, transport)
  expect(result.exitCode).toBe(0)
  expect(authorize).toHaveBeenCalledTimes(2)
  expect(result.output).not.toContain(secret)
  expect(result.output).not.toContain('7.8')
  expect(JSON.parse(result.output)).toEqual({ validation: 'live_https_get', status: 200, result: 'passed', failed: [] })
})

test('Given页面可加载 When接口返回错误或HTTP 200缺少汇率字段 Then接口回执失败', async () => {
  const check = parseOwnerEndpointCheck(checkCommand('https://rates.example.com/latest'))
  const unavailable = await executeOwnerEndpointCheck(check, undefined, () => {}, async () => ({ status: 403 }))
  expect(JSON.parse(unavailable.output)).toMatchObject({ status: 403, result: 'request_failed' })
  expect(unavailable.exitCode).toBe(1)
  const wrongBody = await executeOwnerEndpointCheck(check, undefined, () => {}, async () => ({ status: 200, body: { success: false } }))
  expect(JSON.parse(wrongBody.output)).toMatchObject({ result: 'contract_mismatch', failed: ['rates.HKD'] })
  expect(wrongBody.exitCode).toBe(1)
  const rates = { status: 200, body: { rates: { HKD: 7.8 } } }
  const blocked = await executeOwnerEndpointCheck(check, undefined, () => {}, async () => rates)
  expect(JSON.parse(blocked.output)).toMatchObject({ result: 'file_origin_denied' })
  const allowed = await executeOwnerEndpointCheck(check, undefined, () => {}, async () => ({ ...rates, allowOrigin: '*' }))
  expect(allowed.exitCode).toBe(0)
})

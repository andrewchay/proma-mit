import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inferPiContextWindow, registerPiModelFromChannel } from './pi-model-registry'

const configDir = mkdtempSync(join(tmpdir(), 'pi-window-'))
const previousDir = process.env.PROMA_TEST_CONFIG_DIR
process.env.PROMA_TEST_CONFIG_DIR = configDir
afterAll(() => {
  if (previousDir === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = previousDir
  rmSync(configDir, { recursive: true, force: true })
})

describe('Pi 模型窗口解析', () => {
  test('未收录的 GPT 别名不会被宽泛推断为 1M', () => {
    expect(inferPiContextWindow('gpt-5.6')).toBe(256_000)
    expect(inferPiContextWindow('gpt-5.6-codex')).toBe(256_000)
  })

  test('Kimi K3 与 K2.6 使用不同的官方上下文窗口', () => {
    expect(inferPiContextWindow('kimi-k3')).toBe(1_000_000)
    expect(inferPiContextWindow('K3')).toBe(1_000_000)
    expect(inferPiContextWindow('kimi-k2.6')).toBe(256_000)
    expect(inferPiContextWindow('kimi-for-coding')).toBe(256_000)
  })
})

test('官方 Responses 渠道注册 GPT-6.3 时保留 Pi 的推理等级限制', async () => {
  const { model } = await registerPiModelFromChannel({
    sessionId: 'offline-astra', provider: 'openai-responses', apiKey: 'offline',
    baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-6.3-astra',
  })
  expect(model.contextWindow).toBe(272_000)
  expect(model.thinkingLevelMap?.off).toBeNull()
  expect(model.thinkingLevelMap?.minimal).toBeNull()
})

test('官方模型保留各自的思考等级，中转渠道不继承同名限制', async () => {
  for (const [provider, baseUrl, modelId, level, expected] of [
    ['google', 'https://generativelanguage.googleapis.com', 'gemini-4-hydrogen', 'xhigh', 'xhigh'],
    ['anthropic', 'https://api.anthropic.com', 'claude-sonnet-5-5', 'max', 'max'],
    ['deepseek-openai', 'https://api.deepseek.com', 'deepseek-v4-pro', 'medium', null],
    ['anthropic', 'https://relay.invalid', 'claude-sonnet-5-5', 'max', undefined],
  ] as const) {
    const { model } = await registerPiModelFromChannel({ provider, baseUrl, modelId, sessionId: 'offline', apiKey: 'offline' })
    expect(model.thinkingLevelMap?.[level]).toBe(expected)
  }
})

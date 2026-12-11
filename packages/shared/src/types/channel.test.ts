import { describe, expect, test } from 'bun:test'
import {
  AGENT_COMPATIBLE_PROVIDERS,
  allowsKeylessChannel,
  getAgentCompatibleProviders,
  getAgentProviderProtocol,
  isAgentCompatibleProvider,
  resolveAgentRuntimeBaseUrl,
} from './channel'

describe('Agent provider runtime capabilities', () => {
  test('默认 Agent 兼容判断保持 Claude runtime 行为', () => {
    expect(isAgentCompatibleProvider('anthropic')).toBe(true)
    expect(isAgentCompatibleProvider('kimi-api')).toBe(true)
    expect(isAgentCompatibleProvider('openai')).toBe(false)
    expect(isAgentCompatibleProvider('custom')).toBe(false)
  })

  test('Proma runtime 开放 OpenAI-compatible provider，Pi runtime 开放 SDK 可注册 provider', () => {
    expect(getAgentCompatibleProviders('proma').sort()).toEqual([
      'anthropic',
      'ark-coding-plan',
      'custom',
      'deepseek',
      'deepseek-openai',
      'doubao',
      'google',
      'kimi-api',
      'kimi-coding',
      'lm-studio',
      'minimax',
      'ollama',
      'openai',
      'openai-responses',
      'openrouter',
      'qwen',
      'qwen-anthropic',
      'qwen-token-plan',
      'siliconflow',
      'xai',
      'xiaomi',
      'zhipu',
      'zhipu-coding',
      'zhipu-coding-team',
    ])
    expect(isAgentCompatibleProvider('google', 'proma')).toBe(true)
    expect(isAgentCompatibleProvider('anthropic', 'proma')).toBe(true)
    expect(isAgentCompatibleProvider('minimax', 'proma')).toBe(true)
    expect(getAgentCompatibleProviders('pi').sort()).toEqual([
      'anthropic',
      'ark-coding-plan',
      'custom',
      'deepseek',
      'deepseek-openai',
      'doubao',
      'github-copilot',
      'google',
      'kimi-api',
      'kimi-coding',
      'lm-studio',
      'minimax',
      'ollama',
      'openai',
      'openai-codex',
      'openai-responses',
      'openrouter',
      'qwen',
      'qwen-anthropic',
      'qwen-token-plan',
      'siliconflow',
      'xai',
      'xiaomi',
      'zhipu',
      'zhipu-coding',
      'zhipu-coding-team',
    ])
    expect(getAgentCompatibleProviders('ai-sdk').sort()).toEqual([
      'anthropic',
      'ark-coding-plan',
      'custom',
      'deepseek',
      'deepseek-openai',
      'doubao',
      'google',
      'kimi-api',
      'kimi-coding',
      'lm-studio',
      'ollama',
      'openai',
      'openai-responses',
      'openrouter',
      'qwen',
      'qwen-anthropic',
      'qwen-token-plan',
      'siliconflow',
      'xai',
      'xiaomi',
      'zhipu',
      'zhipu-coding',
      'zhipu-coding-team',
    ])
  })

  test('旧 AGENT_COMPATIBLE_PROVIDERS 常量等价于 Claude runtime provider 集合', () => {
    expect([...AGENT_COMPATIBLE_PROVIDERS].sort()).toEqual(getAgentCompatibleProviders('claude').sort())
  })

  test('仅 Ollama 和 LM Studio 的本机回环地址允许留空密钥', () => {
    expect(allowsKeylessChannel('ollama', 'http://127.0.0.1:11434/v1')).toBe(true)
    expect(allowsKeylessChannel('lm-studio', 'http://localhost:1234/v1')).toBe(true)
    expect(allowsKeylessChannel('lm-studio', 'http://[::1]:1234/v1')).toBe(true)
    expect(allowsKeylessChannel('openrouter', 'http://localhost:11434/v1')).toBe(false)
    for (const url of ['http://localhost.example.com/v1', 'http://192.168.0.10/v1', 'http://u:p@localhost/v1', 'file:///tmp/test', '']) {
      expect(allowsKeylessChannel('ollama', url)).toBe(false)
    }
  })

  test('DeepSeek 在 Claude 和 Proma runtime 下使用不同协议', () => {
    expect(getAgentProviderProtocol('deepseek', 'claude')).toBe('anthropic-messages')
    expect(getAgentProviderProtocol('deepseek', 'proma')).toBe('openai-chat')
    expect(getAgentProviderProtocol('deepseek-openai', 'proma')).toBe('openai-chat')
    expect(getAgentProviderProtocol('deepseek-openai', 'pi')).toBe('openai-chat')
    expect(getAgentProviderProtocol('deepseek-openai', 'ai-sdk')).toBe('openai-chat')
    expect(getAgentProviderProtocol('kimi-api', 'claude')).toBe('anthropic-messages')
    expect(getAgentProviderProtocol('kimi-api', 'proma')).toBe('openai-chat')
    expect(getAgentProviderProtocol('kimi-coding', 'claude')).toBe('anthropic-messages')
    expect(getAgentProviderProtocol('kimi-coding', 'proma')).toBe('openai-chat')
    expect(getAgentProviderProtocol('openai', 'proma')).toBe('openai-chat')
    expect(getAgentProviderProtocol('google', 'pi')).toBe('google-generative')
    expect(getAgentProviderProtocol('openai', 'pi')).toBe('openai-chat')
    expect(getAgentProviderProtocol('anthropic', 'pi')).toBe('anthropic-messages')
    expect(getAgentProviderProtocol('deepseek', 'ai-sdk')).toBe('openai-chat')
    expect(getAgentProviderProtocol('anthropic', 'ai-sdk')).toBe('anthropic-messages')
    expect(getAgentProviderProtocol('google', 'ai-sdk')).toBe('google-generative')
  })

  test('Proma runtime 会把 Anthropic 兼容端点转换为 OpenAI-compatible 根路径', () => {
    expect(resolveAgentRuntimeBaseUrl('deepseek', 'proma', 'https://api.deepseek.com/anthropic')).toBe('https://api.deepseek.com')
    expect(resolveAgentRuntimeBaseUrl('deepseek', 'proma', 'https://api.deepseek.com/anthropic/v1')).toBe('https://api.deepseek.com')
    expect(resolveAgentRuntimeBaseUrl('deepseek', 'claude', 'https://api.deepseek.com/anthropic')).toBe('https://api.deepseek.com/anthropic')
    expect(resolveAgentRuntimeBaseUrl('kimi-api', 'proma', 'https://api.moonshot.cn/anthropic')).toBe('https://api.moonshot.cn')
    expect(resolveAgentRuntimeBaseUrl('kimi-api', 'proma', 'https://api.moonshot.cn/anthropic/v1/messages')).toBe('https://api.moonshot.cn')
    expect(resolveAgentRuntimeBaseUrl('kimi-coding', 'proma', 'https://api.kimi.com/coding/v1/messages')).toBe('https://api.kimi.com/coding/v1')
    expect(resolveAgentRuntimeBaseUrl('kimi-coding', 'proma', 'https://api.kimi.com/coding/v1/chat/completions')).toBe('https://api.kimi.com/coding/v1')
    expect(resolveAgentRuntimeBaseUrl('kimi-coding', 'claude', 'https://api.kimi.com/coding/v1/messages')).toBe('https://api.kimi.com/coding/v1/messages')
    expect(resolveAgentRuntimeBaseUrl('openai', 'proma', 'https://api.openai.com/v1/')).toBe('https://api.openai.com/v1')
    expect(resolveAgentRuntimeBaseUrl('deepseek', 'ai-sdk', 'https://api.deepseek.com/anthropic')).toBe('https://api.deepseek.com')
    expect(resolveAgentRuntimeBaseUrl('deepseek-openai', 'proma', 'https://api.deepseek.com/')).toBe('https://api.deepseek.com')
    expect(resolveAgentRuntimeBaseUrl('deepseek-openai', 'ai-sdk', 'https://api.deepseek.com/')).toBe('https://api.deepseek.com')
    expect(resolveAgentRuntimeBaseUrl('kimi-api', 'ai-sdk', 'https://api.moonshot.cn/anthropic/v1/messages')).toBe('https://api.moonshot.cn')
    expect(resolveAgentRuntimeBaseUrl('kimi-coding', 'ai-sdk', 'https://api.kimi.com/coding/v1')).toBe('https://api.kimi.com/coding/v1')
    expect(resolveAgentRuntimeBaseUrl('kimi-coding', 'ai-sdk', 'https://api.kimi.com/coding/v1/chat/completions')).toBe('https://api.kimi.com/coding/v1')
  })
})

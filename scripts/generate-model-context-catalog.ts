/** 从已锁定的 Pi SDK 提取纯窗口目录，避免 CJS 主进程静态加载 ESM runtime。 */
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import root from '../package.json'
import electron from '../apps/electron/package.json'

// 切换工作树后 node_modules 可能仍是旧版，先核对再加载目录。
const expected = root.dependencies['@earendil-works/pi-ai']
const appVersion = electron.dependencies['@earendil-works/pi-ai']
const installed: { version: string } = await Bun.file(new URL('../package.json', import.meta.resolve('@earendil-works/pi-ai'))).json()
if (installed.version !== expected || appVersion !== expected) {
  throw new Error(`Pi AI 版本不一致，根目录要求 ${expected}，Electron 要求 ${appVersion}，实际加载 ${installed.version}。请同步依赖后再生成模型目录。`)
}
const { getBuiltinModels } = await import('@earendil-works/pi-ai/providers/all')

const providers = ['anthropic', 'deepseek', 'google', 'kimi-coding', 'minimax', 'moonshotai', 'openai', 'qwen-token-plan', 'xai', 'xiaomi', 'zai'] as const
const windows: Record<string, Record<string, number>> = {}
for (const provider of providers) {
  windows[provider] = Object.fromEntries(getBuiltinModels(provider)
    .map((model) => [model.id, model.contextWindow])
    .sort(([left], [right]) => String(left).localeCompare(String(right))))
}
const destination = resolve(import.meta.dir, '../apps/electron/src/main/lib/model-context-catalog.generated.json')
writeFileSync(destination, JSON.stringify({ source: '@earendil-works/pi-ai/providers/all', windows }, null, 2) + '\n')
console.log(`[模型目录] 已更新 ${destination}`)

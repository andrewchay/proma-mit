import { join } from 'node:path'
import { existsSync } from 'node:fs'
import type { ToolDefinition, ExtensionToolContext } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'

const parameters = Type.Object({ code: Type.String({ minLength: 1, maxLength: 8192 }) })
const maxCalls = 12
const maxText = 16_384

const ownerReads = ['SearchKnowledge', 'ReadKnowledgeSource', 'ReadOwnerSnapshot'] as const
type OwnerRead = typeof ownerReads[number]

export function ownerCodemodeReads(names: ReadonlySet<string>): OwnerRead[] {
  const reads = ownerReads.filter(name => names.has(name))
  return names.size === reads.length + Number(names.has('AskUserQuestion')) ? reads : []
}

/** 每次运行使用独立的 QuickJS Worker。只将经过 Pi 和 Gravitas 校验的只读工具交给脚本。 */
export async function runPiCodemode(code: string, execute: ExtensionToolContext['executeTool'], signal: AbortSignal, scope?: readonly OwnerRead[]) {
  signal.throwIfAborted()
  if (!code.trim() || code.length > 8192) throw new Error('Codemode 脚本长度必须为 1 至 8192 个字符')
  const { loadPiCodemode } = await import('./pi-sdk-loader')
  const { CodemodeSandbox } = await loadPiCodemode()
  // Worker 不依赖 Electron 主进程对 ASAR 的虚拟路径支持。
  const worker = process.resourcesPath && join(process.resourcesPath, 'app.asar.unpacked', 'node_modules',
    '@earendil-works', 'pi-codemode', 'dist', 'runtime', 'worker.js')
  let calls = 0
  let failure: string | undefined
  const sandbox = new CodemodeSandbox({
    ...(worker && existsSync(worker) ? { workerUrl: worker } : {}),
    timeoutMs: 60_000,
    memoryLimitBytes: 32 * 1024 * 1024,
    tools: (scope ? ownerReads.filter(name => scope.includes(name)) : ['Read', 'Grep']).map(name => ({
      name,
      async execute(args: unknown, context: { signal: AbortSignal }) {
        if (failure) throw new Error(failure)
        if (++calls > maxCalls) {
          failure = 'Codemode 最多调用 12 次工具'
          throw new Error(failure)
        }
        const combined = AbortSignal.any([signal, context.signal])
        combined.throwIfAborted()
        const outcome = await execute(name, args, { signal: combined })
        combined.throwIfAborted()
        const text = outcome.result.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n')
        if (outcome.isError || outcome.result.details?.isError) {
          failure = `${name} 调用失败：${text.slice(0, 512)}`
          throw new Error(failure)
        }
        return text
      },
    })),
  })
  try {
    const result = await sandbox.execute(code, { signal })
    signal.throwIfAborted()
    if (failure) throw new Error(failure)
    if (!result.ok) throw new Error(`Codemode ${result.error.kind}：${result.error.message.slice(0, 512)}`)
    if (result.calls.some(call => call.status !== 'ok')) throw new Error('存在未完成的工具调用，请逐次使用 await')
    const parts = result.output.flatMap(item => item.type === 'text' ? [item.text] : [])
    if (result.value !== undefined) parts.push(typeof result.value === 'string' ? result.value : JSON.stringify(result.value))
    const text = parts.join('\n')
    if (text.length > maxText) throw new Error('Codemode 结果超过 16384 字符，请先筛选或汇总')
    return { text, calls }
  } finally {
    await sandbox.close()
  }
}

export function createPiCodemode(sessionSignal: AbortSignal, assertSession: () => void | Promise<void>, scope?: readonly OwnerRead[]): ToolDefinition {
  const tool: ToolDefinition<typeof parameters> = {
    name: 'Codemode',
    label: '只读数据处理',
    description: scope
      ? `在隔离的 JavaScript 中筛选、比较和统计已授权资料。code 是 async 函数体，仅可逐次 await ${scope.map(name => 'tools.' + name).join('、')}，参数与同名工具一致，返回文本。最多 12 次调用，60 秒。用 return 返回精简结果并保留来源，缺失资料须标明。无网络或文件系统访问。`
      : '在隔离的 JavaScript 中处理工作区文本，适合多文件比较、过滤和计算。code 是 async 函数体。仅可逐次 await tools.Read({file_path, offset?, limit?}) 或 tools.Grep({regex, path?})，返回字符串，每次均需权限检查。最多 12 次调用，60 秒，使用 return 返回精简结果。无网络、写入、Shell 或模块导入。',
    parameters,
    async execute(_id, { code }, signal, _update, ctx) {
      await assertSession()
      const abort = signal ? AbortSignal.any([sessionSignal, signal]) : sessionSignal
      const { text, calls } = await runPiCodemode(code, async (name, args, options) => {
        await assertSession()
        return ctx.executeTool(name, args, options)
      }, abort, scope)
      await assertSession()
      return { content: [{ type: 'text', text }], details: { calls } }
    },
  }
  return tool as unknown as ToolDefinition
}

/** 在第一个 await 之前占用会话。只有原启动者能交接或释放，旧 finally 不影响后一次运行。 */
export class RuntimeStarts {
  private readonly pending = new Map<string, AbortController>()

  begin(id: string, parent: AbortSignal | undefined, busy: boolean, reason: string): AbortController {
    if (busy || this.pending.has(id)) throw new Error(reason)
    const controller = new AbortController()
    this.pending.set(id, controller)
    if (parent?.aborted) controller.abort(parent.reason)
    return controller
  }

  release(id: string, token: AbortController): void {
    if (this.pending.get(id) === token) this.pending.delete(id)
  }

  cancel(id: string): void { this.pending.get(id)?.abort() }
  dispose(): void { for (const item of this.pending.values()) item.abort() }
}

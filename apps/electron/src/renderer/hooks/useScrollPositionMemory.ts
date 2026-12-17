import { useLayoutEffect } from 'react'
import { useStickToBottomContext } from 'use-stick-to-bottom'

/** 切换会话时定位最新消息。同一会话内的阅读位置交给滚动容器维护。 */
export function ScrollPositionManager({ id, ready }: { id: string; ready: boolean }): null {
  const { scrollRef, scrollToBottom } = useStickToBottomContext()
  useLayoutEffect(() => {
    if (!ready) return
    // instant 仍需等待下一帧，先同步定位，避免分批补入历史时采到中间位置。
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
    void scrollToBottom('instant')
  }, [id, ready, scrollRef, scrollToBottom])
  return null
}

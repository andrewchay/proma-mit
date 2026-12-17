import { useEffect, useLayoutEffect, useRef } from 'react'
import { useStickToBottomContext } from 'use-stick-to-bottom'

interface ScrollPositionProps {
  id: string
  ready: boolean
  /** 尚未挂载的历史消息组数，逐帧递减到 0。 */
  historyStart?: number
}

/** 放在 ConversationContent 之前，布局清理时可以读取补入历史前的高度。 */
export function ScrollPositionManager({ id, ready, historyStart = 0 }: ScrollPositionProps): null {
  const { scrollRef, state, scrollToBottom, stopScroll } = useStickToBottomContext()
  const readingHistory = useRef(false)
  const previous = useRef<{ start: number; distance: number } | null>(null)

  useLayoutEffect(() => {
    readingHistory.current = false
    previous.current = null
  }, [id])

  // 布局变化也能产生很大的底部距离，只有用户主动操作后才保留阅读位置。
  const batching = historyStart > 0
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !batching) return
    const takeOver = (): void => {
      readingHistory.current = true
      stopScroll()
    }
    const onWheel = (event: WheelEvent): void => { if (event.deltaY < 0) takeOver() }
    const onKey = (event: KeyboardEvent): void => {
      if (['PageUp', 'ArrowUp', 'Home'].includes(event.key)) takeOver()
    }
    el.addEventListener('wheel', onWheel, { passive: true })
    el.addEventListener('pointerdown', takeOver)
    el.addEventListener('keydown', onKey)
    return () => {
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('pointerdown', takeOver)
      el.removeEventListener('keydown', onKey)
    }
  }, [id, batching, scrollRef, stopScroll])

  useLayoutEffect(() => {
    const el = scrollRef.current
    const saved = previous.current
    if (el && ready) {
      if (!readingHistory.current) {
        // 同步定位，避免下一批读取到动画途中的位置。
        state.scrollTop = el.scrollHeight
        void scrollToBottom('instant')
      } else if (saved && historyStart < saved.start) {
        state.scrollTop = el.scrollHeight - el.clientHeight - saved.distance
      }
    }
    return () => {
      const current = scrollRef.current
      if (current && historyStart > 0) {
        previous.current = { start: historyStart, distance: current.scrollHeight - current.clientHeight - current.scrollTop }
      }
    }
  }, [id, ready, historyStart, scrollRef, state, scrollToBottom])

  // 滚动库只观察内容高度。草稿、附件等改变的是可视区高度。
  useEffect(() => {
    const el = scrollRef.current
    if (!ready || !el) return
    const observer = new ResizeObserver(() => {
      if (state.isAtBottom && el.clientHeight > 0) state.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [id, ready, scrollRef, state])

  return null
}

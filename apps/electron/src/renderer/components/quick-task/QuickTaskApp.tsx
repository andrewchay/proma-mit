/**
 * QuickTaskApp — 快速任务窗口根组件
 *
 * 当 URL 含 ?window=quick-task 时渲染此组件（替代主 App）。
 * 轻量级独立窗口：多行输入 + 附件粘贴 + 模式切换 + 默认模型展示。
 */

import type React from 'react'
import { useState, useRef, useEffect, useCallback } from 'react'
import { fileToBase64, formatFileNames } from '@/lib/file-utils'
import { MAX_ATTACHMENT_SIZE } from '@gravitas/shared'
import { toast, Toaster } from 'sonner'

/** 任务模式 */
type TaskMode = 'chat' | 'agent'

/** 待上传附件（仅在快速任务窗口内使用） */
interface QuickAttachment {
  id: string
  filename: string
  mediaType: string
  base64?: string
  sourcePath?: string
  size: number
  previewUrl?: string
}

/** 模型展示信息 */
interface ModelInfo {
  channelName: string
  modelId: string
}

interface Draft { commandId: string; text: string; attachments: QuickAttachment[] }
const emptyDraft = (): Draft => ({ commandId: crypto.randomUUID(), text: '', attachments: [] })
const payload = (mode: TaskMode, draft: Draft) => ({
  mode, commandId: draft.commandId, text: draft.text,
  files: draft.attachments.map(({ filename, mediaType, base64, sourcePath, size }) =>
    ({ filename, mediaType, base64, sourcePath, size })),
})

export function QuickTaskApp(): React.ReactElement {
  const [mode, setMode] = useState<TaskMode>('agent')
  const [drafts, setDrafts] = useState(() => ({ agent: emptyDraft(), chat: emptyDraft() }))
  const [ready, setReady] = useState(false)
  const draft = drafts[mode]
  const { text, attachments } = draft
  const setText = (value: string) => setDrafts(prev => ({
    ...prev, [mode]: { ...prev[mode], text: value, commandId: crypto.randomUUID() },
  }))
  const sending = useRef(false)
  const reading = useRef(0)
  const [readingFiles, setReadingFiles] = useState(false)
  const setAttachments = useCallback((change: (prev: QuickAttachment[]) => QuickAttachment[]) => {
    if (sending.current) return
    setDrafts(prev => ({ ...prev, [mode]: { ...prev[mode], commandId: crypto.randomUUID(),
      attachments: change(prev[mode].attachments) } }))
  }, [mode])
  const saved = useRef(new Set<string>())
  useEffect(() => {
    let active = true
    void window.electronAPI.restoreQuickTasks().then(rows => {
      if (!active) return
      const restored = { agent: emptyDraft(), chat: emptyDraft() }
      for (const row of rows) restored[row.mode] = { commandId: row.commandId, text: row.text,
        attachments: (row.files ?? []).map(file => ({ ...file, id: crypto.randomUUID() })) }
      saved.current = new Set([restored.chat.commandId, restored.agent.commandId])
      setDrafts(restored)
      setReady(true)
    }).catch(() => toast.error('快速任务草稿无法恢复，已保留原文件'))
    return () => { active = false }
  }, [])
  useEffect(() => {
    if (!ready) return
    const flush = () => {
      for (const key of ['chat', 'agent'] as const) {
        const value = drafts[key]
        if (saved.current.has(value.commandId)) continue
        void window.electronAPI.saveQuickTask(payload(key, value)).catch(() => {
          saved.current.delete(value.commandId)
          toast.error('快速任务草稿未保存')
        })
      }
      saved.current = new Set([drafts.chat.commandId, drafts.agent.commandId])
    }
    const timer = window.setTimeout(flush, 250)
    window.addEventListener('blur', flush)
    window.addEventListener('pagehide', flush)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('blur', flush)
      window.removeEventListener('pagehide', flush)
    }
  }, [ready, drafts])
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [modelInfo, setModelInfo] = useState<ModelInfo | null>(null)
  const [isDragOver, setIsDragOver] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const loadModelInfo = useCallback(async (): Promise<void> => {
    try {
      const [settings, channels] = await Promise.all([
        window.electronAPI.getSettings(),
        window.electronAPI.listChannels(),
      ])

      if (mode === 'agent') {
        const channelId = settings.agentChannelId
        const modelId = settings.agentModelId
        if (channelId && modelId) {
          const channel = channels.find((c) => c.id === channelId)
          if (channel) {
            setModelInfo({ channelName: channel.name, modelId })
            return
          }
        }
      } else {
        // Chat 模式读取 localStorage 中的 selectedModel
        const raw = localStorage.getItem('proma-selected-model')
        if (raw) {
          try {
            const selected = JSON.parse(raw) as { channelId: string; modelId: string }
            const channel = channels.find((c) => c.id === selected.channelId)
            if (channel) {
              setModelInfo({ channelName: channel.name, modelId: selected.modelId })
              return
            }
          } catch { /* 忽略解析错误 */ }
        }
      }
      setModelInfo(null)
    } catch {
      setModelInfo(null)
    }
  }, [mode])

  // 设置透明背景
  useEffect(() => {
    document.body.style.background = 'transparent'
    document.documentElement.style.background = 'transparent'
  }, [])

  // 加载默认模型信息
  useEffect(() => {
    loadModelInfo()
  }, [loadModelInfo])

  // 聚焦输入框
  const focusInput = useCallback(() => {
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
    })
  }, [])

  // 监听主进程的聚焦通知（窗口每次显示时）
  useEffect(() => {
    const cleanup = window.electronAPI.onQuickTaskFocus(() => {
      focusInput()
      loadModelInfo()
    })
    return cleanup
  }, [focusInput, loadModelInfo])

  // 初始聚焦
  useEffect(() => {
    focusInput()
  }, [focusInput])

  // 自动调整 textarea 高度
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
  }, [])

  // 全局键盘事件
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        window.electronAPI.hideQuickTask()
        return
      }

      const isMac = navigator.userAgent.includes('Mac')
      const mod = isMac ? e.metaKey : e.ctrlKey

      if (mod && e.key === '1') {
        e.preventDefault()
        setMode('chat')
        return
      }
      if (mod && e.key === '2') {
        e.preventDefault()
        setMode('agent')
        return
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  // 添加文件为附件
  const readFiles = useCallback(async (files: File[]) => {
    if (sending.current) return
    const newAttachments: QuickAttachment[] = []
    const pathBackedFiles: string[] = []
    const rejectedLargeFiles: string[] = []
    const failedFiles: string[] = []

    for (const file of files) {
      try {
        if (file.size > MAX_ATTACHMENT_SIZE) {
          const sourcePath = mode === 'agent' ? window.electronAPI.getPathForFile(file) : ''
          if (!sourcePath) {
            rejectedLargeFiles.push(file.name)
            continue
          }

          const previewUrl = file.type.startsWith('image/')
            ? URL.createObjectURL(file)
            : undefined
          newAttachments.push({
            id: crypto.randomUUID(),
            filename: file.name,
            mediaType: file.type || 'application/octet-stream',
            sourcePath,
            size: file.size,
            previewUrl,
          })
          pathBackedFiles.push(file.name)
          continue
        }

        const base64 = await fileToBase64(file)
        const previewUrl = file.type.startsWith('image/')
          ? URL.createObjectURL(file)
          : undefined
        newAttachments.push({
          id: crypto.randomUUID(),
          filename: file.name,
          mediaType: file.type || 'application/octet-stream',
          base64,
          size: file.size,
          previewUrl,
        })
      } catch (err) {
        failedFiles.push(file.name)
        console.error('[快速任务] 读取文件失败:', err)
      }
    }
    if (failedFiles.length > 0) {
      toast.error(`${mode === 'agent' ? 'Agent' : 'Chat'} 草稿未能添加：${formatFileNames(failedFiles)}`, {
        description: '读取文件失败，请重新选择后再发送。',
      })
    }
    if (pathBackedFiles.length > 0) {
      toast.success(`已将大文件作为附加文件引用：${formatFileNames(pathBackedFiles)}`)
    }
    if (rejectedLargeFiles.length > 0) {
      toast.error(`以下文件超过 100MB，已跳过：${formatFileNames(rejectedLargeFiles)}`, {
        description: mode === 'chat' ? 'Chat 附件暂不支持大文件。' : '无法取得本地路径，不能作为附加文件引用。',
      })
    }
    if (newAttachments.length > 0) {
      setAttachments((prev) => [...prev, ...newAttachments])
    }
  }, [mode, setAttachments])

  // 同一草稿的多次粘贴可并发，全部读完并更新草稿后才允许提交。
  const addFiles = useCallback(async (files: File[]) => {
    if (!ready || sending.current) return
    reading.current++
    setReadingFiles(true)
    try {
      await readFiles(files)
    } finally {
      reading.current--
      if (!reading.current) setReadingFiles(false)
    }
  }, [ready, readFiles])

  // 移除附件
  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => {
      const item = prev.find((a) => a.id === id)
      if (item?.previewUrl) URL.revokeObjectURL(item.previewUrl)
      return prev.filter((a) => a.id !== id)
    })
  }, [setAttachments])

  // 粘贴事件
  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files)
    if (files.length > 0) {
      e.preventDefault()
      addFiles(files)
    }
  }, [addFiles])

  // 拖拽事件
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragOver(true)
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragOver(false)
  }, [])

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragOver(false)
    const files = Array.from(e.dataTransfer.files)
    if (files.length > 0) addFiles(files)
  }, [addFiles])

  // 文件选择
  const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    if (files.length > 0) addFiles(files)
    e.target.value = '' // 允许重复选择同一文件
  }, [addFiles])

  // 提交任务
  const handleSubmit = useCallback(async () => {
    const trimmed = text.trim()
    if (reading.current || readingFiles || !ready || (!trimmed && attachments.length === 0) || isSubmitting) return
    const pathOnlyAttachments = attachments.filter((att) => att.sourcePath && !att.base64)
    if (mode === 'chat' && pathOnlyAttachments.length > 0) {
      toast.error(`Chat 暂不支持大文件附加，已保留在快速任务窗口：${formatFileNames(pathOnlyAttachments.map((att) => att.filename))}`)
      return
    }

    if (sending.current) return
    sending.current = true
    setIsSubmitting(true)
    try {
      await window.electronAPI.submitQuickTask(payload(mode, draft))
      setDrafts(prev => prev[mode].commandId === draft.commandId ? { ...prev, [mode]: emptyDraft() } : prev)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '提交失败，草稿已保留')
    } finally {
      sending.current = false
      setIsSubmitting(false)
    }
  }, [text, mode, attachments, isSubmitting, draft, ready, readingFiles])

  // Enter 提交，Shift+Enter 换行
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      handleSubmit()
    }
  }, [handleSubmit])

  const hasContent = text.trim().length > 0 || attachments.length > 0

  return (
    <div
      className="flex h-screen w-screen items-start justify-center p-3 bg-transparent"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className={`quick-task-container flex w-full flex-col rounded-2xl bg-background transition-colors ${isDragOver ? 'ring-2 ring-primary/50' : ''}`}>
        {/* 顶栏：模式切换 + 模型信息 */}
        <div className="flex items-center justify-between px-4 pt-3 pb-1">
          <div className="flex items-center gap-2">
            {/* 模式切换器 */}
            <div className="flex gap-0.5 rounded-lg bg-muted/60 p-0.5">
              <button
                type="button"
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-all ${
                  mode === 'chat'
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
                onClick={() => setMode('chat')}
              >
                Chat
              </button>
              <button
                type="button"
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-all ${
                  mode === 'agent'
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
                onClick={() => setMode('agent')}
              >
                Agent
              </button>
            </div>

            {/* 模型信息 */}
            {modelInfo && (
              <span className="text-[11px] text-muted-foreground/70 truncate max-w-[280px]">
                {modelInfo.channelName} / {modelInfo.modelId}
              </span>
            )}
          </div>

          {/* 快捷键提示 */}
          <div className="flex items-center gap-2 text-[10px] text-muted-foreground/40">
            <span>⌘1 Chat</span>
            <span>⌘2 Agent</span>
            <span>Esc 关闭</span>
          </div>
        </div>

        {/* 输入区域 */}
        <div className="flex-1 px-4 py-2">
          <Toaster position="top-center" />
          <textarea
            ref={textareaRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={mode === 'agent' ? '向 Gravitas 描述你的任务，Enter 发送...' : '向 Gravitas 发送消息，Enter 发送...'}
            className="w-full resize-none bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/50 leading-relaxed"
            style={{ minHeight: '60px', maxHeight: '160px' }}
            disabled={!ready || isSubmitting}
            rows={3}
          />
        </div>

        {/* 附件预览区 */}
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-2 px-4 pb-2">
            {attachments.map((att) => (
              <AttachmentChip
                key={att.id}
                filename={att.filename}
                mediaType={att.mediaType}
                previewUrl={att.previewUrl}
                onRemove={() => removeAttachment(att.id)}
              />
            ))}
          </div>
        )}

        {/* 底栏：附件按钮 + 发送 */}
        <div className="flex items-center justify-between px-4 pb-3 pt-1">
          <div className="flex items-center gap-1">
            {/* 附件按钮 */}
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground transition-colors"
              title="添加附件"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
              </svg>
              附件
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              onChange={handleFileSelect}
              className="hidden"
            />

            {/* 拖拽/粘贴提示 */}
            <span className="text-[10px] text-muted-foreground/30 ml-1">
              支持粘贴或拖拽文件
            </span>
          </div>

          {/* 发送按钮 */}
          <button
            type="button"
            onClick={handleSubmit}
            disabled={!hasContent || isSubmitting || readingFiles}
            className="flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-30 disabled:cursor-not-allowed"
          >
            {isSubmitting ? (
              <span className="inline-block size-3 animate-spin rounded-full border-2 border-primary-foreground/30 border-t-primary-foreground" />
            ) : (
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 12h14" />
                <path d="m12 5 7 7-7 7" />
              </svg>
            )}
            发送
          </button>
        </div>
      </div>
    </div>
  )
}

// ===== 附件小标签 =====

interface AttachmentChipProps {
  filename: string
  mediaType: string
  previewUrl?: string
  onRemove: () => void
}

function AttachmentChip({ filename, mediaType, previewUrl, onRemove }: AttachmentChipProps): React.ReactElement {
  const isImage = mediaType.startsWith('image/')
  const displayName = filename.length > 20 ? filename.slice(0, 17) + '...' : filename

  if (isImage && previewUrl) {
    return (
      <div className="group/chip relative size-14 shrink-0 rounded-lg overflow-hidden">
        <img src={previewUrl} alt={filename} className="size-full object-cover" />
        <button
          type="button"
          onClick={onRemove}
          className="absolute top-0.5 right-0.5 size-4 rounded-full bg-black/50 text-white flex items-center justify-center opacity-0 group-hover/chip:opacity-100 transition-opacity"
        >
          <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
          </svg>
        </button>
      </div>
    )
  }

  return (
    <div className="group/chip relative flex items-center gap-1.5 shrink-0 rounded-lg bg-muted/60 px-2.5 py-1.5 text-xs text-muted-foreground">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
      </svg>
      <span className="max-w-[120px] truncate">{displayName}</span>
      <button
        type="button"
        onClick={onRemove}
        className="ml-0.5 size-3.5 rounded-full flex items-center justify-center text-muted-foreground/50 hover:text-foreground hover:bg-muted opacity-0 group-hover/chip:opacity-100 transition-all"
      >
        <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </svg>
      </button>
    </div>
  )
}

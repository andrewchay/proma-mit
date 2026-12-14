import { useMemo } from 'react'
import { atom, useAtom, useSetAtom } from 'jotai'
import { OWNER_MESSAGE_FILE_BYTES, OWNER_MESSAGE_FILE_LIMIT, type OwnerMessageFile, type OwnerMessageFileInput, type ProjectOwnerGoalSubject } from '@gravitas/shared'
import { Paperclip, X } from 'lucide-react'
import { editOwnerMessageFilesAtom } from '@/atoms/project-owner-management-atoms'
import { MessageAttachments } from '@/components/ai-elements/message'
import { buildSelectableDesignPreview } from './design-preview-selection'

export function useOwnerConversationFiles(subject: ProjectOwnerGoalSubject) {
  const update = useSetAtom(editOwnerMessageFilesAtom)
  const busyAtom = useMemo(() => atom(false), [subject.projectId, subject.taskId])
  const [busy, setBusy] = useAtom(busyAtom)
  const collect = async (read: () => Promise<OwnerMessageFileInput[]>) => {
    if (busy) return
    setBusy(true)
    try {
      const add = await read()
      if (add.length) update({ subject, add })
    } catch (cause) {
      update({ subject, error: cause instanceof Error ? cause.message : '读取附件失败' })
    } finally { setBusy(false) }
  }
  return {
    busy,
    remove: (index: number) => update({ subject, remove: index }),
    pick: () => collect(async () => {
      const result = await window.electronAPI.openFileDialog()
      if (result.largeFiles?.length) throw new Error('每条消息的文件合计不能超过 8 MiB')
      if (result.skippedFiles?.length) throw new Error(`无法读取文件 ${result.skippedFiles.map(file => file.filename).join('、')}`)
      return result.files.map(({ filename, data }) => ({ filename, data }))
    }),
    add: (files: File[]) => collect(async () => {
      if (files.length > OWNER_MESSAGE_FILE_LIMIT || files.reduce((sum, file) => sum + file.size, 0) > OWNER_MESSAGE_FILE_BYTES) throw new Error('每条消息最多添加 4 个文件，合计不超过 8 MiB')
      return Promise.all(files.map(file => new Promise<OwnerMessageFileInput>((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = () => reject(new Error(`无法读取文件 ${file.name}`))
        reader.onabort = () => reject(new Error(`读取文件 ${file.name} 已取消`))
        reader.onload = () => resolve({ filename: file.name, data: String(reader.result).split(',', 2)[1] ?? '' })
        reader.readAsDataURL(file)
      })))
    }),
  }
}

export function OwnerDraftFiles({ files, disabled, onRemove }: { files: OwnerMessageFileInput[]; disabled: boolean; onRemove: (index: number) => void }) {
  return <ul className="flex flex-wrap gap-2 px-3 pt-2" aria-label="待发送附件">{files.map((file, index) => <li key={`${file.filename}:${index}`} className="flex min-w-0 items-center gap-2 rounded-lg bg-muted px-2 py-1 text-xs">
    <Paperclip className="size-3 shrink-0" /><span className="truncate" title={file.filename}>{file.filename}</span>
    <button type="button" disabled={disabled} aria-label={`移除附件 ${file.filename}`} className="rounded p-0.5 hover:bg-background disabled:opacity-50" onClick={() => onRemove(index)}><X className="size-3" /></button>
  </li>)}</ul>
}

function OwnerFileDownload({ file }: { file: OwnerMessageFile }) {
  const downloadAtom = useMemo(() => atom({ error: '', html: '', loading: false }), [file.attachment.id])
  const [state, setState] = useAtom(downloadAtom)
  const readBytes = async () => Uint8Array.from(atob(await window.electronAPI.readAttachment(file.attachment.localPath)), char => char.charCodeAt(0))
  async function download() {
    try {
      setState(previous => ({ ...previous, error: '' }))
      const bytes = await readBytes()
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
      const link = document.createElement('a')
      link.href = url
      link.download = file.filename
      document.body.append(link); link.click(); link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch { setState(previous => ({ ...previous, error: '无法读取附件原件' })) }
  }
  async function togglePreview() {
    if (state.html) { setState({ error: '', html: '', loading: false }); return }
    setState({ error: '', html: '', loading: true })
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await readBytes())
      setState({ error: '', html: buildSelectableDesignPreview(text, crypto.randomUUID()), loading: false })
    } catch { setState({ error: '无法预览附件原件', html: '', loading: false }) }
  }
  return <div className="mt-2 space-y-2"><div className="flex flex-wrap gap-2">
    <button type="button" className="text-xs text-primary underline" onClick={() => void download()}>下载原件</button>
    {/\.html?$/iu.test(file.filename) && <button type="button" disabled={state.loading} className="text-xs text-primary underline" onClick={() => void togglePreview()}>{state.html ? '关闭静态预览' : '静态预览'}</button>}
    {state.error && <span role="alert" className="text-xs text-destructive">{state.error}</span>}
  </div>{state.html && <iframe title={`${file.filename} 静态预览`} sandbox="" srcDoc={state.html} className="h-64 w-full rounded-md bg-white" />}</div>
}

export const ownerAttachmentAnchor = (id: string) => `owner-attachment-${id}`

export function OwnerMessageFiles({ files }: { files: OwnerMessageFile[] }) {
  return <div className="mb-2 space-y-2">{files.map(file => <section key={file.attachment.id} aria-label={`附件 ${file.filename}`}>
    {file.attachment.mediaType.startsWith('image/') && <MessageAttachments attachments={[file.attachment]} />}
    <details className="rounded-lg bg-background/80 p-2">
      <summary id={ownerAttachmentAnchor(file.attachment.id)} className="cursor-pointer break-all text-xs font-medium">{file.filename}</summary>
      <p className="my-2 text-xs text-muted-foreground">{file.complete ? '已提取全文' : file.excerpts.length ? '已提取摘录' : '当前未提取可分析的文字'}</p>
      <OwnerFileDownload file={file} />
      {file.excerpts.map(({ line, text }) => <pre key={line} className="max-h-52 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2 text-xs" aria-label={`从第 ${line} 行起的文件内容`}>{text}</pre>)}
    </details>
  </section>)}</div>
}

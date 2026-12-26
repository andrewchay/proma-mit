import { createHash } from 'node:crypto'
import { existsSync, lstatSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { OWNER_MESSAGE_FILE_BYTES, OWNER_MESSAGE_FILE_LIMIT, type OwnerMessageFile, type OwnerMessageFileInput, type OwnerPlanningConversationContext } from '@gravitas/shared'
import { isProtectedDevelopmentPath, normalizeRepoRelativePath, pathWithinAllowed } from './development-path-policy'
import { readStableOwnerSourceFile, redactOwnerSourceLines } from './project-owner-code-locator'
import { htmlExcerpts } from './project-owner-local-html'

const OFFICE = new Set(['.pdf', '.doc', '.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp'])
const TEXT = new Set(['.htm', '.jsx', '.tsx', '.css', '.sql', '.swift', '.rs', '.go', '.java', '.c', '.cpp', '.h', '.vue', '.svelte'])
const EXCERPT_CHARS = 8000
export const OWNER_FILE_EXCERPT_LIMIT = 128

export interface OwnerMessageFileBatch {
  files: OwnerMessageFile[]
  fileRequestHash: string
}

/** 解析后由调用方同步提交账本。提交失败或重复时删除这轮未被引用的副本。 */
export async function withOwnerImportedFiles<T>(
  conversationId: string,
  input: { raw?: unknown; referenced?: { root: string; path: string } },
  commit: (batch: OwnerMessageFileBatch) => { result: T; retained: boolean },
): Promise<T> {
  const inputs = input.raw === undefined ? [] : parseOwnerMessageFileInputs(input.raw)
  const { deleteAttachment } = await import('./attachment-service')
  const files = await prepareOwnerMessageFiles(conversationId, input.referenced?.root, inputs, input.referenced ? [input.referenced.path] : [])
  let retained = false
  try {
    const saved = commit({ files, fileRequestHash: createHash('sha256').update(JSON.stringify({ inputs, referenced: input.referenced?.path, hashes: files.map(file => file.sha256) })).digest('hex') })
    retained = saved.retained
    return saved.result
  } finally {
    if (!retained) files.forEach(file => deleteAttachment(file.attachment.localPath))
  }
}

/** 等待条件和确切相对路径必须来自用户正式目标。 */
export function ownerAwaitedFilePath(objective: string, constraints: readonly string[]): string | undefined {
  const matches = [objective, ...constraints.filter(value => !value.startsWith('Owner澄清答复（'))]
    .flatMap(value => [...value.matchAll(/(?:等(?:待)?|收到|拿到)\s*(?:工作区(?:文件)?\s*)?[「“\x60]([^」”\x60\r\n]+)[」”\x60]\s*(?:送达|到达|到了|出现|上传|入库|后|再)/gu)])
  if (matches.length !== 1) return undefined
  try {
    const rawPath = matches[0]![1]!
    const path = normalizeRepoRelativePath(rawPath)
    return path === rawPath && !isProtectedDevelopmentPath(path) && /\.[\p{L}\d]{1,9}$/u.test(path) ? path : undefined
  } catch { return undefined }
}

export function parseOwnerFileSources(raw: unknown): NonNullable<OwnerPlanningConversationContext['fileSources']> {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > OWNER_MESSAGE_FILE_LIMIT) throw new Error('Owner文件资料数量无效')
  return raw.map((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Owner文件资料无效')
    const value = item as Record<string, unknown>
    const { messageId, filename, sha256, bytes, complete, excerpts } = value
    if (Object.keys(value).length !== 6 || typeof messageId !== 'string' || !/^[a-f0-9]{64}$/.test(messageId)
      || typeof filename !== 'string' || !filename.trim() || filename.length > 255 || /[\\/\u0000-\u001f]/u.test(filename)
      || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)
      || typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > OWNER_MESSAGE_FILE_BYTES
      || typeof complete !== 'boolean' || !Array.isArray(excerpts) || excerpts.length > OWNER_FILE_EXCERPT_LIMIT
      || excerpts.some((excerpt: unknown) => {
        if (!excerpt || typeof excerpt !== 'object' || Object.keys(excerpt).length !== 2) return true
        const part = excerpt as Record<string, unknown>
        return typeof part.line !== 'number' || !Number.isSafeInteger(part.line) || part.line < 1
          || typeof part.text !== 'string' || !part.text.trim() || part.text.length > EXCERPT_CHARS
      })) throw new Error('Owner文件资料证据无效')
    // 计划来源指纹按 JSON 字段顺序计算，保持与 readOwnerGoalFileSources 的历史写入顺序一致。
    return { messageId, filename, sha256, bytes, excerpts: excerpts as OwnerMessageFile['excerpts'], complete }
  })
}

export function ownerMessageFileReferences(content: string, includePlainPaths = true): string[] {
  const mentions = [...content.matchAll(/@file:(?:"([^"\r\n]+)"|<([^<>\r\n]+)>|([^\s`"<>]+))/gu)]
    .map(match => match[1] || match[2] ? decodeURIComponent(match[1] ?? match[2]!) : match[3]!)
  if (!includePlainPaths || !/读|看|分析|诊断|优化|排查|审阅|检查|参考|基于|\b(?:read|inspect|review|analy[sz]e|optim[izs]e)\b/iu.test(content)) return [...new Set(mentions)]
  // 仅在用户要查看已有资料时识别裸路径；普通交付路径由计划处理。
  const pathLiterals = [...content.matchAll(/`([^`\r\n]+)`|(?:^|[\s（(：]|(?<=[\u3400-\u9fff]))((?:\/|[A-Za-z]:[\\/])[^\r\n<>"`，。！？]*?\.[A-Za-z\d]{1,8})(?=$|[\s)）。，！？,!?])/gu)]
  for (const match of pathLiterals) {
    const path = match[1] ?? match[2]!
    if (!isAbsolute(path) && !path.startsWith('./')) continue
    const extension = extname(path).toLowerCase()
    const { isSupportedDocumentExtension } = require('./document-parser') as typeof import('./document-parser')
    const { getMimeType, isImageAttachment } = require('./attachment-service') as typeof import('./attachment-service')
    if (isSupportedDocumentExtension(extension) || TEXT.has(extension) || isImageAttachment(getMimeType(extension))) mentions.push(path)
  }
  return [...new Set(mentions)]
}

export function parseOwnerMessageFileInputs(value: unknown): OwnerMessageFileInput[] {
  if (!Array.isArray(value) || !value.length || value.length > OWNER_MESSAGE_FILE_LIMIT) throw new Error(`每条消息可添加 1–${OWNER_MESSAGE_FILE_LIMIT} 个文件`)
  let bytes = 0
  return value.map((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(key => key !== 'filename' && key !== 'data')) throw new Error('附件参数无效')
    const { filename, data } = item as Partial<OwnerMessageFileInput>
    if (typeof filename !== 'string' || filename.length > 255 || !filename.trim() || /[\\/\u0000-\u001f]/u.test(filename) || filename.startsWith('.') || isProtectedDevelopmentPath(filename)) throw new Error('附件文件名无效或属于受保护文件')
    if (typeof data !== 'string' || !data.length || data.length > Math.ceil(OWNER_MESSAGE_FILE_BYTES / 3) * 4 || data.length % 4 || /[^A-Za-z0-9+/=]/u.test(data)) throw new Error(`附件 ${filename} 为空、过大或内容格式无效`)
    const size = Buffer.from(data, 'base64').length
    bytes += size
    if (!size || bytes > OWNER_MESSAGE_FILE_BYTES) throw new Error('单条消息附件合计不能超过 8 MiB')
    return { filename, data }
  })
}

function readReferencedFile(rootPath: string | undefined, path: string): { filename: string; bytes: Buffer } {
  if (!rootPath) throw new Error('当前 Owner 未绑定本地工作区。可以用「添加文件」导入这份文件。')
  const root = realpathSync(rootPath)
  const target = resolve(root, path)
  const relativePath = relative(root, target).split(sep).join('/')
  if (isAbsolute(relativePath) || relativePath.split('/').some(part => !part || part.startsWith('.')) || path.split(/[\\/]/u).includes('..') || isProtectedDevelopmentPath(relativePath)) throw new Error('文件不在 Owner 工作区的可读范围内。可以用「添加文件」导入普通文件。')
  try {
    const metadata = lstatSync(target)
    if (realpathSync(target) !== target) throw new Error('不能引用链接文件')
    if (metadata.size > OWNER_MESSAGE_FILE_BYTES) throw new Error('文件超过 8 MiB')
    return { filename: basename(target), bytes: readStableOwnerSourceFile(root, target, metadata, OWNER_MESSAGE_FILE_BYTES) }
  } catch (cause) {
    throw new Error(`无法读取工作区文件 ${relativePath}。${cause instanceof Error && cause.message === '文件超过 8 MiB' ? '文件超过 8 MiB。' : '请检查文件是否存在且为普通可读文件。'}`)
  }
}

export function ownerTextEvidence(filename: string, source: string): Pick<OwnerMessageFile, 'excerpts' | 'complete'> {
  if (!source.trim() || source.includes('\0')) return { excerpts: [], complete: false }
  const lines = source.split(/\r?\n/u)
  const clean = redactOwnerSourceLines(lines)
  const text = clean.join('\n')
  if (text.length <= EXCERPT_CHARS) {
    const extracted = OFFICE.has(extname(filename).toLowerCase())
    const complete = !extracted && clean.every((line, index) => line === lines[index])
    const rows = clean.flatMap((text, index) => text.trim() ? [{ line: index + 1, text }] : [])
    const excerpts = !extracted && rows.length <= OWNER_FILE_EXCERPT_LIMIT ? rows : [{ line: 1, text }]
    return { excerpts, complete }
  }
  if (/\.html?$/iu.test(filename)) {
    const { excerpts } = htmlExcerpts(filename, source)
    return { excerpts: excerpts.map(({ line, text }) => ({ line, text })), complete: false }
  }
  // 按字符预算取互不重叠的片段。长 JSON 可能只有一行，末尾也可能从行中开始。
  function excerpt(start: number, end: number) {
    if (/[\uDC00-\uDFFF]/u.test(text.charAt(start))) start++
    if (/[\uD800-\uDBFF]/u.test(text.charAt(end - 1))) end--
    let line = 1
    for (let index = text.indexOf('\n'); index !== -1 && index < start; index = text.indexOf('\n', index + 1)) line++
    return { line, text: text.slice(start, end) }
  }
  const middle = Math.max(4000, Math.floor(text.length / 2) - 1000)
  return { excerpts: [
    excerpt(0, 4000), excerpt(middle, middle + 2000), excerpt(text.length - 2000, text.length),
  ].filter(item => item.text.trim()), complete: false }
}

async function pdfExcerpts(bytes: Buffer) {
  const { readPdfEvidence } = await import('./workbench-pdf-evidence')
  const { rows, gaps } = await readPdfEvidence(bytes)
  if (!rows.length) return ''
  return [[...gaps].join('，'), ...rows.map(row => '【' + row.location + '】' + row.text)].join('\n')
}

export async function prepareOwnerMessageFiles(conversationId: string, rootPath: string | undefined, inputs: OwnerMessageFileInput[], paths: string[]): Promise<OwnerMessageFile[]> {
  if (inputs.length + paths.length > OWNER_MESSAGE_FILE_LIMIT) throw new Error(`每条消息最多引用 ${OWNER_MESSAGE_FILE_LIMIT} 个文件`)
  const candidates = [...inputs.map(input => ({ filename: input.filename, bytes: Buffer.from(input.data, 'base64') })), ...paths.map(path => readReferencedFile(rootPath, path))]
  if (candidates.reduce((total, file) => total + file.bytes.length, 0) > OWNER_MESSAGE_FILE_BYTES) throw new Error('单条消息附件合计不能超过 8 MiB')
  // 只在导入附件时初始化解析器，普通 Agent 会话和只读工具无需加载它。
  const [{ extractTextFromAttachment, isSupportedDocumentExtension }, { deleteAttachment, getMimeType, isImageAttachment, saveAttachment }] =
    await Promise.all([import('./document-parser'), import('./attachment-service')])
  const result: OwnerMessageFile[] = []
  const savedPaths: string[] = []
  try {
    for (const { filename, bytes } of candidates) {
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      const sameName = result.find(file => file.filename === filename)
      if (sameName) {
        if (sameName.sha256 === sha256) continue
        throw new Error(`同一条消息包含两份同名文件 ${filename}。请选择要用的版本或先改名。`)
      }
      const extension = extname(filename).toLowerCase()
      const mediaType = getMimeType(extension)
      if (!isSupportedDocumentExtension(extension) && !TEXT.has(extension) && !isImageAttachment(mediaType)) throw new Error(`Owner 暂不支持读取附件 ${filename} 的文件格式`)
      const { attachment } = saveAttachment({ conversationId, filename, mediaType, data: bytes.toString('base64') })
      savedPaths.push(attachment.localPath)
      const content = isImageAttachment(mediaType) ? '' : extension === '.pdf' ? await pdfExcerpts(bytes) : OFFICE.has(extension)
        ? await extractTextFromAttachment(attachment.localPath) : new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      result.push({ attachment, filename, sha256, bytes: bytes.length, ...ownerTextEvidence(filename, content) })
    }
    return result
  } catch (cause) {
    savedPaths.forEach(deleteAttachment)
    throw cause
  }
}

export function ownerMessageFileCandidates(target: string, files: readonly OwnerMessageFile[]): OwnerMessageFile[] {
  const { isImageAttachment } = require('./attachment-service') as typeof import('./attachment-service')
  return files.filter(file => file.filename === basename(target) && !isImageAttachment(file.attachment.mediaType) && !OFFICE.has(extname(file.filename).toLowerCase()))
}

export function readOwnerMessageFileOriginal(file: OwnerMessageFile): Buffer {
  const { readAttachmentAsBase64 } = require('./attachment-service') as typeof import('./attachment-service')
  const bytes = Buffer.from(readAttachmentAsBase64(file.attachment.localPath), 'base64')
  if (bytes.length !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new Error('Owner附件原件内容已变化，无法交接')
  return bytes
}

/** 将核对过的原件复制到本轮已批准的新目标。绝不覆盖仓库基线或返工现场。 */
export function seedOwnerMessageFileTargets(worktree: string, targetPaths: string[], allowedPaths: string[], files: OwnerMessageFile[]): void {
  if (!files.length) return
  const root = realpathSync(worktree)
  for (const path of targetPaths) {
    const target = normalizeRepoRelativePath(path)
    if (!pathWithinAllowed(target, allowedPaths) || isProtectedDevelopmentPath(target)) throw new Error('Owner附件副本目标超出批准的研发范围')
    const candidates = ownerMessageFileCandidates(target, files)
    if (!candidates.length) continue
    const destination = resolve(root, target)
    if (existsSync(destination)) continue
    if (candidates.length !== 1) throw new Error(`Owner附件有多份同名文件，无法确定 ${target} 的原件`)
    const parent = resolve(destination, '..')
    if (realpathSync(parent) !== parent || (parent !== root && !parent.startsWith(`${root}${sep}`))) throw new Error('Owner附件副本不能写入链接目录')
    writeFileSync(destination, readOwnerMessageFileOriginal(candidates[0]!), { flag: 'wx', mode: 0o600 })
  }
}

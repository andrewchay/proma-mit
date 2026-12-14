import { createHash } from 'node:crypto'
import { existsSync, lstatSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { OWNER_MESSAGE_FILE_BYTES, OWNER_MESSAGE_FILE_LIMIT, type OwnerMessageFile, type OwnerMessageFileInput } from '@gravitas/shared'
import { isProtectedDevelopmentPath, normalizeRepoRelativePath, pathWithinAllowed } from './development-path-policy'
import { readStableOwnerSourceFile, redactOwnerSourceLines } from './project-owner-code-locator'
import { htmlExcerpts } from './project-owner-local-html'

const OFFICE = new Set(['.pdf', '.doc', '.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp'])
const TEXT = new Set(['.htm', '.jsx', '.tsx', '.css', '.sql', '.swift', '.rs', '.go', '.java', '.c', '.cpp', '.h', '.vue', '.svelte'])
const EXCERPT_CHARS = 8000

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

function textEvidence(filename: string, source: string): Pick<OwnerMessageFile, 'excerpts' | 'complete'> {
  if (!source.trim() || source.includes('\0')) return { excerpts: [], complete: false }
  const lines = source.split(/\r?\n/u)
  const clean = redactOwnerSourceLines(lines)
  const text = clean.join('\n')
  if (text.length <= EXCERPT_CHARS) return { excerpts: [{ line: 1, text }], complete: clean.every((line, index) => line === lines[index]) }
  if (/\.html?$/iu.test(filename)) {
    const { excerpts } = htmlExcerpts(filename, source)
    return { excerpts: excerpts.map(({ line, text }) => ({ line, text })), complete: false }
  }
  const middle = Math.floor(lines.length / 2)
  const tail = Math.max(middle + 1, lines.length - 12)
  return { excerpts: [
    { line: 1, text: text.slice(0, 4000) },
    { line: middle + 1, text: clean.slice(middle, tail).join('\n').slice(0, 2000) },
    { line: tail + 1, text: clean.slice(tail).join('\n').slice(-2000) },
  ].filter(item => item.text.trim()), complete: false }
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
      if (result.some(file => file.sha256 === sha256 && file.filename === filename)) continue
      const extension = extname(filename).toLowerCase()
      const mediaType = getMimeType(extension)
      if (!isSupportedDocumentExtension(extension) && !TEXT.has(extension) && !isImageAttachment(mediaType)) throw new Error(`Owner 暂不支持读取附件 ${filename} 的文件格式`)
      const { attachment } = saveAttachment({ conversationId, filename, mediaType, data: bytes.toString('base64') })
      savedPaths.push(attachment.localPath)
      const content = isImageAttachment(mediaType) ? '' : OFFICE.has(extension)
        ? await extractTextFromAttachment(attachment.localPath) : new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      result.push({ attachment, filename, sha256, bytes: bytes.length, ...textEvidence(filename, content) })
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

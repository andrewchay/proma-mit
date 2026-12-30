import { dialog, type IpcMainInvokeEvent } from 'electron'
import { createHash } from 'node:crypto'
import type { EditorialPublishInput, NewMediaConnectedAccount } from '@gravitas/shared'
import { requireMainFrame } from '../main-frame'
import { readInitializedMediaRecords } from './new-media-sqlite-store'
import { getNewMediaAccount } from './new-media-account-service'
import { requireEditorialVersion } from './editorial-topics'
import { listControlledActions } from './controlled-actions'

const pending = new Set<number>()
const label = (value: string) => value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').slice(0, 100)
type Preview = { detail: string; binding: unknown; target: ReturnType<typeof destination> }
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

// 原生确认回执只存在于本次调用栈，绝不经 preload 发放可重放的凭证。
export async function withPublicationConsent<T>(
  event: IpcMainInvokeEvent, operation: string, preview: () => Promise<Preview>,
  dispatch: (check: () => void) => Promise<T>,
): Promise<T> {
  const host = requireMainFrame(event)
  const sender = event.sender
  const id = sender.id
  if (pending.has(id)) throw new Error('请先完成当前外发确认')
  pending.add(id)
  const started = performance.now()
  let stale = false
  const invalidate = () => { stale = true }
  sender.on('did-start-navigation', invalidate)
  const check = () => {
    if (stale || performance.now() - started >= 120000 || requireMainFrame(event) !== host) {
      throw new Error('外发确认已失效，请重新核对')
    }
  }
  try {
    const before = await preview()
    const version = digest(before)
    check()
    const answer = await dialog.showMessageBox(host, {
      type: 'warning', message: operation, detail: before.detail,
      buttons: ['取消', operation], cancelId: 0, defaultId: 0, noLink: true,
    })
    if (answer.response !== 1) throw new Error('已取消外发确认')
    check()
    if (digest(await preview()) !== version) throw new Error('账号、目标或成稿已变更，请重新确认')
    check()
    return await dispatch(() => {
      check()
      const current = readInitializedMediaRecords<NewMediaConnectedAccount>('connected-account')
        .find(account => account.id === before.target.id)
      if (!current || digest(destination(current)) !== digest(before.target)) throw new Error('外发账号已变更')
    })
  } finally {
    stale = true
    sender.removeListener('did-start-navigation', invalidate)
    pending.delete(id)
  }
}

function destination(account: NewMediaConnectedAccount) {
  const remote = account.platform === 'wechat-official-account' ? account.wechatDirect?.appId : account.externalAccountId
  if (!remote || account.status !== 'connected' || !account.credentialRef) throw new Error('请先连接发布账号')
  return { id: account.id, platform: account.platform, remote, ref: account.credentialRef }
}

export async function editorialPreview(input: EditorialPublishInput): Promise<Preview> {
  const copy = await requireEditorialVersion(input)
  if (copy.review?.verdict !== 'approved' || copy.missing.length) throw new Error('请先批准完整成稿')
  const account = await getNewMediaAccount(input.accountId)
  if (!account || account.platform !== input.platform) throw new Error('发布账号与平台不匹配')
  const target = destination(account)
  return {
    target, binding: [input, copy.draftId, copy.coverAssetId, copy.videoAssetId, copy.review],
    detail: [input.platform === 'douyin' ? '抖音' : '微信公众号', '账号 ' + label(account.displayName),
      '平台账号 ' + label(target.remote), '成稿 ' + label(copy.title ?? copy.draftId),
      '版本 ' + label(input.fingerprint), '确认后将向平台提交发布请求。'].join('\n'),
  }
}

export async function actionPreview(id: string): Promise<Preview> {
  const action = (await listControlledActions()).find(item => item.id === id)
  if (!action) throw new Error('未找到外发请求')
  const account = action.accountId ? await getNewMediaAccount(action.accountId) : undefined
  if (!account || account.platform !== action.platform) throw new Error('外发账号与平台不匹配')
  const target = destination(account)
  return {
    target, binding: action,
    detail: [action.platform, '账号 ' + label(account.displayName), '平台账号 ' + label(target.remote),
      '操作 ' + action.kind, '目标 ' + label(action.targetId), '版本 ' + (action.targetVersionHash ?? digest(action)),
      '摘要 ' + label(action.summary)].join('\n'),
  }
}

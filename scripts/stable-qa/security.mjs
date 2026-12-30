import assert from 'node:assert/strict'
import { dialog } from 'electron'
import { putNewMediaRecord } from '../../apps/electron/src/main/lib/new-media/new-media-sqlite-store'
import { withPublicationConsent } from '../../apps/electron/src/main/lib/new-media/publication-consent'

// 隔离包的合成账号没有凭据或执行器。仅用替身确认框和本地计数器，绝不派发。
export async function checkPublication(win) {
  const account = { id: 'qa-consent', displayName: '验收账号', platform: 'xiaohongshu', status: 'connected',
    credentialRef: 'qa-no-secret', externalAccountId: 'qa-local-only' }
  await putNewMediaRecord('connected-account', account)
  const event = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
  const target = { id: account.id, platform: account.platform, remote: account.externalAccountId, ref: account.credentialRef }
  let revision = 1
  let dispatched = 0
  const original = dialog.showMessageBox
  const invoke = () => withPublicationConsent(event, '本地演练',
    async () => ({ target, detail: '合成样例', binding: revision }), async check => { check(); dispatched++ })
  try {
    dialog.showMessageBox = async () => ({ response: 0 })
    const cancelled = await win.webContents.executeJavaScript(`(async () => {
      const api = window.electronAPI.paa.newMedia.controlledOutbound
      const a = await api.request({kind:'publish',platform:'xiaohongshu',accountId:'qa-consent',targetId:'qa-only',summary:'仅限模拟'})
      await api.approve(a.id)
      try { await api.execute(a.id); return false }
      catch (error) { return String(error).includes('取消外发确认') && (await api.list()).find(x => x.id === a.id).status === 'approved' }
    })()`)
    assert.equal(cancelled, true)
    dialog.showMessageBox = async () => { revision++; return { response: 1 } }
    await assert.rejects(invoke(), /变更/)
    dialog.showMessageBox = async () => ({ response: 1 })
    await invoke()
    dialog.showMessageBox = async () => ({ response: 0 })
    await assert.rejects(invoke(), /取消/)
    assert.equal(dispatched, 1)
  } finally { dialog.showMessageBox = original }
}

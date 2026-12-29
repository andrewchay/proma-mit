import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { QuickTaskDelivery } from './quick-task-delivery'

const root = mkdtempSync(join(tmpdir(), 'quick-task-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const draft = () => ({ commandId: randomUUID(), text: '待交接', mode: 'agent' as const })

test('窗口未就绪不清草稿，正确窗口确认后同号不重复派发', async () => {
  const q = new QuickTaskDelivery(root, () => true)
  const data = draft()
  const chat = { ...draft(), mode: 'chat' as const }
  q.save(chat)
  q.save(data)
  let sent = 0
  const send = () => { sent++ }
  await expect(q.send(data, undefined, send)).rejects.toThrow('未就绪')
  expect(q.restore()).toEqual([chat, data])
  const first = q.send(data, 7, send)
  q.acknowledge(8, data.commandId, randomUUID())
  await expect(q.send(data, 7, send)).rejects.toThrow('待核对')
  q.acknowledge(7, data.commandId, randomUUID())
  await first
  const reopened = new QuickTaskDelivery(root, () => true)
  expect(reopened.restore()).toEqual([chat])
  await reopened.send(data, 7, send)
  await expect(reopened.send({ ...data, text: '替换' }, 7, send)).rejects.toThrow('内容不符')
  expect(sent).toBe(1)
})

test('超时或重启不重复发送待核对命令，明确拒收时保留附件', async () => {
  const q = new QuickTaskDelivery(root, () => false, 10)
  const data = draft()
  await expect(q.send(data, 7, () => {})).rejects.toThrow('未确认')
  await expect(new QuickTaskDelivery(root, () => true).send(data, 7, () => {})).rejects.toThrow('待核对')
  const withFile = { ...draft(), files: [{ filename: 'a', size: 1, base64: 'YQ==', mediaType: 'text/plain' }] }
  await expect(q.send(withFile, 7, () => q.acknowledge(7, withFile.commandId, false))).rejects.toThrow('未接收')
  expect(q.restore()).toContainEqual(withFile)
})

test('仅内存接收没有落盘时超时，重启保留草稿且禁止重发', async () => {
  const data = draft()
  const q = new QuickTaskDelivery(root, () => false, 20)
  await expect(q.send(data, 7, () => q.acknowledge(7, data.commandId, randomUUID()))).rejects.toThrow('未确认')
  const restored = new QuickTaskDelivery(root, () => true)
  expect(restored.restore()).toContainEqual(data)
  await expect(restored.send(data, 7, () => {})).rejects.toThrow('待核对')
})

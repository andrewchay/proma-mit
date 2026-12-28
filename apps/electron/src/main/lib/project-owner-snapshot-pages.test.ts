import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ownerSnapshotDigest, ownerSnapshotDirectory, ownerSnapshotReadContainsQuote, ownerSnapshotReadCoverage,
  readOwnerSnapshotPage, readOwnerSnapshotRanges, recordOwnerSnapshotRange, type OwnerSnapshotFile,
} from './project-owner-snapshot-pages'

function addedFile(content: string): OwnerSnapshotFile {
  return {
    file: { path: 'panel.html', changeType: 'add', oldSha256: null, newSha256: ownerSnapshotDigest(content), newBytes: Buffer.byteLength(content) },
    oldContent: null,
    newContent: content,
  }
}

test('给定同名上传原件，对照目录定位变更行，并保留新增文件的 Git 身份', () => {
  const baseline = '第一行\r\n原有内容\r\n附录'
  const file = addedFile('第一行\r\n修改后的内容\r\n附录')
  file.attachmentBaseline = { sha256: ownerSnapshotDigest(baseline), content: baseline }
  expect(JSON.parse(ownerSnapshotDirectory([file])).files).toEqual([{
    id: 'F1', path: 'panel.html', change: 'add', beforeLines: 3, afterLines: 3,
    changedLines: { startLine: 2, beforeEndLine: 2, afterEndLine: 2 },
    uploadedBaselineSha256: file.attachmentBaseline.sha256,
  }])
  expect(readOwnerSnapshotPage([file], { fileId: 'F1', side: 'before', line: 2 }).result).toHaveProperty('text', '原有内容\r\n附录')
  expect(ownerSnapshotReadCoverage([file], []).before).toEqual({ read: 0, total: Buffer.byteLength(baseline) })
})

test('给定长行及跨页 Unicode，按游标读取可还原完整原文，覆盖率按去重后的字节记录', () => {
  const content = 'x'.repeat(3999) + '🧪\r\n末行'
  const files = [addedFile(content)]
  const before = readOwnerSnapshotPage(files, { fileId: 'F1' })
  const after = readOwnerSnapshotPage(files, before.result.next)
  expect(before.range).toBeTruthy()
  expect(after.range).toBeTruthy()
  expect((before.result.text ?? '') + (after.result.text ?? '')).toBe(content)
  expect(after.result.next).toBeNull()
  expect(() => readOwnerSnapshotPage(files, { fileId: '../panel.html' })).toThrow('编号或位置无效')
  expect(ownerSnapshotReadContainsQuote(files, [before.range!], '末行')).toBe(false)
  const directory = mkdtempSync(join(tmpdir(), 'owner-snapshot-pages-'))
  try {
    const hash = ownerSnapshotDigest(content)
    recordOwnerSnapshotRange(directory, 'review-execution', hash, before.range!)
    recordOwnerSnapshotRange(directory, 'review-execution', hash, before.range!)
    recordOwnerSnapshotRange(directory, 'review-execution', hash, after.range!)
    const ranges = readOwnerSnapshotRanges(directory, 'review-execution', hash)
    expect(ranges).toHaveLength(1)
    expect(ownerSnapshotReadCoverage(files, ranges).after).toEqual({ read: Buffer.byteLength(content), total: Buffer.byteLength(content) })
    expect(ownerSnapshotReadContainsQuote(files, ranges, '🧪\r\n末行')).toBe(true)
    expect(() => readOwnerSnapshotRanges(directory, 'review-execution', ownerSnapshotDigest('其他快照'))).toThrow('记录不匹配')
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('重复或越界的页记录不能虚增完整覆盖，未知文件一律拒绝',()=>{
  const files=[addedFile('123456')]
  const range={side:'after' as const,file:1,start:0,end:3}
  expect(ownerSnapshotReadCoverage(files,[range,range]).after.read).toBe(3)
  expect(()=>ownerSnapshotReadCoverage(files,[{...range,file:2}])).toThrow()
  expect(()=>ownerSnapshotReadCoverage(files,[{...range,end:7}])).toThrow()
})

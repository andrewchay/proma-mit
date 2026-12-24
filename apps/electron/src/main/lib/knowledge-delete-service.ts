/**
 * 桌面删除笔记后的索引同步。
 *
 * 磁盘原件先由既有写盘服务安全删除；旧 JSON 索引与共享 Context Store
 * 随后各自重建。索引失败不回滚已删除的原件，也不把失败伪装成同步成功。
 */
import { resolve } from 'node:path'
import { deleteNoteFile } from './knowledge-write-service'
import { getKnowledgeVault, indexKnowledgeVault } from './knowledge-service'
import { readCatalog } from './knowledge-catalog-service'
import { indexSource } from './knowledge-index-service'
import { sendSystemNotification } from './system-notification-service'

export async function deleteKnowledgeNoteAndSync(vaultId: string, relativePath: string): Promise<void> {
  deleteNoteFile(vaultId, relativePath)
  const errors: string[] = []

  try {
    const legacy = await indexKnowledgeVault(vaultId)
    errors.push(...legacy.errors)
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error))
  }

  const vault = getKnowledgeVault(vaultId)
  if (!vault) {
    errors.push('Vault 不存在，无法核对共享索引')
  } else {
    const root = resolve(vault.path)
    const sources = readCatalog().sources.filter(source => (
      source.type === 'vault' && source.enabled && resolve(source.locator) === root
    ))
    for (const source of sources) {
      try {
        const result = await indexSource({ sourceType: source.type, sourceId: source.id })
        errors.push(...result.errors)
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error))
      }
    }
  }

  if (errors.length > 0) {
    console.warn('[Knowledge] 笔记已删除，但索引未完全同步:', errors)
    sendSystemNotification({
      title: '笔记已删除，但索引未完全同步',
      body: '原文件已移除。请稍后重新索引知识库，旧检索结果可能暂时保留。',
      force: true,
    })
  }
}

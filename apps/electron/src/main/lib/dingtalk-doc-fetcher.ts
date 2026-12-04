/**
 * 钉钉文档拉取器 — DingTalk Doc Fetcher
 *
 * 从钉钉云文档（在线文档/知识库）拉取会议文档内容，
 * 供 LLM 提取任务草稿使用（会议文档 → tasks/subtasks 自动转化）。
 *
 * 注意：钉钉文档开放 API 的路径与权限随企业应用配置而异。
 * 实现基于钉钉开放平台「文档/知识库」常见接口，接入前需确认：
 * - 企业应用已开通「钉钉文档」读取权限
 * - 使用的接口路径与当前钉钉开放平台文档一致
 *
 * 凭证来源：与 dingtalk-todo-provider 相同的 Bot Hub 加密凭证。
 */

const DINGTALK_API_BASE = 'https://api.dingtalk.com/v1.0'

export interface DingTalkDocFetchResult {
  title: string
  content: string
  /** 原始文档 URL */
  sourceUrl: string
}

export class DingTalkDocFetcher {
  readonly name = 'dingtalk-doc'
  private appKey: string
  private appSecret: string
  private tokenCache: { token: string; expiresAt: number } | null = null

  constructor(config: { appKey: string; appSecret: string }) {
    this.appKey = config.appKey
    this.appSecret = config.appSecret
  }

  /** 获取 access_token（带本地缓存） */
  private async getAccessToken(): Promise<string> {
    if (this.tokenCache && this.tokenCache.expiresAt > Date.now() + 60_000) {
      return this.tokenCache.token
    }
    const url = `https://oapi.dingtalk.com/gettoken?appkey=${encodeURIComponent(this.appKey)}&appsecret=${encodeURIComponent(this.appSecret)}`
    const resp = await fetch(url)
    const data = (await resp.json()) as { errcode?: number; access_token?: string; expires_in?: number }
    if (data.errcode && data.errcode !== 0) {
      throw new Error(`钉钉获取 access_token 失败: ${JSON.stringify(data)}`)
    }
    const token = data.access_token
    if (!token) throw new Error('钉钉 access_token 为空')
    this.tokenCache = { token, expiresAt: Date.now() + (data.expires_in ?? 7200) * 1000 }
    return token
  }

  /**
   * 从钉钉文档 URL 解析 nodeId。
   * 支持形如 https://alidocs.dingtalk.com/i/nodes/{nodeId} 的链接。
   */
  static parseNodeIdFromUrl(url: string): string | null {
    const match = url.match(/nodes\/([A-Za-z0-9_-]+)/)
    return match?.[1] ?? null
  }

  /**
   * 拉取钉钉文档内容。
   *
   * @param docUrl 钉钉在线文档链接（https://alidocs.dingtalk.com/i/nodes/{nodeId}）
   */
  async fetchDoc(docUrl: string, operatorId?: string): Promise<DingTalkDocFetchResult> {
    const nodeId = DingTalkDocFetcher.parseNodeIdFromUrl(docUrl)
    if (!nodeId) {
      throw new Error('无法从文档链接解析 nodeId，请确认是钉钉在线文档链接（alidocs.dingtalk.com/i/nodes/...）')
    }
    const content = operatorId ? await this.fetchBlockText(nodeId, operatorId) : await this.fetchNodeContent(nodeId)
    return {
      title: nodeId,
      content,
      sourceUrl: docUrl,
    }
  }

  /** 用绑定的操作人读取在线文档正文，不依赖旧的纪要导入接口。 */
  private async fetchBlockText(docKey: string, operatorId: string): Promise<string> {
    const tokenResponse = await fetch(`${DINGTALK_API_BASE}/oauth2/accessToken`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ appKey: this.appKey, appSecret: this.appSecret }),
    })
    const token = (await tokenResponse.json()) as { accessToken?: string }
    if (!tokenResponse.ok || !token.accessToken) throw new Error('钉钉文档应用认证失败')
    const url = new URL(`${DINGTALK_API_BASE}/doc/suites/documents/${encodeURIComponent(docKey)}/blocks`)
    url.searchParams.set('operatorId', operatorId)
    const blockWindow = 100
    const maxBlocks = 1000
    const signal = AbortSignal.timeout(20_000)
    const paragraphs: string[] = []
    for (let start = 0; start <= maxBlocks; start += blockWindow) {
      const end = start === maxBlocks ? start : start + blockWindow - 1
      url.searchParams.set('startIndex', String(start))
      url.searchParams.set('endIndex', String(end))
      const response = await fetch(url, { headers: { 'x-acs-dingtalk-access-token': token.accessToken }, signal })
      const data = await response.json() as { success?: boolean; result?: { data?: Array<{ index?: number }> } }
      const blocks = data.result?.data
      if (!response.ok || data.success === false || !Array.isArray(blocks)
        || blocks.length > end - start + 1
        || blocks.some(block => block.index !== undefined && (!Number.isSafeInteger(block.index) || block.index < start || block.index > end))) {
        throw new Error('无法完整读取钉钉文档正文')
      }
      if (start === maxBlocks && blocks.length) throw new Error('钉钉文档超过可跟踪的 1000 个顶层块')
      paragraphs.push(...blocks.slice().sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map(block => extractBlockText(block).join(' ')))
      if (blocks.length < blockWindow) return paragraphs.join('\n')
    }
    throw new Error('无法确认钉钉文档正文已读完')
  }

  /** 读取文档节点内容（钉钉文档 API；路径需按开放平台当前文档确认） */
  private async fetchNodeContent(nodeId: string): Promise<string> {
    const token = await this.getAccessToken()
    // 常见实现一：文档节点内容接口
    // 若接口路径与当前开放平台不一致，可在此替换为 wiki 知识库接口
    const url = `${DINGTALK_API_BASE}/doc/nodes/${encodeURIComponent(nodeId)}/content?access_token=${encodeURIComponent(token)}`
    const resp = await fetch(url)
    const data = (await resp.json()) as { errcode?: number; content?: string; text?: string }
    if (data.errcode && data.errcode !== 0) {
      throw new Error(`钉钉文档拉取失败 (${data.errcode}): ${JSON.stringify(data)}`)
    }
    const content = data.content ?? data.text
    if (!content) throw new Error('钉钉文档返回内容为空')
    return content
  }
}

function extractBlockText(value: unknown): string[] {
  if (!value || typeof value !== 'object') return []
  if (Array.isArray(value)) return value.flatMap(extractBlockText)
  return Object.entries(value).flatMap(([key, item]) => key === 'text' && typeof item === 'string' ? [item] : extractBlockText(item))
}

/** 从设置创建文档拉取器（未配置时返回 null） */
export async function createDingTalkDocFetcherFromConfig(): Promise<DingTalkDocFetcher | null> {
  try {
    const { getSettings } = await import('./settings-service')
    const settings = getSettings()
    const dingtalkTodo = settings.dingtalkTodo
    if (!dingtalkTodo?.enabled) return null

    if (dingtalkTodo.botId) {
      const { getDingTalkBotById, getDecryptedBotClientSecret } = await import('./dingtalk-config')
      const bot = getDingTalkBotById(dingtalkTodo.botId)
      const appSecret = bot ? getDecryptedBotClientSecret(bot.id) : ''
      if (!bot?.clientId || !appSecret) return null
      return new DingTalkDocFetcher({ appKey: bot.clientId, appSecret })
    }
    if (dingtalkTodo.appKey && dingtalkTodo.appSecret) {
      return new DingTalkDocFetcher({ appKey: dingtalkTodo.appKey, appSecret: dingtalkTodo.appSecret })
    }
    return null
  } catch (error) {
    console.error('[DingTalkDocFetcher] 创建失败:', error)
    return null
  }
}

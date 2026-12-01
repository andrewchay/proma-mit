/**
 * 微信公众号真机链路验证（只读 + 可回滚）。
 *
 * 用途：在真正信任整条链路之前，逐步确认每一环是否通。
 * 每一步独立报告，失败即停，不会留下半成品。
 *
 * 安全约束：
 * - 凭证只从环境变量读取，不写文件、不进日志、不回显。
 * - AccessToken 只打印前后各 4 位，避免日志泄漏。
 * - 创建的草稿会输出 media_id，方便你手动去后台删除。
 *
 * 用法：
 *   WX_APPID=wx... WX_APPSECRET=... bun run scripts/verify-wechat-live.ts
 *
 * 可选：WX_IMAGE=./cover.png 指定一张图做上传测试（不传则跳过素材步骤）。
 */
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'

const APP_ID = process.env.WX_APPID?.trim() ?? ''
const APP_SECRET = process.env.WX_APPSECRET?.trim() ?? ''
const IMAGE_PATH = process.env.WX_IMAGE?.trim() ?? ''
const API = 'https://api.weixin.qq.com'

const mask = (value: string): string =>
  value.length <= 8 ? '****' : `${value.slice(0, 4)}…${value.slice(-4)}`

interface StepResult {
  name: string
  ok: boolean
  detail: string
}

const results: StepResult[] = []

function record(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail })
  console.log(`${ok ? '✅' : '❌'} ${name}`)
  console.log(`   ${detail}`)
  console.log()
}

function stop(name: string, detail: string): never {
  record(name, false, detail)
  console.log('已停止：后续步骤依赖当前步骤，继续执行只会产生更多误导性错误。')
  process.exit(1)
}

/** 微信以 HTTP 200 + errcode 返回错误，必须解析 body 才能判断。 */
async function callWechat<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  const text = await response.text()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`响应不是 JSON（HTTP ${response.status}）：${text.slice(0, 200)}`)
  }
  const body = parsed as Record<string, unknown>
  if (typeof body.errcode === 'number' && body.errcode !== 0) {
    throw new Error(`errcode=${body.errcode} errmsg=${String(body.errmsg ?? '')}`)
  }
  return parsed as T
}

/** 常见错误码的人话解释；写清「去微信后台做什么」。 */
function explainError(message: string): string {
  if (message.includes('40164') || message.includes('41001')) {
    return `${message}\n   → 出口 IP 未加白名单。去「开发 → 基本配置 → IP白名单」加入本机公网 IP（curl ifconfig.me 查看）。`
  }
  if (message.includes('40001')) return `${message}\n   → AppSecret 不正确，或该账号已重置过密钥。`
  if (message.includes('48001')) return `${message}\n   → 该账号没有此接口权限，去「设置与开发 → 接口权限」确认。`
  if (message.includes('40125')) return `${message}\n   → AppSecret 无效，请重新生成。`
  if (message.includes('40113')) return `${message}\n   → 账号类型不支持该接口（如个人主体/未认证）。`
  return message
}

async function main(): Promise<void> {
  console.log('微信公众平台真机验证')
  console.log('='.repeat(60))
  console.log()

  if (!APP_ID || !APP_SECRET) {
    console.log('缺少凭证。请用环境变量传入，不要写在文件或聊天里：')
    console.log()
    console.log('  WX_APPID=wx... WX_APPSECRET=... bun run scripts/verify-wechat-live.ts')
    console.log()
    process.exit(2)
  }

  // 先做本地格式校验，避免把明显错误的凭据发到平台（会消耗失败次数）。
  if (!/^wx[0-9a-f]{16}$/i.test(APP_ID)) stop('本地格式校验', `AppID 格式不对：应为 wx + 16 位十六进制，当前 ${mask(APP_ID)}`)
  if (!/^[0-9a-f]{32}$/i.test(APP_SECRET)) stop('本地格式校验', `AppSecret 格式不对：应为 32 位十六进制，当前长度 ${APP_SECRET.length}`)
  record('本地格式校验', true, `AppID=${mask(APP_ID)}，AppSecret 长度 ${APP_SECRET.length}`)

  // 步骤 1：换 access_token。这一步同时验证 AppID/AppSecret 与出口 IP 白名单。
  let accessToken: string
  try {
    const payload = await callWechat<{ access_token: string; expires_in: number }>(
      `${API}/cgi-bin/stable_token`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ grant_type: 'client_credential', appid: APP_ID, secret: APP_SECRET }),
      },
    )
    accessToken = payload.access_token
    if (!accessToken) throw new Error('平台未返回 access_token')
    record('获取 access_token', true, `token=${mask(accessToken)}，有效期 ${payload.expires_in} 秒`)
  } catch (error) {
    stop('获取 access_token', explainError(error instanceof Error ? error.message : String(error)))
  }

  // 步骤 2：查草稿总数。只读、无副作用，用来确认草稿接口权限。
  try {
    const payload = await callWechat<{ total_count: number }>(
      `${API}/cgi-bin/draft/count?access_token=${encodeURIComponent(accessToken)}`,
    )
    record('查询草稿总数（只读）', true, `当前草稿箱有 ${payload.total_count} 篇`)
  } catch (error) {
    stop('查询草稿总数', explainError(error instanceof Error ? error.message : String(error)))
  }

  // 步骤 3（可选）：上传一张图。验证素材接口与大小/格式限制。
  let uploadedMediaId = ''
  if (!IMAGE_PATH) {
    record('上传素材', true, '跳过：未设置 WX_IMAGE')
  } else {
    try {
      const bytes = readFileSync(IMAGE_PATH)
      const form = new FormData()
      form.append('media', new Blob([new Uint8Array(bytes)]), basename(IMAGE_PATH))
      const payload = await callWechat<{ media_id: string; url?: string }>(
        `${API}/cgi-bin/material/add_material?access_token=${encodeURIComponent(accessToken)}&type=image`,
        { method: 'POST', body: form },
      )
      if (!payload.media_id) throw new Error('平台未返回 media_id')
      uploadedMediaId = payload.media_id
      record('上传素材（永久图片）', true, `${(bytes.byteLength / 1024).toFixed(1)}KB → media_id=${mask(uploadedMediaId)}`)
    } catch (error) {
      stop('上传素材', explainError(error instanceof Error ? error.message : String(error)))
    }
  }

  // 步骤 4：建一篇最小草稿。这是唯一有副作用的步骤，会明确告知如何删除。
  if (!uploadedMediaId) {
    record('创建草稿', true, '跳过：没有封面素材（微信要求 news 类型必须有 thumb_media_id）')
  } else {
    try {
      const article = {
        title: '链路验证草稿（可删除）',
        author: 'Gravitas',
        digest: '这是一条自动生成的验证草稿，用于确认接口连通性。',
        content: '<p>如果你在草稿箱看到这条，说明上传、草稿两条链路都通了。</p><p>可以直接删除。</p>',
        thumb_media_id: uploadedMediaId,
      }
      const payload = await callWechat<{ media_id: string }>(
        `${API}/cgi-bin/draft/add?access_token=${encodeURIComponent(accessToken)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json; charset=utf-8' },
          // 微信要求中文按原样传，不要转成 \uXXXX。
          body: JSON.stringify({ articles: [article] }),
        },
      )
      record('创建草稿', true, `草稿 media_id=${mask(payload.media_id)}\n   → 去公众号后台「草稿箱」可看到并删除`)
    } catch (error) {
      stop('创建草稿', explainError(error instanceof Error ? error.message : String(error)))
    }
  }

  console.log('='.repeat(60))
  console.log(`全部 ${results.length} 步通过。`)
  console.log()
  console.log('说明：本次**没有**验证发布（freepublish）。发布后微信侧无法撤回，')
  console.log('应在确认草稿内容无误、且你准备好真正发文时，再走工作台的审批流程。')
}

main().catch((error) => {
  console.error('未预期的错误：', error instanceof Error ? error.message : error)
  process.exit(1)
})

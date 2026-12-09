/**
 * 新媒体模块的展示文案。
 *
 * 为什么集中到一处：平台名与账号类型名在多个面板里各自定义过一份，
 * 微信 2026-11 把「公众号」收窄为具体类型后必须同时改，散落定义必然漏改。
 */
import type { NewMediaPlatform } from '@gravitas/shared'

/**
 * 平台（渠道）名。
 *
 * 用「微信公众平台」而不是「公众号」：后者已被微信收窄为原订阅号这一具体类型，
 * 作为渠道名会与账号类型同名，界面上出现「公众号 · 公众号」这种读不通的组合。
 */
export const PLATFORM_LABEL: Record<NewMediaPlatform, string> = {
  xiaohongshu: '小红书',
  'wechat-official-account': '微信公众平台',
  douyin: '抖音',
}

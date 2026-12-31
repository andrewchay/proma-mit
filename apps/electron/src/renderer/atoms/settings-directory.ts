/** 旧入口 ID 继续可用。搜索只索引静态名称，不索引用户配置。 */
export const preferences = ['个人与账户', '通用与外观', '通知与提醒', '模型与费用', '安全与权限', '数据与存储', '高级与关于'] as const
export const groups = [...preferences, '应用与能力', '系统健康'] as const
export type SettingsGroup = typeof groups[number]

export const directory = [
  ['profile', '个人与账户', '个人档案', '用户档案 我的成员身份 头像 昵称 用户名'],
  ['account', '个人与账户', '账户与团队', '工作区成员 团队与订阅 企业版连接'],
  ['prompts', '个人与账户', '提示词管理', '个人指令 工具与提示词'],
  ['general', '通用与外观', '通用设置', '语言 自动归档 消息悬浮置顶条 对话'],
  ['appearance', '通用与外观', '外观', '主题 颜色 配色 字号 字体 应用图标 浅色 深色 跟随系统 夜间 外观设置 图标颜色 缩放 主题模式'],
  ['shortcuts', '通用与外观', '快捷键管理', '自定义命令 快捷操作 灵动岛 动态岛'],
  ['voice', '通用与外观', '语音输入', '麦克风 录音'],
  ['notifications', '通知与提醒', '桌面通知与音效', '桌面通知 通知提示音 任务完成 权限审批 计划审批'],
  ['calendar', '通知与提醒', '日历同步', '日程 外部日历'],
  ['channels', '模型与费用', '模型配置', '模型渠道与 API Key 渠道管理 LLM 供应商 协议 上下文窗口 Agent 供应商'],
  ['usage', '模型与费用', '用量与费用', '数据与用量 Token 统计和费用'],
  ['vision', '模型与费用', '图片中转', 'Vision Relay 视觉中转 兼容性'],
  ['automation', '安全与权限', '设备控制', 'Computer Use 与浏览器接管 桌面控制 AI SDK Runtime 诊断'],
  ['privacy', '安全与权限', '操作审计', '隐私与审计 历史记录'],
  ['telemetry', '安全与权限', '数据采集', '本地数据采集 隐私与审计'],
  ['policy', '安全与权限', '策略', 'Harness 权限 工作空间设置'],
  ['allowlist', '安全与权限', '工具白名单', '始终允许'],
  ['data', '数据与存储', '磁盘管理', '数据与用量 磁盘用量与清理 本地数据'],
  ['migration', '数据与存储', '导入导出', '数据迁移 个人备份 团队分发'],
  ['snapshots', '数据与存储', '配置快照', '恢复 工作空间设置'],
  ['about', '高级与关于', '关于与帮助', '版本更新与历史 关于 Gravitas'],
  ['tutorial', '高级与关于', '教程与引导', '体验向导 教程'],
  ['proxy', '高级与关于', '网络代理', '渠道 proxy'],
  ['apps', '应用与能力', '应用目录', '应用中心'],
  ['agent', '应用与能力', 'Skills', '工作空间设置 独立工作空间配置 Skill 目录 集市 编辑 技能'],
  ['mcp', '应用与能力', 'MCP 服务器', '工作空间配置 MCP 连接 鉴权 OAuth'],
  ['builtin', '应用与能力', '内置工具', '工作空间设置 Agent 工具'],
  ['tools', '应用与能力', 'Chat 工具', '工具与提示词 联网搜索 图像与自定义工具 Nano Banana'],
  ['extensions', '应用与能力', '扩展中心', '扩展中心与插件'],
  ['feishu', '应用与能力', '飞书', '飞书 Bot 与 CLI 远程连接 Feishu Lark'],
  ['dingtalk', '应用与能力', '钉钉', '钉钉 Bot 远程连接 DingTalk'],
  ['bots', '应用与能力', '微信', '远程连接 WeChat'],
  ['companion', '应用与能力', '手机远程', '设备配对 Companion'],
  ['defaults', '应用与能力', '消息路由', '多 Bot 绑定和消息路由 远程连接 用法'],
  ['logos', '应用与能力', '品牌素材', '远程连接 Logo'],
  ['eval', '应用与能力', '评测与自演化', '内观 工作空间设置'],
  ['verifier', '应用与能力', '验收规则', '内观 Verifier 验证器'],
  ['health', '系统健康', '连接诊断', '系统健康 MCP 故障 连接状态'],
  ['performance', '系统健康', '性能监控', '卡顿与性能监控 数据与用量 自动复盘'],
] as const satisfies readonly (readonly [string, SettingsGroup, string, string])[]

export type SettingsTab = typeof directory[number][0]
const fold = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s·/与和、_-]/g, '')
export function searchSettings(query: string) {
  const terms = query.trim().split(/\s+/).map(fold).filter(Boolean)
  if (!terms.length) return []
  const q = fold(query)
  function rank([, , label, aliases]: typeof directory[number]) {
    if (fold(label) === q) return 3
    if (fold(label).includes(q)) return 2
    return Number(fold(aliases).startsWith(q))
  }
  return directory.filter(([id, group, label, aliases]) => {
    const index = fold([group, label, aliases, id].join(' '))
    return terms.every(term => index.includes(term))
  }).sort((a, b) => rank(b) - rank(a))
}

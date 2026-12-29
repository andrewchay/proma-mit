import { generateProjectSummary, type ProjectSummary } from './project-summary-service'

/** 用户在界面明确点击后，才将已经预览的摘要发往配置的钉钉机器人。 */
export async function sendProjectSummaryToDingTalk(projectId: string): Promise<ProjectSummary> {
  const summary = await generateProjectSummary(projectId)
  // 本地方案：钉钉消息通过 DingtalkTodoProvider / 机器人 Webhook 发送。
  const { sendDingTalkRobotMessage } = await import('./dingtalk-todo-provider')
  await sendDingTalkRobotMessage({
    title: `${summary.title} 项目摘要`,
    text: summary.markdown,
  })
  return summary
}

/** 目标必须是用户已绑定的飞书 chatId，避免向未知群聊投递。 */
export async function sendProjectSummaryToFeishu(projectId: string, chatId: string): Promise<ProjectSummary> {
  const summary = await generateProjectSummary(projectId)
  // 飞书桥接依赖 Electron safeStorage；延迟加载使项目数据服务可在 Bun 集成测试中独立运行。
  const { feishuBridgeManager } = await import('./feishu-bridge-manager')
  await feishuBridgeManager.sendProjectSummary(chatId, summary.markdown)
  return summary
}

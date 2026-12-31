import type { AgentWorkspace } from '@gravitas/shared'
import { ArrowUpRight } from 'lucide-react'
import { directory, type SettingsTab } from '@/atoms/settings-directory'
import { AgentSettings } from './AgentSettings'
import { AgentAllowlistPanel } from './AgentAllowlistPanel'
import { BotHubSettings } from './BotHubSettings'
import { GeneralSettings } from './GeneralSettings'
import { AppearanceSettings } from './AppearanceSettings'
import { VoiceInputSettings } from './VoiceInputSettings'
import { ExtensionSettings } from './ExtensionSettings'
import { ShortcutSettings } from './ShortcutSettings'
import { AboutSettings } from './AboutSettings'
import { TutorialViewer } from '../tutorial/TutorialViewer'
import { ChannelSettings } from './ChannelSettings'
import { ProxySettings } from './ProxySettings'
import { VisionRelaySettings } from './VisionRelaySettings'
import { ToolSettings } from './ToolSettings'
import { PromptSettings } from './PromptSettings'
import { StorageSettings } from './StorageSettings'
import { PerformanceSettings } from './PerformanceSettings'
import { MigrationSettings } from './MigrationSettings'
import { TokenUsageSettings } from './TokenUsageSettings'
import { TelemetrySettingsPanel } from './TelemetrySettingsPanel'
import { OperationAuditSettings } from './OperationAuditSettings'
import { SubscriptionSettings } from './SubscriptionSettings'
import { EnterpriseSettings } from './EnterpriseSettings'
import { WorkspaceMembersSettings } from './WorkspaceMembersSettings'
import { VerifierSettings } from './VerifierSettings'
import { AutomationSettings } from './AutomationSettings'
import { CalendarSyncSettings } from './CalendarSyncSettings'
import { StudioDomains } from '../workbench/StudioDomains'
import { SystemHealth } from './SystemHealth'

type Props = { id: SettingsTab; workspace?: AgentWorkspace; open: (tab: SettingsTab) => void }
const catalog = [
  ['执行环境', ['agent', 'mcp', 'builtin', 'eval', 'snapshots', 'policy']],
  ['消息与设备', ['feishu', 'dingtalk', 'bots', 'companion', 'defaults', 'logos']],
  ['对话与扩展', ['tools', 'prompts', 'extensions', 'verifier']],
] satisfies [string, SettingsTab[]][]

function Catalog({ workspace, open }: Omit<Props, 'id'>) {
  return <div className="space-y-5">
    <section className="rounded-xl bg-accent/60 p-4">
      <h3 className="font-semibold">当前执行环境 · {workspace?.name ?? '未选择'}</h3>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">{workspace
        ? 'Skill 和 MCP 配置会影响共用此环境的项目。启用工具不会自动授予操作权限。'
        : '请在项目工作台选择已绑定的执行环境，或在 Agent 模式下选择工作区。'}</p>
      <button className="mt-3 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground" onClick={() => open('health')}>检查连接状态</button>
    </section>
    <StudioDomains/>
    {catalog.map(([group, ids]) => <section key={group}>
      <h3 className="mb-2 text-sm font-semibold">{group}</h3>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-2">
        {ids.map(id => <button key={id} className="flex items-center justify-between rounded-xl bg-muted/50 p-3 text-left text-sm hover:bg-muted" onClick={() => open(id)}>
          {directory.find(row => row[0] === id)?.[2]} <ArrowUpRight size={14} className="text-[var(--gv-green)]"/>
        </button>)}
      </div>
    </section>)}
  </div>
}

export function SettingsContent({ id, workspace, open }: Props): React.ReactElement {
  switch (id) {
    case 'apps': return <Catalog workspace={workspace} open={open}/>
    case 'health': return <SystemHealth workspace={workspace} open={open}/>
    case 'general': case 'notifications': case 'profile': return <GeneralSettings section={id}/>
    case 'appearance': return <AppearanceSettings/>
    case 'shortcuts': return <ShortcutSettings/>
    case 'voice': return <VoiceInputSettings/>
    case 'extensions': return <ExtensionSettings/>
    case 'about': return <AboutSettings/>
    case 'tutorial': return <TutorialViewer/>
    case 'channels': return <ChannelSettings/>
    case 'proxy': return <ProxySettings/>
    case 'vision': return <div className="space-y-3"><p className="text-sm">启用兼容的文本模型后可配置视觉中转。图片与当前问题会发送至选定视觉模型。</p><VisionRelaySettings/></div>
    case 'agent': case 'mcp': case 'builtin': case 'snapshots': case 'eval': case 'policy':
      if (!workspace) return <p className="text-sm">未选择执行环境。请先在项目中选择绑定环境，或在 Agent 模式下选择工作区。</p>
      return <AgentSettings workspaceId={workspace.id} page={id === 'agent' ? 'skills' : id === 'builtin' ? 'tools' : id}/>
    case 'allowlist': return <AgentAllowlistPanel standalone/>
    case 'verifier': return <VerifierSettings/>
    case 'tools': return <ToolSettings/>
    case 'prompts': return <PromptSettings/>
    case 'automation': return <AutomationSettings/>
    case 'bots': case 'feishu': case 'dingtalk': case 'defaults': case 'companion': case 'logos':
      return <BotHubSettings initialPlatform={id === 'bots' ? 'wechat' : id} focused/>
    case 'calendar': return <CalendarSyncSettings/>
    case 'data': return <StorageSettings/>
    case 'migration': return <MigrationSettings/>
    case 'usage': return <TokenUsageSettings/>
    case 'performance': return <PerformanceSettings/>
    case 'privacy': return <OperationAuditSettings/>
    case 'telemetry': return <TelemetrySettingsPanel/>
    case 'account': return <div className="space-y-8"><SubscriptionSettings/><EnterpriseSettings/><WorkspaceMembersSettings/></div>
  }
}

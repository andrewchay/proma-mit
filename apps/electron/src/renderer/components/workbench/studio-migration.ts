import type {SettingsTab} from '../../atoms/settings-directory'
import type {StudioDomain} from '@gravitas/shared'

export const coverage=['全部','流程','局部','入口'] as const
export type Destination='overview'|'bindings'|'tasks'|'owner'|'room'|'agenda'|'knowledge'|'insights'|'domains'
type Route={settings:SettingsTab[]}|{project:Destination;domain?:StudioDomain}|{home:'talk'|'projects'}|{view:'projects'|'analysis'}|{hidden:true}
const settings=(...ids:SettingsTab[]):Route=>({settings:ids})
const project=(page:Destination,domain?:StudioDomain):Route=>({project:page,domain})

// ID 对应正式迁移台账，多个旧名可共用同一编辑器。此表只导航，不能变更权限。
export const routes:Readonly<Record<number,Route>>={
  1:{home:'talk'},2:project('overview'),3:{home:'projects'},4:project('bindings'),
  5:project('tasks'),6:{view:'projects'},7:project('owner'),8:project('agenda'),9:project('owner'),10:project('owner'),
  11:project('tasks'),12:project('room'),13:project('knowledge'),14:project('room'),15:project('room'),
  16:project('agenda'),17:project('agenda'),18:{view:'analysis'},19:project('insights'),
  20:project('insights'),21:project('insights'),22:project('insights'),
  23:project('domains','research'),24:project('domains','new-media'),25:project('domains','influencer'),
  26:project('domains','paid-media'),27:project('domains','outbound-sourcing'),
  28:settings('profile'),29:settings('general','appearance'),30:settings('notifications'),31:settings('general'),
  32:settings('general','shortcuts'),33:settings('voice'),34:settings('extensions'),35:settings('shortcuts'),
  36:settings('about'),37:settings('tutorial'),38:settings('channels'),39:settings('channels'),40:settings('proxy'),
  41:settings('vision'),42:settings('apps','agent'),43:settings('agent'),44:settings('mcp'),45:settings('builtin'),
  46:settings('snapshots'),47:settings('eval'),48:settings('policy','allowlist'),49:settings('tools'),
  50:settings('prompts'),51:settings('shortcuts'),52:settings('automation'),53:settings('automation','health'),
  54:settings('feishu'),55:settings('dingtalk'),56:settings('bots','companion'),57:settings('defaults'),
  58:settings('calendar'),59:settings('performance'),60:settings('data'),61:settings('migration'),62:settings('usage'),
  63:settings('telemetry'),64:settings('privacy'),65:settings('account'),66:settings('account'),
  67:{hidden:true},68:settings('verifier'),
}

const fold=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[\s、·/]+/g,'')
export function migrationRows(markdown:string) {
  return markdown.split(/\r?\n/).flatMap(line=>{
    const match=/^\|\s*(\d+)\s*\|(.+)\|\s*$/.exec(line)
    if(!match)return []
    const [name,path,decision,level,check,...extra]=match[2]!.split('|').map(v=>v.trim())
    if(!name||!path||!decision||!level||!check||extra.length||!coverage.some(v=>v===level))return []
    const id=Number(match[1])
    return [{id,name,path,decision,level,check,index:fold(line),route:routes[id]}]
  })
}
export function filterMigration(rows:ReturnType<typeof migrationRows>,query:string,group:typeof coverage[number]) {
  const terms=query.split(/\s+/).map(fold).filter(Boolean)
  return rows.filter(r=>(group==='全部'||group===r.level)&&terms.every(term=>r.index.includes(term)))
}

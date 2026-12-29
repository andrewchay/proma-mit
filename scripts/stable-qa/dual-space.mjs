import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import * as ws from '../../apps/electron/src/main/lib/agent-workspace-manager'
import * as paths from '../../apps/electron/src/main/lib/config-paths'
import * as versions from '../../apps/electron/src/main/lib/workspace-config-version-service'
import {installMarketplaceSkill} from '../../apps/electron/src/main/lib/skill-marketplace-service'
import {ensureMarketingWorkflowForWorkspace as installFlow} from '../../apps/electron/src/main/lib/marketing/marketing-workflow-installer'
import {getWorkflowDefinition as get, saveWorkflowDefinition as save} from '../../apps/electron/src/main/lib/workflow-service'

export function checkSpaces(dir,log,restart) {
  const file=dir+'/dual.json'
  const state=restart ? JSON.parse(readFileSync(file,'utf8')) : {}
  const name='dual-space'
  const skill=(slug,enabled=true)=>(enabled?paths.getWorkspaceSkillsDir:paths.getInactiveSkillsDir)(slug)+'/'+name
  const body=v=>'---\nname: Dual\nversion: '+v+'.0.0\n---\nDual '+v
  const seed=v=>{
    const path=skill(state.source)
    mkdirSync(path,{recursive:true})
    writeFileSync(path+'/SKILL.md',body(v))
  }
  const install=slug=>installMarketplaceSkill(slug,{source:'workspace',sourceWorkspaceSlug:state.source},name)
  if(!restart) {
    state.source=ws.createAgentWorkspace('E04 source').slug
    seed(1)
    state.targets=['A','B'].map(label=>{
      const {id,slug}=ws.createAgentWorkspace('E04 '+label)
      install(slug)
      const flow=installFlow(id).workflowId
      save({...get(flow),name:'draft '+label,status:'draft'})
      return {id,slug,flow,label}
    })
    const [a,b]=state.targets
    ws.toggleWorkspaceSkill(b.slug,name,false)
    seed(2)
    assert.equal(install(a.slug).version,'2.0.0')
    ws.deleteWorkspaceSkill(a.slug,name)
    state.snapshot=versions.listWorkspaceSnapshots(a.slug).find(x=>x.description.includes(name)).id
    assert(!existsSync(skill(a.slug)))
    writeFileSync(file,JSON.stringify(state))
  }
  const [a,b]=state.targets
  if(restart) {
    assert.equal(versions.restoreWorkspaceSnapshot(b.slug,state.snapshot).success,false)
    assert.equal(versions.restoreWorkspaceSnapshot(a.slug,state.snapshot).success,true)
    assert.equal(readFileSync(skill(a.slug)+'/SKILL.md','utf8'),body(2))
  }
  assert(!existsSync(skill(b.slug)))
  assert.equal(readFileSync(skill(b.slug,false)+'/SKILL.md','utf8'),body(1))
  assert.notEqual(a.flow,b.flow)
  for(const {id,flow,label} of state.targets) {
    assert.equal(installFlow(id).workflowId,flow)
    assert.equal(get(flow).workspaceId,id)
    assert.equal(get(flow).status,'draft')
    assert.equal(get(flow).name,'draft '+label)
  }
  log({scenario:'E04',restart,first:restart?'restored-v2':'deleted-v2',second:'disabled-v1',drafts:[a.flow,b.flow]})
}

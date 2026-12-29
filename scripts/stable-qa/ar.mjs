// 仅由 build.sh --ar 在隔离包中注入，不提供生产入口。
import assert from 'node:assert/strict'
import { app } from 'electron'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { getConfigDir, getConfigPathForPrompt } from '../../apps/electron/src/main/lib/config-paths'
import { validateIsolatedPath } from '../../apps/electron/src/main/lib/startup-profile'
import { installResource, recoverResource } from '../../apps/electron/src/main/lib/resource-install'

export async function checkDesktop(win, dir) {
  assert(app.isPackaged)
  const meta = JSON.parse(readFileSync(app.getAppPath()+'/package.json','utf8'))
  assert(meta.gravitasTestBuild && meta.gravitasTestProfileName === 'Gravitas Stable QA')
  const hash = createHash('sha256').update(require('original-fs').readFileSync(app.getAppPath())).digest('hex')
  assert.equal(hash,readFileSync(dir+'/fingerprints','utf8').slice(0,64))
  assert.equal(app.getPath('userData'),dir+'/profile/electron')
  const root = dir+'/profile/owner-config'
  assert.equal(getConfigDir(),root)
  assert(await win.webContents.executeJavaScript("!!window.electronAPI && document.readyState==='complete' && document.body.innerText.length>0"))
  const restart = existsSync(dir+'/events.jsonl')
  const checks = []
  process.env.PROMA_TEST_CONFIG_DIR = dir+'/wrong'
  try {
    assert.equal(getConfigDir(),root)
    assert.equal(getConfigPathForPrompt('test'),root+'/test')
    assert(!existsSync(dir+'/wrong'))
  } finally { process.env.PROMA_TEST_CONFIG_DIR = root }
  for (const bad of [' ','.','/',app.getPath('home')+'/.gravitas']) assert.throws(()=>validateIsolatedPath(bad))
  const target=dir+'/installed'
  if (!restart) {
    mkdirSync(dir+'/bundle')
    writeFileSync(dir+'/bundle/version','one')
    installResource(dir+'/bundle',target,()=>true)
    assert.throws(()=>installResource(dir+'/bundle',target,()=>false))
    assert.equal(readFileSync(target+'/version','utf8'),'one')
    renameSync(target,dir+'/.gravitas-previous-installed')
  } else {
    recoverResource(target)
    assert.equal(readFileSync(target+'/version','utf8'),'one')
    writeFileSync(dir+'/bundle/version','two')
    installResource(dir+'/bundle',target,()=>true)
    assert.equal(readFileSync(target+'/version','utf8'),'two')
  }
  checks.push('profile','resource')
  checkRestore(dir,restart)
  checks.push(restart?'restore-full-config-skill':'backup-refusal-retention')
  checkSkill(dir,restart)
  checks.push(restart?'inactive-upgrade-local-protected':'origin-conflict')
  appendFileSync(dir+'/events.jsonl',JSON.stringify({version:app.getVersion(),electron:process.versions.electron,hash,restart,checks})+'\n')
  appendFileSync(dir+'/status','PASS\n')
}

import * as ws from '../../apps/electron/src/main/lib/agent-workspace-manager'
import * as paths from '../../apps/electron/src/main/lib/config-paths'
import * as versions from '../../apps/electron/src/main/lib/workspace-config-version-service'

function checkRestore(dir,restart) {
  const record=dir+'/restore.json'
  if (!restart) {
    const slug=ws.createAgentWorkspace('AR06 restore').slug
    const folder=paths.getWorkspaceSkillsDir(slug)+'/example'
    mkdirSync(folder)
    writeFileSync(folder+'/SKILL.md','AR06 original')
    ws.setWorkspaceTypedContextCompilerEnabled(slug,true)
    ws.deleteWorkspaceSkill(slug,'example')
    assert(!existsSync(folder))
    const id=versions.listWorkspaceSnapshots(slug).find(x=>x.description.includes('example')).id
    for (let i=0;i<49;i++) versions.autoSnapshotBeforeUpdate(slug,'fill')
    assert.equal(versions.listWorkspaceSnapshots(slug).length,50)
    writeFileSync(record,JSON.stringify({slug,id}))
    const blocked=ws.createAgentWorkspace('AR06 blocked').slug
    const snapshots=paths.getWorkspaceSnapshotsDir(blocked)
    const skill=paths.getWorkspaceSkillsDir(blocked)+'/kept'
    mkdirSync(skill)
    writeFileSync(skill+'/SKILL.md','kept')
    renameSync(snapshots,snapshots+'.saved')
    writeFileSync(snapshots,'blocked')
    assert.throws(()=>ws.deleteWorkspaceSkill(blocked,'kept'))
    assert.equal(readFileSync(skill+'/SKILL.md','utf8'),'kept')
    renameSync(snapshots,snapshots+'.blocked')
    renameSync(snapshots+'.saved',snapshots)
  } else {
    const {slug,id}=JSON.parse(readFileSync(record,'utf8'))
    assert(versions.getWorkspaceSnapshot(slug,id))
    assert.equal(versions.restoreWorkspaceSnapshot(slug,id).success,true)
    assert.equal(ws.getWorkspaceTypedContextCompilerEnabled(slug),true)
    assert.equal(readFileSync(paths.getWorkspaceSkillsDir(slug)+'/example/SKILL.md','utf8'),'AR06 original')
    assert(versions.getWorkspaceSnapshot(slug,id))
    assert.equal(versions.listWorkspaceSnapshots(slug).length,50)
  }
}

import { installMarketplaceSkill } from '../../apps/electron/src/main/lib/skill-marketplace-service'

function checkSkill(dir,restart) {
  const state=dir+'/skill.json'
  const seed=(slug,name,version)=>{
    const folder=paths.getWorkspaceSkillsDir(slug)+'/test-origin'
    mkdirSync(folder,{recursive:true})
    writeFileSync(folder+'/SKILL.md',`---\nname: ${name}\nversion: ${version}.0.0\n---\n${name}`)
  }
  const install=(from,to)=>installMarketplaceSkill(to,{source:'workspace',sourceWorkspaceSlug:from},'test-origin')
  if (!restart) {
    const a=ws.createAgentWorkspace('AR07 source').slug
    const b=ws.createAgentWorkspace('AR07 independent').slug
    const c=ws.createAgentWorkspace('AR07 target').slug
    seed(a,'New',2)
    seed(b,'Independent',1)
    ws.toggleWorkspaceSkill(b,'test-origin',false)
    assert.throws(()=>install(a,b),/已存在|冲突/)
    assert.match(readFileSync(paths.getInactiveSkillsDir(b)+'/test-origin/SKILL.md','utf8'),/Independent/)
    install(a,c)
    ws.toggleWorkspaceSkill(c,'test-origin',false)
    writeFileSync(state,JSON.stringify({a,b,c}))
  } else {
    const {a,b,c}=JSON.parse(readFileSync(state,'utf8'))
    seed(a,'New',3)
    const updated=install(a,c)
    assert.equal(updated.enabled,false)
    assert.equal(updated.version,'3.0.0')
    assert.throws(()=>install(b,c),/冲突/)
    const local=paths.getInactiveSkillsDir(c)+'/test-origin/custom.txt'
    writeFileSync(local,'preserve')
    seed(a,'New',4)
    assert.throws(()=>install(a,c),/已修改/)
    assert.equal(readFileSync(local,'utf8'),'preserve')
    assert(!existsSync(paths.getWorkspaceSkillsDir(c)+'/test-origin'))
  }
}

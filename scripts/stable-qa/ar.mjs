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
  appendFileSync(dir+'/events.jsonl',JSON.stringify({version:app.getVersion(),electron:process.versions.electron,hash,restart,checks})+'\n')
  appendFileSync(dir+'/status','PASS\n')
}

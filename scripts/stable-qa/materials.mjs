// 只在独立 Stable QA 包中使用，输入为预先筛选、重定位的本地试点样本。
import assert from 'node:assert/strict'
import { app } from 'electron'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { getConfigDir } from '../../apps/electron/src/main/lib/config-paths'
import { getProjectDb } from '../../apps/electron/src/main/lib/project-sqlite-store'
import { bindWorkspaceToProject } from '../../apps/electron/src/main/lib/project-workspace-bindings'
import { getAgentSessionMeta } from '../../apps/electron/src/main/lib/agent-session-manager'
import { bindProject, createKnowledgeBase, createSource } from '../../apps/electron/src/main/lib/knowledge-catalog-service'
import { indexSource } from '../../apps/electron/src/main/lib/knowledge-index-service'
import { updateSettings } from '../../apps/electron/src/main/lib/settings-service'

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
export async function checkDesktop(win, dir) {
  const root = dir + '/profile/owner-config'
  const meta = JSON.parse(readFileSync(app.getAppPath()+'/package.json','utf8'))
  assert(app.isPackaged && meta.gravitasTestBuild && meta.gravitasTestProfileName === 'Gravitas Stable QA')
  assert.equal(getConfigDir(),root)
  assert.equal(app.getPath('userData'),dir+'/profile/electron')
  const hash = createHash('sha256').update(require('original-fs').readFileSync(app.getAppPath())).digest('hex')
  assert.equal(hash,readFileSync(dir+'/fingerprints','utf8').slice(0,64))
  const web=win.webContents
  web.setBackgroundThrottling(false)
  web.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,done)=>done({cancel:true}))
  const log=value=>appendFileSync(dir+'/results',JSON.stringify(value)+'\n')
  const restart=existsSync(dir+'/first-pass')
  const rows=JSON.parse(readFileSync(dir+'/cases.json','utf8'))
  const db=getProjectDb()
  const run=source=>web.executeJavaScript(source,true)
  const q=JSON.stringify
  const sel=name=>'document.querySelector('+q('[aria-label="'+name+'"]')+')'
  const button=name=>'[...document.querySelectorAll("button")].find(b=>b.offsetWidth && !b.disabled && (b.getAttribute("aria-label")==='+q(name)+' || b.textContent.trim()==='+q(name)+'))'
  async function ready(step,expression) {
    for(let i=0;i<80;i++) {
      if(await run('Boolean('+expression+')'))return
      await wait(120)
    }
    log({failed:step,stats:await run('[document.querySelectorAll("button").length,document.querySelectorAll("section[data-project-id]").length,document.querySelectorAll("[data-message-role]").length,document.querySelectorAll("[role=alert]").length]')})
    throw Error('工作空间 '+step)
  }
  async function click(name) {
    const target=button(name)
    await ready(name,target)
    await run(target+'.click()')
    await wait(250)
  }
  assert.equal(rows.length,3)
  if (!restart) {
    for (const [i,row] of rows.entries()) {
      db.prepare("INSERT INTO projects (id,title,description,status,created_at,updated_at) VALUES (?,?,'','active',?,?)")
        .run(row.project,'QA Project '+(i+1),Date.now(),Date.now())
      assert(bindWorkspaceToProject(row.project,row.workspace))
      const source = createSource({ type: 'vault', name: 'QA '+i, locator: dir+'/vault-'+i })
      const kb = createKnowledgeBase({ name: 'QA '+i, sourceIds: [source.id] })
      bindProject({projectId:row.project, knowledgeBaseId:kb.id})
      assert((await indexSource({sourceId:source.id,sourceType:'vault'})).ok)
    }
    updateSettings({onboardingCompleted:true,tutorialBannerDismissed:true,agentWorkspaceId:rows[0].workspace})
  }
  const loaded=new Promise(resolve=>web.once('did-finish-load',resolve))
  web.reload()
  await loaded
  win.setContentSize(1440,900)
  await wait(1800)
  await click('Gravitas 首页')
  await click('全部项目')
  const filter=sel('搜索文件名或路径')
  const first='document.querySelector("[data-material]")'
  const inRow=name=>'[...'+first+'.querySelectorAll("button")].find(b=>b.textContent.trim()==='+q(name)+')'
  async function search(value) {
    await ready('资料检索',filter)
    await run('(()=>{const el='+filter+';Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,'+q(value)+');el.dispatchEvent(new Event("input",{bubbles:true}))})()')
    await wait(140)
  }
  for(const [i,row] of rows.entries()) {
    const card='document.querySelector('+q('section[data-project-id="'+row.project+'"]')+')'
    await ready('项目 '+i,card)
    await run('[...'+card+'.querySelectorAll("button")].find(b=>b.textContent.trim()==="继续工作").click()')
    await click('浏览项目资料')
    await search('QA-Shared-')
    await ready('工作区文件 '+i,first+'?.innerText.includes("QA-Shared-'+i+'.txt")')
    assert.equal(await run('document.querySelectorAll("[data-material]").length'),1)
    await search('QA-Attached-')
    await ready('附件 '+i,first+'?.innerText.includes("QA-Attached-'+i+'.txt")')
    await search('QA-Knowledge-')
    await ready('知识库 '+i,first+'?.innerText.includes("QA-Knowledge-'+i+'.md")')
    assert.equal(await run('document.querySelectorAll("[data-material]").length'),1)
    await search('QA-Excluded')
    assert(!await run('Boolean('+first+')'))
    await search('QA-Write-')
    await click('历史产物')
    await ready('写入 '+i,first+'?.innerText.includes("QA-Write-'+i+'.txt")')
    await click('本地目录')
    await search('QA-Local-')
    await ready('目录 '+i,first+'?.innerText.includes("QA-Local-'+i+'.txt")')
    await click('全部')
    await search(row.sample)
    await ready('历史文件 '+i,first+' && '+inRow(row.sample))
    await run(inRow(row.sample)+'.click()')
    await ready('只读预览 '+i,first+'?.querySelector("pre")')
    // 原件和正文留在隔离包内，仅返回比对结果。
    const matched=await run('(async()=>{const text='+first+'.querySelector("pre").textContent;const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));return [...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,"0")).join("")==='+q(row.digest)+'})()')
    assert(matched)
    const action=row.archived?'查看归档':'来源会话'
    await ready(action,inRow(action))
    await run(inRow(action)+'.click()')
    if(row.archived) {
      await ready('归档只读 '+i,sel('归档预览')+' && '+sel('已归档对话')+'?.value==='+q(row.session))
    } else await ready('历史对话 '+i,'document.querySelector('+q('[data-studio-session="'+row.session+'"]')+')')
    assert.equal(!!getAgentSessionMeta(row.session).archived,row.archived)
    log({version:app.getVersion(),hash,restart,project:i+1,archived:row.archived,matched,
      isolated:true,attachment:true,shared:true,knowledge:true,confirmedWrite:true,local:true,source:true})
    await click('返回全部项目')
  }
  writeFileSync(dir+(restart?'/second-pass':'/first-pass'),hash)
  if(!restart)app.relaunch()
}

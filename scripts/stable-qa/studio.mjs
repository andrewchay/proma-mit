import assert from 'node:assert/strict'
import {writeFileSync,readFileSync,existsSync} from 'node:fs'
import {appendSDKMessages,createAgentSession,updateAgentSessionMeta,getAgentSessionMeta} from '../../apps/electron/src/main/lib/agent-session-manager'

export async function verifyStudio(dir,wc,log,shot,scopes) {
  const file=dir+'/sessions.json'
  const run=js=>wc.executeJavaScript(js,true)
  const sleep=n=>new Promise(resolve=>setTimeout(resolve,n))
  const again=existsSync(file)
  const wait=async js=>{
    for(let i=0;i<50;i++){
      try { if(await run(js)) return } catch {}
      await sleep(180)
    }
    throw Error(js)
  }
  const click=async (name,i=0)=>{
    const js='Array.from(document.querySelectorAll("button")).filter(b=>b.offsetWidth&&(b.getAttribute("aria-label")==='+JSON.stringify(name)+'||b.textContent.trim()==='+JSON.stringify(name)+'))['+i+']'
    await wait('!!'+js)
    await run(js+'.click();true')
    await sleep(500)
  }
  const measure=async (name,selectors)=>{
    await sleep(650)
    log({name,boxes:await run(`(${JSON.stringify(selectors)}).map(sel=>{const el=document.querySelector(sel);if(!el)return null;const {x,y,width,height}=el.getBoundingClientRect();return [x,y,width,height].map(Math.round)})`)})
    await shot(name,wc)
  }
  const active="document.querySelector('[data-studio-session]')?.dataset.studioSession"
  try {
    if(!again){
      const channel=await run("window.electronAPI.createChannel({name:'QA',provider:'openai',baseUrl:'http://127.0.0.1:1/v1',apiKey:'qa-only',models:[{id:'review-fixture',name:'QA',enabled:true}],enabled:true}).then(c=>c.id)")
      await run('window.electronAPI.updateSettings('+JSON.stringify({themeMode:'light',onboardingCompleted:true,tutorialBannerDismissed:true,agentRuntime:'pi',agentChannelId:channel,agentChannelIds:[channel],agentModelId:'review-fixture'})+').then(()=>true)')
      const sessions=scopes.map(({workspaceId,projectId},i)=>{
        const {id}=createAgentSession('同名核对',channel,workspaceId,'review-fixture','pi')
        updateAgentSessionMeta(id,{projectId})
        appendSDKMessages(id,Array.from({length:100},(_,k)=>({type:k%2?'assistant':'user',uuid:'row-'+i+'-'+k,parent_tool_use_id:null,message:{role:k%2?'assistant':'user',content:[{type:'text',text:'样例'+i+' 第'+k+'条 · '+(k===99?'末条标记':'核对资料，保留来源与计算依据。'.repeat(4))}]}})))
        return {id,workspaceId,projectId,i}
      })
      writeFileSync(file,JSON.stringify(sessions))
      const loaded=new Promise(resolve=>wc.once('did-finish-load',resolve))
      wc.reload()
      await loaded
    }
    const sessions=JSON.parse(readFileSync(file,'utf8'))
    await wait(`!!document.querySelector('.gv-hero')||Array.from(document.querySelectorAll('button')).some(b=>b.offsetWidth&&b.textContent.trim()==='首页')`)
    if(!await run('!!document.querySelector(".gv-hero")')) await click('首页')
    await wait('!!document.querySelector(".gv-hero")')
    await wait('document.querySelectorAll(\'[aria-label="项目工作台 · 同名项目"]\').length===2')
    if(!again) await measure('actualhome',['.gv-bar','.gv-rail','.gv-hero','.gv-columns'])
    const observed=[]
    for(const idx of again?[0]:[0,1]){
      await click('项目工作台 · 同名项目',idx)
      await wait('!!document.querySelector(".gv-chat")')
      if(idx===0&&!again) await measure('actualwork',['.gv-rail','.gv-tabs','.gv-chat','.gv-bottom','.gv-chathead'])
      if(!again) {
        await wait('!!document.querySelector(".gv-compose textarea")')
        const draft='项目草稿'+idx
        const edit=async text=>run(`(()=>{const el=document.querySelector('.gv-compose textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));return true})()`)
        assert(!await run("document.querySelector('.gv-compose textarea').value.includes('项目草稿')"))
        await edit(draft)
        await click('项目 Owner')
        await click('工作台')
        assert.equal(await run("document.querySelector('.gv-compose textarea').value"),draft)
        await edit('')
        log({draftAcrossPages:true,idx})
      }
      await click('继续上次会话')
      await wait('!!'+active)
      const session=await run(active)
      const expected=sessions.find(item=>item.id===session)
      assert(expected)
      const meta=getAgentSessionMeta(session)
      assert.equal(meta.projectId,expected.projectId)
      assert.equal(meta.workspaceId,expected.workspaceId)
      await wait('document.body.innerText.includes("样例'+expected.i+' 第99条")')
      assert(!await run('document.body.innerText.includes("样例'+(1-expected.i)+' 第99条")'))
      await sleep(650)
      const view=await run(`(()=>{const root=document.querySelector('[data-studio-session]');const els=[...root.querySelectorAll('*')].filter(e=>e.textContent.includes('末条标记'));const last=els.at(-1);const box=last?.getBoundingClientRect();const sc=els.reverse().find(e=>e.scrollHeight>e.clientHeight+50&&['auto','scroll'].includes(getComputedStyle(e).overflowY));if(!sc||!box)return null;const rect=sc.getBoundingClientRect();const visible=box.top>=rect.top-2&&box.bottom<=rect.bottom+2;const old=sc.scrollTop;sc.scrollTop=Math.max(0,old-350);sc.dispatchEvent(new Event('scroll'));sc.dataset.qaHistory='true';return {visible,old,up:sc.scrollTop}})()`)
      await run(`(()=>{const sc=document.querySelector('[data-qa-history]');if(!sc)return false;const block=document.createElement('div');block.style.height='115px';block.textContent='延迟排版样本';sc.append(block);return true})()`)
      await sleep(900)
      const retained=await run("document.querySelector('[data-qa-history]')?.scrollTop")
      log({session:expected.i,restart:again,view,retained,scope:true})
      assert(view?.visible && view.old>view.up && Math.abs(view.up-retained)<3,'末条可见与上滚保持')
      if(!again){
        await click('项目 Owner')
        assert.equal(await run(active),session)
        await click('工作台')
        assert.equal(await run(active),session)
      }
      observed.push(session)
      await click('Gravitas 首页')
      await wait('!!document.querySelector(".gv-hero")')
    }
    if(!again){
      assert.notEqual(observed[0],observed[1])
      writeFileSync(dir+'/first',observed[0])
    } else assert.equal(observed[0],readFileSync(dir+'/first','utf8'))
    log({studio:again?'reopened':'two distinct sessions'})
  }catch(e){
    await shot('studio-failure',wc)
    log({studioError:String(e),screen:await run('document.body.innerText.slice(0,320)')})
    throw e
  }
}

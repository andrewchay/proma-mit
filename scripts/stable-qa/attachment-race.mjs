import assert from 'node:assert/strict'
import { createQuickTaskWindow, getQuickTaskWindow } from '../../apps/electron/src/main/lib/quick-task-window'
import { once } from 'node:events'

// 通过两个真实窗口检验晚到的读取结果，只控制 FileReader 的完成时间和一次错误。
export async function checkAttachmentRace(win, restart, prior=[]) {
  createQuickTaskWindow()
  const panel=getQuickTaskWindow().webContents
  if(panel.isLoadingMainFrame()) await once(panel,'did-finish-load')
  panel.setBackgroundThrottling(false)
  assert.notEqual(win.webContents.id,panel.id)
  await assert.rejects(win.webContents.executeJavaScript('window.electronAPI.restoreQuickTasks()'),/来源窗口无效/)
  const drafts=await panel.executeJavaScript(`(async()=>{
    const until=async check=>{
      for(let i=0;i<100;i++) {
        if(await check()) return
        await new Promise(resolve=>setTimeout(resolve,50))
      }
      throw Error('快速任务断言超时 '+check+' '+document.body.innerText.slice(0,160))
    }
    const btn=label=>[...document.querySelectorAll('button')].find(el=>el.innerText.trim()===label)
    const editor=()=>document.querySelector('textarea')
    const select=async label=>{
      btn(label).click()
      await until(()=>editor()?.placeholder.includes(label==='Chat'?'发送消息':'描述你的任务'))
    }
    const fill=value=>{
      const area=editor()
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(area,value)
      area.dispatchEvent(new Event('input',{bubbles:true}))
    }
    const save=()=>window.dispatchEvent(new Event('blur'))
    const read=()=>window.electronAPI.restoreQuickTasks()
    await until(()=>editor() && !editor().disabled && btn('Agent'))
    await select('Agent')
    await new Promise(resolve=>setTimeout(resolve,150))
    if(!${restart}){
      fill('E10 agent')
      await until(()=>editor().value==='E10 agent' && !btn('发送').disabled)
      const original=FileReader.prototype.readAsDataURL
      const pending=new Map()
      try {
        FileReader.prototype.readAsDataURL=function(file){
          pending.set(file.name,ok=>ok?original.call(this,file):this.dispatchEvent(new ProgressEvent('error')))
        }
        const attach=name=>{
          const data=new DataTransfer()
          data.items.add(new File([name],name,{type:'text/plain'}))
          const input=document.querySelector('input[type=file]')
          input.files=data.files
          input.dispatchEvent(new Event('change',{bubbles:true}))
        }
        attach('late-e10.txt')
        attach('bad-e10.txt')
        await until(()=>pending.size===2 && btn('发送').disabled)
        await select('Chat')
        fill('E10 chat')
        pending.get('bad-e10.txt')(false)
        await until(()=>document.body.innerText.includes('未能添加') && document.body.innerText.includes('bad-e10.txt'))
        if(!btn('发送').disabled) throw Error('另一个附件仍在读取时提前开放发送')
        pending.get('late-e10.txt')(true)
        await until(()=>!btn('发送').disabled)
        save()
        await until(async()=>(await read()).some(row=>row.text==='E10 agent' && row.files?.some(file=>file.filename==='late-e10.txt')))
      } finally { FileReader.prototype.readAsDataURL=original }
    }
    for(const label of ['Chat','Agent','Chat','Agent']) {
      await select(label)
      await until(()=>editor().value==='E10 '+label.toLowerCase())
      const visible=[...document.querySelectorAll('button')].some(b=>b.parentElement.innerText.includes('late-e10.txt'))
      if(visible!==(label==='Agent')) throw Error('附件与模式不匹配 '+label)
    }
    return read()
  })()`,true)
  const agent=drafts.find(d=>d.mode==='agent')
  const chat=drafts.find(d=>d.mode==='chat')
  assert.equal(agent.text,'E10 agent')
  assert.equal(chat.text,'E10 chat')
  assert.deepEqual(agent.files.map(f=>f.filename),[...prior,'late-e10.txt'])
  assert.equal(Buffer.from(agent.files.at(-1).base64,'base64').toString(),'late-e10.txt')
  assert.equal(chat.files?.length??0,0)
}

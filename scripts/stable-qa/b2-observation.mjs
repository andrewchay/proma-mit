import assert from 'node:assert/strict'

// B2 主路径已打开同一 Work，只在此处验证人工记录和只读判断。
export async function checkB2Observation(restart,{ run,ready,click }) {
  const panel='document.querySelector("[aria-label=工作状态与观察]")'
  const manual='document.querySelector("[aria-label=人工核验说明]")'
  await ready(panel+'?.innerText.includes("已完成 1/1")','B2 已完成任务事实')
  if (restart) {
    await ready(panel+'?.innerText.includes("依据或目标已变化")','换版后旧依据需复核')
    assert(await run(panel+'?.innerText.includes("复核变化或未满足的验收项")'))
    assert(!await run(panel+'?.innerText.includes("合成资料复算余额为零")'))
    return
  }
  await ready(panel+'?.innerText.includes("待核验")','完成的任务没有自动核验目标')
  assert(await run(panel+'?.innerText.includes("为待核验的验收项补充当前材料")'))
  // 前一段事务演练会改变修订。通过正常刷新入口获取本轮核验依据。
  await click('更新观察',panel)
  await ready('[...'+panel+'.querySelectorAll("button")].some(button=>button.textContent.trim()==="更新观察"&&!button.disabled)','观察刷新完成')
  await run(panel+'.querySelector("summary").click()')
  for (const label of ['选择验收项','选择核验资料']) {
    const element='document.querySelector('+JSON.stringify('[aria-label="'+label+'"]')+')'
    await ready(element+'?.options.length>1',label)
    await run('(()=>{const select='+element+';select.value=select.options[1].value;select.dispatchEvent(new Event("change",{bubbles:true}))})()')
  }
  await run('(()=>{const input='+manual+';Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(input,"合成资料复算余额为零");input.dispatchEvent(new Event("input",{bubbles:true}))})()')
  await ready('[...'+panel+'.querySelectorAll("button")].some(button=>button.textContent.trim()==="保存人工核验"&&!button.disabled)','人工核验表单可提交')
  await click('保存人工核验',panel)
  await ready(panel+'?.innerText.includes("已有支持证据") || '+panel+'?.querySelector("[role=alert]")','人工核验提交结果')
  assert.equal(await run(panel+'?.querySelector("[role=alert]")?.innerText ?? ""'),'')
  assert(await run(panel+'?.innerText.includes("核对待解决问题是否已处理")'))
  assert(await run(panel+'?.innerText.includes("合成资料复算余额为零")'))
}

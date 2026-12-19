import { inspectHtml } from '../check.js'
import { checkBrowser } from '../browser.js'

// 只修正生成器掌控的版式，不改数值、文本和业务判断。
export async function verify(html, options={}, run=checkBrowser) {
  const log=[]
  for (let pass=0; pass<3; pass++) {
    const issues=inspectHtml(html)
    if (!issues.length) issues.push(...await run(html,options))
    if (!issues.length) return {html,log}
    if (pass===2 || !issues.every(s=>/页面横向溢出|图形超出容器/.test(s))) throw Error(issues.join('，'))
    const patch=pass===0
      ? 'main,section,nav,article,.grid,.legend>*{min-width:0;max-width:100%} svg{max-width:100%} button{white-space:normal;overflow-wrap:anywhere}'
      : '.grid,.kpi,.ready .workspace{grid-template-columns:minmax(0,1fr)} .workspace aside{position:static}'
    html=html.replace('</style>',patch+'\n</style>')
    log.push({pass:pass+1,issues})
  }
}

// node scripts/stable-qa/check-prototype.mjs /绝对路径/Gravitas-2.0.html
// 只读复核经确认的原型。未知文件不执行，原文和示例数据不写入回执。
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {chromium} from '@playwright/test'

const baseline=JSON.parse(readFileSync(new URL('./prototype-geometry.json',import.meta.url),'utf8'))
const html=readFileSync(process.argv[2])
assert.equal(createHash('sha256').update(html).digest('hex'),baseline.sha256,'原型指纹与已验收版本不一致')
const browser=await chromium.launch({headless:true,args:process.platform==='darwin'?['--single-process','--no-zygote']:[]})
try {
  const page=await browser.newPage({viewport:baseline.viewport,offline:true,serviceWorkers:'block'})
  await page.route('**/*',route=>route.request().url()==='https://prototype.invalid/'
    ? route.fulfill({contentType:'text/html; charset=utf-8',body:html}) : route.abort())
  await page.goto('https://prototype.invalid/')
  const index=['header','nav','article h1','article .panel']
  const pages={home:['header','nav','.hero','.twocol'],talk:[...index,'#temp'],projects:index,work:['nav','#tabs','aside','#bottom','.chathead']}
  for(const [name,selectors] of Object.entries(pages)) {
    await page.locator('nav [data-go="'+(name==='work'?'work':'route:'+name)+'"]').click()
    const actual=await page.evaluate(async selectors=>{
      await document.fonts.ready
      return selectors.map(selector=>{
        const {x,y,width,height}=document.querySelector(selector).getBoundingClientRect()
        return [x,y,width,height].map(Math.round)
      })
    },selectors)
    assert.deepEqual(actual,baseline[name],name)
    console.log(name,actual.length,'OK')
  }
} finally {await browser.close()}

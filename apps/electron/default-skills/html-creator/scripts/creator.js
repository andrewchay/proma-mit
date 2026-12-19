import { writeFile, rename, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from './v2/build.js'
import { extract, preferences } from './v2/design.js'
import { verify } from './v2/verify.js'

async function write(path,value) {
  const temp=path+'.'+crypto.randomUUID()+'.tmp'
  try {
    await writeFile(temp,value,{flag:'wx',mode:0o600})
    await rename(temp,path)
  } finally { await rm(temp,{force:true}) }
}
const [action,input,output,...args]=Bun.argv.slice(2)
const option = name=>args.find(v=>v.startsWith('--'+name+'='))?.slice(name.length+3)
async function execute() {
  if (!input || !output || resolve(input)===resolve(output) || !['extract','remember','build'].includes(action)) throw Error('用法：bun creator.js extract|remember|build 输入 输出')
  if (action!=='build') {
    if (args.length) throw Error('提取和保存偏好无需其他选项')
    const data=action==='extract'?extract(await Bun.file(input).text()):preferences(await Bun.file(input).json())
    if (!Object.keys(data.tokens).length) throw Error('未识别到可复用参数，未写入文件')
    await write(output,JSON.stringify(data,null,2)+'\n')
    return
  }
  if (args.some(arg=>!/^--(browser|(prefs|baseline|compare)=.+)$/.test(arg))) throw Error('无法识别参数')
  const prefs=option('prefs')
  const baseline=option('baseline')
  const compare=option('compare')
  if (baseline && compare) throw Error('创建和对比基准不能同时进行')
  const paths=[input,output,prefs,baseline,compare].filter(Boolean).map(p=>resolve(p))
  if (new Set(paths).size!==paths.length) throw Error('输入、输出、偏好与基准路径不能重合')
  const browser=args.includes('--browser') || !!(baseline || compare)
  const {html}=build(await Bun.file(input).json(),prefs?await Bun.file(prefs).json():{})
  const result=browser?await verify(html,{baseline,compare}):{html,log:[]}
  await write(output,result.html)
  console.log(JSON.stringify({output,browser:browser?'通过':'未运行',repairs:result.log}))
}
execute().catch(error=>{
  console.error('未完成：'+String(error).split('\n')[0])
  process.exitCode=1
})

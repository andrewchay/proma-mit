/** 输出原始像素绝对差图。无掩码，无视觉自动放行阈值，几何不一致单独失败。 */
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
const {PNG}=createRequire(new URL('../../apps/electron/package.json',import.meta.url))('pngjs')
const dir=process.argv[2]
const events=readFileSync(join(dir,'events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
assert(events.some(e=>e.distinctFrames),'未确认原型完成绘制，不能比较')
for(const prefix of ['','actual']){
  assert(!readFileSync(join(dir,prefix+'home.png')).equals(readFileSync(join(dir,prefix+'work.png'))),'重复旧帧')
}
const [first]=events
const reference=events.find(e=>e.reference)?.reference
assert(first?.fingerprint && reference,'缺少原型或安装包记录')
for (const key of ['width','height','dpr','theme']) assert.equal(reference[key],first.info[key],key)
for (const name of ['home','work']) {
  const expected=events.find(row=>row[name])?.[name]
  const actual=events.find(row=>row.name==='actual'+name)?.boxes
  assert(expected?.length && actual?.length,'必须同时具备两组测量')
  const read=base=>PNG.sync.read(readFileSync(join(dir,base+'.png')))
  const a=read(name),b=read('actual'+name)
  assert.equal(a.width,b.width)
  assert.equal(a.height,b.height)
  const diff=new PNG({width:a.width,height:a.height})
  for(let offset=0;offset<a.data.length;offset+=4){
    for(let i=offset;i<offset+3;i++) diff.data[i]=Math.abs(a.data[i]-b.data[i])
    diff.data[offset+3]=255
  }
  writeFileSync(join(dir,'diff-'+name+'.png'),PNG.sync.write(diff))
  const matches=JSON.stringify(expected)===JSON.stringify(actual)
  if(!matches) process.exitCode=1
  console.log(JSON.stringify({name,expected,actual,matches}))
}

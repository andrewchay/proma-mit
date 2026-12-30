import assert from 'node:assert/strict'
import baseline from './prototype-geometry.json' with { type: 'json' }

// 与原型共用 [x, y, 宽, 高]。滚动条仅影响正文宽度，保留实测值供复查。
// 项目焦点、关注项、项目卡片和输入区依内容伸缩，记录这些差异，不据此作视觉验收。
export function checkGeometry(name, boxes, gutter=0) {
  const expected=baseline[name]
  assert.equal(boxes.length,expected.length)
  assert(Number.isInteger(gutter) && gutter>=0 && gutter<=18)
  const changes=[]
  boxes.forEach(([x,y,width,height],index)=>{
    assert([x,y,width,height].every(Number.isFinite) && width>0 && height>0)
    const actual=[x,y,width+(index>=2 && name!=='work'?gutter:0),height]
    const target=expected[index]
    if (actual.some((value,i)=>value!==target[i])) changes.push({index,actual,target})
    if (name==='work' && index===3) {
      assert.equal(y+height,baseline.viewport.height)
      assert.equal(width,target[2])
    } else if (name==='home' && index===3) {
      assert.equal(y,boxes[2][1]+boxes[2][3]+target[1]-expected[2][1]-expected[2][3])
      assert.equal(x,target[0])
      assert.equal(actual[2],target[2])
    } else {
      const count=(name==='home' && index===2)||(name==='projects' && index===3) ? 3 : 4
      assert.deepEqual(actual.slice(0,count),target.slice(0,count),name+' 区域 '+index)
    }
  })
  return changes
}

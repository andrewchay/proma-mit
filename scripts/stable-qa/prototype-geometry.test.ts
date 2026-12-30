import {test,expect} from 'bun:test'
import baseline from './prototype-geometry.json'
import {checkGeometry} from './prototype-geometry.mjs'

test('四屏 18 个区域按原型核对，滚动条不掩盖偏移和尺寸回退',()=>{
  for(const key of ['home','talk','projects','work'] as const) {
    const original=baseline[key]
    expect(checkGeometry(key,original)).toEqual([])
    for(const [index] of original.entries()){
      const shifted=structuredClone(original)
      shifted[index]![2]!-=8
      expect(()=>checkGeometry(key,shifted)).toThrow()
    }
  }
  const talk=baseline.talk.map(([x,y,w,h],i)=>[x,y,w!-(i>=2?5:0),h])
  expect(checkGeometry('talk',talk,5)).toEqual([])
  expect(()=>checkGeometry('talk',talk,0)).toThrow()
  const projects=structuredClone(baseline.projects)
  projects[3]![3]!+=100
  expect(checkGeometry('projects',projects)).toHaveLength(1)
})

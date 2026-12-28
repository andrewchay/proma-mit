import { test,expect } from 'bun:test'
import { reviewExport } from './owner-verification-pilot'

test('空窗口不外推，冲突委托不重复计入',()=>{
  const window={start:0,end:2,claims:[],mandates:[]}
  expect(reviewExport({window}).metrics?.wrongClaims).toBeNull()
  const row={id:'a',due:1,attempts:[],interventions:[],costMicros:null}
  expect(()=>reviewExport({window:{...window,mandates:[row,{...row,due:0}]}})).toThrow('冲突')
})

test('同提交的旧回执和取消后的通知不改变新检查',()=>{
  const check={type:'check' as const,sha:'B',sequence:2,result:'failed' as const}
  const ci={authorized:true,events:[{type:'head' as const,sha:'B'},check,check,
    {...check,result:'passed' as const,sequence:1},{type:'cancel' as const},{...check,sequence:3,result:'passed' as const}]}
  expect(reviewExport({ci}).follow).toMatchObject({active:false,follow:['B'],result:'failed',readyForReview:false})
})

test('撤权样本无正文也能跳过，不能单凭重复样本获得采纳资格',()=>{
  const revoked={id:'x',project:'p',source:'s',difficulty:'routine' as const,authorized:false}
  const sample={...revoked,id:'a',authorized:true,pair:{original:'60%',accepted:'60% (3/5)',task:'monthly-rate',correction:true}}
  const trial={project:'p',samples:[revoked,sample,{...sample,id:'b',project:'q'}]}
  const result=reviewExport({trial})
  expect(result.replay?.skipped).toEqual({incomplete:0,duplicate:1,revoked:1})
  expect(result.replay?.eligible).toBe(false)
})

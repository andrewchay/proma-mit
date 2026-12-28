import type {RoomEvidence} from '@gravitas/shared'

type Cell={location:string;text:string;formula?:boolean}
const monthlyKey='!月度成功率·'
export function isMonthlyRate(src:Pick<RoomEvidence,'adapter'|'location'>) {
  return src.adapter==='file' && src.location.includes(monthlyKey)
}

const months='一 二 三 四 五 六 七 八 九 十 十一 十二'.split(' ')
function monthName(text:string) {
  const n=months.findIndex((m,i)=>text===m+'月'||text===(i+1)+'月'||text===String(i+1).padStart(2,'0')+'月')
  return n<0?undefined:months[n]+'月'
}

/** 仅生成用户可单独选择的派生行，不扩展任何原始单元格选区。 */
export function monthlyRows(cells:Cell[]) {
  const sheets=new Map<string,Map<number,Map<string,Cell>>>()
  const invalid=new Set<string>()
  for(const cell of cells) {
    const match=/^(.+)!([A-Z]{1,3})([1-9]\d*)$/.exec(cell.location)
    if (!match) return []
    const sheet=match[1]!, col=match[2]!, index=Number(match[3])
    const rows=sheets.get(sheet)??new Map<number,Map<string,Cell>>()
    const row=rows.get(index)??new Map<string,Cell>()
    if (row.has(col)) invalid.add(sheet)
    row.set(col,cell)
    rows.set(index,row)
    sheets.set(sheet,rows)
  }
  const result:Cell[]=[]
  for (const [sheet,rows] of sheets) {
    if (invalid.has(sheet)) continue
    const headers=[...rows].filter(([,row])=>[...row.values()].some(c=>c.text==='月份'))
    if (headers.length!==1) continue
    const [line,header]=headers[0]!
    const column=(name:string)=>{
      const found=[...header].filter(([,cell])=>cell.text===name)
      if (found.length===1&&!found[0]![1].formula) return found[0]![0]
    }
    const period=column('月份'), numerator=column('成功数'), denominator=column('总数')
    if (!period||!numerator||!denominator) continue
    const keyed=new Map<string,Cell|null>()
    for (const [i,row] of rows) {
      if (i<=line) continue
      const label=row.get(period), a=row.get(numerator), b=row.get(denominator)
      const month=label&&monthName(label.text)
      if (!month) continue
      const duplicate=keyed.has(month)
      keyed.set(month,null)
      if (duplicate||label.formula||!a||!b||a.formula||b.formula||
        !/^\d{1,9}$/.test(a.text)||!/^\d{1,9}$/.test(b.text)||!Number(b.text)||Number(a.text)>Number(b.text)) continue
      keyed.set(month,{location:sheet+monthlyKey+month,
        text:month+'成功率 '+a.text+'/'+b.text+'（月份 '+period+i+'，成功数 '+numerator+i+'，总数 '+denominator+i+'）'})
    }
    for(const item of keyed.values()) if(item) result.push(item)
  }
  return result
}

// 仅核验显式选中的单月口径。按整数四舍五入到百分数小数点后两位。
export function monthlyConflict(sources:RoomEvidence[],message:string,citations:string[]) {
  const picked=sources.filter(isMonthlyRate)
  if (!picked.length) return
  if (picked.length!==1) return '请逐月核实成功率，单独选择一个月份'
  const src=picked[0]!
  const match=/^([一二三四五六七八九十]+月)成功率 (\d{1,9})\/(\d{1,9})（/.exec(src.text)
  if (!match||!src.location.endsWith(monthlyKey+match[1])||!Number(match[3])||Number(match[2])>Number(match[3])) return '请核实月份和成功率口径'
  const [,month,a,b]=match
  const units=Math.floor((Number(a)*10000+Math.floor(Number(b)/2))/Number(b))
  const pct=Math.floor(units/100)+'.'+String(units%100).padStart(2,'0')+'%'
  const text=message.normalize('NFKC').replace(/[\s*_]/g,'').replaceAll('÷','/')
  const ratios=[...text.matchAll(/(?<![\d.+-])\d+\/\d+(?![\d.])/g)]
  const rates=[...text.matchAll(/[-+]?\d+(?:\.\d+)?%/g)]
  const labels=[...text.matchAll(/[一二三四五六七八九十]+月|\d+月/g)]
  if (!citations.includes(src.id)||!labels.length||labels.some(m=>monthName(m[0])!==month)||
      !ratios.length||ratios.some(m=>m[0]!==a+'/'+b)||!rates.length||rates.some(m=>m[0]!==pct)) {
    return '请按原表核实并列明 '+month+' '+a+'/'+b+' = '+pct
  }
}

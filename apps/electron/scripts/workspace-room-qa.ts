/** G76 安装版验收。只提供本机合成数据和固定回复，不使用模型密钥或转发请求。 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AdmZip from 'adm-zip'

const dashboard = `<!doctype html><meta charset="utf-8"><title>协同验收 · 留存看板</title>
<style>body{padding:36px;font:18px system-ui;color:#193545;background:#f6faf8}
select{font:inherit;padding:6px}b{display:block;font-size:38px;margin:18px 0}</style>
<h2>月度留存 · 合成样本</h2><select aria-label="月份"><option>十月</option><option>十一月</option></select>
<b>十月留存 43/67</b><p>仅供本机协同验证</p>
<script>document.querySelector('select').onchange=e=>{
  document.querySelector('b').innerText=e.target.selectedIndex?'十一月留存 51/75':'十月留存 43/67';
  fetch('/count',{method:'POST'})
}</script>`

export function writeExample(directory:string,correction=false) {
  const file = join(directory,correction?'correction.xlsx':'metrics.xlsx')
  const zip = new AdmZip()
  const ns = 'http://schemas.openxmlformats.org'
  const sheets = ns+'/spreadsheetml/2006/main'
  const relationships = ns+'/officeDocument/2006/relationships'
  const link = (kind:string,target:string) => `<Relationships xmlns="${ns}/package/2006/relationships">
    <Relationship Id="rId1" Type="${relationships}/${kind}" Target="${target}"/></Relationships>`
  zip.addFile('[Content_Types].xml',Buffer.from(`<Types xmlns="${ns}/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
    <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
    </Types>`))
  zip.addFile('_rels/.rels',Buffer.from(link('officeDocument','xl/workbook.xml')))
  zip.addFile('xl/workbook.xml',Buffer.from(`<workbook xmlns="${sheets}" xmlns:r="${relationships}">
    <sheets><sheet name="十一月" sheetId="1" r:id="rId1"/></sheets></workbook>`))
  zip.addFile('xl/_rels/workbook.xml.rels',Buffer.from(link('worksheet','worksheets/sheet1.xml')))
  zip.addFile('xl/worksheets/sheet1.xml',Buffer.from(`<worksheet xmlns="${sheets}"><sheetData>
    <row r="2"><c r="B2" t="inlineStr"><is><t>十一月留存 ${correction?'51/57':'51/75'}</t></is></c></row>
    ${correction?'<row r="3"><c r="B3" t="inlineStr"><is><t>十一月留存 51/75</t></is></c></row>':''}
    </sheetData></worksheet>`))
  writeFileSync(file,zip.toBuffer(),{flag:'wx',mode:0o600})
  return file
}

function reply(reviewer:boolean,materials:number,task?:{draft?:string}) {
  const message = task ? task.draft ? '已按原始口径复算。' : '两月分母不同，需核对统计口径后再归因。'
    : reviewer ? '分母不同，需核对两个月的入组口径。' : '十月留存率为 64.18%，建议核对下月数据。'
  return JSON.stringify({
    message, citations:Array.from({length:materials},(_,i)=>i+1), dissent:reviewer && !task,
    approvesEdit:!!task?.draft, filter:task?undefined:{label:'月份',value:'十一月'},
  })
}

export function startExample(port:number) {
  let changes=0
  let calls=0
  return Bun.serve({
    hostname:'127.0.0.1',port,maxRequestBodySize:256*1024,
    async fetch(req, server) {
      const url=new URL(req.url)
      if(url.host!=='127.0.0.1:'+server.port) return new Response(null,{status:403})
      if(req.method==='GET' && (url.pathname==='/' || url.pathname==='/unknown')) {
        // 模拟网页在收到事件后卸载控件。事件已发生，应用不可擅自重派。
        const html=url.pathname==='/' ? dashboard : dashboard.replace("fetch('/count'", "e.target.remove(); fetch('/count'")
        return new Response(html,{headers:{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store'}})
      }
      if(req.method==='POST' && url.pathname==='/count' && req.headers.get('origin')===url.origin) {
        console.log('本机筛选变更次数',++changes)
        return new Response(null,{status:204})
      }
      if(req.headers.get('authorization')!=='Bearer qa-local-fixture-no-real-key') {
        return new Response(null,{status:401})
      }
      if(req.method==='GET' && url.pathname==='/v1/models') {
        return Response.json({object:'list',data:[{id:'room-local',owned_by:'qa',object:'model'}]})
      }
      if(req.method!=='POST'||url.pathname!=='/v1/chat/completions') return new Response(null,{status:404})
      try {
        const body=await req.json() as {model:string;messages:{role:string;content:string}[]}
        const {messages}=body
        if (body.model!=='room-local' || messages.length!==2 || messages[0]?.role!=='system' || messages[1]?.role!=='user') {
          return new Response(null,{status:400})
        }
        const payload=JSON.parse(messages[1].content)
        if (!Array.isArray(payload.materials) || !payload.materials.length || !Array.isArray(payload.history)) {
          return new Response(null,{status:400})
        }
        const reviewer=messages[0].content.includes('复核员')
        console.log('本机模拟请求',++calls,reviewer?'复核':'分析','资料数',payload.materials.length,'历史轮次',payload.history.length)
        const content=reply(reviewer,payload.materials.length,payload.reportTask)
        await Bun.sleep(reviewer?900:250)
        return Response.json({id:'mock',created:1,model:'room-local',object:'chat.completion',
          choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content}}],
          usage:{prompt_tokens:100,completion_tokens:30,total_tokens:130}})
      } catch { return new Response(null,{status:400}) }
    },
  })
}

if(import.meta.main) {
  const server=startExample(59994)
  const directory=mkdtempSync(join(tmpdir(),'gravitas-g76-'))
  const file=writeExample(directory)
  console.log('纠错指标表',writeExample(directory,true),'待核对看板',server.url.href+'unknown')
  console.log('合成看板',server.url.href,'\n指标表',file,'\n仅供本机验收，按 Ctrl+C 退出。')
}

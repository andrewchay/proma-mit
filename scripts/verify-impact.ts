/** 本地旁路检查。使用独立 Bun 进程和本次生成的 JUnit，不授予提交或推送权限。 */
import { DOMParser } from '@xmldom/xmldom'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'

export type Requirement = { file: string; names: string[] }
type Mapping = Record<string, Requirement[]>
const doc = (path: string) => /\.(md|mdx)$/i.test(path)
const testFile = (path: string) => /\.(test|spec)\.[jt]sx?$/.test(path)
const digest = (files: string[]) => {
  const hash = createHash('sha256')
  for (const path of [...new Set(files)].sort()) {
    hash.update(JSON.stringify([path, existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null]))
  }
  return hash.digest('hex')
}

export function receipt(xml: string, file: string, names: string[], code: number | null) {
  const errors: string[] = []
  const issue = (message: string) => errors.push(message)
  const parsed = new DOMParser({errorHandler:{warning:issue,error:issue,fatalError:issue}}).parseFromString(xml,'text/xml')
  const root = parsed?.documentElement
  const cases = Array.from(parsed?.getElementsByTagName('testcase') ?? [])
  const passed: string[] = []
  let skipped = 0, failed = 0
  for (const entry of cases) {
    if (entry.getAttribute('file') !== file) errors.push('文件不匹配')
    if (entry.getElementsByTagName('failure').length || entry.getElementsByTagName('error').length) failed++
    else if (entry.getElementsByTagName('skipped').length) skipped++
    else passed.push(entry.getAttribute('name') || '')
  }
  const missing = names.filter(name => passed.filter(id=>id===name).length !== 1)
  const executed = failed + passed.length
  const invalid = errors.length || !xml.trimEnd().endsWith('</testsuites>') || root?.tagName !== 'testsuites'
    || root.getAttribute('tests') !== String(cases.length) || root.getAttribute('skipped') !== String(skipped)
    || root.getAttribute('failures') !== String(failed)
  const state = code !== 0 || failed ? 'failed' : invalid ? 'invalid' : !executed ? (skipped ? 'skipped' : 'empty')
    : missing.length || skipped ? 'incomplete' : 'passed'
  return {file, state, executed, skipped, failed, passed, missing, code}
}

export function verify(paths: string[], mapping: Mapping = {}) {
  const required = new Map<string,Set<string>>()
  const uncovered: string[] = []
  for (const path of paths.filter(p=>!doc(p))) {
    const defaults = testFile(path) ? [path] : ['.test.ts','.test.tsx'].map(ext=>path.replace(/\.[^.]+$/,ext))
    const rules = Object.hasOwn(mapping,path) ? mapping[path]! : path==='scripts/verify-impact.ts'
      ? [{file:'scripts/run-tests.test.ts',names:['Q01 组件无同名测试时拒绝空选择，纯文档单独验证','Q02 退出码为零仍核对逐项覆盖，全跳过、部分、失败、补齐分别判定']}]
      : defaults.filter(f=>testFile(f)&&existsSync(f)).map(file=>({file,names:[]}))
    if (!rules.length) uncovered.push(path)
    for (const {file,names} of rules) {
      if (!testFile(file) || /(^\/|(^|\/)\.\.(\/|$))/.test(file) || !existsSync(file) || !Array.isArray(names)) {
        uncovered.push(path)
        continue
      }
      const ids = required.get(file) ?? new Set<string>()
      for (const name of names) ids.add(name)
      required.set(file,ids)
    }
  }
  const files = [...paths,...required.keys()]
  const before = digest(files)
  const docs = paths.some(doc) ? spawnSync('bun',['run','docs:check'],{stdio:['ignore',2,2]}).status : undefined
  const checks = [...required].map(([file,names])=>{
    const dir = mkdtempSync(join(tmpdir(),'gravitas-impact-'))
    try {
      const report = join(dir,'receipt.xml')
      const args = ['test','./'+file,'--reporter=junit','--reporter-outfile='+report]
      const result = spawnSync('bun',args,{stdio:['ignore',2,2],timeout:120000,env:{...process.env,PROMA_TEST_CONFIG_DIR:dir}})
      return {command:args.slice(0,3), ...receipt(existsSync(report)?readFileSync(report,'utf8'):'',file,[...names],result.status)}
    } finally { rmSync(dir,{recursive:true,force:true}) }
  })
  const state = docs !== undefined && docs !== 0 ? 'failed' : before!==digest(files) ? 'stale'
    : checks.some(c=>c.state==='failed') ? 'failed' : uncovered.length ? 'uncovered'
    : checks.find(c=>c.state!=='passed')?.state ?? (checks.length?'passed':paths.length?'docs':'empty')
  return {state,paths,uncovered,checks,docs,digest:before,finishedAt:Date.now()}
}

if (import.meta.main) {
  const [base,manifest] = process.argv.slice(2)
  if (!base || base.startsWith('-')) throw Error('请提供基线提交和可选的逐文件验证清单')
  const list = (args:string[])=>{
    const result=spawnSync('git',args,{encoding:'utf8'})
    if (result.status!==0) throw Error('无法读取变更清单')
    return result.stdout.split('\0').filter(Boolean)
  }
  const report=verify([...list(['diff','--no-renames','--name-only','-z',base,'--']),...list(['ls-files','--others','--exclude-standard','-z'])],
    manifest ? JSON.parse(readFileSync(manifest,'utf8')) : {})
  console.log(JSON.stringify(report,null,2))
  if (!['docs','passed'].includes(report.state)) process.exitCode=1
}

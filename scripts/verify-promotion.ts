/** 在原 gravitas-verify 之前校验本次差异。仅允许快进、干净工作树和显式测试清单。 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import tsCompiler from 'typescript'
import { verify } from './verify-impact'
import type { Requirement } from './verify-impact'

function git(...args: string[]) {
  const run = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  if (run.status !== 0) throw Error(run.stderr || '无法核对仓库')
  return run.stdout.trimEnd()
}

const production = (p: string) => /^(apps|packages)\/[^/]+\/src\/.*\.[jt]sx?$/.test(p)
  && !/\.(test|spec|d)\.[jt]sx?$/.test(p)
const parser = new Bun.Transpiler({ loader: 'tsx' })
const ts = new Bun.Transpiler({ loader: 'ts' })

function imports(path: string, source: string) {
  return (path.endsWith('x') ? parser : ts).scanImports(source).map(i => i.path)
}

const sharedManifest = 'packages/shared/package.json'
type SharedExports = Record<string, string>
const sharedExports: SharedExports = JSON.parse(readFileSync(sharedManifest,'utf8')).exports
function target(from: string, specifier: string, files: Set<string>, exportsMap: SharedExports) {
  const shared = specifier.startsWith('@gravitas/shared/') ? exportsMap['./'+specifier.slice('@gravitas/shared/'.length)] : undefined
  const stem = typeof shared === 'string' ? join('packages/shared',shared) : specifier.startsWith('.') ? join(dirname(from), specifier)
    : specifier.startsWith('@/') && from.startsWith('apps/electron/') ? 'apps/electron/src/renderer/' + specifier.slice(2)
    : specifier.replace(/^@gravitas\/([^/]+)(?:\/(.*))?$/, (_, pkg, rest) => 'packages/' + pkg + '/src/' + (rest || 'index'))
  if (stem === specifier && !specifier.startsWith('.')) return
  const base = stem.replace(/\.[jt]sx?$/, '')
  return [stem,...['.ts','.tsx','.js','.jsx','/index.ts','/index.tsx','/index.js'].map(ext => base + ext)].find(p => files.has(p))
}

// 比较边，不以历史环的数量抵消新增的环。只对新增边查找返回路径。
export function regressions(current: Map<string,string>, beforeChanged: Map<string,string | undefined>, priorExports = sharedExports) {
  const before = new Map(current)
  for (const [p,text] of beforeChanged) {
    if (text === undefined) before.delete(p)
    else before.set(p,text)
  }
  const problems: string[] = []
  function debt(path: string, source: string) {
    const tree = tsCompiler.createSourceFile(path,source,tsCompiler.ScriptTarget.Latest)
    const ignored = new Set<number>()
    let empty = 0, exclusive = 0
    function visit(node: tsCompiler.Node) {
      if (tsCompiler.isCatchClause(node) && !node.block.statements.length && !node.block.getText(tree).slice(1,-1).trim()) empty++
      if (tsCompiler.isCallExpression(node) && tsCompiler.isPropertyAccessExpression(node.expression)
        && node.expression.name.text === 'only' && /^(?:it|describe|test)$/.test(node.expression.expression.getText(tree))) exclusive++
      for (const comment of tsCompiler.getLeadingCommentRanges(source,node.pos) ?? []) {
        if (/@ts-(?:ignore|nocheck)\b/.test(source.slice(comment.pos,comment.end))) ignored.add(comment.pos)
      }
      tsCompiler.forEachChild(node,visit)
    }
    visit(tree)
    return [empty,ignored.size,exclusive]
  }
  const oldFiles = new Set(before.keys()), files = new Set(current.keys())
  const edges = new Map<string,Set<string>>()
  const added: [string,string][] = []
  for (const [p,text] of current) {
    const prior = before.get(p)
    if (prior !== text) {
      const counts = debt(p,prior ?? '')
      debt(p,text).forEach((n,i) => {
        if (n > counts[i]!) problems.push(p + ' 新增' + ['空 catch','类型检查屏蔽','独占测试'][i])
      })
    }
    if (!production(p)) continue
    const deps = imports(p,text)
    const previous = prior === text ? deps : prior ? imports(p,prior) : []
    const old = new Set(previous.map(s => target(p,s,oldFiles,priorExports)))
    const next = new Set<string>()
    for (const dep of deps) {
      const to = target(p,dep,files,sharedExports)
      if (to && !next.has(to)) {
        if (!old.has(to)) added.push([p,to])
        next.add(to)
      }
    }
    edges.set(p,next)
  }
  for (const [from,to] of added) {
    const queue = new Set([to])
    for (const key of queue) {
      if (key === from) {
        problems.push('新增循环依赖 ' + from + ' → ' + to)
        break
      }
      for (const dep of edges.get(key) ?? []) queue.add(dep)
    }
  }
  return problems
}

export function audit(base: string, paths: string[]) {
  const code = (p: string) => production(p) || /\.(test|spec)\.[jt]sx?$/.test(p)
  const previous = new Set(git('ls-tree','-r','--name-only','-z',base).split('\0'))
  const before = new Map<string,string | undefined>()
  for (const p of paths.filter(code)) before.set(p,previous.has(p) ? git('show',base + ':' + p) : undefined)
  const files = new Map<string,string>()
  for (const p of git('ls-files','-z').split('\0').filter(code)) files.set(p,readFileSync(p,'utf8'))
  const problems = regressions(files,before,JSON.parse(git('show',base+':'+sharedManifest)).exports)
  if (problems.length) throw Error(problems.join('\n'))
}

interface Boot { version: string; electron: string; hash: string; restart: boolean; checks: string[] }

const qaScript = 'scripts/stable-qa/ar.mjs'
const migration = 'docs/plans/gravitas-2/Gravitas-2.0-Migration.md'
const buildInputs = ['apps', 'packages', 'scripts', 'bun.lock', 'package.json', migration]
const historical = 'docs/plans/gravitas-2/qa-ar/AR28.jsonl'
const parseBoots = (raw: string): Boot[] => raw.trim().split('\n').map(line => JSON.parse(line))

// 只解析检查名称，不执行测试入口。新增的动态命名必须先显式定义判据。
export function checkNames(source: string, restart: boolean) {
  const names = new Set<string>()
  const tree = tsCompiler.createSourceFile(qaScript,source,tsCompiler.ScriptTarget.Latest)
  function visit(node: tsCompiler.Node) {
    if (tsCompiler.isCallExpression(node) && node.expression.getText(tree) === 'checks.push') {
      for (const arg of node.arguments) {
        const value = tsCompiler.isConditionalExpression(arg) && arg.condition.getText(tree) === 'restart'
          ? (restart ? arg.whenTrue : arg.whenFalse) : arg
        if (!tsCompiler.isStringLiteral(value) || !value.text || names.has(value.text)) throw Error('检查名必须是唯一字面量')
        names.add(value.text)
      }
    }
    tsCompiler.forEachChild(node,visit)
  }
  visit(tree)
  if (!names.size) throw Error('缺少隔离检查定义')
  return names
}

export function validateBoots(rows: Boot[], version: string, baseline: Boot[], hash: string, sources: string[]) {
  if (rows.length !== 2 || baseline.length !== 2 || !sources.length) throw Error('需要首启及重开两份回执与检查定义')
  for (const [i,row] of rows.entries()) {
    const required = new Set(baseline[i]!.checks)
    for (const src of sources) for (const name of checkNames(src, i === 1)) required.add(name)
    if (row.version !== version || !row.electron || row.electron !== rows[0]!.electron || row.restart !== (i === 1)
      || !/^[a-f0-9]{64}$/.test(hash) || row.hash !== hash
      || !Array.isArray(row.checks) || row.checks.some(name => typeof name !== 'string' || !name.trim())
      || row.checks.length !== new Set(row.checks).size
      || ![...required].every(name => row.checks.includes(name))) throw Error('隔离包实物、版本、顺序或必需检查不符')
  }
}

export function selectReceipt(paths: string[]) {
  const receipts = paths.filter(p=>/^docs\/plans\/gravitas-2\/qa-ar\/AR[^/]+\.jsonl$/.test(p))
  const needs = paths.some(p=>production(p) || p === qaScript || p === 'scripts/verify-promotion.ts'
    || p === 'scripts/verify-impact.ts' || p === 'scripts/stable-qa/build.sh' || p === migration || p === 'bun.lock' || p === 'package.json'
    || /^(apps|packages)\/[^/]+\/package\.json$/.test(p))
  if ((needs || receipts.length) && receipts.length !== 1) throw Error('候选须有一份新的隔离回执')
  return receipts[0]
}

function checkPackage(base: string, paths: string[]) {
  const file = selectReceipt(paths)
  if (!file) return
  if (git('ls-tree','--name-only',base,'--',file)) throw Error('历史回执禁止改写')
  const qa = process.env.GRAVITAS_AR_QA_DIR
  if (!qa || !/^\/tmp\/gravitas-accept\.[A-Za-z0-9]{8}$/.test(qa)) throw Error('须指定本轮 GRAVITAS_AR_QA_DIR')
  const content = (name: string) => readFileSync(join(qa,name),'utf8')
  const raw = readFileSync(file,'utf8')
  const app = join(process.cwd(),'apps/electron/out-stable-qa/accept-'+qa.split('.').at(-1),'mac-arm64/Gravitas Stable QA.app')
  if (content('base').trim() !== base || content('app').trim() !== app || content('status').trim() !== 'PASS\nPASS'
    || content('migration.md') !== readFileSync(migration,'utf8')
    || content('events.jsonl') !== raw || content('reference.html') !== readFileSync(qaScript,'utf8')) throw Error('本轮构建或实测回执不匹配')
  const diff = spawnSync('git',['diff','--binary',base,'HEAD','--',...buildInputs],{maxBuffer:64*1024*1024})
  if (diff.status !== 0 || createHash('sha256').update(diff.stdout).digest('hex') !== content('changes').split(/\s/)[0]) throw Error('打包后候选内容已变更')
  const hash = createHash('sha256').update(readFileSync(join(app,'Contents/Resources/app.asar'))).digest('hex')
  if (content('fingerprints').split(/\s/)[0] !== hash) throw Error('构建指纹与实物不符')
  const version = JSON.parse(readFileSync('apps/electron/package.json','utf8')).version
  validateBoots(parseBoots(raw),version,parseBoots(git('show',base+':'+historical)),hash,
    [git('show',base+':'+qaScript),readFileSync(qaScript,'utf8')])
}

if (import.meta.main) {
  const [base,main,manifest,...options] = process.argv.slice(2)
  if (!base || !/^[a-f0-9]{40}$/.test(base) || !main || !manifest || !['','--check-only','--promote-local --push'].includes(options.join(' '))) {
    throw Error('参数为基线 SHA、main 工作树、逐文件验证清单，默认仅验证，明确合入时追加 --promote-local --push')
  }
  const head = git('rev-parse','HEAD')
  function stable() {
    if (git('status','--porcelain') || git('rev-parse','HEAD') !== head || git('rev-parse','HEAD^') !== base
      || git('-C',main!,'rev-parse','HEAD') !== base || git('-C',main!,'status','--porcelain')) throw Error('基线变化或工作树不干净')
  }
  stable()
  const paths = git('diff','--no-renames','--name-only','-z',base,'HEAD').split('\0').filter(Boolean)
  const rules: Record<string,Requirement[]> = JSON.parse(readFileSync(manifest,'utf8'))
  for (const p of paths.filter(p => !/\.mdx?$/.test(p))) {
    if (!Object.hasOwn(rules,p) || !rules[p]?.length) throw Error('没有关联必需测试 ' + p)
    for (const {file,names} of rules[p]!) {
      if (normalize(file) !== file || !git('ls-files','--error-unmatch','--',file) || !names.length
        || names.some(name => typeof name !== 'string' || !name.trim())) throw Error('缺少有效测试或必需名称 ' + p)
    }
  }
  checkPackage(base,paths)
  audit(base,paths)
  const report = verify(paths,rules)
  console.log(JSON.stringify({base,head,...report}))
  if (!['docs','passed'].includes(report.state) || report.checks.some(c => c.skipped)) throw Error('未满足本次必需检查')
  stable()
  if (options.join(' ') === '--promote-local --push') {
    if (git('ls-remote','origin','refs/heads/main').split(/\s/)[0] !== base) throw Error('远端 main 已变化')
    checkPackage(base,paths)
    const args = ['--base',base,'--main-worktree',main,'--promote-local','--push','--json',
      ...report.checks.flatMap(c => ['--test',c.file])]
    const child = spawnSync('gravitas-verify',args,{stdio:'inherit'})
    process.exitCode = child.status ?? 1
  }
}

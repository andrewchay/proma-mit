import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { buildSync } from 'esbuild'
import { roomKey } from './workspace-room'
import type { WorkspaceSession } from '@gravitas/shared'

const root = mkdtempSync(join(tmpdir(),'workspace-crash-'))
const childPath = join(root, 'crash-child.cjs')
afterAll(() => rmSync(root,{force:true,recursive:true}))
const id = roomKey({workspaceId:'local',projectId:'dashboard'})
const electron = process.env.GRAVITAS_ROOM_TEST_ELECTRON
const runtime = electron || process.execPath
const env = {...process.env, ...(electron && {ELECTRON_RUN_AS_NODE:'1'})}

// 与父进程分离。在模型已收到两份请求、或网页已收到一次派发时留下外部回执，永不返回给协同服务。
buildSync({
  stdin: {loader:'ts',resolveDir:import.meta.dir,contents:`
    import {appendFileSync,writeFileSync} from 'node:fs'
    import {join} from 'node:path'
    import {RoomService} from './workspace-room-service'
    import {WorkspaceRoomStore} from './workspace-room'
    const [root,id,phase] = process.argv.slice(2)
    const store = new WorkspaceRoomStore(root)
    const service = new RoomService(store)
    const record = message => appendFileSync(join(root,'external'), message+'\\n')
    const wait = () => {
      writeFileSync(join(root,'ready'),'yes')
      setInterval(()=>{},1000)
      return new Promise(()=>{})
    }
    const access = {id,sessionId:'browser',target:()=> 'page-version',sources:()=>[
      {id:'s',sourceId:'page',text:'43/67',location:'第一段',version:'1',title:'留存',capturedAt:10,gaps:[],filters:['月份：十月']}
    ], provider:()=>({destination:'local',fingerprint:'v1',run:async agent=>{
      record(agent)
      if(phase==='model' && agent==='reviewer') return wait()
      return JSON.stringify({message:'分母不同',citations:[1],filter:{label:'月份',value:'十一月'}})
    }})}
    async function run() {
      if (phase==='read') {
        const {room} = service.request(access,{kind:'read'})
        if(room.operations.length) {
          let denied = false
          try {
            await service.approve(id,room.revision,room.operations[0].id,'page-version',async()=>{
              record('duplicate')
              return 'verified'
            })
          } catch {denied=true}
          if(!denied) throw new Error('旧申请被再次派发')
        }
        console.log(JSON.stringify(room))
        return
      }
      service.request(access,{kind:'permission',agent:'analyst',allow:true,revision:0,modelId:'m',channelId:'c'})
      const {preview} = service.request(access,{kind:'preview',revision:1,ask:{audience:'independent',question:'分析',snapshotId:'s',channelId:'c',modelId:'m'}})
      service.request(access,{kind:'submit',revision:1,token:preview.token})
      if (phase==='model') return
      await new Promise(resolve=>setImmediate(resolve))
      const room = store.read(id)
      if (phase==='pending') return wait()
      await service.approve(id,room.revision,room.operations[0].id,'page-version',()=>{
        record('change')
        return wait()
      })
    }
    run().catch(e=>{console.error(e);process.exit(1)})
  `},
  bundle:true,platform:'node',format:'cjs',outfile:childPath,
})

for (const phase of ['model','pending','dispatched']) {
  test('协同进程强杀两次重开不重发 · ' + phase, async () => {
    const profile = mkdtempSync(join(root,'isolated-'))
    const child = spawn(runtime,[childPath,profile,id,phase],{env,stdio:['ignore','ignore','inherit']})
    const exited = new Promise(resolve=>child.once('exit',(_code,signal)=>resolve(signal)))
    const marker = join(profile,'ready')
    try {
      const end = Date.now()+9000
      while (!existsSync(marker) && child.exitCode === null && Date.now()<end) await Bun.sleep(15)
      expect(existsSync(marker)).toBe(true)
    } finally { child.kill('SIGKILL') }
    expect(await exited).toBe('SIGKILL')
    function reopen():WorkspaceSession {
      const proc = spawnSync(runtime,[childPath,profile,id,'read'],{env,encoding:'utf8',timeout:8000})
      if (proc.status !== 0) throw new Error(proc.stderr)
      return JSON.parse(proc.stdout.trim().split('\n').at(-1)!)
    }
    const room = reopen()
    expect(reopen()).toEqual(room)
    expect(room.members).toEqual(['user','analyst','reviewer'])
    expect(room.rounds).toHaveLength(1)
    expect(room.evidence[0]?.text).toBe('43/67')
    expect(room.filterGrants).toBeUndefined()
    expect(room.rounds[0]!.replies[1]!.state).toBe(phase==='model' ? 'interrupted' : 'done')
    if (phase!=='model') expect(room.operations[0]!.state).toBe(phase==='pending' ? 'cancelled' : 'unknown')
    expect(readFileSync(join(profile,'external'),'utf8')).toBe('analyst\nreviewer\n' + (phase==='dispatched' ? 'change\n' : ''))
  },30000)
}

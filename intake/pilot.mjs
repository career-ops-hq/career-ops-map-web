// Local only. One intake may stage the next sealed supplement at a time.
// The serving worker does not open it. Its supervisor warms a fresh process,
// tests real employer results, then passes the same TCP listener to it.
import {openBoardPolicy} from './registry-snapshot.mjs'
import {isWorker} from 'node:cluster'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {execFile} from 'node:child_process'
import {rmSync} from 'node:fs'
import {reuseMenu} from './commute.mjs'
import {promisify} from 'node:util'
import {registryReader} from './reader.mjs'
import {admittedReadings} from './handoff.mjs'
import {recheckPolicy} from './consumer.mjs'
import {localMcp} from './mcp.mjs'
import {makeSnapshot} from './snapshot.mjs'

const run=promisify(execFile)
const menuTool=fileURLToPath(new URL('../experiments/terrain/build/commute-menu.mjs',import.meta.url))

export async function pilot({env,base,map,directory,cooldowns}){
  if(!isWorker||!process.send||env.MAP_SITE_ORIGIN||env.MAP_API_ORIGIN||env.VERCEL||
    env.MAP_BUNDLE_FILE||env.MAP_INTAKE_SUPERVISED!=='1'||directory.digest!==map.digest)
    throw Error('Start the private intake preview on a matching, closed base')
  const root=resolve(env.MAP_INTAKE_DIR,'editions')
  const max=Number(env.MAP_INTAKE_TRIAL_MAX)
  if(!Number.isSafeInteger(max)||max<1||max>25)throw Error('Use 1–25 trial employers')
  const eligibility=await openBoardPolicy(env)
  // Recheck the whole layer on every hot handover, including a restart
  // on a previously verified private edition.
  if(base.supplement){
    const readings=await admittedReadings(base.supplement,env.MAP_REGISTRY_ROOT)
    await recheckPolicy(env.MAP_REGISTRY_ROOT,readings,base.supplement,eligibility)
  }
  const [read,verify]=await Promise.all([registryReader(env.MAP_REGISTRY_ROOT,{systems:env.MAP_INTAKE_ATS,cooldowns,eligibility}),localMcp(env.MAP_REGISTRY_ROOT)])
  return {
    profile:read.profile,handles:read.handles,assertCurrent:eligibility.assertCurrent,
    // Preserve a submitted website for later review if the automatic
    // path is not available for its provider or this private edition.
    atCapacity:()=>(base.manifest.intake?.sources.length||0)>=max,
    async read(board,candidate,options){
      if((base.manifest.intake?.sources.length||0)>=max)return null
      const result=await read(board,candidate,options)
      // Refuse to spend or stage if the registry's actual MCP implementation
      // cannot serve exactly the public cards we are about to add.
      if(result?.cards.length){
        await verify(result,options.signal)
        eligibility.assertCurrent()
      }
      return result
    },
    async stage(reading,signal){
      await eligibility.requireCandidates([reading],signal)
      const next=await makeSnapshot({root,base,reading,signal})
      if(env.MAP_COMMUTE_MENU){
        if(reuseMenu({base,next,version:map.version,file:env.MAP_COMMUTE_MENU,names:env.MAP_INTAKE_MENU_NAMES}))
          return next.id
        const output=join(root,next.id,'menu.json')
        // A new city may enable a departure. Rebuild with the official
        // tool and pass only the validated offline data paths.
        rmSync(output,{force:true})
        const vars={PATH:env.PATH,MAP_EDITION:next.id,MAP_PRIVATE_EDITION_ROOT:root}
        for(const key of ['MAP_CONTEXT_DIR','MAP_WORLD_DIR','MAP_ORIGIN_DRIVES','MAP_DRIVE_TIMES'])
          if(env[key])vars[key]=env[key]
        const args=[menuTool,output]
        if(env.MAP_INTAKE_MENU_NAMES)args.push(env.MAP_INTAKE_MENU_NAMES)
        await run(process.execPath,args,{env:vars,signal,timeout:30000})
      }
      return next.id
    },
    refresh(signal){return this.activate(base.id,signal,true)},
    activate(id,signal,refresh=false){
      eligibility.assertCurrent()
      return new Promise((ok,fail)=>{
        const done=e=>{
          process.off('message',receive)
          signal.removeEventListener('abort',cancel)
          e?fail(e):ok()
        }
        const cancel=()=>done(Error('Map launch cancelled'))
        const receive=msg=>{
          if(msg?.intake===id)done(msg.activated?null:Error('Map launch failed'))
        }
        signal.throwIfAborted()
        process.on('message',receive)
        signal.addEventListener('abort',cancel,{once:true})
        process.send({candidate:id,refresh},e=>{if(e)done(e)})
      })
    }
  }
}

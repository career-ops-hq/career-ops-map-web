// A private rolling preview. Keep the current Map serving existing visitors
// until its successor has loaded the full index and found the new postings.
// No HTTP endpoint can select a directory, start a process or activate an id.
import cluster from 'node:cluster'
import {execFile} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {previewAddress} from '../preview-address.mjs'
import {lockPublisher} from './publisher-lock.mjs'
import {previewMenu} from './commute.mjs'
import {atomic} from '../artifacts.mjs'
import {edition} from '../map-edition.mjs'

const env=process.env
const port=Number(process.argv[2])
const tailscale=process.argv[3]==='--tailscale'
if(!env.MAP_INTAKE_DIR||!env.MAP_INTAKE_TRIAL_MAX||env.VERCEL||env.AWS_LAMBDA_FUNCTION_NAME||
   env.MAP_SITE_ORIGIN||env.MAP_API_ORIGIN||env.MAP_BUNDLE_FILE||!Number.isInteger(port)||port<1024||port>65535)
  throw Error('Use a private local checkout, a base edition and a dedicated preview port')
const {listen,name}=await previewAddress(port,tailscale)
const dir=resolve(env.MAP_INTAKE_DIR)
const root=join(dir,'editions')
const pointer=join(dir,'trial.json')
const base=env.MAP_EDITION

if(cluster.isPrimary){
  process.umask(0o077)
  if(env.MAP_PRIVATE_EDITION_ROOT||!edition(base).manifest)throw Error('Use an installed, closed map as the base')
  process.once('exit',lockPublisher(dir))
  // This directory is never shared across launches or base catalogs. A new
  // launch always evaluates the approved profiles and artwork from scratch.
  const session=mkdtempSync(join(dir,'.session-'))
  process.once('exit',()=>rmSync(session,{recursive:true,force:true}))
  cluster.setupPrimary({args:[...process.argv.slice(2),'--in-process']})
  let current,warming,stopping=false
  // Each committed supplement contains all its pending cards. Prepare the
  // shared handoff outside the request process, even if the submitting
  // browser closed. A failure never takes down the serving map. A newer
  // cumulative revision supersedes a queued retry of an older revision.
  let exporting,retry,attempts=0
  function deliver(){
    if(stopping||exporting||!current||current.id===base)return
    clearTimeout(retry)
    const id=current.id
    const script=fileURLToPath(new URL('./handoff.mjs',import.meta.url))
    exporting=execFile(process.execPath,[script],{
      timeout:120000,
      env:{PATH:env.PATH,MAP_INTAKE_DIR:dir,MAP_REGISTRY_ROOT:env.MAP_REGISTRY_ROOT}
    },error=>{
      exporting=null
      if(stopping)return
      if(id!==current.id)return deliver()
      if(!error){
        attempts=0
        console.log('Private handoff ready',id)
      }else{
        console.error('Handoff pending for '+id+'. Run node intake/handoff.mjs to inspect.')
        if(++attempts<=3)retry=setTimeout(deliver,5000*attempts).unref()
      }
    })
  }
  function stop(){
    stopping=true
    clearTimeout(retry)
    exporting?.kill('SIGTERM')
    for(const child of Object.values(cluster.workers))child?.kill('SIGTERM')
  }
  process.once('SIGINT',stop)
  process.once('SIGTERM',stop)

  function prepare(id,refresh=false){
    if(warming||stopping)return
    if(refresh&&(id!==current?.id||id===base))throw Error('Refresh requires the active supplement')
    const next={MAP_INTAKE_SUPERVISED:'1',MAP_INTAKE_SESSION:session,MAP_EDITION:id,
      // Limit an operator-requested repair to the first worker of this run.
      MAP_INTAKE_RECHECK_LOGOS:current?'0':env.MAP_INTAKE_RECHECK_LOGOS||'0'}
    if(id!==base){
      const privateEdition=edition(id,root+'/')
      const trial=privateEdition.manifest.intake
      if(!trial||trial.base!==base||current&&!refresh&&trial.previous!==current.id)throw Error('Unrelated trial edition')
      next.MAP_PRIVATE_EDITION_ROOT=root
      if(env.MAP_COMMUTE_MENU)next.MAP_COMMUTE_MENU=previewMenu(env.MAP_COMMUTE_MENU,privateEdition)
    }
    const child=cluster.fork(next)
    warming=child
    // A broken candidate can never displace the serving edition.
    const timer=setTimeout(()=>child.kill('SIGTERM'),180000).unref()
    child.once('listening',()=>{
      clearTimeout(timer)
      const previous=current
      if(id!==base&&!refresh)atomic(pointer,JSON.stringify({id,base}))
      current={id,child}
      warming=null
      child.send({serving:id})
      // Artwork completed after publication. Only the presentation and
      // its asset hashes change, so do not republish or re-issue a batch.
      if(!refresh){
        attempts=0
        deliver()
      }
      console.log('Private Map ready',id,'http://'+(tailscale?name:listen)+':'+port+'/map')
      if(previous){
        previous.child.send({intake:id,activated:true})
        previous.child.disconnect()
        setTimeout(()=>{if(!previous.child.isDead())previous.child.kill('SIGTERM')},10000).unref()
      }
    })
    child.on('message',message=>{
      if(current?.child!==child||!message?.candidate||warming)return
      try{prepare(message.candidate,message.refresh===true)}
      catch{child.send({intake:message.candidate,activated:false})}
    })
    child.once('exit',()=>{
      clearTimeout(timer)
      if(stopping)return
      if(warming===child){
        warming=null
        if(current){
          console.error('New edition failed. The previous map remains available.')
          current.child.send({intake:id,activated:false})
          return
        }
      }else if(current?.child!==child)return
      process.exitCode=1
      stop()
    })
  }
  // Refuse to hide community postings by accidentally starting on a
  // different closed edition. Reconcile under the same writer lock first.
  const prior=existsSync(pointer)?JSON.parse(readFileSync(pointer)):null
  if(prior&&prior.base!==base)throw Error('Consolidate the previous community edition before starting a new base')
  if(prior?.base===base&&prior.id!==base&&env.MAP_INTAKE_RECHECK_LOGOS==='1'){
    // Rebuild profiles only after the optional artwork pass completes.
    // An unavailable board or delivery must never take down the Map.
    try{
      const {refreshArtwork}=await import('./refresh-artwork.mjs')
      console.log('Private company artwork',await refreshArtwork())
    }catch{console.error('Artwork refresh unavailable. Keeping existing assets.')}
    env.MAP_INTAKE_RECHECK_LOGOS='0'
  }
  prepare(prior?.base===base?prior.id:base)
}else{
  const {createMapServer}=await import('../server.mjs')
  const server=createMapServer()
  server.listen(port,listen)
  process.once('disconnect',()=>process.exit(0))
}

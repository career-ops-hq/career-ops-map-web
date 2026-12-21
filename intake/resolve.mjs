// Private operator action for an existing lead. It never writes to the
// registry or publishes a job. A worker must independently verify each
// proposed board using the same rules as an ordinary submission.
import {existsSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import address from '../public/intake.js'
import {registry} from './registry.mjs'
import {openInbox,revisitUnsupported} from './store.mjs'
import {boardPolicy,supportedBoards} from './board-work.mjs'

// The committed SQLite row is the authority. This file only wakes the
// process if it is running. Nothing in it identifies a website or ticket.
function wake(directory){
  try{writeFileSync(join(directory,'.intake-wake'),'1',{mode:0o600});return true}
  catch{return false}
}

export function resolvePlatform({directory,core,ats,systems,limit=0}){
  if(!directory||!existsSync(join(directory,'inbox.sqlite')))throw Error('Missing private company inbox')
  if(!supportedBoards.includes(ats))throw Error('Unknown or unsupported reader')
  const route=boardPolicy(systems)
  const result=revisitUnsupported(directory,{ats,limit,accept:(url,board)=>{
    if(address.boardAddress(url)!==url||core.recognize(board)!==board)return false
    const direct=core.recognize(url),candidate=core.candidate(board)
    return (!direct||direct===board)&&candidate?.ats===ats&&!!route(board,candidate)
  }})
  if(result.queued)result.notify=wake(directory)
  return result
}

export function resolveLead({directory,core,website,board}){
  if(!directory||!existsSync(join(directory,'inbox.sqlite')))throw Error('Missing private company inbox')
  const url=typeof website==='string'&&address.boardAddress(website)
  if(!url||url!==website)throw Error('Use the exact clean website from intake:review')
  let accepted=null
  if(board!==undefined){
    const direct=core.recognize(url)
    accepted=core.recognize(board)
    if(!accepted||accepted!==board||!core.candidate(accepted)||direct&&direct!==accepted)
      throw Error('Expected a canonical registry board for this website')
  }
  const store=openInbox(directory)
  try{
    if(!store.revisit(url,accepted))throw Error('Only a pending review or paused check can be retried')
  }finally{store.close()}
  return {queued:true,notify:wake(directory)}
}

if(import.meta.main){
  process.umask(0o077)
  const env=process.env
  if(env.MAP_SITE_ORIGIN||env.MAP_API_ORIGIN||env.VERCEL||env.AWS_LAMBDA_FUNCTION_NAME)throw Error('Private publisher required')
  const args=process.argv.slice(2)
  const core=await registry(env.MAP_REGISTRY_ROOT)
  const directory=env.MAP_INTAKE_DIR
  if(args[0]==='--ats'){
    if(args.length!==2&&!(args.length===4&&args[2]==='--queue'&&/^[1-9][0-9]?$/.test(args[3])))
      throw Error('Usage: node intake/resolve.mjs --ats PROVIDER [--queue 1..25]')
    const plan=resolvePlatform({directory,core,ats:args[1],systems:env.MAP_INTAKE_ATS,limit:Number(args[3]||0)})
    console.log(JSON.stringify(plan))
  }else{
    if(args.length<1||args.length>2)throw Error('Usage: node intake/resolve.mjs WEBSITE [BOARD]')
    const result=resolveLead({directory,core,website:args[0],board:args[1]})
    console.log(result.notify?'Check queued.':'Check queued. Restart the private publisher to resume.')
  }
}

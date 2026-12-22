import {isProxy} from 'node:util/types'

const lastIndex=9
const readReasons=new Set(['preflight','no_response','non_200','cut','body_error','no_text','parse','shape','count','over_200'])
const walkEnds=new Set(['refused','paused','invalid_page','end_of_list','no_progress','at_page_cap'])
const trimReasons=new Set(['capture_full'])
const writeReasons=new Set(['malformed_encoding','malformed_json','duplicate_member','shape'])

// The reader supplies local data properties. Even descriptor lookup on a
// proxy could run user code. Treat an accessor as unavailable.
function field(object,key){
  if(object==null||isProxy(object))return
  const descriptor=Object.getOwnPropertyDescriptor(object,key)
  if(descriptor&&Object.hasOwn(descriptor,'value'))return descriptor.value
}

/** Call only on the two invalid_page exits of walkPages, after checking
 * protection and pause. Reuse completeText, parseAdpJson and listRows
 * results as-is. Body decoding errors need not be network errors and a
 * null response says nothing about dispatch or a timeout. */
export function readFault(allowed,response,text,data,rows){
  if(!allowed)return 'preflight'
  if(!response)return 'no_response'
  if(field(response,'status')!==200)return 'non_200'
  if(field(response,'cut')===true)return 'cut'
  if(field(response,'bodyError')===true)return 'body_error'
  if(typeof text!=='string')return 'no_text'
  if(data===null&&!/^[\t\n\r ]*null[\t\n\r ]*$/.test(text))return 'parse'
  const list=field(data,'jobRequisitions')
  if(isProxy(list)||!Array.isArray(list))return 'shape'
  // On this path listRows either rejected count or returned over 200 rows.
  // Rechecking with the writer's stricter safe-integer rule would conflate them.
  return rows?'over_200':'count'
}

function point(pair,reasons){
  if(isProxy(pair)||!Array.isArray(pair)||pair.length!==2||Reflect.ownKeys(pair).length!==3)return null
  const index=field(pair,0),reason=field(pair,1)
  if(!Number.isInteger(index)||index<0||index>lastIndex||!reasons.has(reason))return null
  return {page:index+1,reason}
}

/** Project one plain private slot with optional own data fields. read, trim
 * and rejected are [0..9,code] pairs. Each becomes a fresh {page,reason}
 * record (pages 1..10). trim locates the first dropped page. walk is the
 * original reader end, stopped is an independent boolean and sentMoved
 * (0/1/null) only describes the send counter. Missing evidence stays null.
 *
 * stage/reason/page summarize protection, write, capture, read or walk in
 * that order. Protection includes a pause, which need not be permanent.
 * The primary page is null without a selected pair. malformed flags
 * invalid or extra fields and impossible page order. Valid signals remain
 * visible, with protection or {stage:null,reason:'malformed'} primary.
 * Return null for no observation. No result grants permission to contact,
 * retry, publish or withdraw. Never pass the slot itself to a logger. */
export function adpDiagnostic(slot){
  if(slot==null)return null
  const signals={read:null,sentMoved:null,walk:null,trim:null,rejected:null,stopped:null}
  let malformed=typeof slot!=='object'||isProxy(slot)||Array.isArray(slot)
  if(!malformed){
    const proto=Object.getPrototypeOf(slot)
    malformed=(proto!==null&&proto!==Object.prototype)||
      Reflect.ownKeys(slot).some(key=>!Object.hasOwn(signals,key))
    // Unknown keys invalidate the slot without inspecting their values.
    for(const key of Object.keys(signals)){
      if(!Object.hasOwn(slot,key))continue
      const value=field(slot,key)
      if(key==='sentMoved'&&value===null)continue
      if(key==='read')signals.read=point(value,readReasons)
      else if(key==='trim')signals.trim=point(value,trimReasons)
      else if(key==='rejected')signals.rejected=point(value,writeReasons)
      else if(key==='walk'&&walkEnds.has(value))signals.walk=value
      else if(key==='stopped'&&typeof value==='boolean')signals.stopped=value
      else if(key==='sentMoved'&&(value===0||value===1))signals.sentMoved=value
      if(signals[key]===null)malformed=true
    }
  }

  const {read,sentMoved,walk,trim,rejected,stopped}=signals
  // Only saved pages can reach the writer, and only pages accepted by
  // the reader can be trimmed. Each successive cut precedes the last.
  let previous=0
  for(const signal of [rejected,trim,read]){
    if(!signal)continue
    if(signal.page<=previous)malformed=true
    previous=signal.page
  }
  const report=(stage,reason,page=null)=>({stage,reason,page,...signals,malformed})
  if(stopped)return report('protection','stopped')
  if(walk==='refused'||walk==='paused')return report('protection',walk)
  if(malformed)return report(null,'malformed')
  if(rejected)return report('write',rejected.reason,rejected.page)
  if(trim)return report('capture',trim.reason,trim.page)
  if(read)return report('read',read.reason,read.page)
  if(walk)return report('walk',walk)
  return sentMoved===null?null:report(null,null)
}

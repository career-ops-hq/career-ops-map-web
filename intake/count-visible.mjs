import {isPromise,isProxy} from 'node:util/types'
import {rangeProof,validRangeProof} from './range-proof.mjs'

const tail=`SELECT seq FROM postings NOT INDEXED
  WHERE seq > CAST(? AS INTEGER) AND seq <= CAST(? AS INTEGER)
  ORDER BY seq LIMIT 1`
const check=ok=>{if(!ok)throw Error()}

function field(object,key){
  const entry=Object.getOwnPropertyDescriptor(object,key)
  check(entry&&Object.hasOwn(entry,'value'))
  return entry.value
}

function statement({sql,params}){
  return Object.freeze({sql,params:Object.freeze(params)})
}

// Materialize the entire candidate before any guard can yield or change it.
// Only the final seek can establish that no unplanned window remains.
function prepare({version,ceiling,firsts}){
  check(typeof version==='string'&&/^[a-f0-9]{64}$/.test(version)&&
    Number.isSafeInteger(ceiling)&&ceiling>0&&!isProxy(firsts)&&Array.isArray(firsts))
  const steps=[]
  let after=0
  for(let i=0;i<firsts.length;i++){
    const first=field(firsts,i)
    check(Number.isSafeInteger(first)&&first>after&&first<=ceiling)
    const end=first+Math.min(49_999,ceiling-first)
    const range=Object.freeze({after,first,end,ceiling,version})
    steps.push({range,query:statement(rangeProof(range))})
    after=end
  }
  steps.push({range:null,query:statement({sql:tail,params:[after,ceiling]})})
  return steps
}

function failure(reply){
  check(reply&&typeof reply==='object'&&!isProxy(reply)&&!Array.isArray(reply))
  const kind=field(reply,'kind')
  if(kind==='ok')return null
  check(kind==='overloaded'||kind==='unknown'||kind==='tooMany')
  const hasDelay=Object.hasOwn(reply,'retryAfterMs')
  check(Reflect.ownKeys(reply).length===(hasDelay?2:1))
  const retryAfterMs=hasDelay?field(reply,'retryAfterMs'):undefined
  check(retryAfterMs==null||Number.isFinite(retryAfterMs)&&retryAfterMs>=0)
  return {kind,retryAfterMs}
}

function verify(reply,range){
  check(Reflect.ownKeys(reply).length===4&&field(reply,'primary')===true)
  const duration=field(reply,'duration'),results=field(reply,'results')
  check(duration===null||Number.isFinite(duration)&&duration>=0)
  check(!isProxy(results)&&Array.isArray(results)&&results.length===(range?1:0)&&
    Reflect.ownKeys(results).length===results.length+1)
  const n=range?validRangeProof(field(results,0),range):0
  check(n!==null)
  return {n,duration}
}

async function read({query,range},{live,beforeRequest,send,sleep,onFailure}){
  let pending=null
  try{
    for(let retries=0;;retries++){
      if(!live()||await beforeRequest()!==true||!live())return null
      // An interrupted send has an unknown outcome. Keep pressure visible
      // to the owner even when time or the writer turn runs out on a retry.
      let reply
      try{
        reply=await send(query)
        pending=failure(reply)
      }catch{
        pending={kind:'unknown'}
      }
      if(!live())return null
      if(!pending)return {...verify(reply,range),retries}
      if(pending.kind!=='overloaded'||retries===3)return null
      await sleep(10_000)
    }
  }finally{
    if(pending)await onFailure(pending.kind,pending.retryAfterMs)
  }
}

// The owner supplies a stable primary, the writer guard and the request
// budget. Nothing is published here, including on an incomplete traversal.
export async function countVisible(options){
  try{
    check(options&&typeof options==='object'&&!isProxy(options)&&!Array.isArray(options))
    const [version,ceiling,firsts,deadline,now,beforeRequest,send,sleep,pauseMs,onFailure]=
      ['version','ceiling','firsts','deadline','now','beforeRequest','send','sleep','pauseMs','onFailure']
        .map(key=>field(options,key))
    check(Number.isFinite(deadline)&&deadline>0&&
      [now,beforeRequest,send,sleep,pauseMs,onFailure].every(fn=>typeof fn==='function'))
    const steps=prepare({version,ceiling,firsts})
    let last=0
    function live(){
      const time=now()
      // The clock must be synchronous right up to send. A rejected promise
      // from a misconfigured clock must not escape as an unhandled rejection.
      if(isPromise(time)){
        time.catch(()=>{})
        return false
      }
      if(!Number.isFinite(time)||time<last||time>=deadline)return false
      last=time
      return true
    }
    const controls={live,beforeRequest,send,sleep,onFailure}
    let listed=0,retries=0,longestMs=null
    for(const step of steps){
      const result=await read(step,controls)
      if(!result)return null
      const {n,duration}=result
      if(duration!==null&&(longestMs===null||duration>longestMs))longestMs=duration
      retries+=result.retries
      if(step.range){
        // Disjoint windows bound the sum by the safe integer ceiling.
        listed+=n
        const pause=await pauseMs(duration)
        check(Number.isFinite(pause)&&pause>0)
        await sleep(pause)
      }
    }
    return live()?{listed,retries,longestMs}:null
  }catch{return null}
}

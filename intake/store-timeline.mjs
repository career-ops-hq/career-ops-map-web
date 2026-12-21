import {isProxy} from 'node:util/types'

const allowedPhases=['before','adding','settling','ready']
const allowedOps=['seek','count','other']
const columns=['sent','answered','phase','op','ok','sqlUs']

function check(valid){
  if(!valid)throw TypeError('Invalid store timeline input')
}

// Read projected measurements without invoking getters or filling in missing entries.
function field(object,key){
  const entry=Object.getOwnPropertyDescriptor(object,key)
  check(entry&&Object.hasOwn(entry,'value'))
  return entry.value
}

function fields(row,names){
  check(row!==null&&typeof row==='object'&&!isProxy(row)&&!Array.isArray(row))
  return names.map(name=>field(row,name))
}

// Starting with an empty quota window and instantaneous responses, the
// last call's zero-based index determines how many windows must elapse.
function paceFloor(calls,requests,windowMs){
  const ms=calls===0?0:Math.floor((calls-1)/requests)*windowMs
  check(Number.isSafeInteger(ms))
  return ms
}

/**
 * Study one sequential round. Charge each gap to the call about to start.
 * Project only the call count and its floor, preserving every observed wait.
 */
export function studyStoreTimeline(events,limits){
  check(!isProxy(events)&&Array.isArray(events))
  const [requests,windowMs]=fields(limits,['requests','windowMs'])
  check(Number.isSafeInteger(requests)&&requests>0&&Number.isSafeInteger(windowMs)&&windowMs>0)

  const calls=events.length,byPhase=new Map()
  let firstSent,lastAnswer,seekPhase
  let busyMs=0,gapsMs=0,sqlUs=0,unmeasured=0,eligiblePairs=0
  for(let i=0;i<calls;i++){
    const [sent,answered,phase,op,ok,sql]=fields(field(events,i),columns)
    check(Number.isSafeInteger(sent)&&Number.isSafeInteger(answered)&&sent<=answered&&
      (i===0||sent>=lastAnswer))
    check(allowedPhases.includes(phase)&&allowedOps.includes(op)&&typeof ok==='boolean')
    firstSent??=sent
    // Non-overlapping intervals and gaps are all bounded by the full span.
    check(Number.isSafeInteger(answered-firstSent))
    const busy=answered-sent,gap=i===0?0:sent-lastAnswer
    lastAnswer=answered
    busyMs+=busy
    gapsMs+=gap
    if(sql===null)unmeasured++
    else{
      check(Number.isSafeInteger(sql)&&sql>=0&&Number.isSafeInteger(sqlUs+sql))
      sqlUs+=sql
    }

    if(!byPhase.has(phase))byPhase.set(phase,{phase,calls:0,busyMs:0,gapsMs:0,eligiblePairs:0})
    const part=byPhase.get(phase)
    part.calls++
    part.busyMs+=busy
    part.gapsMs+=gap

    // Every call replaces the previous candidate, including retries and failures.
    const eligible=ok&&sql!==null
    if(eligible&&op==='count'&&seekPhase===phase){
      part.eligiblePairs++
      eligiblePairs++
    }
    seekPhase=eligible&&op==='seek'?phase:undefined
  }

  const projectedCalls=calls-eligiblePairs
  return {calls,elapsedMs:busyMs+gapsMs,busyMs,gapsMs,sqlUs,unmeasured,eligiblePairs,projectedCalls,
    paceFloorMs:paceFloor(calls,requests,windowMs),
    projectedPaceFloorMs:paceFloor(projectedCalls,requests,windowMs),phases:[...byPhase.values()]}
}

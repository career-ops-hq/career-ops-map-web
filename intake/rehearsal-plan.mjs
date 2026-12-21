import {isProxy} from 'node:util/types'

const fingerprints=['input','join','map','store','comparison']
const steps=['build','replay','map','store','comparison']
const digest=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)

function invalid(){
  const error=TypeError('Invalid rehearsal input')
  error.stack=error.toString()
  throw error
}

// Accept only exact records of own data properties, without invoking input code.
function record(value,keys,accept){
  if(!value||typeof value!=='object'||isProxy(value)||Array.isArray(value))invalid()
  const proto=Object.getPrototypeOf(value)
  if((proto!==null&&proto!==Object.prototype)||Reflect.ownKeys(value).length!==keys.length)invalid()
  for(const key of keys){
    const field=Object.getOwnPropertyDescriptor(value,key)
    if(!field?.enumerable||!Object.hasOwn(field,'value')||(accept&&!accept(field.value)))invalid()
  }
  return value
}

/** The caller verifies the evidence. A true flag schedules work only. */
export function rehearsalPlan(request){
  const {mode,current,previous}=record(request,['mode','current','previous'])
  if(mode!=='routine'&&mode!=='final')invalid()
  record(current,fingerprints,digest)
  if(previous===null)return {build:true,replay:true,map:true,store:true,comparison:true}

  const {basis,checks}=record(previous,['basis','checks'])
  record(basis,fingerprints,digest)
  record(checks,steps,value=>typeof value==='boolean')

  // Replay proves the join policy across cuts. A failed build also resets it.
  const replay=mode==='final'||basis.join!==current.join||!checks.build||!checks.replay
  const build=replay||basis.input!==current.input
  const map=build||basis.map!==current.map||!checks.map
  const store=build||basis.store!==current.store||!checks.store
  const comparison=map||store||basis.comparison!==current.comparison||!checks.comparison
  return {build,replay,map,store,comparison}
}

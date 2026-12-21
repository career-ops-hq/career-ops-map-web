import {isProxy} from 'node:util/types'
import {prepareCandidateReadings} from './candidate-readings.mjs'
import {describeIndependentReading} from './independent-reading.mjs'

const check=ok=>{if(!ok)throw Error()}

// The registry decision and the catalog comparison must see the same data.
// Inspect descriptors before reading any field, including nested card data.
function json(value,parents=new Set()){
  if(value===null||typeof value==='boolean'||Number.isFinite(value))return
  if(typeof value==='string')return check(value.isWellFormed())
  check(typeof value==='object'&&!isProxy(value)&&!parents.has(value))
  const array=Array.isArray(value),proto=Object.getPrototypeOf(value)
  check(array?proto===Array.prototype:proto===Object.prototype||proto===null)
  const keys=Reflect.ownKeys(value)
  if(array)check(keys.length===value.length+1)
  parents.add(value)
  for(const [i,name] of keys.entries()){
    if(array&&name==='length')continue
    check(typeof name==='string'&&name.isWellFormed()&&(!array||name===String(i)))
    const field=Object.getOwnPropertyDescriptor(value,name)
    check(field.enumerable&&Object.hasOwn(field,'value'))
    json(field.value,parents)
  }
  parents.delete(value)
}

function exact(row,names){
  check(row&&typeof row==='object'&&!Array.isArray(row)&&Object.keys(row).length===names.length&&
    names.every(name=>Object.hasOwn(row,name)))
}

// A candidate-only batch still needs a real UTC cutoff. Leave the full
// fractional precision intact for describeIndependentReading.
function closeTime(value){
  const match=typeof value==='string'&&/^((?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?(?:Z|\+00:00)$/.exec(value)
  check(match&&new Date(match[1]+'Z').toISOString()===match[1]+'.000Z')
}

/** Partition a never-served rehearsal only. The caller verifies its history,
 * the complete closed projections and every subsequent publication gate. */
export function unpublishedScope(input){
  try{
    json(input)
    exact(input,['mode','readings','decisions','observations','cutoff'])
    const {mode,readings,decisions,observations,cutoff}=input
    check(mode==='private-never-served'&&Array.isArray(readings)&&readings.length>=1&&readings.length<=30)
    check(Array.isArray(decisions)&&decisions.length===readings.length&&
      Array.isArray(observations)&&observations.length<=readings.length)
    closeTime(cutoff)

    const statuses=new Map(),present=new Map()
    for(const row of decisions){
      exact(row,['url','status'])
      const {url,status}=row
      check(typeof url==='string'&&!statuses.has(url)&&(status==='candidate'||status==='registered'))
      statuses.set(url,status)
    }
    for(const row of observations){
      exact(row,['key','cards'])
      const {key,cards}=row
      check(typeof key==='string'&&!present.has(key)&&Array.isArray(cards))
      present.set(key,cards)
    }

    // Reserve identities and normalized posting paths across the entire
    // original batch before separating it. There is no active delivery.
    prepareCandidateReadings({readings,previous:[]})
    const add=[],official=[]
    let later=0
    for(const previous of readings){
      const {key,url}=previous
      const status=statuses.get(url)
      check(statuses.delete(url))
      if(status==='candidate'){
        // A catalog row with zero listings is still evidence of presence.
        check(!present.has(key))
        add.push(key)
      }else{
        const cards=present.get(key)
        check(present.delete(key))
        const result=describeIndependentReading({previous,current:{...previous,cards},cutoff})
        check(result.status==='same'||result.status==='later-observation')
        official.push(key)
        later+=result.shifted
      }
    }
    check(!statuses.size&&!present.size)
    return {add,official,later}
  }catch{
    const error=Error('Invalid unpublished scope')
    error.stack=error.toString()
    throw error
  }
}

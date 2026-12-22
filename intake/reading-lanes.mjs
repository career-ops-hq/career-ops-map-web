import {isProxy} from 'node:util/types'

const fields=['proposals','primary','separate','collections']
const proposalFields=['id','provider']
const check=ok=>{if(!ok)throw Error()}
const providerName=value=>typeof value==='string'&&/^[a-z][a-z0-9]{0,31}$/.test(value)

function field(row,key){
  const entry=Object.getOwnPropertyDescriptor(row,key)
  check(entry?.enumerable&&Object.hasOwn(entry,'value'))
  return entry.value
}

function record(row,keys){
  check(row&&typeof row==='object'&&!isProxy(row)&&!Array.isArray(row))
  const proto=Object.getPrototypeOf(row)
  check((proto===null||proto===Object.prototype)&&Reflect.ownKeys(row).length===keys.length)
  return keys.map(key=>field(row,key))
}

function* items(rows){
  check(!isProxy(rows)&&Array.isArray(rows)&&Object.getPrototypeOf(rows)===Array.prototype&&
    Reflect.ownKeys(rows).length===rows.length+1)
  for(let i=0;i<rows.length;i++)yield field(rows,i)
}

function providers(rows){
  const names=new Set()
  for(const name of items(rows)){
    check(providerName(name)&&!names.has(name))
    names.add(name)
  }
  return names
}

/** Count proposed identities by configured reader only. A lane never proves
 * admission, scheduling or a visit, and grants no permission to read. */
export function readingLanes(input){
  try{
    const [proposals,primary,separate,collections]=record(input,fields)
    const main=providers(primary),split=providers(separate),joined=providers(collections)
    for(const name of split)check(main.has(name))

    const seen=new Set()
    const counts={total:0,ordinary:0,separate:0,collection:0,unassigned:0,ambiguous:0}
    for(const row of items(proposals)){
      const [id,provider]=record(row,proposalFields)
      check(typeof id==='string'&&/^[a-f0-9]{64}$/.test(id)&&!seen.has(id)&&providerName(provider))
      seen.add(id)
      counts.total++
      // A separate turn still belongs to the primary reader for overlap checks.
      if(joined.has(provider)){
        if(main.has(provider))counts.ambiguous++
        else counts.collection++
      }else if(split.has(provider))counts.separate++
      else if(main.has(provider))counts.ordinary++
      else counts.unassigned++
    }
    return counts
  }catch{
    const error=TypeError('Invalid reading lanes input')
    error.stack=error.toString()
    throw error
  }
}

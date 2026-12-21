// Key validation and selection. The operator supplies a complete, reviewed set
// with one provenance and one reception rank per exact registry key.
const boardKey=/^board\n([a-z0-9]+(?:-[a-z0-9]+)*)\n([^\s\p{Cc}/]*)\n([^\s\p{Cc}]+)$/u
const relative=/^\.{1,2}$/
const segment=/^[a-zA-Z0-9_-]+$/
const oracleHost=/^[a-z0-9-]+\.fa\.(?:[a-z0-9-]+\.)?(?:ocs\.)?oraclecloud(?:[1-9][0-9]?)?\.com$/

function record(value,names){
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error()
  const proto=Object.getPrototypeOf(value)
  if(proto!==null&&proto!==Object.prototype)throw Error()
  if(Reflect.ownKeys(value).some(name=>!names.includes(name)))throw Error()
}

function field(object,name,fallback){
  const entry=Object.getOwnPropertyDescriptor(object,name)
  if(!entry)return fallback
  if(!Object.hasOwn(entry,'value'))throw Error()
  return entry.value===undefined?fallback:entry.value
}

function bound(value){
  if(!Number.isSafeInteger(value)||value<1||value>200)throw Error()
  return value
}

function validAccount(ats,region,account){
  if(ats!=='workday'&&ats!=='oraclecloud')return !account.includes('/')
  // Keep legacy single identifiers without treating a bare host as a site.
  if(!account.includes('/'))return segment.test(account)
  if(region)return false
  const parts=account.split('/')
  if(ats==='workday')return parts.length===3&&segment.test(parts[0])&&
    /^wd[0-9]{1,3}$/.test(parts[1])&&segment.test(parts[2])
  return parts.length===2&&oracleHost.test(parts[0])&&segment.test(parts[1])
}

// Return null for an ordinary identity rejection. Screening can hold that
// row for review, while delivery needs a fully valid batch. Keep the key
// itself untouched, including any region supplied by the registry.
export function registryKeyCoordinates(key){
  if(typeof key!=='string'||key.length>1024||!key.isWellFormed()||/[@:%?#\\]/.test(key))return null
  const match=boardKey.exec(key)
  if(!match)return null
  const [,ats,region,account]=match
  if(ats.length>64||ats==='icims'||ats==='rippling')return null
  if(relative.test(region)||relative.test(account)||!validAccount(ats,region,account))return null
  return {ats,region}
}

function snapshot(options){
  record(options,['entries','limit','maxPerProvider'])
  const limit=bound(field(options,'limit',200))
  const maxPerProvider=bound(field(options,'maxPerProvider',40))
  const entries=field(options,'entries')
  if(!Array.isArray(entries))throw Error()
  const size=field(entries,'length')
  if(!Number.isSafeInteger(size)||size<0||size>5000||Reflect.ownKeys(entries).length!==size+1)throw Error()

  const seen=new Set(),inbox=[],discovered=[]
  for(let i=0;i<size;i++){
    const entry=field(entries,i)
    record(entry,['key','origin','rank'])
    const key=field(entry,'key'),origin=field(entry,'origin'),rank=field(entry,'rank')
    const ats=registryKeyCoordinates(key)?.ats
    if(!ats||seen.has(key)||!Number.isSafeInteger(rank)||rank<0||
       (origin!=='inbox'&&origin!=='public'))throw Error()
    seen.add(key)
    const queue=origin==='inbox'?inbox:discovered
    queue.push({key,rank,ats})
  }
  return {inbox,discovered,limit,maxPerProvider}
}

function priority(a,b){
  if(a.rank!==b.rank)return a.rank-b.rank
  return a.key<b.key?-1:a.key>b.key?1:0
}

// The nth board of each provider is its head in round n. Appending from
// a single sorted stream orders those heads afresh in every round.
function rounds(rows){
  const next=new Map(),turns=[]
  for(const row of rows.sort(priority)){
    const index=next.get(row.ats)??0
    if(index===turns.length)turns.push([])
    turns[index].push(row)
    next.set(row.ats,index+1)
  }
  return turns
}

/**
 * Plan one delivery from up to 5,000 unique keys. Limits range from 1 to
 * 200, defaulting to 200 overall and 40 per provider. Provider counts
 * span both origins and all regions, instances and sites. Keep deferred
 * keys in traversal order.
 * The inbox goes first. The caller owns admission and the daily ledger.
 *
 * @param {{entries:ReadonlyArray<{key:string,origin:'inbox'|'public',rank:number}>,
 *   limit?:number,maxPerProvider?:number}} options
 * @returns {{selected:string[],deferred:string[]}}
 */
export function planRegistryDelivery(options){
  let input
  try{input=snapshot(options)}catch{
    throw TypeError('Invalid registry delivery input')
  }
  const {inbox,discovered,limit,maxPerProvider}=input
  const selected=[],deferred=[],used=new Map()
  for(const rows of [inbox,discovered]){
    for(const turn of rounds(rows))for(const {key,ats} of turn){
      const count=used.get(ats)??0
      if(selected.length<limit&&count<maxPerProvider){
        selected.push(key)
        used.set(ats,count+1)
      }else deferred.push(key)
    }
  }
  return {selected,deferred}
}

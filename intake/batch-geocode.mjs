// Match the exact strings written by indexCards. In particular, remote_from
// is not a workplace and a city name alone is not a cache key.
import {placesOf} from '../data/places.mjs'

const keyOf=(location,geo)=>JSON.stringify([location,geo])
const cardKey=card=>keyOf((card.locations||[]).join(' · '),placesOf(card).in.join(' '))

// makeSnapshot skips sealed prefixes. Identify the first requested reading
// by its multiset of queries, independently of global row IDs and SQL order.
function* following(readings,keys){
  const wanted=keys.toSorted()
  let matched=false
  for(const {cards} of readings){
    if(matched){
      for(const card of cards)yield cardKey(card)
    }else if(cards.length===wanted.length){
      matched=cards.map(cardKey).sort().every((key,i)=>key===wanted[i])
    }
  }
}

// Bound both the UTF-8 input and the possible number of matches. The 500-card
// limit is per employer, whereas places.py has a 4 MiB stdout limit per call.
const maxBytes=1024*1024,maxParts=2048

function query(key){
  const [location,geo]=JSON.parse(key)
  // The key already includes the JSON escaping. Leave room for the temporary
  // row number and separators in the array passed to Python.
  const bytes=Buffer.byteLength(key)+8
  // Allow 2 KiB per potential point, counting even address separators.
  // Stop counting once the location needs a process to itself.
  let parts=1
  if(bytes<maxBytes){
    for(const _ of location.normalize('NFKD').matchAll(/[·;|•,()–—/&+-]/g)){
      if(++parts>=maxParts)break
    }
  }
  return {location,geo,parts,bytes,points:[]}
}

async function resolve(batch,locate,signal){
  if(!batch.length)return
  signal?.throwIfAborted()
  const points=await locate(batch.map(({location,geo},i)=>[i+1,location,geo]),signal)
  signal?.throwIfAborted()
  if(!Array.isArray(points))throw Error('Invalid batch geocoder response')
  for(const point of points){
    if(!Array.isArray(point)||point.length!==7||!Number.isSafeInteger(point[0])||point[0]<1||point[0]>batch.length)
      throw Error('Invalid batch geocoder response')
    batch[point[0]-1].points.push(point.slice(1))
  }
}

export function batchGeocode(readings,locate){
  let cache=new Map(),loading

  async function project(keys,signal){
    const next=new Map()
    let batch=[],bytes=0,parts=0
    function enqueue(key){
      if(next.has(key))return true
      const cached=cache.get(key)
      const entry=cached||query(key)
      // An indivisible oversized location runs alone, never split by country.
      if(parts&&(bytes+entry.bytes>maxBytes||parts+entry.parts>maxParts))return false
      next.set(key,entry)
      if(!cached)batch.push(entry)
      bytes+=entry.bytes
      parts+=entry.parts
      return true
    }
    // Finish required rows even across multiple calls. Only look ahead into
    // spare capacity, so a large publication never builds an unbounded index.
    for(const key of keys){
      if(!enqueue(key)){
        await resolve(batch,locate,signal)
        batch=[]
        bytes=parts=0
        enqueue(key)
      }
    }
    if(readings.length&&parts<maxParts&&bytes<maxBytes){
      for(const key of following(readings,keys))if(!enqueue(key))break
    }
    // An unexpected request need not evict earlier answers that still fit.
    for(const key of cache.keys())if(!enqueue(key))break
    await resolve(batch,locate,signal)
    return next
  }

  return async (rows,signal)=>{
    signal?.throwIfAborted()
    if(!rows.length)return []
    const keys=rows.map(([,location,geo])=>keyOf(location,geo))
    while(loading)await loading
    signal?.throwIfAborted()
    if(keys.some(key=>!cache.has(key))){
      // Publish no partial cache if a later call fails or is cancelled.
      loading=project(keys,signal)
      try{
        const ready=await loading
        signal?.throwIfAborted()
        cache=ready
      }finally{loading=undefined}
    }
    return rows.flatMap(([id],i)=>cache.get(keys[i]).points.map(city=>[id,...city]))
  }
}

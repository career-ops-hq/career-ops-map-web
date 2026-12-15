import {lru} from './lru.mjs'
import {normalizedTitle} from './search-columns.mjs'

// SQLite FTS5 returns posting ids in ascending order. Keep that deterministic
// tie-break while sorting by the small set of posting dates in this edition.
function chronological(ids,{day,ages}){
  if(ids.length<512)return ids.slice().sort((a,b)=>day[a]-day[b]||a-b)
  const offsets=new Uint32Array(ages.length)
  for(const id of ids)offsets[day[id]]++
  let start=0
  for(let i=0;i<offsets.length;i++){
    const n=offsets[i]
    offsets[i]=start
    start+=n
  }
  const ordered=new Uint32Array(ids.length)
  for(const id of ids)ordered[offsets[day[id]]++]=id
  return ordered
}

// Ask FTS for compact integer batches instead of constructing a JavaScript
// object for each hit. Only the ten winning cards cross the detail boundary.
export function readIds(db,{sql,args}){
  const stmt=db.prepare('with hits(id) as ('+sql+') select json_group_array(id) ids from hits')
  return JSON.parse(stmt.get(...args).ids)
}
// SQLite trim and NOCASE ignore ASCII spaces and ASCII case, respectively.
const fold=text=>text.replace(/[A-Z]/g,c=>c.toLowerCase())

export function ranker(db,columns){
  const title=db.prepare('select trim(title) as raw,title from card where rowid=?')
  const allByDate=db.prepare('select rowid id from facts order by day asc nulls last,rowid limit 10 offset ?')
  const probes=lru(30,4*1024*1024)
  const sorted=lru(12,8*1024*1024)
  // The selection and region caches own the input arrays. A weak mapping
  // gives each array a stable identity without retaining it after eviction.
  // Only the sorted copy counts toward this independent 8 MiB budget.
  const sortKeys=new WeakMap()
  // Reused within one synchronous worker. 0 = other field, 1 = title
  // phrase, 2 = already emitted exact match, 3 = all title terms.
  const flags=new Uint8Array(columns.day.length)
  const byPriority=db.prepare(`select card.rowid id,card.*,facts.geo from json_each(?) j
    cross join card on card.rowid=j.value join facts on facts.rowid=card.rowid order by j.key`)
  const byDate=db.prepare(`select card.rowid id,card.*,facts.geo from json_each(?) j
    cross join card on card.rowid=j.value join facts on facts.rowid=card.rowid order by posted desc,id`)
  // Only global probes may be cached by expression. A one-letter FTS
  // token can cover tens of thousands of titles even when punctuation
  // leaves just a handful of candidates. Check those rowids directly.
  function mark(expr,level,subset){
    let ids=probes.get(expr)
    if(!ids&&subset){
      ids=readIds(db,{sql:'select rowid from words where words match ? and rowid in (select value from json_each(?)) order by rowid',
        args:[expr,subset]})
    }else if(!ids){
      ids=Uint32Array.from(readIds(db,{sql:'select rowid from words where words match ? order by rowid',args:[expr]}))
      probes.put(expr,ids,ids.byteLength)
    }
    for(const id of ids)if(!flags[id])flags[id]=level
  }
  function ranked(ordered,queries,end){
    const phrases=queries.map(x=>'"'+x.words.join(' ')+'"'+(x.suffix?'*':''))
    const match=prefix=>phrases.map(p=>'title:'+prefix+p).join(' OR ')
    const fragment=queries.length===1&&queries[0].suffix
    const raw=new Set(queries.map(x=>fold(x.text)))
    const lengths=new Set(queries.map(x=>x.text.length))
    const normalized=queries.map(x=>normalizedTitle(x.words.join(' ')))
    const normLengths=new Set(normalized.map(x=>x.length))
    const subset=ordered.length<=8&&queries.length===1&&queries[0].words.length===1&&queries[0].words[0].length===1
      ?JSON.stringify([...ordered]):null
    // Scan the strongest tiers first. A full page at a higher tier cannot
    // be displaced by a weaker match. For very common prefixes this also
    // avoids reading every matching title merely to show the first ten.
    flags.fill(0)
    mark(match('^'),1,subset)
    const result=[]
    for(const id of ordered){
      if(!flags[id]||!lengths.has(columns.titleLength[id]))continue
      const value=title.get(id).raw
      if(value!=null&&raw.has(fold(value))){
        result.push(id)
        flags[id]=2
        if(result.length>=end)return result
      }
    }
    for(const id of ordered){
      if(flags[id]!==1)continue
      const length=columns.normalizedLength[id]
      if(!fragment&&length!==255&&!normLengths.has(length))continue
      const key=normalizedTitle(title.get(id).title)
      if(fragment?key.startsWith(normalized[0]):normalized.includes(key)){
        result.push(id)
        flags[id]=2
        if(result.length>=end)return result
      }
    }
    // The remaining tiers are phrase, all title tokens and finally hits
    // whose company or location supplied one or more keywords.
    const phrase=match('')
    mark(phrase,1,subset)
    for(const id of ordered){
      if(flags[id]===1)result.push(id)
      if(result.length>=end)return result
    }
    if(queries.length>1||queries[0].title!==phrase){
      mark(queries.map(x=>'('+x.title+')').join(' OR '),3,subset)
      for(const id of ordered){
        if(flags[id]===3)result.push(id)
        if(result.length>=end)return result
      }
    }
    for(const id of ordered){
      if(!flags[id])result.push(id)
      if(result.length>=end)break
    }
    return result
  }
  return function page(ids,queries,offset){
    if(offset>=ids.length)return []
    if(!queries.length&&ids.length===columns.day.length-1)
      return byDate.all(JSON.stringify(allByDate.all(offset).map(row=>row.id)))
    let key=sortKeys.get(ids)
    if(!key)sortKeys.set(ids,key=Symbol())
    const ordered=sorted.get(key)||sorted.put(key,chronological(ids,columns),ids.byteLength)
    const hits=queries.length&&ordered.length>1?ranked(ordered,queries,offset+10):ordered
    const page=JSON.stringify(Array.from(hits.slice(offset,offset+10)))
    return (queries.length?byPriority:byDate).all(page)
  }
}

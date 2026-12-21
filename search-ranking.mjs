import {byCard,supplemental,partsOf} from './search-parts.mjs'
import {companyKey} from './filters.mjs'
import {lru} from './lru.mjs'
import {normalizedTitle,trainingTitle} from './search-columns.mjs'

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
export function readIds(db,{sql,args,global=false}){
  const batch='with hits(id) as ('+sql+') select json_group_array(id) ids from hits'
  const first=JSON.parse(db.prepare(batch).get(...args).ids)
  const extra=supplemental(db)
  // A precomputed JSON list (e.g. C++) already spans the entire edition.
  // All other selects are backed by at least one local index, so the two
  // disjoint ranges retain the same order as one full FTS query.
  if(!extra||global)return first
  return first.concat(JSON.parse(extra.db.prepare(batch).get(...args).ids))
}
// SQLite trim and NOCASE ignore ASCII spaces and ASCII case, respectively.
const fold=text=>text.replace(/[A-Z]/g,c=>c.toLowerCase())

export function ranker(db,columns){
  const title=byCard(db,'select trim(title) as raw,title from card where rowid=?')
  const allByDate=db.prepare(supplemental(db)?
    'select rowid id,day from facts union all select rowid id,day from additions.facts order by day asc nulls last,id limit 10 offset ?':
    'select rowid id from facts order by day asc nulls last,rowid limit 10 offset ?')
  const probes=lru(30,4*1024*1024)
  const sorted=lru(12,8*1024*1024)
  // The selection and region caches own the input arrays. A weak mapping
  // gives each array a stable identity without retaining it after eviction.
  // Only the sorted copy counts toward this independent 8 MiB budget.
  const sortKeys=new WeakMap()
  // Reused within one synchronous worker. 0 = other field, 1 = title
  // phrase, 2 = already emitted, 3 = all title terms, 4 = exact employer.
  const flags=new Uint8Array(columns.day.length)
  // At most ten ids. Restore the page order across both indexes after
  // selection and ranking, never paginate the two parts independently.
  function details(sql,priority=false){
    const statements=partsOf(db).map(part=>part.prepare(sql))
    if(statements.length===1)return statements[0]
    return {all(json){
      const ids=JSON.parse(json)
      const rows=statements.flatMap(stmt=>stmt.all(json))
      return rows.sort(priority?
        (a,b)=>ids.indexOf(a.id)-ids.indexOf(b.id):
        (a,b)=>columns.day[a.id]-columns.day[b.id]||a.id-b.id)
    }}
  }
  const byPriority=details(`select card.rowid id,card.*,facts.geo from json_each(?) j
    cross join card on card.rowid=j.value join facts on facts.rowid=card.rowid order by j.key`,true)
  const byDate=details(`select card.rowid id,card.*,facts.geo from json_each(?) j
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
    return ids.length>0
  }
  // Common terms can produce hundreds of thousands of hits. The best
  // tier is an exact title, already in date order. If a small number of
  // title reads proves a full page, skip a second catalog-wide FTS query.
  // Limit this shortcut to simple ASCII words whose literal prefix also
  // proves SQLite's token anchor. Otherwise use the general ranker below.
  function leadingHits(ordered,q,end){
    if(ordered.length<12000||end>40||q.text.length<3||q.text.length>160||
      !/^[a-z0-9]+(?: [a-z0-9]+)*\*?$/i.test(q.text))return
    const literal=q.text.toLowerCase(),hits=[]
    // A prefix can have many same-length candidates before longer titles.
    // Bound the extra reads even when every hit came from a company name.
    let reads=q.suffix?640:96
    for(let i=0;i<ordered.length;i++){
      const id=ordered[i]
      if(columns.titleLength[id]!==literal.length)continue
      if(--reads<0)return
      const value=title.get(id).raw
      if(value!=null&&fold(value)===literal)hits.push(id)
      if(hits.length===end)return hits
    }
    if(!q.suffix)return
    const prefix=literal.replace(/\*$/,'')
    for(let i=0;i<ordered.length;i++){
      const id=ordered[i]
      if(columns.normalizedLength[id]<prefix.length||hits.includes(id))continue
      if(--reads<0)return
      const value=title.get(id).raw
      if(!value)continue
      if(fold(value.slice(0,prefix.length))===prefix)hits.push(id)
      // A punctuation or accent variant could belong here. Do not try
      // to reproduce the tokenizer in JS. Discard the partial answer.
      else if(normalizedTitle(value).startsWith(prefix))return
      if(hits.length===end)return hits
    }
  }
  function ranked(ordered,queries,end){
    const phrases=queries.flatMap(x=>(x.spellings||[x.words.join(' ')]).map(s=>'"'+s+'"'+(x.suffix?'*':'')))
    const match=prefix=>phrases.map(p=>'title:'+prefix+p).join(' OR ')
    const fragment=queries.length===1&&queries[0].suffix
    const raw=new Set(queries.map(x=>fold(x.text)))
    const lengths=new Set(queries.map(x=>x.text.length))
    const normalized=queries.map(x=>normalizedTitle(x.words.join(' ')))
    const normLengths=new Set(normalized.map(x=>x.length))
    // A structured role has already passed the title-only FTS expression.
    // For a single token (including its aliases), every hit is a phrase.
    // Free text can also match employer or location, so it still needs probes.
    const roles=queries.every(q=>q.spellings)
    const anchor=match('^')
    if(!roles&&queries.length===1&&!probes.get(anchor)){
      const hits=leadingHits(ordered,queries[0],end)
      if(hits)return hits
    }
    const single=roles&&queries.every(q=>q.words.length===1&&!q.text.includes('*'))
    // For a small city, looking up positions in a few rows is cheaper than
    // building a global posting list. IN gets expensive with larger sets or
    // complex alternatives. Keep prefix searches on the global path.
    const first=queries[0]
    const letter=ordered.length<=8&&first.words.length===1&&first.words[0].length===1
    const local=ordered.length<=24&&roles&&first.words.length<=5&&!first.text.includes('*')
    const subset=!single&&queries.length===1&&(letter||local)?JSON.stringify([...ordered]):null
    // Scan the strongest tiers first. A full page at a higher tier cannot
    // be displaced by a weaker match. For very common prefixes this also
    // avoids reading every matching title merely to show the first ten.
    // Only the ids in this selection can be read by the loops below.
    if(single){
      for(const id of ordered)flags[id]=1
    }else{
      if(ordered.length<=256){for(const id of ordered)flags[id]=0}
      else flags.fill(0)
      mark(anchor,1,subset)
    }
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
    // Keep an explicit profession at the beginning of a title ahead of a
    // mention elsewhere (e.g. "Product manager – Customer service"). The
    // prefix probe above has already done the SQLite work. Leave free text
    // and one-word roles in their original chronological tiers.
    if(queries.every(q=>q.spellings&&q.words.length>1&&!q.suffix)){
      const requestedTraining=normalized.some(trainingTitle)
      for(const id of ordered){
        if(flags[id]!==1)continue
        // "Product Manager Intern" still matches "Product manager".
        // Keep it in the phrase tier with "Senior Product Manager"
        // instead of promoting it solely because of the word order.
        if(!requestedTraining&&(columns.training[id>>>3]&(1<<(id&7))))continue
        result.push(id)
        flags[id]=2
        if(result.length>=end)return result
      }
    }
    // The remaining tiers are phrase, all title tokens and finally hits
    // whose company or location supplied one or more keywords.
    const phrase=match('')
    if(!single)mark(phrase,1,subset)
    for(const id of ordered){
      if(flags[id]===1)result.push(id)
      if(result.length>=end)return result
    }
    if(!roles&&(queries.length>1||queries[0].title!==phrase)){
      mark(queries.map(x=>'('+x.title+')').join(' OR '),3,subset)
      for(const id of ordered){
        if(flags[id]===3)result.push(id)
        if(result.length>=end)return result
      }
    }
    // Only complete free text can promote a company within the last tier.
    // Probe its indexed name once across both parts, then keep the filtered
    // date order. A miss needs no extra pass over a broad selection.
    const freeText=queries.length===1&&!roles&&first.expr!==first.title
    if(freeText&&!first.suffix&&!first.text.includes('*')&&
       ordered.length-result.length>1&&mark('tags:'+companyKey(first.text),4)){
      for(const id of ordered){
        if(flags[id]===4)result.push(id)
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

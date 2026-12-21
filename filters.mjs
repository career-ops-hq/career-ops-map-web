import {createHash} from 'node:crypto'

// Keep the original tokens alongside the variants. A synonym is a phrase,
// never a set of independent alternatives (e.g. "ML" is not "learning").
export const titlePairs=[
  ['senior','sr'],['junior','jr'],['frontend','front end'],['backend','back end'],
  ['fullstack','full stack'],['ml','machine learning'],['ai','artificial intelligence']
]
const variants=new Map(titlePairs.flatMap(([a,b])=>[[a,b],[b,a]]))
export function keywordQuery(text,titleOnly=false,complete=false,role=false){
  const tokens=[...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)]
  if(!tokens.length||tokens.length>24)throw Error('Use one to 24 words.')
  const parts=tokens.map(m=>m[0].toLowerCase())
  const terms=[],titles=[]
  // Only a structured role needs alternate phrase spellings for ranking.
  // Limit expansion to two pairs (e.g. Sr ML Engineer). The full AND
  // expression below still covers all variants for selection and counts.
  let spellings=role?['']:null
  const scope=titleOnly?'title:':'{title company location}:'
  for(let i=0;i<parts.length;i++){
    const word=parts[i],pair=word+' '+parts[i+1]
    const prefix=word.length>=3&&(text[tokens[i].index+tokens[i][0].length]==='*'||complete&&i===parts.length-1)
    const key=variants.has(pair)&&text[tokens[i+1].index+tokens[i+1][0].length]!=='*'&&!(complete&&i===parts.length-2)?pair:word
    const alias=!prefix&&variants.get(key)
    if(role){
      const options=alias&&spellings.length<4?[key,alias]:[alias?key:word]
      spellings=spellings.flatMap(s=>options.map(t=>s?s+' '+t:t))
    }
    const term=column=>{
      const literal=column+'"'+word+'"'+(prefix?'*':'')
      if(!alias)return literal
      return '('+column+'"'+key+'" OR '+column+'"'+alias+'")'
    }
    terms.push(term(scope))
    titles.push(term('title:'))
    if(alias&&key===pair)i++
  }
  const suffix=complete||text.endsWith('*')&&parts.at(-1).length>=3
  return {expr:terms.join(' AND '),title:titles.join(' AND '),text,words:parts,suffix,spellings,
    canComplete:!text.includes('*')&&parts.at(-1).length>=3&&!variants.has(parts.at(-1))}
}

// Keep accents and punctuation significant for employer follows.
export function companyKey(name){
  return 'org'+createHash('sha256').update(name.trim().normalize('NFC').toLowerCase()).digest('hex').slice(0,32)
}

// Build eight short posting lists once per edition. FTS5 treats "F#" as
// "f", including the f in "(m/f/d)". Rechecking all those cards on the
// first request would stall an entire search worker. Use the same literal
// SQL as the fallback and retain its exact expression and column scope.
const spellingKey=(term,titleOnly)=>(titleOnly?'title:':'all:')+term
export function spellingIndex(db){
  const index={}
  for(const term of ['c++','c#','f#','.net'])for(const titleOnly of [false,true]){
    const {expr}=keywordQuery(term,titleOnly)
    const {sql,args}=matching(expr,{literals:[term],titleOnly})
    const {ids}=db.prepare('with hits(id) as ('+sql+') select json_group_array(id) ids from hits').get(...args)
    index[spellingKey(term,titleOnly)]={expr,ids}
  }
  return index
}

// Shared by country facets, the list, city counts, comparisons and discovery.
export function matching(expr,extra,spellings){
  const queries=[...extra?.queries||[]],args=[...extra?.args||[]]
  // Internal prefix generated before FTS terms. Never interpolated in SQL.
  const identity=/^@([a-f0-9]{20})(?: AND |$)/.exec(expr)
  if(identity){
    queries.push('select card from brands.logos where identity=?')
    args.push(identity[1])
    expr=expr.slice(identity[0].length)
  }
  // The query builder joins top-level terms with AND. A prepared posting
  // list can stand in for the first term, never for a different expression
  // (notably a prefix). With additional terms keep the complete FTS query
  // and intersect it with the list, so no other restriction is dropped.
  const saved=extra?.literals?.length===1&&spellings?.[spellingKey(extra.literals[0],extra.titleOnly)]
  const indexed=saved&&(expr===saved.expr||expr.startsWith(saved.expr+' AND '))
  if(indexed){
    queries.push('select value from json_each(?)')
    args.push(saved.ids)
    if(expr===saved.expr)expr=''
  }
  if(expr){
    let rows='select rowid from words where words match ?'
    args.push(expr)
    if(extra?.literals&&!indexed){
      // FTS5 tokenizes C++, C# and C alike. Check the original spelling only
      // on FTS candidates, before computing facets, radius and pagination.
      const source=extra.titleOnly?'title':"title||' '||company||' '||location"
      rows='select rowid from card where rowid in ('+rows+') and '+
        extra.literals.map(()=>'instr(lower('+source+'),?)>0').join(' and ')
      args.push(...extra.literals)
    }
    queries.push(rows)
  }
  // Every branch emits one row per card. UNION and INTERSECT deduplicate
  // combined employers. Explicit order makes the rowid tie-break portable.
  // A precomputed literal with no other SQL term already contains every
  // matching id in this edition, including the supplemental range.
  return {sql:queries.length?queries.join(' intersect ')+' order by 1':'',args,global:!!indexed&&queries.length===1}
}

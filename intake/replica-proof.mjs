// Only the caller knows the origins. Never follow a redirect or put
// receipt fields, employer names or submitted addresses into a request.
import {maxPublishedBoards,communityIndexBytes} from './publication-capacity.mjs'
import {parse} from 'parse5'
import {digest} from '../artifacts.mjs'
import {lru} from '../lru.mjs'

const versionPath='/map-version.json'
const limits={version:4096,companies:4*1024*1024,community:communityIndexBytes,page:1024*1024,search:256*1024}
const dictionaries=lru(4,8*1024*1024)
const orgId=id=>typeof id==='string'&&/^[a-f0-9]{20}$/.test(id)
const profilePath=path=>typeof path==='string'&&/^\/map\/company\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path)
const asset=(path,kind)=>typeof path==='string'&&new RegExp('^/map-assets/[a-f0-9]{24}-'+kind+'\\.json$').test(path)
const text=value=>typeof value==='string'&&value.length>0&&value.trim()===value
const json=bytes=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
function check(ok){
  if(!ok)throw Error('Unconfirmed company replica')
}

// Bound decoded bytes as well as advertised transfer sizes. Fetch can
// transparently decompress a small response into a much larger body.
async function load(read,path,kind,signal,cached){
  signal?.throwIfAborted()
  const limit=limits[kind]
  const response=await read(path,{method:'GET',credentials:'omit',referrerPolicy:'no-referrer',
    redirect:'error',cache:'no-store',signal,...(cached?{headers:{'If-None-Match':cached.tag}}:{})})
  const body=response.body?.getReader()
  const cancel=()=>{body?.cancel().catch(()=>{})}
  signal?.addEventListener('abort',cancel,{once:true})
  try{
    signal?.throwIfAborted()
    check(!response.redirected)
    if(response.status===304){
      check(cached&&response.headers.get('etag')?.replace(/^W\//,'')===cached.tag.slice(2))
      return null
    }
    const type=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    check(response.status===200&&body&&type===(kind==='page'?'text/html':'application/json'))
    const size=response.headers.get('content-length')
    check(size===null||/^\d+$/.test(size)&&Number(size)<=limit)
    const chunks=[]
    let length=0
    while(true){
      const {done,value}=await body.read()
      signal?.throwIfAborted()
      if(done)break
      length+=value.byteLength
      check(length<=limit)
      if(value.byteLength)chunks.push(value)
    }
    check(size===null||response.headers.has('content-encoding')||length===Number(size))
    return Buffer.concat(chunks,length)
  }catch(error){
    cancel()
    throw error
  }finally{
    signal?.removeEventListener('abort',cancel)
    body?.releaseLock()
  }
}

// A cache hit still requires an independent GET at this replica. Only
// bytes verified against the immutable path can back a conditional read.
async function dictionary(read,path,kind,signal){
  const cached=dictionaries.get(path)
  const bytes=await load(read,path,kind,signal,cached)
  if(!bytes)return cached
  const hash=digest(bytes)
  if(cached){
    check(cached.hash===hash)
    return cached
  }
  const data=json(bytes)
  const result={hash,data:kind==='companies'?byIdentity(data):data,tag:'W/"'+hash+'"'}
  if(path.startsWith('/map-assets/'+hash+'-'))dictionaries.put(path,result,bytes.length)
  return result
}

async function version(read,expected,signal){
  const v=json(await load(read,versionPath,'version',signal))
  check(v.version===expected&&asset(v.companies,'companies')&&
    (v.community==null||asset(v.community,'community'))&&
    (v.entities===undefined||asset(v.entities,'entity-index')))
  return {version:v.version,companies:v.companies,community:v.community??null,entities:v.entities}
}

function matches(row,company){
  return row.id===company.org&&row.name===company.name&&row.total===company.matches&&
    row.markets===company.countries&&row.path===company.profile.path&&
    (row.slug===undefined||row.path==='/map/company/'+row.slug)
}

// Build once per immutable directory. Reject a reused slug or identity
// before any row could mask another one in the lookup table.
function byIdentity(rows){
  check(Array.isArray(rows))
  const byId=new Map(),paths=new Set()
  for(const row of rows){
    check(orgId(row.id)&&profilePath(row.path)&&!byId.has(row.id)&&!paths.has(row.path))
    byId.set(row.id,row)
    paths.add(row.path)
  }
  return byId
}

function directory(byId,company){
  const row=byId.get(company.org)
  check(row&&matches(row,company)&&
    (row.file===undefined||asset(row.file,'company'))&&
    (row.community===undefined||typeof row.community==='boolean')&&
    (row.aliases===undefined||Array.isArray(row.aliases)&&row.aliases.every(text)))
  return row
}

// Check the supplement in one pass. An unrelated addition may have the
// same name as a closed profile, but it cannot claim its org or route.
function community(data,{companies,byOrg,paths},rows){
  check(data.version===companies[0].version&&Array.isArray(data.companies)&&data.companies.length<=maxPublishedBoards)
  const found=new Set()
  for(const c of data.companies){
    check(orgId(c.org)&&profilePath(c.profile?.path))
    const i=byOrg.get(c.org)
    if(i===undefined){
      check(!paths.has(c.profile.path))
      continue
    }
    const company=companies[i]
    check(!found.has(i)&&rows[i].community!==false&&c.profile.path===company.profile.path&&
      c.name===company.name&&c.matches===company.matches&&c.countries===company.countries)
    found.add(i)
  }
  check(rows.every((row,i)=>!row.community||found.has(i)))
}

function postings(data,company,row){
  check(data.meta?.version===company.version&&data.matches===company.matches&&
    (data.total===undefined||data.total===company.matches)&&
    Array.isArray(data.countries)&&data.countries.length===company.countries&&
    Array.isArray(data.cards)&&data.cards.length>0&&data.cards.length<=company.matches)
  // Reviewed groups can use several approved employer labels. These
  // numeric ids are comparable only inside the pinned edition.
  const ids=new Set()
  for(const card of data.cards){
    check(Number.isSafeInteger(card.id)&&card.id>0&&!ids.has(card.id)&&card.org===company.org&&
      (card.company===company.name||row.aliases?.includes(card.company)))
    ids.add(card.id)
  }
  return [...ids].sort((a,b)=>a-b).join(',')
}

// Inspect the JSON consumed by the application. Titles and related
// employers can mention a different company on the same page.
function page(bytes,company,row,index){
  const nodes=[parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))]
  let seed
  while(nodes.length){
    const node=nodes.pop()
    if(node.childNodes)for(const child of node.childNodes)nodes.push(child)
    if(node.tagName!=='script'&&node.tagName!=='meta')continue
    const attr=Object.fromEntries(node.attrs.map(a=>[a.name,a.value]))
    if(node.tagName==='meta'&&attr.name==='map-state'){
      const state=JSON.parse(attr.content)
      check(state.org===company.org&&state.employer===company.name)
    }
    if(node.tagName!=='script'||!['company-seed','map-data'].includes(attr.id))continue
    check(attr.type==='application/json'&&attr.src===undefined)
    const value=JSON.parse(node.childNodes[0].value)
    if(attr.id==='map-data')check(value.version===company.version&&value.companyIndex===index)
    else{
      check(!seed&&value?.profile)
      seed=value
    }
  }
  check(seed?.profile.version===company.version&&matches(seed.profile,company)&&
    !!seed.profile.community===!!row.community)
  // The host can show the same logo as the profile without downloading a
  // second directory in the form. Never copy caller-provided presentation.
  const {logo,inset,accent}=seed.profile
  const artwork=logo===row.logo&&typeof logo==='string'&&/^\/map-assets\/[a-f0-9]{24}-logo\.webp$/.test(logo)&&
    typeof inset==='boolean'&&inset===row.inset&&typeof accent==='string'&&/^#[a-f0-9]{6}$/i.test(accent)?
      {logo,inset,accent}:null
  return {ids:postings(seed.data,company,row),artwork}
}

// Pin every requested identity and route before the first reader runs.
// Names can repeat, but an org or profile can occur only once per edition.
function expectations(companies){
  check(Array.isArray(companies)&&companies.length>=1&&companies.length<=maxPublishedBoards)
  const expected=[],byOrg=new Map(),paths=new Set()
  for(const {org,name,matches,countries,version,profile:{path}} of companies){
    check(orgId(org)&&text(name)&&text(version)&&profilePath(path)&&
      Number.isSafeInteger(matches)&&matches>0&&Number.isSafeInteger(countries)&&countries>=0&&
      !byOrg.has(org)&&!paths.has(path)&&(!expected.length||version===expected[0].version))
    byOrg.set(org,expected.length)
    paths.add(path)
    expected.push({org,name,matches,countries,version,profile:{path}})
  }
  return {companies:expected,byOrg,paths}
}

async function verify(batch,readers,signal){
  const {companies}=batch
  check(readers.length>=2&&new Set(readers).size===readers.length&&readers.every(read=>typeof read==='function'))

  // Bracket the entire group of reads. An artwork update can move an
  // index without changing the catalog version.
  const pin=await version(readers[0],companies[0].version,signal)
  async function confirm(read){
    const current=await version(read,pin.version,signal)
    check(current.companies===pin.companies&&current.community===pin.community&&current.entities===pin.entities)
  }
  for(const read of readers.slice(1))await confirm(read)
  let companiesHash,communityHash
  const firstPages=[]
  for(const read of readers){
    const index=await dictionary(read,pin.companies,'companies',signal)
    companiesHash??=index.hash
    check(companiesHash===index.hash)
    const rows=companies.map(company=>directory(index.data,company))
    if(pin.community){
      const board=await dictionary(read,pin.community,'community',signal)
      communityHash??=board.hash
      check(communityHash===board.hash)
      community(board.data,batch,rows)
    }else check(rows.every(row=>!row.community))

    // Keep only the evidence needed to compare this profile across
    // replicas. A disagreement about optional artwork stays local to it.
    for(const [i,company] of companies.entries()){
      const bytes=await load(read,company.profile.path,'page',signal)
      const visible=page(bytes,company,rows[i],pin.companies)
      const first=firstPages[i]??=visible
      check(first.ids===visible.ids)
      if(first.artwork?.logo!==visible.artwork?.logo||first.artwork?.inset!==visible.artwork?.inset||
         first.artwork?.accent!==visible.artwork?.accent)first.artwork=null
      const result=json(await load(read,'/api/map?org='+company.org,'search',signal))
      check(postings(result,company,rows[i])===first.ids)
    }
  }
  for(const read of readers)await confirm(read)
  signal?.throwIfAborted()
  return companies.map((company,i)=>({...company,profile:{
    path:company.profile.path,index:pin.companies,...firstPages[i].artwork
  }}))
}

export async function replicaProofBatch(options){
  try{
    const {companies,readers,signal}=options
    signal?.throwIfAborted()
    check(Array.isArray(readers))
    const expected=expectations(companies)
    if(!signal)return await verify(expected,[...readers])
    // A caller-supplied reader may ignore its signal while opening the
    // response. Resolve promptly even then, and stop at the next await.
    const stopped=Promise.withResolvers()
    const abort=()=>stopped.resolve(null)
    signal.addEventListener('abort',abort,{once:true})
    try{return await Promise.race([verify(expected,[...readers],signal),stopped.promise])}
    finally{signal.removeEventListener('abort',abort)}
  }catch{return null}
}

export async function replicaProof(options){
  try{
    const {company,readers,signal}=options
    const proofs=await replicaProofBatch({companies:[company],readers,signal})
    return proofs?.[0]??null
  }catch{return null}
}

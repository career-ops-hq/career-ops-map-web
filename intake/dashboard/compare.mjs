// Compare a known single board in a privately pinned release. This is a
// reader, never a production receipt. Both Map and MCP can change mid-read.
// Check their versions again after the last page before exposing any row.
import {checkRehearsalBoard} from '../observe-mcp.mjs'
import {confirmedCatalog} from '../mcp-status.mjs'

const check=ok=>{if(!ok)throw Error('Release evidence is incomplete')}
const text=x=>typeof x==='string'&&x.trim().length>0
const address=x=>{const u=new URL(x);return u.protocol==='https:'&&!u.username&&!u.password}
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)

export async function inspectCompany({board,version,digest,map,app,signal}){
  try{
    const {name,slug,org,rows}=board
    check(hash(digest)&&text(version)&&text(name)&&name.length<=100&&
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)&&/^[a-f0-9]{20}$/.test(org)&&
      Array.isArray(rows)&&rows.length>0&&rows.length<=500)
    const expected=new Map(),lookup=new Map()
    for(const {number,card} of rows){
      check(Number.isSafeInteger(number)&&number>0&&!lookup.has(number)&&card.listing.state==='listed'&&
        card.employer.name===name&&text(card.title)&&text(card.url)&&address(card.url)&&
        /^jc_[a-f0-9]{24}$/.test(card.id)&&!expected.has(card.id))
      lookup.set(number,card.id)
      expected.set(card.id,{title:card.title,url:card.url,place:(card.locations??[]).join(' · ')})
    }
    const size=expected.size
    async function read(res){
      signal?.throwIfAborted()
      check(res.ok&&!res.redirected)
      const value=await res.json()
      signal?.throwIfAborted()
      return value
    }
    let catalog
    async function pinned(){
      const v=await read(await map('/map-version.json',{signal}))
      check(v.version===version)
      const status=await read(await app.fetch(new Request('http://localhost/status',{signal})))
      const current=confirmedCatalog(status)
      check(current.digest===digest)
      catalog??=current
      return JSON.stringify([v.companies,v.entities,v.community,status.store.generation,current])
    }
    signal?.throwIfAborted()
    const first=await pinned()
    const found=new Set()
    let turn=0
    // A numeric rowid is only meaningful in this exact edition. The operator
    // resolves it from posting.ref when opening the private snapshot.
    while(found.size<size){
      check(++turn<=size)
      const params=new URLSearchParams({org,employer:name,exact:1,view:'jobs',offset:String(found.size)})
      const data=await read(await map('/api/map?'+params,{signal}))
      check(data.meta.version===version&&data.matches===size&&data.offset===found.size&&
        Array.isArray(data.cards)&&data.cards.length>0)
      for(const row of data.cards){
        const id=lookup.get(row.id),item=expected.get(id)
        check(item&&!found.has(id)&&row.org===org&&row.company===name&&
          row.url===item.url&&row.title===item.title&&row.location===item.place)
        found.add(id)
      }
    }
    // Employer search uses words. "Stride Health" also returns a different
    // employer containing both words. Verify the approved IDs and their full
    // details, including any page that contains only the other employer.
    async function call(name,args){
      const id=++turn
      const request=new Request('http://localhost/mcp',{method:'POST',signal,
        headers:{'content-type':'application/json'},
        body:JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',
          params:{name,arguments:args}})})
      const reply=await read(await app.fetch(request))
      check(reply.id===id&&!reply.error&&!reply.result?.isError)
      return reply.result.structuredContent
    }
    const mcp=await checkRehearsalBoard({catalog,cards:rows.map(r=>r.card),call,signal})
    check(mcp===size&&await pinned()===first)
    // Only the fields visible on the two public readers cross this boundary.
    return {href:'/map/company/'+slug,version,map:found.size,mcp,
      jobs:[...found].map(id=>({id,...expected.get(id)})),at:new Date().toISOString()}
  }catch{throw Error('Cannot verify both readers')}
}

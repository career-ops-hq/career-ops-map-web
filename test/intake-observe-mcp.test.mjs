import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {getEventListeners} from 'node:events'
import {destinationReceipts} from '../intake/destination-receipts.mjs'
import {observeMcp} from '../intake/observe-mcp.mjs'

const hash=s=>createHash('sha256').update(s).digest('hex')
const version=hash('served catalog'),next=hash('replacement')
const key='board\nlever\neu\nfictional',identity=hash('owner'),batch=hash('sealed')
const name='Fictional Labs',search='search_postings',details='get_postings'
const hit=({id,title,url,employer,locations})=>({id,title,url,employer,locations})

function card(i,region='eu',employer=name){
  const posting_id='role-'+i
  const source={kind:'employer_board',ats:'lever',region,board:'Fictional',posting_id}
  return {id:'jc_'+hash('board\nlever\n'+region+'\nfictional\n'+posting_id).slice(0,24),
    title:'Synthetic '+i,url:'https://'+region+'.example.invalid/'+posting_id,
    employer:{name:employer},locations:['North','South'],source,
    listing:{state:'listed',first_seen_at:'2026-12-19T00:00:00Z'}}
}

// Each adapter has an independent copy. The expected cards and response
// objects must never change together by aliasing the same test data.
function fixture(n=2){
  const cards=Array.from({length:n},(_,i)=>card(i))
  const tasks=cards.map(c=>({source:key,posting_id:c.source.posting_id,card_id:c.id,
    revision:hash(JSON.stringify(c))})).reverse()
  const observations={owner:{decision:'approved',key,identity},
    reading:{key,identity,n,batch,complete:true,tasks,removed:[]},
    map:{version:null,receipt:{destination:'map',scope:'local',key,identity,batch,complete:true,
      version:'mybuild-r'+'a'.repeat(24),verified:structuredClone(tasks),absent:[]}},
    mcp:{receipt:null}}
  const controller=new AbortController(),{signal}=controller
  const store=new Map(structuredClone(cards).map(c=>[c.id,c]))
  const f={calls:[],versions:[version,version],controller,store,observations,cards,
    hits:structuredClone(cards.map(hit)),pageSize:50}
  f.input={observations,cards,signal,
    async readVersion(s){
      assert.equal(s,signal)
      f.calls.push({tool:'version'})
      return f.versions.shift()
    },
    async call(tool,args,s){
      assert.equal(s,signal)
      f.calls.push({tool,args:structuredClone(args)})
      let data
      if(tool===search){
        const start=Number(args.cursor??0),end=start+f.pageSize
        data={total:f.hits.length,results:f.hits.slice(start,end),next_cursor:end<f.hits.length?String(end):null}
      }else{
        assert.equal(tool,details)
        data={results:args.ids.map(id=>store.get(id)).reverse()}
      }
      data.catalog={digest:version}
      f.change?.(tool,data,args)
      return data
    }}
  return f
}

async function pending(f){
  assert.deepEqual(await observeMcp(f.input),{receipt:null})
  return f.calls.map(c=>c.tool)
}

// readVersion unwraps /status.catalog. A tool can omit its digest but
// must still identify the build and the two public contracts.
const toolCatalog=()=>({built_at:'2026-12-19T13:45:06.123Z',contracts:{index:'2.0',job_card:'1.0'}})
const statusCatalog=()=>({...toolCatalog(),digest:version})
function statusFixture(n=2,adjust){
  const f=fixture(n)
  f.versions=[statusCatalog(),statusCatalog()]
  f.change=(tool,data,args)=>{
    data.catalog=toolCatalog()
    adjust?.(tool,data,args)
  }
  return f
}

test('two matching status catalogs bind digestless search pages and all detail batches',async()=>{
  const f=statusFixture(51,(tool,data,args)=>{
    if(tool===details&&args.ids.length===1)data.catalog.digest=version
  })
  const result=await observeMcp(f.input)
  assert.deepEqual(f.calls.map(c=>c.tool),['version',search,search,details,details,'version'])
  assert.deepEqual(result,{version,receipt:{destination:'mcp',key,identity,batch,version,
    scope:'published',complete:true,verified:f.observations.reading.tasks,absent:[]}})
  assert.equal(destinationReceipts({...f.observations,mcp:result}).mcp.status,'confirmed')
})

test('never mix the two status modes or downgrade the evidence required from either tool',async()=>{
  const replies=[
    {catalog:undefined,valid:['string']},
    {catalog:{digest:version},valid:['string']},
    {catalog:toolCatalog(),valid:['full']},
    {catalog:statusCatalog(),valid:['string','full']},
    {catalog:{...statusCatalog(),digest:next},valid:[]}
  ]
  const modes=['string','full']
  for(const start of modes)for(const end of modes){
    for(const page of replies)for(const group of replies){
      const f=fixture()
      f.versions=[start,end].map(mode=>mode==='full'?statusCatalog():version)
      f.change=(tool,data)=>{
        const {catalog}=tool===search?page:group
        if(catalog===undefined)delete data.catalog
        else data.catalog=structuredClone(catalog)
      }
      if(!page.valid.includes(start))assert.deepEqual(await pending(f),['version',search])
      else if(!group.valid.includes(start))assert.deepEqual(await pending(f),['version',search,details])
      else if(start!==end)assert.deepEqual(await pending(f),['version',search,details,'version'])
      else{
        const mcp=await observeMcp(f.input)
        assert.equal(destinationReceipts({...f.observations,mcp}).mcp.status,'confirmed')
      }
    }
  }
})

test('a full status needs a real UTC instant, both contract strings and a digest',async()=>{
  for(const built_at of ['2024-02-29T23:59:59Z','2026-12-19T13:45:06.000123Z','2026-12-19T13:45:06+00:00']){
    const f=statusFixture(1,(_,data)=>{data.catalog.built_at=built_at})
    for(const status of f.versions)status.built_at=built_at
    assert.equal((await observeMcp(f.input)).version,version)
  }
  for(const invalid of [
    {built_at:null},{built_at:'2026-12-19'},{built_at:'2026-02-29T00:00:00Z'},
    {built_at:'2026-12-19T24:00:00Z'},{built_at:'2026-12-19T13:45:06'},{built_at:'2026-12-19T13:45:06+02:00'},
    {contracts:null},{contracts:[]},{contracts:{index:'2.0'}},{contracts:{index:2,job_card:'1.0'}},
    {contracts:{index:'2.0',job_card:' '}},{digest:undefined},{digest:version.slice(1)},{digest:'z'.repeat(64)}
  ]){
    const f=statusFixture()
    Object.assign(f.versions[0],invalid)
    assert.deepEqual(await pending(f),['version'])
  }
})

test('every page and detail batch must identify the same build and contracts, even with a digest',async()=>{
  for(const stage of [search,details]){
    for(const change of [
      data=>{delete data.catalog},data=>{data.catalog={digest:version}},
      data=>{delete data.catalog.built_at},data=>{delete data.catalog.contracts},
      data=>{data.catalog.built_at='2026-12-19T13:45:06.124Z'},
      data=>{data.catalog.contracts.index='2.1'},data=>{data.catalog.contracts.job_card='1.1'},
      data=>{data.catalog.digest=next},data=>{data.catalog.digest=null},data=>{data.digest=next}
    ]){
      const f=statusFixture(2,(tool,data)=>{
        if(tool===stage){
          data.catalog.digest=version
          change(data)
        }
      })
      assert.deepEqual(await pending(f),stage===search?['version',search]:['version',search,details])
    }
    const later=statusFixture(51,(tool,data,args)=>{
      if(tool===stage&&(args.cursor||args.ids?.length===1))data.catalog.contracts.index='changed'
    })
    assert.deepEqual(await pending(later),stage===search?['version',search,search]:
      ['version',search,search,details,details])
  }
})

test('the closing status must match the entire opening object, including its type and extra fields',async()=>{
  for(const end of [
    version,toolCatalog(),{...statusCatalog(),digest:next},{...statusCatalog(),built_at:'2026-12-20T13:45:06Z'},
    {...statusCatalog(),contracts:{index:'2.0',job_card:'1.1'}},
    {...statusCatalog(),contracts:{index:'2.1',job_card:'1.0'}},{...statusCatalog(),extra:'changed'}
  ]){
    const f=statusFixture()
    f.versions[1]=end
    assert.deepEqual(await pending(f),['version',search,details,'version'])
  }
})

test('never follow a mutable status object across an awaited tool or the final status read',async()=>{
  for(const stage of [search,details]){
    const f=statusFixture(),first=f.versions[0],{call}=f.input
    f.versions[1]=first
    f.input.call=async(...args)=>{
      const data=await call(...args)
      if(args[0]===stage){
        first.contracts.job_card='changed'
        data.catalog.contracts=first.contracts
      }
      return data
    }
    assert.deepEqual(await pending(f),stage===search?['version',search]:['version',search,details])
  }
  const f=statusFixture(),first=f.versions[0],{readVersion}=f.input
  f.input.readVersion=async signal=>{
    const result=await readVersion(signal)
    if(!f.versions.length)first.digest=next
    return result
  }
  assert.deepEqual(await pending(f),['version',search,details,'version'])
})

test('exhaust employer results but attest only the sealed regional postings, independently of Map',async()=>{
  const f=fixture(),before=structuredClone(f.observations)
  f.pageSize=2
  f.hits=[hit(card(0,'us')),hit(card(1,'us','Fictional Labs West')),...f.hits.toReversed(),hit(card(3,'us'))]
  const mcp=await observeMcp(f.input)
  assert.deepEqual(mcp,{version,receipt:{destination:'mcp',key,identity,batch,version,
    scope:'published',complete:true,verified:before.reading.tasks,absent:[]}})
  assert.deepEqual(f.calls,[
    {tool:'version'},{tool:search,args:{employers:[name],limit:50}},
    {tool:search,args:{employers:[name],limit:50,cursor:'2'}},
    {tool:search,args:{employers:[name],limit:50,cursor:'4'}},
    {tool:details,args:{ids:f.cards.map(c=>c.id)}},{tool:'version'}
  ])
  assert.deepEqual(f.observations,before)
  const decision=destinationReceipts({...f.observations,mcp})
  assert.deepEqual([decision.map.status,decision.mcp.status,decision.mcp.verified],['projected','confirmed',2])
  mcp.receipt.verified[0].revision=next
  assert.deepEqual(f.observations,before)
})

test('invalid consent, withdrawals or a different handoff stop before the first adapter call',async()=>{
  for(const change of [
    ({owner})=>{owner.decision='review'},({owner})=>{owner.decision='rejected'},
    ({owner})=>{owner.identity=next},({reading})=>{reading.complete=false},
    ({reading})=>reading.removed.push(card(9).id),({reading})=>{reading.removed=undefined},
    ({reading})=>{reading.tasks[0].revision='invalid'},({reading})=>reading.tasks.pop(),
    ({cards})=>cards.pop(),({cards})=>{cards[1]=cards[0]},
    ({cards})=>{cards[0].source.posting_id='other'},({cards})=>{cards[0].source.region='us'},
    ({cards})=>{cards[0].source.board='other'},({cards})=>{cards[0].listing.state='not_listed'},
    ({cards})=>{cards[1].employer.name='Different'},({cards})=>{cards[1].title=''},
    ({cards})=>cards.forEach(c=>{c.employer.name='a'.repeat(101)})
  ]){
    const f=fixture()
    change({...f.observations,cards:f.cards})
    assert.deepEqual(await pending(f),[])
  }
  assert.deepEqual(await pending(fixture(0)),[])
  assert.deepEqual(await pending(fixture(501)),[])
})

test('the first page cannot certify an incomplete, duplicated or unstable search',async()=>{
  for(const change of [
    d=>{d.total=3},d=>{delete d.total},d=>{d.total=1},d=>{d.total=2.5},
    d=>{d.next_cursor='extra'},d=>{d.results=[]},d=>{d.results[1]=d.results[0]},
    d=>{d.results[1]=hit(card(1,'us'))},d=>{d.partial=true},d=>{d.complete=false},
    d=>{d.isError=true},d=>{d.truncated=true},d=>{d.has_more=true}
  ]){
    const f=fixture()
    f.change=(_,data)=>change(data)
    assert.deepEqual(await pending(f),['version',search])
  }
  for(const change of [d=>{d.total++},d=>{d.results[0]=hit(card(0))},d=>{d.next_cursor=1}]){
    const f=fixture()
    f.pageSize=2
    f.hits.push(hit(card(9,'us')))
    f.change=(_,data,args)=>{if(args.cursor)change(data)}
    assert.deepEqual(await pending(f),['version',search,search])
  }
})

test('search accepts the exact top-level first_seen_at or an omitted field',async()=>{
  for(const present of [true,false]){
    const f=statusFixture(1)
    f.hits[0].posted_on=null
    if(present)f.hits[0].first_seen_at=f.cards[0].listing.first_seen_at
    const mcp=await observeMcp(f.input)
    assert.equal(destinationReceipts({...f.observations,mcp}).mcp.status,'confirmed')
    assert.deepEqual(f.calls.map(c=>c.tool),['version',search,details,'version'])
  }
})

test('a conflicting first_seen_at on either search page stops before detail reads',async()=>{
  for(const page of [0,1]){
    for(const value of ['2026-12-18T00:00:00Z','2026-12-19T00:00:00.000Z',null]){
      const f=statusFixture(2)
      f.pageSize=1
      for(const [i,row] of f.hits.entries())row.first_seen_at=f.cards[i].listing.first_seen_at
      f.hits[page].first_seen_at=value
      assert.deepEqual(await pending(f),page===0?['version',search]:['version',search,search])
    }
  }
})

test('check visible fields in search and the complete public card in details',async()=>{
  for(const change of [{title:'Old'},{url:'https://other.invalid/'},{locations:['South','North']},
    {posted_on:'2026-12-10'},
    {employer:{name:'Another'}},{source:{region:'us'}},{listing:{state:'not_listed'}}]){
    const f=fixture()
    Object.assign(f.hits[1],change)
    assert.deepEqual(await pending(f),['version',search])
  }
  for(const change of [
    d=>{d.results[0].listing.first_seen_at='2026-12-18T00:00:00Z'},
    d=>{d.results[0].title='Old'},d=>{d.results[0].source.region='us'},d=>{d.results.pop()},
    d=>{d.results[0]=d.results[1]},d=>{d.results[0]=card(3,'us')},
    d=>{d.results.push(card(3,'us'))},d=>{d.total=3},d=>{d.next_cursor='partial'},
    d=>{d.missing=[d.results[0].id]},d=>{d.not_found_ids=[d.results[1].id]}
  ]){
    const f=fixture()
    f.change=(tool,data)=>{if(tool===details)change(data)}
    assert.deepEqual(await pending(f),['version',search,details])
  }
})

test('a pinned digest must agree with both reads and all supplied response versions',async()=>{
  const f=fixture()
  f.versions=[version,next]
  assert.deepEqual(await pending(f),['version',search,details,'version'])
  for(const initial of [undefined,'2.0',version.slice(1),{digest:version}]){
    const bad=fixture()
    bad.versions=[initial,initial]
    assert.deepEqual(await pending(bad),['version'])
  }
  for(const stage of [search,details]){
    for(const conflicting of [{catalog:{digest:next}},{catalog:{}},{version:next},{catalog_digest:next},{digest:next}]){
      const bad=fixture()
      bad.change=(tool,data)=>{if(tool===stage)Object.assign(data,conflicting)}
      assert.deepEqual(await pending(bad),stage===search?['version',search]:['version',search,details])
    }
  }
  const bare=fixture()
  bare.change=(_,data)=>{delete data.catalog}
  assert.equal((await observeMcp(bare.input)).version,version)
})

test('stop on cyclic cursors, unbounded pagination or oversized result sets',async()=>{
  const cycle=fixture(4)
  cycle.pageSize=1
  cycle.change=(_,data,args)=>{if(args.cursor==='2')data.next_cursor='1'}
  assert.deepEqual(await pending(cycle),['version',search,search,search])
  const long=fixture(21)
  long.pageSize=1
  assert.deepEqual(await pending(long),['version',...Array(20).fill(search)])
  const huge=fixture()
  huge.change=(_,data)=>{data.total=1001}
  assert.deepEqual(await pending(huge),['version',search])
  const oversized=fixture(51)
  oversized.pageSize=51
  assert.deepEqual(await pending(oversized),['version',search])
})

test('the maximum board plus 500 other matches uses 20 search and 10 detail calls',async()=>{
  const f=fixture(500)
  f.hits.unshift(...Array.from({length:500},(_,i)=>hit(card(i,'us'))))
  const mcp=await observeMcp(f.input)
  assert.equal(destinationReceipts({...f.observations,mcp}).mcp.verified,500)
  assert.equal(f.calls.length,32)
  assert.equal(f.calls.filter(c=>c.tool===search).length,20)
  const chunks=f.calls.filter(c=>c.tool===details)
  assert.equal(chunks.length,10)
  assert.ok(chunks.every(c=>c.args.ids.length===50))
  assert.deepEqual(chunks.flatMap(c=>c.args.ids),f.cards.map(c=>c.id))
})

test('detail membership is per request, including the last partial chunk',async()=>{
  const f=fixture(51)
  f.change=(tool,data)=>{if(tool===details)data.results[0]=f.store.get(f.cards[50].id)}
  assert.deepEqual(await pending(f),['version',search,search,details])
  const ok=fixture(51)
  const mcp=await observeMcp(ok.input)
  assert.equal(mcp.receipt.verified.length,51)
  assert.deepEqual(ok.calls.filter(c=>c.tool===details).map(c=>c.args.ids.length),[50,1])
})

test('abort, loss of permission, input drift and adapter errors stop further reads',async()=>{
  const stopped=fixture()
  stopped.controller.abort(Error('private reason'))
  assert.deepEqual(await pending(stopped),[])
  for(const change of [
    f=>f.controller.abort(Error('private reason')),
    f=>{f.observations.owner.decision='rejected'},
    f=>{f.observations.reading.batch=next},
    f=>{f.observations.reading.tasks[0].revision=next},
    f=>{f.cards[0].title='Changed'},
    ()=>{throw Error('private adapter error')}
  ]){
    for(const step of [1,2,3,4]){
      const f=fixture()
      for(const field of ['readVersion','call']){
        const adapter=f.input[field]
        f.input[field]=async(...args)=>{
          const value=await adapter(...args)
          if(f.calls.length===step)change(f)
          return value
        }
      }
      assert.deepEqual(await pending(f),['version',search,details,'version'].slice(0,step))
    }
  }
})

test('cancellation stops waiting for a stuck adapter and releases the abort listener',async()=>{
  assert.deepEqual(await observeMcp(null),{receipt:null})
  for(const field of ['readVersion','call']){
    const f=fixture()
    f.input[field]=()=>{
      f.controller.abort(Error('private reason'))
      return new Promise(()=>{})
    }
    const outcome=await Promise.race([observeMcp(f.input),new Promise(resolve=>setImmediate(resolve,'stuck'))])
    assert.deepEqual(outcome,{receipt:null})
    assert.deepEqual(getEventListeners(f.input.signal,'abort'),[])
  }
  const f=fixture()
  await observeMcp(f.input)
  assert.deepEqual(getEventListeners(f.input.signal,'abort'),[])
})

test('a saved success never substitutes for fresh adapter evidence after restart',async()=>{
  const f=fixture()
  f.observations.mcp=await observeMcp(f.input)
  const restored=JSON.parse(JSON.stringify(f.observations))
  assert.equal(destinationReceipts(restored).mcp.status,'confirmed')
  const mcp=await observeMcp({...f.input,observations:restored,readVersion:async()=>next})
  assert.deepEqual(mcp,{receipt:null})
  assert.equal(destinationReceipts({...restored,mcp}).mcp.status,'pending')
  assert.equal(restored.mcp.version,version)
})

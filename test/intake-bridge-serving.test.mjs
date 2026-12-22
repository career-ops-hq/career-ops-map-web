import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {getEventListeners} from 'node:events'
import {verifyServedJobs} from '../intake/bridge/serving.mjs'

const hash=s=>createHash('sha256').update(s).digest('hex')
const digest=hash('current'),built_at='2026-12-19T13:45:06.123Z'
const search='search_postings',detail='get_postings',status='status'
const contracts={index:'2.0',job_card:'1.0'}

function board(account,n=1,region='eu',name='Employer '+account){
  const key='board\nlever\n'+region+'\n'+account.toLowerCase(),identity=hash(key)
  const cards=Array.from({length:n},(_,i)=>{
    const posting_id='role-'+i
    return {id:'jc_'+hash(key+'\n'+posting_id).slice(0,24),employer:{name},title:'Analyst',
      url:'https://'+region+'.example.invalid/'+account+'/'+i+'?lang=es&team=a%2Bb#apply',
      source:{kind:'employer_board',ats:'lever',region,board:account,posting_id},
      locations:['North','South'],listing:{state:'listed',first_seen_at:built_at}}
  })
  const tasks=cards.map(c=>({source:key,posting_id:c.source.posting_id,card_id:c.id,
    revision:hash(JSON.stringify(c))})).reverse()
  return {owner:{key,identity,decision:'approved'},cards,
    reading:{key,identity,n,batch:hash('batch '+region),complete:true,tasks,removed:[]}}
}

function fixture(expected=[board('One'),board('Two')]){
  const head={available:true,catalog:{digest,built_at,contracts:{...contracts}},
    store:{phase:'ready',generation:12,failed:{unreachable:0,rows_missing:0,query_failed:0},
      skipped:{card_not_json:0,id_not_the_cards:0}}}
  const all=structuredClone(expected.flatMap(b=>b.cards))
  const store=new Map(all.map(c=>[c.id,c]))
  const controller=new AbortController()
  const f={calls:[],all,head,controller,pageSize:50}
  f.input={base:digest,expected,signal:controller.signal,async call(name,args,signal){
    signal.throwIfAborted()
    f.calls.push({name,args:structuredClone(args)})
    let response
    if(name===status)response=head
    else{
      const catalog={built_at,contracts:{...contracts}}
      if(name===search){
        const hits=f.all.filter(c=>c.employer.name.includes(args.employers[0]))
        const start=Number(args.cursor??0),end=start+f.pageSize
        response={catalog,total:hits.length,next_cursor:end<hits.length?String(end):null,
          results:hits.slice(start,end).map(({id,employer,title,url,locations})=>({id,employer,title,url,locations}))}
      }else{
        assert.equal(name,detail)
        const results=args.ids.map(id=>store.get(id)).reverse()
        response={catalog,total:results.length,results}
      }
    }
    const data=structuredClone(response)
    await f.adjust?.(name,data,args)
    return data
  }}
  return f
}

const names=f=>f.calls.map(c=>c.name)
async function pending(f){
  assert.deepEqual(await verifyServedJobs(f.input),{state:'pending'})
  return names(f)
}

test('one edition, one search per exact name and one combined detail read for small boards',async()=>{
  const expected=[board('Twin',2),board('Twin',1,'us'),board('Third',3)]
  const f=fixture(expected),original=structuredClone(expected)
  const sibling=board('Other',1,'eu','Employer Twin Labs')
  f.all.unshift(...sibling.cards)
  f.pageSize=2
  assert.deepEqual(await verifyServedJobs(f.input),{state:'verified',version:digest,boards:3,postings:6})
  assert.deepEqual(names(f),[status,search,search,search,search,detail,status])
  assert.deepEqual(f.calls.slice(1,5).map(c=>c.args),[
    {employers:['Employer Twin'],limit:50},{employers:['Employer Twin'],limit:50,cursor:'2'},
    {employers:['Employer Third'],limit:50},{employers:['Employer Third'],limit:50,cursor:'2'}
  ])
  assert.deepEqual(Object.keys(f.calls[5].args),['ids'])
  assert.deepEqual(f.calls[5].args.ids.toSorted(),expected.flatMap(b=>b.cards.map(c=>c.id)).sort())
  assert.deepEqual(expected,original)
  assert.deepEqual(f.calls[0].args,{})
  assert.deepEqual(f.calls.at(-1).args,{})
})

test('a pending board holds the batch and the next invocation reads fresh evidence',async()=>{
  const f=fixture([board('Prior'),board('Waiting'),board('Later')])
  delete f.input.base
  const [missing]=f.all.splice(1,1)
  assert.deepEqual(await pending(f),[status,search,search])
  f.all.push(missing)
  f.calls.length=0
  assert.deepEqual(await verifyServedJobs(f.input),{state:'verified',version:digest,boards:3,postings:3})
  assert.deepEqual(names(f),[status,search,search,search,detail,status])
})

test('a same-name page of the right size cannot replace the other regional source',async()=>{
  const f=fixture([board('Twin'),board('Twin',1,'us')])
  f.all[1]=board('Other',1,'us','Employer Twin').cards[0]
  assert.deepEqual(await pending(f),[status,search])
})

test('a bad handoff, duplicate source or globally repeated card consumes no quota',async()=>{
  for(const change of [
    b=>{b.owner.decision='review'},b=>{b.reading.complete=false},b=>{b.reading.n++},
    b=>{b.cards[0].source.region='us'},b=>{b.cards[0].source.posting_id='other'},
    b=>{b.cards[0].listing.state='withdrawn'},b=>{b.reading.tasks[0].revision='invalid'},
    b=>{b.reading.removed=[board('Old').cards[0].id]}
  ]){
    const f=fixture()
    change(f.input.expected[1])
    assert.deepEqual(await pending(f),[])
  }
  for(const entries of [[],[board('Same'),board('Same')],Array.from({length:26},(_,i)=>board('B'+i))])
    assert.deepEqual(await pending(fixture(entries)),[])
  const f=fixture()
  const [a,b]=f.input.expected
  b.reading.tasks[0].card_id=b.cards[0].id=a.cards[0].id
  assert.deepEqual(await pending(f),[])
})

test('all pages are mandatory, including trailing namesakes and stable, bounded cursors',async()=>{
  for(const corrupt of [
    d=>{d.total++},d=>{d.next_cursor='1'},d=>{d.next_cursor=''},
    d=>{d.results=[]},d=>{d.partial=true},d=>{d.has_more=false},
    (d,f)=>{d.results[0].id=f.all[0].id}
  ]){
    const f=fixture([board('Twin')])
    f.all.push(...board('Other',2,'us','Employer Twin Labs').cards)
    f.pageSize=1
    f.adjust=(name,d,args)=>{if(name===search&&args.cursor==='1')corrupt(d,f)}
    assert.deepEqual(await pending(f),[status,search,search])
  }
  const f=fixture([board('Small',21)])
  f.pageSize=1
  assert.deepEqual(await pending(f),[status,...Array(20).fill(search)])
})

test('combined replies retain partial errors, missing IDs, duplicates and extra rows',async()=>{
  for(const corrupt of [
    d=>{d.partial=true},d=>{d.truncated=true},d=>{d.error='private'},d=>{d.isError=true},
    d=>{d.missing_ids=['unavailable']},d=>{d.next_cursor='another'},d=>{d.total--},
    d=>{d.results.pop()},d=>{d.results.push(board('Extra').cards[0])},
    d=>{d.results[1]=d.results[0]},d=>{d.results[0].source.posting_id='other'},
    d=>{d.results[0].listing.first_seen_at='2026-01-01T00:00:00Z'}
  ]){
    const f=fixture()
    f.adjust=(name,d)=>{if(name===detail)corrupt(d)}
    assert.deepEqual(await pending(f),[status,search,search,detail])
  }
})

test('search projections and complete details independently bind links, names, locations and editions',async()=>{
  for(const tool of [search,detail]){
    for(const corrupt of [
      d=>{d.results[0].url=d.results[0].url.split('#')[0]},
      d=>{d.results[0].title='Another'},d=>{d.results[0].employer.name='Other'},
      d=>{d.results[0].locations.reverse()},d=>{d.results[0].source={region:'us'}},
      d=>{delete d.catalog},d=>{d.catalog.built_at='2026-01-01T00:00:00Z'},
      d=>{d.catalog.contracts.index='another'},d=>{d.catalog.digest=hash('later')},
      d=>{d.catalog_digest=hash('later')}
    ]){
      const f=fixture()
      f.adjust=(name,d)=>{if(name===tool)corrupt(d)}
      assert.deepEqual(await pending(f),tool===search?[status,search]:[status,search,search,detail])
    }
  }
})

test('the required base and both ready status readings fence the entire invocation',async()=>{
  const different=fixture()
  different.input.base=hash('not current')
  assert.deepEqual(await pending(different),[status])
  for(const change of [
    d=>{d.available=false},d=>{d.store.phase='loading'},d=>{d.store.failed.query_failed=1},
    d=>{d.store.skipped.unknown=1},d=>{d.catalog.contracts.index=''}
  ]){
    const f=fixture()
    change(f.head)
    assert.deepEqual(await pending(f),[status])
  }
  for(const change of [
    d=>{d.store.generation++},d=>{d.catalog.digest=hash('later')},d=>{d.store.failed.rows_missing=1},
    d=>{d.catalog.built_at='2026-01-01T00:00:00Z'},d=>{d.catalog.contracts.job_card='later'}
  ]){
    const f=fixture()
    delete f.input.base
    f.adjust=(name,d)=>{if(name===status&&f.calls.length>1)change(d)}
    assert.deepEqual(await pending(f),[status,search,search,detail,status])
  }
})

test('full pages and pooled tails stay within 50 IDs, without repeating any detail',async()=>{
  const expected=[board('One',51),board('Two',50),board('Three',14)]
  const f=fixture(expected)
  assert.deepEqual(await verifyServedJobs(f.input),{state:'verified',version:digest,boards:3,postings:115})
  const details=f.calls.filter(c=>c.name===detail).map(c=>c.args.ids)
  assert.deepEqual(details.map(ids=>ids.length).sort(),[15,50,50])
  assert.deepEqual(details.flat().sort(),f.all.map(c=>c.id).sort())
  assert.deepEqual(names(f),[status,search,search,search,search,detail,detail,detail,status])
})

test('25 small boards share two status reads and a single detail request',async()=>{
  const f=fixture(Array.from({length:25},(_,i)=>board('Tenant'+String(i).padStart(2,'0'))))
  assert.deepEqual(await verifyServedJobs(f.input),{state:'verified',version:digest,boards:25,postings:25})
  assert.deepEqual(names(f),[status,...Array(25).fill(search),detail,status])
})

test('several pooled replies can follow full pages without a detail total',async()=>{
  const f=fixture([101,49,26,74].map((n,i)=>board('Tenant'+i,n)))
  f.adjust=(name,d)=>{if(name===detail)delete d.total}
  assert.deepEqual(await verifyServedJobs(f.input),{state:'verified',version:digest,boards:4,postings:250})
  const batches=f.calls.filter(c=>c.name===detail).map(c=>c.args.ids)
  assert.deepEqual(batches.map(ids=>ids.length),[50,50,50,50,50])
  assert.deepEqual(batches.flat().sort(),f.all.map(c=>c.id).sort())
})

test('a failed detail batch stops the next request, including after a shared reply',async()=>{
  for(const sizes of [[50,50,5],[20,20,20],[51,51,48]]){
    const f=fixture(sizes.map((n,i)=>board('Tenant'+i,n)))
    f.adjust=(name,d)=>{if(name===detail)d.results.at(-1).url+='changed'}
    const calls=await pending(f)
    assert.equal(calls.filter(n=>n===detail).length,1)
  }
})

test('abort releases blocked observers even if the transport never settles',async()=>{
  for(const tool of [status,search,detail]){
    const f=fixture(),started=Promise.withResolvers()
    f.adjust=name=>{
      if(name===tool){
        started.resolve()
        return new Promise(()=>{})
      }
    }
    const result=pending(f)
    await started.promise
    f.controller.abort()
    assert.equal((await result).at(-1),tool)
    assert.equal(getEventListeners(f.input.signal,'abort').length,0)
  }
})

test('no calls after cancellation, changed input or a private adapter error',async()=>{
  const f=fixture()
  f.controller.abort()
  assert.deepEqual(await pending(f),[])
  for(const change of [
    ()=>{throw Error('private transport error')},
    f=>{f.input.expected[0].owner.decision='review'},
    f=>{f.input.expected[0].cards[0].url+='changed'}
  ]){
    const g=fixture()
    g.adjust=name=>{if(name===search)change(g)}
    assert.deepEqual(await pending(g),[status,search])
  }
})

test('a queued board that loses permission consumes no search or detail quota',async()=>{
  const f=fixture()
  f.adjust=name=>{if(name===search)f.input.expected[1].owner.decision='review'}
  assert.deepEqual(await pending(f),[status,search])
})

test('replacing a whole input board during verification cannot certify the replacement',async()=>{
  const f=fixture()
  f.adjust=name=>{if(name===detail)f.input.expected[1]=board('Changed')}
  await pending(f)
})

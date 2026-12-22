import test from 'node:test'
import assert from 'node:assert/strict'
import {inspectCompany} from '../intake/dashboard/compare.mjs'

// A row number belongs to one Map edition. A posting id is shared with MCP.
// Paginate the two surfaces differently and deliberately reverse MCP order.
function fixture(){
  const name='A & B',org='c'.repeat(20),slug='a-b',digest='a'.repeat(64),version='feb-01'
  const rows=Array.from({length:3},(_,i)=>({number:i+5,card:{
    id:'jc_'+String(i+1).padStart(24,'0'),listing:{state:'listed'},title:'Title '+i,
    employer:{name},url:'https://example.org/careers/'+i,locations:['A','B'],
    secret:'never export'
  }}))
  const web=rows.map(({number,card})=>({id:number,title:card.title,url:card.url,company:name,org,location:'A · B'}))
  const mcp=rows.map(r=>structuredClone(r.card)).reverse()
  const catalog={built_at:'2026-01-01T10:00:00Z',contracts:{index:'2.0',job_card:'1.0'}}
  const state={available:true,catalog:{...catalog,digest},store:{generation:7,phase:'ready',
    failed:{unreachable:0,rows_missing:0,query_failed:0},
    skipped:{card_not_json:0,id_not_the_cards:0}}}
  const published={version,companies:'v1'}
  let calls=0
  const map=async path=>{
    calls++
    if(path==='/map-version.json')return Response.json(published)
    const p=new URL(path,'https://example.org').searchParams
    assert.equal(p.get('org'),org)
    assert.equal(p.get('employer'),name)
    assert.equal(p.get('exact'),'1')
    const offset=Number(p.get('offset'))
    return Response.json({meta:{version},matches:3,offset,cards:web.slice(offset,offset+2)})
  }
  const app={fetch:async req=>{
    calls++
    if(new URL(req.url).pathname==='/status')
      return Response.json({catalog:state.catalog,store:state.store,available:state.available})
    const {id,params}=await req.json()
    if(params.name==='get_postings'){
      const results=params.arguments.ids.map(id=>structuredClone(rows.find(r=>r.card.id===id).card))
      state.details?.(results)
      return Response.json({id,result:{structuredContent:{catalog,results}}})
    }
    assert.equal(params.name,'search_postings')
    assert.deepEqual(params.arguments.employers,[name])
    const offset=Number(params.arguments.cursor??0)
    if(offset===mcp.length-1)state.onLast?.()
    const result={total:mcp.length,results:mcp.slice(offset,offset+1),catalog,
      next_cursor:offset<mcp.length-1?String(offset+1):null}
    state.page?.(result)
    return Response.json({id,result:{structuredContent:result}})
  }}
  return {input:{board:{name,org,slug,rows},version,digest,map,app},mcp,web,state,published,calls:()=>calls}
}

test('live company check compares every result, including location, and exports only allowed public fields',async()=>{
  const {input,calls}=fixture()
  const result=await inspectCompany(input)
  assert.equal(result.href,'/map/company/a-b')
  assert.equal(result.map,3)
  assert.equal(result.mcp,3)
  assert.deepEqual(result.jobs,input.board.rows.map(({card})=>({
    id:card.id,title:card.title,url:card.url,place:'A · B'
  })))
  assert.equal(calls(),10)
})

test('multi-token employer results may contain other boards even after the last expected job',async()=>{
  const {input,calls,mcp}=fixture()
  const namesake=n=>({...mcp[0],id:'jc_'+String(n).repeat(24),employer:{name:'A Community B'}})
  mcp.unshift(namesake(8))
  mcp.push(namesake(9))
  const {map,mcp:count,jobs}=await inspectCompany(input)
  assert.equal(map,3)
  assert.equal(count,3)
  assert.equal(calls(),12)
  assert.deepEqual(jobs.map(x=>x.id),input.board.rows.map(r=>r.card.id))
})

for(const [reason,change] of Object.entries({
  'adding':store=>store.phase='adding',
  'settling':store=>store.phase='settling',
  'missing failure counter':store=>delete store.failed.unreachable,
  'missing skip counter':store=>delete store.skipped.card_not_json,
  'failed query':store=>store.failed.query_failed=1,
  'skipped card':store=>store.skipped.id_not_the_cards=1,
  'non-numeric future counter':store=>store.failed.future='0'
})){
  test('unchanged digest and generation cannot hide '+reason+' at either status check',async()=>{
    for(const final of [false,true]){
      const {input,state,calls}=fixture()
      if(final)state.onLast=()=>change(state.store)
      else change(state.store)
      await assert.rejects(inspectCompany(input),{message:'Cannot verify both readers'})
      assert.equal(calls(),final?10:2)
    }
  })
}

for(const [reason,breakIt] of Object.entries({
  'an unrelated job replaces a required ID':({mcp})=>mcp[1].id='jc_'+'b'.repeat(24),
  'changed detail':({state})=>state.details=rs=>{rs[1].title='moved'},
  'repeat on the final unrelated page':({mcp})=>mcp.push(mcp[0]),
  'unbound MCP catalog':({state})=>state.page=r=>{delete r.catalog},
  'mixed MCP versions':({state})=>state.page=r=>{r.catalog={...r.catalog,digest:'c'.repeat(64)}},
  'partial results':({state})=>state.page=r=>{r.partial=true},
  'moved catalog':({state})=>state.onLast=()=>{state.catalog.digest='b'.repeat(64)},
  'new catalog timestamp':({state})=>state.onLast=()=>{state.catalog.built_at='2026-01-02T10:00:00Z'},
  'new store':({state})=>state.onLast=()=>{state.store.generation++},
  'new profile index':({state,published})=>state.onLast=()=>{published.companies='v2'},
  'unready server':({state})=>state.available=false,
  'missing page':({web})=>web.pop(),
  'duplicate id':({mcp})=>mcp[2]=mcp[0],
  'crossed cities':({mcp})=>mcp[1].locations=['B','A'],
  'wrong posting link':({web})=>web[0].url=web[1].url,
  'edited title':({mcp})=>mcp[2].title='another role',
  'wrong employer':({web})=>web[1].org='d'.repeat(20),
  'wrong row':({web})=>web[1].id++,
  'unsafe profile':({input})=>input.board.slug='../admin',
  'unsafe link':({input})=>input.board.rows[0].card.url='data:,example',
  'cancellation':({input})=>input.signal=AbortSignal.abort()
})){
  test('live company check hides partial evidence on '+reason,async()=>{
    const f=fixture()
    breakIt(f)
    await assert.rejects(inspectCompany(f.input),{message:'Cannot verify both readers'})
    assert(f.calls()<=10)
  })
}

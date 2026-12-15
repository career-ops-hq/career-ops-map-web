import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync as read} from 'node:fs'
import {runInNewContext} from 'node:vm'

// Use the same small, dependency-free selector as the browser bundle.
const compare=runInNewContext(read(new URL('./comparison.js',import.meta.url),'utf8')+'\njobComparison',
  {distanceTo:(p,q)=>Math.abs(p.lon-q.lon)})
const city={name:'Madrid',id:10,country:'ES',lat:40,lon:-3.7}
const other={name:'Barcelona',id:11,country:'ES',lat:41,lon:2.1}
const foreign={name:'Porto',id:12,country:'PT',lat:41,lon:-8.6}
const job=(id,...locations)=>({id,company:'Company '+id,title:'Position '+id,url:'https://example.org/open/'+id,locations})
const data=(...cards)=>({cards})
const local=job(1,foreign,city)
const base={place:{code:'ES'},city,data:data(local),world:data(job(6,foreign))}
const ids=rows=>Array.from(rows,r=>r.card.id)
const scopes=rows=>Array.from(rows,r=>r.scope)

test('a clicked posting stays first and can never reappear via another city, id or URL',()=>{
  const focus=job(2,other,city)
  const copy={...focus,id:9}
  const duplicate={...focus,url:'https://example.org/copy'}
  const before=JSON.stringify(focus)
  const market=data(duplicate,copy,job(4,other),local)
  const rows=compare({...base,focus},market)
  assert.deepEqual(ids(rows),[2,4,1])
  assert.equal(rows[0].point,city)
  assert.deepEqual(scopes(rows),['city','country','country'])
  assert.equal(JSON.stringify(focus),before)
})
test('real world matches precede title neighbours and examples and never get local pins',()=>{
  const rows=compare(base,data(local),[job(3,other)],[job(8,city)])
  assert.deepEqual(ids(rows),[1,6,3])
  assert.deepEqual(scopes(rows),['city','world','related'])
  assert.equal(rows[1].point,null)
  assert.equal(rows[2].point,other)
})
test('a single hit accepts distinct labelled samples when no related service is available',()=>{
  const model={...base,city:null,data:data(),world:data(job(9))}
  const cards=[job(9),{...job(7),url:'javascript:bad()'},job(3,foreign),job(4,foreign)]
  const rows=compare(model,data(),[],cards)
  assert.deepEqual(ids(rows),[9,3,4])
  assert.deepEqual(scopes(rows),['world','example','example'])
  assert(rows.every(row=>!row.point))
})
test('empty searches stay empty and a widened example does not mix in a different global query',()=>{
  const fake=[job(3,city)]
  assert.deepEqual(ids(compare({...base,data:data(),world:data()},data(),fake,fake)),[])
  assert.deepEqual(ids(compare({...base,widen:true},data(),fake)),[1,3])
})

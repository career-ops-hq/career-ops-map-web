// Test the projection and query engine against hand-computed answers. Each
// test builds its own small SQLite edition, including the serialized index.
import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture,end} from './catalog-fixture.mjs'
import {keywordQuery,matching} from '../filters.mjs'
import {compileEntities} from '../entity-filters.mjs'
import {buildColumns,decodeColumns} from '../search-columns.mjs'
import {subset} from '../search-geography.mjs'

test('city and radius allocation hints never change the selected ids',()=>{
  const ids=Uint32Array.from([2,4,6,8,10,12,14,16,18,20])
  for(const size of [0,1,4,5,8,4096]){
    const result=subset(ids,(id,i)=>i%2===0&&id>2,size)
    assert.deepEqual([...result],[6,10,14,18])
    assert.equal(result.byteLength,result.buffer.byteLength)
    assert.equal(subset(ids,()=>true,size),ids)
    assert.equal(subset(ids,()=>false,size).byteLength,0)
  }
})

// The serialized representation is a build artifact. Test the bytes that a worker
// will receive and a mismatched edition independently of the SQL path.
test('the private index is aligned, checksummed and bound to one edition',t=>{
  const {db,meta,columns,bytes}=fixture(t)
  for(const view of Object.values(columns).filter(ArrayBuffer.isView))assert.equal(view.buffer,bytes.buffer)
  const damaged=Buffer.from(bytes)
  damaged[damaged.length-1]^=1
  assert.throws(()=>decodeColumns(damaged,meta),/Damaged/)
  assert.throws(()=>decodeColumns(bytes.subarray(0,20),meta),/Damaged/)
  assert.throws(()=>decodeColumns(bytes,{...meta,version:'other'}),/mismatch/)
  assert.throws(()=>decodeColumns(bytes,{...meta,total:meta.total+1}),/mismatch/)
  const odd=Buffer.concat([Buffer.alloc(1),bytes])
  assert.deepEqual(decodeColumns(odd.subarray(1),meta),columns)
  db.exec('delete from facts where rowid=3')
  assert.throws(()=>buildColumns(db,meta),/Non-contiguous/)
})

// Put lower relevance records ahead of exact matches in time to make a fallback to
// date-only ordering observable.
test('literal, normalized, phrase, scattered and other-field matches have distinct tiers',t=>{
  const {index}=fixture(t)
  const q=keywordQuery('Data engineer')
  const selection=index.select(q.expr,0)
  const ids=index.page(selection.ids,[q],0).map(c=>c.id)
  assert.deepEqual(ids,[1,9,2,3,4,5,6])
  assert.equal(index.page(selection.ids,[q],ids.length).length,0)
  assert.deepEqual(index.page(selection.ids,[q],4).map(c=>c.id),ids.slice(4))
  const title=keywordQuery('Data engineer',true)
  assert.deepEqual([...index.select(title.expr,0).ids],[1,2,3,4,9])
  const literal=keywordQuery('C++ Engineer',true)
  for(const [text,id] of [['c++',7],['c#',8]]){
    const hits=index.select(literal.expr,0,{literals:[text],titleOnly:true,key:text,cities:[],regions:[]})
    assert.deepEqual([...hits.ids],[id])
  }
})

test('prepared symbol lists respect fields and compose with the full search expression',t=>{
  const {db,index,columns}=fixture(t,[
    ['Engineer (m/f/d)','West','ES',1,0,1,[1]],
    ['F# Developer','West','ES',0,1,1,[1]],
    ['F# Engineer','East','PT',1,2,2,[5]],
    ['Analyst','F# Systems','ES',1,0,2,[1]],
    ['.NET Engineer','East','ES',1,0,3,[1]],
    ['.NETwork Engineer','East','PT',1,0,3,[5]],
    ['C# and F#','East','ES',1,0,3,[1]],
    ['Developer','South','ES',1,0,2,[1],'C++ Center']
  ])
  const read=({sql,args})=>db.prepare(sql).all(...args).map(row=>Object.values(row)[0])
  function check(text,literals,titleOnly,expected,suffix='',extra={}){
    const expr=keywordQuery(text,titleOnly).expr+suffix
    const options={literals,titleOnly,...extra}
    const full=matching(expr,options)
    const prepared=matching(expr,options,columns.spellings)
    assert.deepEqual(read(full),expected)
    assert.deepEqual(read(prepared),expected)
    return prepared.sql
  }
  assert.match(check('F#',['f#'],false,[2,3,4,7]),/json_each/)
  check('F#',['f#'],true,[2,3,7])
  check('F#',['f#'],false,[3,4,7],' AND tags:remote')
  check('F#',['f#'],true,[7],' AND tags:remote',{queries:['select card from cities.links where city=?'],args:[1]})
  check('F# Developer',['f#'],false,[2])
  check('C++',['c++'],false,[8])
  check('C++',['c++'],true,[])
  check('C#',['c#'],false,[7])
  // An explicit prefix is not interchangeable with the exact spelling.
  check('.NET',['.net'],true,[5])
  assert.match(check('.NET*',['.net'],true,[5,6]),/instr/)
  assert.match(check('C# F#',['c#','f#'],true,[7]),/instr/)
  const f=keywordQuery('F#')
  const ids=index.select(f.expr,0,{literals:['f#'],titleOnly:false,key:'f#',cities:[],regions:[]}).ids
  // All three titles mention the token. Recency breaks their tie. The
  // employer-only match stays last even though it was posted today.
  assert.deepEqual(index.page(ids,[f],0).map(c=>c.id),[7,2,3,4])
  // The same FTS token now has a broader scope. A probe limited to the
  // previous four rowids would incorrectly demote the first record.
  const letter=keywordQuery('F')
  const all=index.select(letter.expr,0).ids
  assert.deepEqual(index.page(all,[letter],0).map(c=>c.id),[1,7,2,3,4])
  assert.deepEqual(index.page(ids,[f],0).map(c=>c.id),[7,2,3,4])
})

// A role is a title-word filter. A scattered match can be the only result
// in one city, but a recent incidental mention must not hide a closer title.
test('multiword role favors exact and contiguous titles under remote and city constraints',t=>{
  const {index,cityDB}=fixture(t,[
    ['Lead Full Stack Engineer (AI Solutions)','Oak','ES',1,0,1,[1]],
    ['Senior Solutions Engineer','Oak','ES',1,5,5,[2]],
    ['Solutions Engineer','Cedar','ES',1,40,40,[2]],
    ['Lead Engineer','Solutions','ES',1,0,1,[1]],
    ['Solutions Engineer','Elm','ES',0,0,1,[1]]
  ])
  const role=compileEntities('[["role","Solutions Engineer"]]',cityDB,['ES'],new Map())
  const selection=index.select(['tags:remote',...role.terms].join(' AND '),0,role)
  const ordered=ids=>index.page(ids,role.roles,0).map(c=>c.id)
  assert.deepEqual(ordered(selection.ids),[3,2,1])
  assert.deepEqual(ordered(index.inCity(selection.ids,cityDB.place(1))),[1])
  assert.deepEqual(ordered(index.inCity(selection.ids,cityDB.place(2))),[3,2])
})

// Use enough tied postings to cross the page boundary. Evicting a cached result must
// not alter which tie starts the next page.
test('large tie groups keep rowid order across pages and cache eviction',t=>{
  const rows=Array.from({length:650},(_,i)=>['Developer','North','PT',0,i%5,i%30,[5]])
  const {index}=fixture(t,rows)
  const q=keywordQuery('developer')
  const selection=index.select(q.expr,0)
  const expected=rows.map((entry,i)=>i+1).sort((a,b)=>rows[a-1][4]-rows[b-1][4]||a-b)
  const actual=[]
  for(let offset=0;offset<expected.length;offset+=10){
    actual.push(...index.page(selection.ids,[q],offset).map(c=>c.id))
  }
  assert.deepEqual(actual,expected)
  const first=index.page(selection.ids,[],0).map(c=>c.id)
  assert.deepEqual(first,expected.slice(0,10))
  for(let i=0;i<110;i++)index.select(keywordQuery('missing'+i).expr,0)
  assert.deepEqual([...index.select(q.expr,0).ids],[...selection.ids])
})

test('facets count a job once globally and once in each applicable market',t=>{
  const {index,cityDB}=fixture(t)
  const world=index.select('',0)
  const {total,week,remote,unplaced,countries}=index.facets(world)
  assert.deepEqual({total,week,remote,unplaced},{total:9,week:6,remote:3,unplaced:1})
  assert.deepEqual(countries.map(p=>[p.code,p.n,p.week]),[['ES',6,4],['PT',3,2]])
  assert.deepEqual([...index.region(world,'XX',false).ids],[6])
  const local=index.region(world,'ES').local
  assert.equal(local.mapped,5)
  assert.deepEqual(local.places.map(p=>[p.id,p.n]),[[1,2],[2,2],[3,2],[4,2]])
  assert.equal(index.compare(world,cityDB.place(1)).remote,1)
  assert.deepEqual([...index.inCity(world.ids,cityDB.place(1),cityDB.place(5))],[1,5,7,8])
  assert.equal(index.discover(world).employers[0].name,'North')
})

// A single job can have several city links. Check the distinct-card union at each
// step, including the contribution of the next town.
test('a multi-city posting belongs to the nearest town and cumulative radii never double count',t=>{
  const {index,cityDB}=fixture(t)
  const region=index.region(index.select('',0),'ES')
  for(const [radius,ids] of [[0,[1,7]],[25,[1,2,7]],[50,[1,2,3,7]],[100,[1,2,3,4,7]]]){
    const area=index.nearby(region,cityDB.place(1),radius)
    assert.deepEqual(area.totals,{0:2,25:3,50:4,100:5})
    assert.deepEqual([...area.ids],ids)
    assert.deepEqual(area.towns.map(p=>p.extra),[2,1,1,1])
  }
})

test('city and region chips scope the facet to the matched office, even on a cross-border job',t=>{
  const {index,cityDB}=fixture(t)
  for(const values of [[['city','1'],['city','2']],[['region','ES.29']]]){
    const extra=compileEntities(JSON.stringify(values),cityDB,['ES','PT'],new Map())
    const matches=index.select('',0,extra)
    assert.deepEqual(index.facets(matches).countries.map(c=>c.code),['ES'])
    const local=index.region(matches,'').local
    assert(local.places.every(c=>c.country==='ES'))
    assert.equal(local.mapped,values.length===2?3:5)
  }
})

test('posted age and first-seen windows have independent, exclusive boundaries',t=>{
  const {index,cityDB}=fixture(t)
  const extra=compileEntities('[["age","1"]]',cityDB,[],new Map())
  assert.deepEqual([...index.select('',0,extra).ids],[4,5,7,8])
  assert.deepEqual([...index.select('',end-86400).ids],[4,5,7,8])
  const all=index.select('',0)
  const stats=index.insights(all.ids,all)
  assert.deepEqual(stats.periods,[4,6,7])
  assert.deepEqual(stats.series,[0,0,1,6])
  assert.deepEqual(stats.employers.map(e=>e.n),[5,3,1])
  assert.equal(index.featured(all.ids),1)
})

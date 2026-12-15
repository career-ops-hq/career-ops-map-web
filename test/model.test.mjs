// The local search grammar and ranking are usable without a live catalog.
import test from 'node:test'
import assert from 'node:assert/strict'
import model from '../experiments/entities/model.js'
import {compileEntities} from '../entity-filters.mjs'

const {rank,index,filters,merge,interpret}=model
const rows=[
  {type:'city',name:'Santander',value:'3109718',cc:'ES',n:44},
  {type:'company',name:'Banco Santander, S.A.',logo:'local',n:1106},
  {type:'city',name:'Madrid',cc:'ES',value:'3117735'},
  {type:'city',name:'Barcelona',cc:'ES',value:'3128760'},
  {type:'role',name:'Data engineer'},{type:'skill',name:'Kubernetes'},
  {type:'city',name:'London',cc:'GB'},{type:'city',name:'London',cc:'CA'},
  {type:'company',name:'constructor'}
].map(index)
test('separate geographic, company and title intents and handle variants',()=>{
  for(const term of ['Santa','Santander','santadner','sántánder']){
    assert.deepEqual(rank(rows,term).map(e=>e.type),['city','company'])
  }
  assert.equal(rank(rows,'santa',[rows[0]])[0].name,rows[1].name)
  assert.equal(rank(rows,'londres')[0].cc,'GB')
  assert.equal(rank(rows,'london',[{type:'country',cc:'CA'}])[0].cc,'CA')
  assert.equal(rank(rows,'ingeniera de datos')[0].type,'role')
  assert.equal(rank(rows,'k8s')[0].type,'skill')
  assert.equal(rank(rows,'constructor')[0].type,'company')
})
// Partial parses must leave a free-text path for a specific job title. Never discard
// unknown words when suggesting a compound search.
test('offer a phrase only when all its parts have a meaning',()=>{
  const parse=text=>interpret(text,()=>rows).map(e=>e.type)
  assert.deepEqual(parse('Santander en Santander'),['company','city'])
  assert.deepEqual(parse('Remote data engineer in Madrid with k8s'),['mode','role','city','skill'])
  assert.deepEqual(parse('ofertas de ingeniero de datos en Madrid esta semana'),['age','role','city'])
  assert.deepEqual(parse('unknown title in Barcelona'),['text','city'])
  assert.deepEqual(parse('data engineer in unknownplace'),[])
  assert.deepEqual(parse('today last week'),[])
})
// Check that the same logical selection has a stable representation across chip
// ordering, legacy links and the server parser.
test('canonical group encoding, single-city compatibility and exclusive quick filters',()=>{
  assert.deepEqual(filters([{type:'company',name:'Santander',exact:false}]),{employer:'Santander'})
  assert.deepEqual(filters([rows[1]]),{employer:'Banco Santander, S.A.',exact:'1'})
  assert.equal(filters([rows[2],rows[3]]).entities,filters([rows[3],rows[2]]).entities)
  assert.deepEqual(filters([{...rows[2],radius:'25'}]),{country:'ES',city:'3117735',radius:'25'})
  assert.deepEqual(filters(merge([rows[2],rows[3]],{type:'country',value:'FR'})),{country:'FR'})
  assert.equal(merge([{type:'mode',value:'remote'}],{type:'mode',value:'hybrid'}).length,1)
  assert.equal(merge([{type:'age',value:'7'}],{type:'age',value:'1'}).length,1)
})
test('reject malformed, stale and excessively long collections',()=>{
  for(const input of [null,{},[],[['city','0']], [['unknown','a']], [['age','-2']], [['org','bad']],
    [['region','xx']], [['country','xx']], [['mode','unknown']], [['skill','…']], [['company',1]],
    [['age','1'],['age','3']], Array(13).fill(['role','test'])]){
    assert.throws(()=>compileEntities(JSON.stringify(input),{place:()=>null},[],new Map()))
  }
})

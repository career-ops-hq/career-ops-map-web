// Search real employer data through the public query parser. These cases protect
// exact company chips while the user continues typing ordinary keywords.
import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mapEdition} from '../../map-edition.mjs'
import {search} from '../../catalog.mjs'
import model from './model.js'

const query=(q,opts={})=>search(new URLSearchParams({q,...opts}))
const bank={org:'83433831d98eee1ea7a3',remote:1}
test('incomplete titles and common abbreviations work within a company',()=>{
  const text='USA Sr. Specialist, Account Services'
  const exact=query(text,bank)
  assert(exact.cards.some(c=>c.title===text))
  const id=exact.cards.find(c=>c.title===text).id
  for(const q of ['USA Senior Specialist Account Services','USA Sr Specialist Account Servic']){
    const result=query(q,bank)
    assert(result.cards.some(c=>c.id===id))
    assert.equal(result.matches,query(q,{...bank,count:1}).matches)
  }
  for(const [a,b] of [['ML Engineer','Machine Learning Engineer'],['Front-end Developer','Frontend Developer'],['Sr Software Engineer','Senior Software Engineer']]){
    const x=query(a,{scope:'title'}),y=query(b,{scope:'title'})
    assert(x.matches>0)
    assert.equal(x.matches,y.matches)
    assert.deepEqual(x.countries,y.countries)
  }
  assert.equal(model.correction('Data Enginer',['data','engineer']),'Data engineer')
  assert.equal(model.correction('Staff Data Engnieer',['staff','data','engineer']),'Staff Data engineer')
})
// Check the first two pages, replay the second, then change the field constraints.
// The result count and relevance order must agree across paths.
test('literal titles outrank dates, company hits stay in the set and pages are stable',()=>{
  const a=query('Data engineer'),b=query('Data engineer',{offset:10})
  const exact=query('Data engineer',{scope:'title'})
  const role=query('',{entities:JSON.stringify([['role','Data engineer']])})
  // A live edition keeps recent additions in a separate, cumulative
  // catalog. Count both indexes independently of the public search path.
  const edition=mapEdition()
  const parts=edition.supplement?[edition.primary,edition.supplement]:[edition]
  const total=parts.reduce((sum,part)=>{
    const db=new DatabaseSync(part.catalog,{readOnly:true})
    try{
      return sum+db.prepare("select count(*) n from words where words match '{title company location}:data AND {title company location}:engineer'").get().n
    }finally{db.close()}
  },0)
  assert.equal(a.matches,total)
  assert(a.matches>exact.matches)
  assert.deepEqual(exact.cards,role.cards)
  const ids=new Set([...a.cards,...b.cards].map(c=>c.id))
  assert.equal(ids.size,20)
  for(const row of [a,b,exact,role])assert(row.cards.every(c=>c.title.toLowerCase()==='data engineer'))
  assert.deepEqual(b.cards,query('Data engineer',{offset:10}).cards)
  const partial=query('Staff Data Engin')
  assert.equal(partial.completion,'engin')
  assert.equal(partial.matches,query('Staff Data Engin*').matches)
  assert.match(partial.cards[0].title,/^staff data engin/i)
  assert.equal(query('Staff Data Engin',{country:'US'}).matches,partial.countries.find(p=>p.code==='US').n)
  assert.equal(query('Staff Data Engin',{country:'US',count:1}).matches,partial.countries.find(p=>p.code==='US').n)
  assert.equal(query('Data engineer',bank).matches,0)
  assert.match(query('Staff Data Eng').cards[0].title,/staff data eng/i)
  // Terms with punctuation have special meaning to the user even when tokenization
  // splits on those characters.
  for(const name of ['C++','C#']){
    const text=name+' Engineer'
    const found=query(text,{scope:'title'})
    assert(found.matches>0)
    assert(found.cards.every(c=>c.title.toUpperCase().includes(name)))
    assert.equal(found.matches,query(text,{scope:'title',count:1}).matches)
  }
  assert.throws(()=>query('word '.repeat(25)))
  assert.equal(query('nonexistentword4590').matches,0)
})

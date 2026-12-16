// Same country names and aliases as the main search. Exercise matching without
// a network, a map catalog or any assumption about the visitor's location.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {runInNewContext} from 'node:vm'
import entities from '../experiments/entities/model.js'

const src=read('public/markets.js','utf8')
const {countryDictionary,filterCountries}=runInNewContext(
  src.slice(src.indexOf('function countryDictionary('),src.indexOf('function installCountrySearch('))+
  '\n;({countryDictionary,filterCountries})')
const languages=['en','es','de'].map(locale=>new Intl.DisplayNames(locale,{type:'region'}))
const counts={US:900,ES:32,MX:20,GB:115,DE:76,DO:4,DM:0,IT:11,IN:300,PR:0,CA:90,AE:10,FR:300}
const markets=countryDictionary(Object.keys(counts),languages,entities.names,entities.norm)
  .map(c=>({...c,n:counts[c.code]}))
const match=(query,current='ES')=>Array.from(filterCountries(markets,entities.norm(query),current),c=>c.code)

test('matches translated names, accents and aliases but commits nothing while filtering',()=>{
  for(const [query,cc] of Object.entries({
    espana:'ES','méxi':'MX',alemania:'DE',deutsch:'DE',eeuu:'US',
    'Reino un':'GB',uk:'GB',puerto:'PR',dominica:'DM',it:'IT'
  }))assert.equal(match(query)[0],cc,query)
  assert.deepEqual(match('foo bar'),[])
})
test('keeps the active country first at rest and does not bury a precise low-volume match',()=>{
  assert.equal(match('', 'PR')[0],'PR')
  assert.deepEqual(match('Un'),['US','GB','AE'])
  assert.deepEqual(match('dominica'),['DM','DO'])
  assert.deepEqual(match('PR'),['PR'])
  assert.equal(match('IN')[0],'IN')
  assert.equal(match('')[1],'US')
})
test('sorts equal scores by job volume then name and sees a changed search on the next open',()=>{
  const changed=markets.map(item=>({...item,n:item.code==='GB'?990:item.n}))
  assert.equal(filterCountries(changed,'un','ES')[0].code,'GB')
  assert.equal(match('un')[0],'US')
  const ordered=match('')
  assert(ordered.indexOf('FR')<ordered.indexOf('IN'))
})

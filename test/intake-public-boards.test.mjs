import test from 'node:test'
import assert from 'node:assert/strict'
import {publicBoards} from '../intake/public-boards.mjs'
import {boardId} from '../search-parts.mjs'
import {sha} from '../catalog-source.mjs'
import {digest} from '../artifacts.mjs'

// A production response can contain original postings and public brand
// details. This directory has a much smaller allowlist.
function fixture(slug='orchid',linked=true){
  const url='https://jobs.ashbyhq.com/'+slug,name='Orchid '+slug
  const source={url,key:slug,name,brandKey:'board:'+sha(url),n:1,domain:'orchid.org',linked,ticket:'private-ticket'}
  return {version:'v-one',sources:[source],
    readings:[{url,key:slug,cards:[{title:'private-fields',source:{ats:'ashby',board:slug}}]}],
    profiles:[{id:boardId(source),name,total:1,markets:0,community:true,path:'/map/company/'+slug,extra:'private-fields'}]}
}
test('only the admitted employer is advertised, with no receipt, application URL, or tracking data',()=>{
  const input=fixture()
  const {path,bytes}=publicBoards(input)
  assert.equal(path,'/map-assets/'+digest(bytes)+'-community.json')
  assert.deepEqual(JSON.parse(bytes),{version:input.version,companies:[
    {board:input.sources[0].url,domain:'orchid.org',name:'Orchid orchid',matches:1,countries:0,
      org:input.profiles[0].id,profile:{path:'/map/company/orchid'}}
  ]})
  assert.notEqual(publicBoards({...input,version:'v-two'}).path,path)
})
test('unconfirmed and ambiguous website associations only permit an exact ATS lookup',()=>{
  const input=fixture('alpha',false)
  assert.equal(JSON.parse(publicBoards(input).bytes).companies[0].domain,null)
  input.sources[0].linked=true
  const second=fixture('second')
  for(const key of ['sources','readings','profiles'])input[key].push(...second[key])
  input.profiles.reverse()
  assert.deepEqual(JSON.parse(publicBoards(input).bytes).companies.map(c=>[c.domain,c.org]),
    [[null,input.profiles[1].id],[null,input.profiles[0].id]])
})
test('an inconsistent tenant, profile, count, or unexpected route fails before signing',()=>{
  for(const edit of [
    ({profiles})=>profiles[0].total++,
    ({profiles})=>profiles[0].path='//other.invalid/path',
    ({profiles})=>profiles[0].community=false,
    ({readings})=>readings[0].cards[0].source.board='other',
    ({readings})=>readings[0].cards.push({}),
    ({sources})=>sources[0].name='Different',
    ({sources})=>sources[0].url+='?secret=hidden',
    ({sources})=>sources.length=0
  ]){
    const value=fixture()
    edit(value)
    assert.throws(()=>publicBoards(value))
  }
})

test('a confirmation reuses only the vetted local tile and accessible profile color',()=>{
  const input=fixture(),profile=input.profiles[0]
  Object.assign(profile,{logo:'/map-assets/'+'c'.repeat(24)+'-logo.webp',inset:true,accent:'#fea821',
    banner:'https://images.invalid/private',linkedin:'no',bio:'private'})
  const result=()=>JSON.parse(publicBoards(input).bytes).companies[0].profile
  const {path,logo,inset,accent}=profile
  assert.deepEqual(result(),{path,logo,inset,accent})
  for(const entry of [{logo:'//example.org/icon'},{logo:logo+'?private'},{inset:'yes'},
      {logo:[logo]},{accent:'url(//outside.invalid)'}]){
    Object.assign(profile,{logo,inset,accent},entry)
    assert.throws(result,/artwork/)
  }
})

import {publicationFull} from '../intake/publication-capacity.mjs'

function boards(count,n=1){
  const input={version:'v-one',sources:[],readings:[],profiles:[]}
  for(let i=0;i<count;i++){
    const row=fixture('test-'+i,false)
    row.profiles[0].total=row.sources[0].n=n
    row.readings[0].cards=Array(n).fill(row.readings[0].cards[0])
    for(const key of ['sources','readings','profiles'])input[key].push(row[key][0])
  }
  return input
}

test('the published dictionary can outlive a submission and the link repair window',()=>{
  for(const n of [25,26,65,160]){
    const input=boards(n)
    assert.equal(JSON.parse(publicBoards(input).bytes).companies.length,n)
    assert.equal(publicationFull(input.sources),n===160)
  }
  assert.throws(()=>publicBoards(boards(161)))
})

test('reserve one complete incoming board, independently check the final posting count',()=>{
  assert.equal(publicationFull(boards(24,500).sources),false)
  const exact=boards(25,500)
  assert.equal(publicationFull(exact.sources),true)
  assert.equal(JSON.parse(publicBoards(exact).bytes).companies.length,25)
  const extra=boards(26,500)
  extra.readings[25].cards.length=extra.profiles[25].total=extra.sources[25].n=1
  assert.throws(()=>publicBoards(extra))
  assert.equal(publicationFull(boards(1,501).sources),true)
  assert.throws(()=>publicBoards(boards(1,501)))
})

test('a long UTF-8 directory can fill up before the board or posting limit',()=>{
  const input=boards(130)
  for(const [i,row] of input.sources.entries())row.name=input.profiles[i].name='雪'.repeat(115)
  assert.equal(publicationFull(input.sources),true)
  assert.throws(()=>publicBoards(input),/Consolidate/)
})

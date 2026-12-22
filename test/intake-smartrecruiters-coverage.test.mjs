import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {fileURLToPath} from 'node:url'
import {boardEndpoints} from '../intake/boards.mjs'
import {readings} from './fixtures/board-readings.mjs'

// Keep the Map reader, transport, identity checks and witness. Only its
// registry imports and stop list resolve to this offline fixture.
const root=new URL('../.qa/synthetic-smartrecruiters/',import.meta.url)
const moduleURL=new URL('../intake/reader.mjs?smartrecruiters-test',import.meta.url).href
let hooks,registryReader
before(async()=>{
  hooks=registerHooks({resolve(name,context,next){
    if(context.parentURL===moduleURL&&(name==='node:fs'||name.startsWith(root.href+'catalog/')))
      return {url:import.meta.url,shortCircuit:true}
    return next(name,context)
  }})
  registryReader=(await import(moduleURL)).registryReader
})
after(()=>hooks.deregister())

const fixture=readings.smartrecruiters
const candidate={ats:'smartrecruiters',board:new URL(fixture.board).pathname.slice(1)}
const {api,profile}=boardEndpoints(fixture.board,candidate)
const listing=offset=>profile+'?limit=100&offset='+offset+'&status=PUBLIC'
const sample=JSON.parse(fixture.respond(profile).body).content[0]
function page(offset,count,totalFound){
  const content=Array.from({length:count},(_,i)=>{
    const id=String(offset+i+1)
    return {...sample,id,ref:profile+'/'+id}
  })
  return {offset,limit:100,totalFound,content}
}

export function readFileSync(path){
  assert.equal(path,fileURLToPath(new URL('catalog/stop-list.json',root)))
  return '[]'
}
export const checkStopList=()=>[],buildReadList=({rows})=>[{source:rows[0],key:'synthetic'}]
export const BOARD_SYSTEMS={smartrecruiters:{}},CHECKED_SYSTEMS={smartrecruiters:{kind:'direct',address:()=>profile}}
export const userAgent=()=>'map',ROBOTS_TOKEN='map',createHttp=({transport})=>transport,parseRetryAfter=()=>null
export const instantOf=ms=>new Date(ms).toISOString()
export const mayAsk=()=>true,leftByOwner=()=>false,ownNameGate=()=>false,coordsOf=()=>({})
export function classifyDirect(row,record){
  const {content}=JSON.parse(record.body)
  return content.length?{outcome:'live',board_name:content[0].company.name}:{outcome:'empty'}
}
export function directChecker({http}){
  return {async check(){
    await http(api+'/robots.txt',{})
    const reply=await http(profile,{})
    const postings=JSON.parse(reply.body).content.length
    return {...classifyDirect(null,reply),status:reply.status,postings,postings_capped:postings===100}
  }}
}

// The reference walk can stop on an empty page before reaching its first
// total. Deliberately certify the result so the Map must catch any gap.
export async function readSource({item,http}){
  const jobs=[]
  let total
  for(;;){
    const {content,totalFound}=JSON.parse((await http(listing(jobs.length),{})).body)
    if(Number.isSafeInteger(totalFound)&&totalFound>=0)total??=totalFound
    for(const {id} of content)jobs.push({posting_id:id})
    if(!content.length||jobs.length>=total||total===undefined&&content.length<100)break
  }
  return {received:item.source.project(jobs)}
}
export const judgeReading=()=>({complete:true}),emptyCatalog=()=>({cards:new Map()}),checkCard=()=>[]
export function applyReading({catalog,result}){
  for(const {posting_id} of result.received){
    const card={source:{...candidate,posting_id},employer:{name:fixture.name},listing:{state:'listed'},
      url:'https://jobs.smartrecruiters.com/'+candidate.board+'/'+posting_id}
    catalog.cards.set(posting_id,{card})
  }
}

async function collect(pages,{head=pages[0],project=jobs=>jobs}={}){
  const calls=[],holds=[]
  const replies=new Map([[profile,head],...pages.map(data=>[listing(data.offset),data])])
  const transport=async url=>{
    calls.push(url)
    if(url===api+'/robots.txt')return fixture.respond(url)
    return {status:200,headers:{},body:Buffer.from(JSON.stringify(replies.get(url)))}
  }
  const read=await registryReader(fileURLToPath(root),{transport,clock:{now:()=>0},
    request:()=>assert.fail('Unexpected profile request')})
  const result=await read(fixture.board,{...candidate,project},{onHold:reason=>holds.push(reason)})
  assert.deepEqual(calls,[api+'/robots.txt',profile,...pages.map(data=>listing(data.offset))])
  return {count:result?.cards.length??null,holds}
}

const held={count:null,holds:['incomplete']}
const rejected={count:null,holds:['unverified']}
const accepted=count=>({count,holds:[]})

test('a capped identity check cannot certify 100 public jobs out of 101',async()=>{
  const first=page(0,100,101)
  assert.deepEqual(await collect([first,page(100,1,101)]),accepted(101))
  assert.deepEqual(await collect([first,page(100,0,101)]),held)
  assert.deepEqual(await collect([first,page(100,0)]),held)
})

test('all five full pages fit and the original profile checks still apply',async()=>{
  const pages=Array.from({length:5},(_,i)=>page(i*100,100,500))
  assert.deepEqual(await collect(pages),accepted(500))
  assert.deepEqual(await collect([page(0,2,2)],{head:page(0,1,1)}),held)
  assert.deepEqual(await collect([page(0,1,1)],{head:page(0,100,100)}),held)
})

test('an omitted total neither invents zero nor erases an earlier declaration',async()=>{
  assert.deepEqual(await collect([page(0,1)]),accepted(1))
  assert.deepEqual(await collect([page(0,100,101),page(100,1)]),accepted(101))
  assert.deepEqual(await collect([page(0,100),page(100,1,101)]),accepted(101))
  assert.deepEqual(await collect([page(0,100),page(100,0,100)]),accepted(100))
  assert.deepEqual(await collect([page(0,100),page(100,0,101)]),held)
})

test('contradictory or invalid totals cannot pass, even on the empty last page',async()=>{
  for(const total of [100,102,null,false,'101',-1,1.5,Number.MAX_SAFE_INTEGER+1])
    assert.deepEqual(await collect([page(0,100,101),page(100,1,total)]),rejected)
  assert.deepEqual(await collect([page(0,1,null)]),rejected)
  assert.deepEqual(await collect([page(0,100,101),page(100,0,100)]),rejected)
  assert.deepEqual(await collect([page(0,1,0)]),held)
})

test('the profile may overlap the listing, but public pages cannot repeat IDs',async()=>{
  const first=page(0,100,101),last=page(100,1,101)
  last.content[0]=first.content[0]
  assert.deepEqual(await collect([first,last]),rejected)
  const twice=page(0,2,2)
  twice.content[1]=twice.content[0]
  assert.deepEqual(await collect([twice]),rejected)
})

test('a missing or blank public ID cannot be replaced by the collector',async()=>{
  for(const id of [undefined,null,'',' ']){
    const listingPage=page(0,1,1)
    listingPage.content[0].id=id
    assert.deepEqual(await collect([listingPage],{head:page(0,1,1),project:()=>[{posting_id:'1'}]}),rejected)
  }
})

test('every public ID must survive exactly once, in any collector order',async()=>{
  const pages=[page(0,2,2)]
  assert.deepEqual(await collect(pages,{project:jobs=>jobs.reverse()}),accepted(2))
  assert.deepEqual(await collect(pages,{project:jobs=>[jobs[0],jobs[0]]}),held)
  assert.deepEqual(await collect(pages,{project:jobs=>[jobs[0],{posting_id:'other'}]}),held)
  assert.deepEqual(await collect([page(0,100),page(100,1)],{project:jobs=>jobs.slice(0,100)}),held)
})

test('an empty profile, an empty listing after a live profile and a changed tenant stay held',async()=>{
  assert.deepEqual(await collect([],{head:page(0,0,0)}),rejected)
  assert.deepEqual(await collect([page(0,0,0)],{head:page(0,1,1)}),held)
  const last=page(100,1,101)
  last.content[0].company={name:'Another Employer'}
  assert.deepEqual(await collect([page(0,100,101),last]),rejected)
})

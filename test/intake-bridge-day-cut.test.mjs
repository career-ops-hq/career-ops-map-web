import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {dayProposal} from '../intake/bridge/day.mjs'
import {dayCut} from '../intake/bridge/day-cut.mjs'

const day='2024-02-29'
const label='buzón web o CLI de career-ops'
const citation='https://north-river.careers'
const hash=text=>createHash('sha256').update(text,'utf8').digest('hex')
const file=(kind,content)=>({kind,content,digest:hash(content)})
const cut=(rows,history=[])=>dayCut({day,rows,history})
const proposal=rows=>dayProposal({day,rows,delivered:[]})
function board(id,region='us'){
  return {key:'board\nlever\n'+region+'\n'+id.toLowerCase(),name:'Órbita '+id,
    url:'https://jobs.'+(region==='eu'?'eu.':'')+'lever.co/'+id,origin:'inbox',evidence:''}
}
const boards=(prefix,n)=>Array.from({length:n},(_,i)=>board(prefix+String(i).padStart(3,'0')))
const web=(row,source=citation)=>({...row,origin:'public',evidence:source})
const north=board('North'),south=board('South')
const tsv=north.url+'\t'+north.name+'\t'+label+'\n'
const sent=file('inbox',tsv)

function archive({keys,inbox,public:external}){
  const count=inbox.split('\n').length-1
  const files=[]
  if(inbox)files.push({...file('inbox',inbox),keys:keys.slice(0,count)})
  if(external)files.push({...file('public',external),keys:keys.slice(count)})
  return files
}

function invalid(fn){
  assert.throws(fn,error=>{
    assert.equal(error.name,'TypeError')
    assert.equal(error.message,'Invalid day cut')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('two historical inbox files cover 200 then 5, with no synthetic rows or repeated send',()=>{
  const past=boards('Pine',205)
  const first=archive(proposal(past.slice(0,200))),last=archive(proposal(past.slice(200)))
  assert.deepEqual(cut([],first),{proposal:null,remaining:[],covered:[]})
  const partial=cut(past,first)
  assert.deepEqual(partial,{proposal:proposal(past.slice(200)),remaining:[],covered:past.slice(0,200)})
  const history=[...first,...last]
  assert.deepEqual(cut(past,history),{proposal:null,remaining:[],covered:past})
  const next=web(south)
  const rows=[next,...past,north,north,web(past[0]),web(north)]
  const expected={proposal:proposal([north,next]),remaining:[],covered:past}
  assert.deepEqual(cut(rows,history),expected)
  assert.deepEqual(cut(rows,[...last,...first,...first]),expected)
  assert.deepEqual(cut(rows,[...history,...archive(expected.proposal)]),
    {proposal:null,remaining:[],covered:[...past,north,next]})
})

test('inbox wins before the shared cut, with stable input priority and canonical TSV order',()=>{
  const inbox=boards('Lake',201).reverse()
  const other=web(south),latest=web(north,citation+'/z'),earliest=web(north,citation+'/a')
  const rows=[latest,web(inbox.at(-1)),other,...inbox,inbox[0],earliest,latest]
  const first=cut(rows)
  assert.deepEqual(first,{proposal:proposal(inbox.slice(0,200)),remaining:[inbox.at(-1),earliest,other],covered:[]})
  assert.equal(first.proposal.keys.length,200)
  const second=cut(rows,archive(first.proposal))
  assert.deepEqual(second,{proposal:proposal(first.remaining),remaining:[],covered:inbox.slice(0,200)})
  assert.deepEqual(second.proposal.keys,[inbox.at(-1).key,north.key,south.key])
  const final=cut(rows,[...archive(first.proposal),...archive(second.proposal)])
  assert.deepEqual(final,{proposal:null,remaining:[],covered:[...inbox,earliest,other]})
})

test('public rows can fill the last slot but cannot displace an inbox row',()=>{
  const inbox=boards('Bay',199),publicFirst=web(south),publicSecond=web(north)
  const rows=[publicFirst,...inbox,publicSecond,web(inbox[0])]
  assert.deepEqual(cut(rows),{proposal:proposal([...inbox,publicFirst]),remaining:[publicSecond],covered:[]})
  const history=[file('public',proposal([publicFirst]).public)]
  assert.deepEqual(cut(rows,history),{proposal:proposal([...inbox,publicSecond]),remaining:[],covered:[publicFirst]})
})

test('veto URLs across channels and case, without merging regions or requiring a history name',()=>{
  const eu=board('North','eu')
  const old=file('inbox',north.url.toLowerCase()+'\t\t'+label+'\n')
  for(const entry of [old,{...old,keys:[north.key]}])
    assert.deepEqual(cut([web(north),eu],[entry]),{proposal:proposal([eu]),remaining:[],covered:[web(north)]})
  const external=file('public',proposal([web(north)]).public)
  assert.deepEqual(cut([north],[external]),{proposal:null,remaining:[],covered:[north]})
})

test('explicit keys veto a changed URL, while a URL alone never supplies a guessed key',()=>{
  const old={...north,key:'board\nworkday\n\nriver/wd5/external',url:'https://river.wd5.myworkdayjobs.com/External'}
  const other={...old,key:'board\nworkday\n\nriver/wd5/second'}
  const moved=web({...old,url:'https://wd5.myworkdaysite.com/recruiting/river/External'})
  const t=file('inbox',proposal([old]).inbox)
  assert.deepEqual(cut([other],[t]),{proposal:null,remaining:[],covered:[other]})
  assert.deepEqual(cut([moved],[t]),{proposal:proposal([moved]),remaining:[],covered:[]})
  const keyed={...t,keys:[old.key.toUpperCase()]}
  assert.deepEqual(cut([moved],[keyed]),{proposal:null,remaining:[],covered:[moved]})
  assert.deepEqual(cut([other],[keyed]),{proposal:null,remaining:[],covered:[other]})
  invalid(()=>cut([other,old],[keyed]))
})

test('verify the exact UTF-8 bytes before filtering, including unrelated or empty selections',()=>{
  const text=tsv.replace(north.name,north.name.normalize('NFD'))
  assert.notEqual(text,tsv)
  assert.deepEqual(cut([north],[file('inbox',text)]),{proposal:null,remaining:[],covered:[north]})
  for(const entry of [{...sent,content:text},{...sent,content:tsv+tsv},
    {...sent,content:tsv.replace('Ó','\ud800'),digest:hash(tsv.replace('Ó','\ufffd'))},
    {...sent,digest:sent.digest.toUpperCase()},{...sent,digest:sent.digest.slice(1)},
    {...sent,digest:sent.digest+'\n'},{...sent,digest:undefined},{...sent,content:null}]){
    invalid(()=>cut([],[entry]))
    invalid(()=>cut([north],[sent,entry]))
  }
})

test('reject malformed columns and incorrect provenance even with a matching digest',()=>{
  for(const content of ['','\n','\ufeff'+tsv,tsv.trimEnd(),tsv+'\n',tsv.replace('\n','\r\n'),
    'url\tname\tsource\n'+tsv,tsv.replace('\t',''),tsv.replace('\n','\textra\n'),
    tsv.replace(label,''),tsv.replace(label,citation),tsv.replace(label,label+' '),tsv.normalize('NFD'),
    tsv.replace(north.url,'http://jobs.lever.co/North'),tsv.replace(north.url,north.url+'/posting'),
    tsv.replace(north.url,north.url+'?utm_source=public'),tsv.replace(north.url,citation),
    tsv.replace(north.name,'=formula'),tsv.replace(north.name,'Hidden\u200b')]){
    invalid(()=>cut([south],[file('inbox',content)]))
  }
  for(const source of ['',label,north.url,south.url,'http://north-river.careers',
    citation+'?secret=hidden',citation+'/login',citation+'#internal']){
    invalid(()=>cut([north],[file('public',tsv.replace(label,source))]))
  }
  invalid(()=>cut([north],[{...sent,kind:'web'}]))
  invalid(()=>cut([north],[{...sent,kind:'public'}]))
  invalid(()=>cut([north],[{...sent,ticket:'private'}]))
})

test('omitting the key list never relaxes privacy checks on the historical columns',()=>{
  const entry=web(north)
  for(const patch of [{name:'North +1 555 010 0123'},{name:'Receipt-123'},
    {url:'https://jobs.lever.co/placeholder'},{url:'https://jobs.lever.co/ticket'},
    {evidence:'https://example.com'},{evidence:citation+'/sandbox'},
    {evidence:citation+'/ticket/one'},{evidence:citation+'/'+'s'.repeat(32)}]){
    const {url,name,evidence}={...entry,...patch}
    const item=file('public',url+'\t'+name+'\t'+evidence+'\n')
    for(const history of [[item],[{...item,keys:[entry.key]}]])invalid(()=>cut([],history))
  }
})

test('keys must align with the individual file, be valid and respect known coordinates',()=>{
  const item=file('inbox',proposal([north,south]).inbox)
  for(const keys of [undefined,null,[],[north.key],[north.key,south.key,'extra'],[null,south.key],
    [north.key,north.key],[south.key,north.key],[north.key,'portal\nlever\nus\nsouth'],
    [north.key,south.key+'\n'],[north.key,board('South','eu').key],[,south.key]])
    invalid(()=>cut([south],[{...item,keys}]))
  assert.deepEqual(cut([south,north],[{...item,keys:[north.key,south.key]}]),
    {proposal:null,remaining:[],covered:[south,north]})
})

test('do not normalize a Unicode lookalike to the ASCII account in a reviewed key',()=>{
  const tenant=board('Kite')
  const [entry]=archive(proposal([tenant]))
  const lookalike=tenant.key.replace('kite','\u212Aite')
  assert.equal(lookalike.toLowerCase(),tenant.key)
  invalid(()=>cut([tenant],[{...entry,keys:[lookalike]}]))
})

test('validate the full day before exclusions, deduplication and truncation',()=>{
  assert.deepEqual(cut([]),{proposal:null,remaining:[],covered:[]})
  for(const value of ['2025-02-29','2026-03-32','2026-1-01','2026-01-01T00:00:00Z',null])
    invalid(()=>dayCut({day:value,rows:[],history:[]}))
  invalid(()=>cut([north,{...north,name:'Other'}],[sent]))
  invalid(()=>cut([north,web(north,citation+'?private')],[sent]))
  invalid(()=>cut([...boards('Vale',200),{...south,key:north.key}]))
  invalid(()=>cut([north,{...south,origin:'manual'}]))
  invalid(()=>dayCut({day,rows:[north]}))
  invalid(()=>dayCut({day,rows:[],history:[],state:'acknowledged'}))
})

test('frozen inputs replay identically, without invoking accessors, coercions or proxy traps',()=>{
  const entry=Object.freeze({...sent,keys:Object.freeze([north.key])})
  const rows=Object.freeze([Object.freeze({...north}),Object.freeze({...south})])
  const input=Object.freeze({day,rows,history:Object.freeze([entry])})
  const expected={proposal:proposal([south]),remaining:[],covered:[north]}
  assert.deepEqual(dayCut(input),expected)
  assert.deepEqual(dayCut(input),expected)
  let calls=0
  const get=()=>{calls++;throw Error('private')}
  for(const history of [null,{},'tsv',Array(1),[null],Object.assign([],{hidden:true}),
    new Proxy([entry],{get}),Object.defineProperty([entry],0,{get}),
    Object.assign([entry],{[Symbol.iterator]:get}),[new Proxy(entry,{get,ownKeys:get})],
    [Object.defineProperty({...entry},'content',{get})],[{...sent,content:{toString:get}}],
    [{...sent,get keys(){return get()}}],[{...sent,keys:[{toString:get}]}],
    [{...sent,keys:Object.defineProperty([north.key],0,{get})}]]){
    invalid(()=>cut(rows,history))
  }
  invalid(()=>dayCut({day,rows,get history(){return get()}}))
  invalid(()=>dayCut(new Proxy(input,{get,ownKeys:get})))
  assert.equal(calls,0)
})

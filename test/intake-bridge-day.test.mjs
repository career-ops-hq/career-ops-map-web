import {test} from 'node:test'
import assert from 'node:assert/strict'
import {dayProposal} from '../intake/bridge/day.mjs'
import {registryDeliveryDigest} from '../intake/registry-ledger.mjs'

const day='2024-02-29'
const label='buzón web o CLI de career-ops'
const page='https://north-river.careers'
const empty={inbox:'',public:'',keys:[]}
const submit=(rows,delivered=[])=>dayProposal({day,rows,delivered})
function tenant(id,region='us'){
  return {key:'board\nlever\n'+region+'\n'+id.toLowerCase(),
    url:'https://jobs.'+(region==='eu'?'eu.':'')+'lever.co/'+id,
    name:'Órbita, I+D & Co.',origin:'inbox',evidence:''}
}
const web=(row,evidence=page+'/careers')=>({...row,origin:'public',evidence})
const us=tenant('RiverNorth'),eu=tenant('RiverNorth','eu')
const ash={...us,key:'board\nashby\n\nalpine',url:'https://jobs.ashbyhq.com/Alpine'}
const line=row=>row.url+'\t'+row.name+'\t'+(row.origin==='inbox'?label:row.evidence)+'\n'

function invalid(fn){
  assert.throws(fn,error=>{
    assert.equal(error.name,'TypeError')
    assert.equal(error.message,'Invalid day proposal')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('emit exactly three TSV cells per row, keys in file order and bytes accepted by the registry ledger',()=>{
  const north=web(us,page+'/es/selecci%C3%B3n/'),alpine=web(ash,page)
  const west=tenant('BayWest')
  const rows=Object.freeze([north,west,alpine,eu].map(row=>Object.freeze(row)))
  const expected={inbox:line(eu)+line(west),public:line(alpine)+line(north),
    keys:[eu.key,west.key,ash.key,us.key]}
  const result=submit(rows)
  assert.deepEqual(result,expected)
  assert.deepEqual(submit(rows.toReversed()),expected)
  const batch={day,count:rows.length,inbox:result.inbox,public:result.public}
  const digest=batch=>registryDeliveryDigest({batch,entries:rows,policy:'a'.repeat(64)})
  assert.match(digest(batch),/^[a-f0-9]{64}$/)
  assert.throws(()=>digest({...batch,public:batch.public.replace('\n','\r\n')}))
})

test('inbox wins only for the same verified identity, and public evidence uses ordinal order',()=>{
  const first=web(ash,page+'/Z'),second=web(ash,page+'/a')
  const rows=[web(eu),second,first,web(eu,page+'/about'),eu,first,eu]
  const expected={inbox:line(eu),public:line(first),keys:[eu.key,ash.key]}
  for(let turn=0;turn<rows.length;turn++){
    const order=rows.slice(turn).concat(rows.slice(0,turn))
    assert.deepEqual(submit(order),expected)
    assert.deepEqual(submit(order.toReversed()),expected)
  }
  assert.deepEqual(submit([first,second,first]),{inbox:'',public:line(first),keys:[ash.key]})
})

test('two regions of the same provider and tenant survive, including a subdomain board',()=>{
  const com={...us,key:'board\npersonio\ncom\nriver',url:'https://river.jobs.personio.com'}
  const de={...us,key:'board\npersonio\n\nriver',url:'https://river.jobs.personio.de'}
  const rows=[de,com,us,eu]
  assert.deepEqual(submit(rows.toReversed()),{inbox:[eu,us,de,com].map(line).join(''),public:'',
    keys:[eu.key,us.key,de.key,com.key]})
  assert.deepEqual(submit(rows,[us.key,de.key,us.key]),{inbox:line(eu)+line(com),public:'',keys:[eu.key,com.key]})
})

test('empty inputs and replay of the emitted keys release no bytes',()=>{
  assert.deepEqual(submit([]),empty)
  const rows=[us,web(ash),web(eu),web(us),eu]
  const first=submit(rows)
  assert.deepEqual(submit(rows,first.keys),empty)
  assert.deepEqual(submit(rows,[eu.key,ash.key]),{inbox:line(us),public:'',keys:[us.key]})
})

test('a late conflict still invalidates a winner or a previously delivered row',()=>{
  for(const other of [{...us,name:'Other company'},{...us,url:us.url.toLowerCase()},
    {...us,url:tenant('Another').url},{...us,key:tenant('Other').key},
    {...us,key:ash.key,url:us.url.toLowerCase()}]){
    for(const order of [[us,web(other)],[web(other),us]]){
      invalid(()=>submit(order))
      invalid(()=>submit(order,[us.key]))
    }
  }
  invalid(()=>submit([us,web(us,page+'/careers?')]))
  invalid(()=>submit([{...us,evidence:page}], [us.key]))
})

test('reject contradictory pilot coordinates before output, even without a competing row',()=>{
  const gh={...eu,key:'board\ngreenhouse\neu\nrivernorth',url:'https://job-boards.eu.greenhouse.io/RiverNorth'}
  const team={...us,key:'board\nteamtailor\n\nriver',url:'https://river.teamtailor.com'}
  assert.deepEqual(submit([team,gh]),{inbox:line(gh)+line(team),public:'',keys:[gh.key,team.key]})
  for(const entry of [{...us,url:eu.url},{...us,url:tenant('Another').url},{...us,url:ash.url},
    {...gh,url:eu.url},{...team,url:'https://elsewhere.teamtailor.com'},tenant('1234')])
    invalid(()=>submit([entry]))
  const one={...us,key:'board\nworkday\n\nriver/wd5/external',url:'https://river.wd5.myworkdayjobs.com/External'}
  const other={...one,key:'board\nworkday\n\nriver/wd5/second'}
  assert.deepEqual(submit([one]),{inbox:line(one),public:'',keys:[one.key]})
  invalid(()=>submit([one,other],[one.key]))
})

test('validate UTC days, canonical board keys and delivered history even for empty output',()=>{
  for(const day of [null,1,{},'','0000-01-01','2025-02-29','2026-02-30','2026-13-01','2026-00-01',
    '2026-1-02','2026-12-01\n','2026-12-01T00:00:00Z'])
    invalid(()=>dayProposal({day,rows:[],delivered:[]}))
  for(const key of [null,1,{},'',us.url,'portal\nriver','board\nlever\nus','board\nlever\n\nriver',
    'board\nlever\nUS\nriver','board\nlever\nus\nRiver','board\nlever\nus\nriver\u200b',
    'board\nlever\nus\nriver/other','board\nashby\neu\nriver','board\nashby\n\n..',
    'board\nashby\n\nr%40b','board\nicims\n\nriver','board\nrippling\n\nriver',
    us.key+'\n',us.key+'\t',us.key+'#token',us.key+'\ud800']){
    invalid(()=>submit([{...us,key}]))
    invalid(()=>submit([],[key]))
  }
})

test('names must be verified, well-formed and safe as a single spreadsheet cell',()=>{
  for(const name of [undefined,null,1,false,{},'',' ',' bad','a\0b','a\tb','a\nb','a\rb','a\u0085b',
    'a\u2028b','a\u2029b','a\u202eb','a\ud800','a\u200bb','\u00a0=1','\ufeff+1','\ufe0f=1',
    '＝1','＋1','−1','-1','@name','"=1"','/private/path','C:\\private','name@private.org',
    'https://north-river.careers','North +1 555 010 0123','=HYPERLINK("hidden")'])
    invalid(()=>submit([{...ash,name}]))
})

test('reject noncanonical board and posting links instead of rewriting their identity',()=>{
  for(const url of [null,false,{},'',page+'/jobs','https://jobs.lever.co/','https://jobs.lever.co',
    us.url+'/',us.url+'/role',us.url+'/apply',us.url+'/../RiverNorth',us.url.replace('River','%52iver'),
    us.url.replace('jobs','JOBS'),us.url.replace('https','http'),us.url.replace('co/','co:443/'),
    'https://boards.greenhouse.io/RiverNorth','https://job-boards.greenhouse.io/embed',
    'https://jobs.ashbyhq.com/Alpine/role','https://apply.workable.com/j/123'])
    invalid(()=>submit([{...us,url}]))
})

test('check both URL fields for private data, hidden delimiters, receipt routes and test pages',()=>{
  const token='s'.repeat(32)
  for(const suffix of ['?','#','?utm_source=public','#jobs','?secret=hidden','\t','\n','\\jobs',
    '/%00','/%2F','/%3F','/%23','/%2540','/%E2%80%AE','/%','/%2e%2e/jobs','//jobs',
    '/auth/hidden','/%6cogin/abc','/applications/one','/user/hidden','/receipts/abc','/ticket/abc',
    '/'+token,'/'+('a'.repeat(64)),'/sandbox']){
    invalid(()=>submit([{...us,url:us.url+suffix}]))
    invalid(()=>submit([web(us,page+suffix)]))
  }
  for(const target of ['http://north-river.careers','https://user:pass@north-river.careers/',
    'https://@north-river.careers','https://north-river.careers:444','https://north-river.careers:443',
    'https://north-river.careers./','https://localhost/','https://host.internal','https://127.0.0.1/',
    'https://[::1]/','https://x.example.org/careers','https://example.com','https://host.test',
    'https://river.example/','https://host.invalid/','https://staging.north-river.careers/']){
    invalid(()=>submit([{...us,url:target}]))
    invalid(()=>submit([web(us,target)]))
  }
  for(const id of ['test','example','demo','sandbox',token,'a'.repeat(64)])invalid(()=>submit([tenant(id)]))
  invalid(()=>submit([web(us,us.url)]))
  invalid(()=>submit([web(us,ash.url)]))
  invalid(()=>submit([web(us,ash.url+'/posting-123')]))
  invalid(()=>submit([{...us,name:token}]))
  invalid(()=>submit([{...us,url:us.url.replace('jobs','hidden@jobs')}]))
})

test('no extra fields, receipt metadata, missing evidence or unrecognized provenance',()=>{
  for(const field of ['day','rows','delivered']){
    const input={day,rows:[us],delivered:[]}
    delete input[field]
    invalid(()=>dayProposal(input))
  }
  for(const field of Object.keys(us)){
    const row={...us}
    delete row[field]
    invalid(()=>submit([row]))
  }
  for(const other of [{ticket:'hidden'},{receipt:'hidden'},{rank:0},{[Symbol()]:'hidden'},
    {origin:'cli'},{origin:'web'},{origin:'public'},{origin:'inbox',evidence:undefined},
    {evidence:null},{evidence:' '},{evidence:label},{evidence:page}])
    invalid(()=>submit([{...us,...other}]))
  invalid(()=>dayProposal({day,rows:[us],delivered:[],receipt:'hidden'}))
})

test('plain dense data only, without invoking accessors, coercions, proxy traps or foreign iterators',()=>{
  let called=0
  const get=()=>{called++;throw Error('hidden')}
  for(const field of ['rows','delivered']){
    for(const input of [null,{},'a',Array(1),[null],Object.assign([],{hidden:true}),new Proxy([],{get}),
      Object.defineProperty([us],0,{get}),Object.assign([us],{[Symbol.iterator]:get})]){
      invalid(()=>dayProposal({day,rows:[us],delivered:[],[field]:input}))
    }
  }
  for(const row of [Object.create(us),new Proxy(us,{get,ownKeys:get}),{...us,url:{toString:get}},
    Object.defineProperty({...us},'name',{get}),Object.defineProperty({...us},'origin',{enumerable:false})])
    invalid(()=>submit([row]))
  invalid(()=>dayProposal({get day(){return get()},rows:[us],delivered:[]}))
  assert.equal(called,0)
})

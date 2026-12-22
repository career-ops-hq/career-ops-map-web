import test from 'node:test'
import assert from 'node:assert/strict'
import {communityInbox} from '../intake/community-inbox.mjs'

const date='2026-12-21',login='synthetic-lab',base=date+'-'+login
const ash=Object.freeze({ats:'ashby',board:'NorthRiver',name:'Río & North'})
const options=(rows,overrides={})=>({date,login,rows,existing:[],occupied:[],...overrides})
const plan=(rows,overrides)=>communityInbox(options(rows,overrides))
const path=id=>'inbox/'+id+'.ndjson'
const invalid=fn=>assert.throws(fn,{name:'TypeError',message:'Invalid community inbox input'})
function decode({files,added}){
  const output=[]
  for(const {content} of files){
    assert.ok(content.endsWith('\n'))
    assert.doesNotMatch(content,/\r|\n\n/)
    const lines=content.slice(0,-1).split('\n')
    assert.ok(lines.length<=5000)
    output.push(...lines.map(line=>JSON.parse(line)))
  }
  assert.equal(output.length,added)
  return output
}

test('emit only inbox fields in stable order, preserving case, Unicode and literal punctuation',()=>{
  const rich=Object.freeze({website:'north.example',name:ash.name,board:ash.board,ats:ash.ats})
  const rows=Object.freeze([ash,rich,ash])
  const result=plan(rows)
  assert.deepEqual(result,{files:[{path:path(base),
    content:'{"ats":"ashby","board":"NorthRiver","name":"Río & North","website":"north.example"}\n'}],
    added:1,skipped:2})
  assert.deepEqual(plan([rich,ash,ash]),result)
  assert.deepEqual(plan([]),{files:[],added:0,skipped:0})
  assert.deepEqual(plan([ash,rich],{existing:[{ats:'ashby',board:'northriver'}]}),
    {files:[],added:0,skipped:2})
})

test('limit publication to the twelve pilot readers and preserve their account spellings',()=>{
  const systems=['ashby','breezy','greenhouse','jazzhr','join','lever','personio','pinpoint',
    'recruitee','smartrecruiters','teamtailor','workable']
  const rows=systems.map(ats=>({ats,board:['breezy','jazzhr','join','personio','pinpoint','recruitee',
    'teamtailor'].includes(ats)?'north-river':'NorthRiver',name:ash.name}))
  const outside=['rippling','icims','taleez','homerun','phenom','bamboohr'].map(ats=>({...ash,ats}))
  outside.push({...ash,ats:'workday',board:'river/wd5/NorthRiver',workday_host:'site'},
    {...ash,ats:'zoho-recruit',board:'river',region:'eu'})
  const result=plan([...outside,...rows.toReversed()])
  assert.deepEqual(decode(result),rows)
  assert.equal(result.skipped,outside.length)
  assert.deepEqual(plan(rows,{existing:outside.map(({name,...identity})=>identity)}).files,result.files)
})

test('existing identities cover the whole base, including accounts outside the current reader limits',()=>{
  const existing=[{ats:'recruitee',board:'r'.repeat(64)},{ats:'workday',board:'river/wd5/Site'},
    {ats:'smartrecruiters',board:'Other.Team'}]
  const single={...ash,board:'A'}
  assert.deepEqual(decode(plan([single],{existing})),[single])
  assert.throws(()=>plan([{...existing[0],name:ash.name}]),/Invalid/)
})

test('a pending contribution vetoes the same boards on replay without consuming a suffix',()=>{
  const rows=[ash,{...ash,ats:'lever',region:'us'},{...ash,ats:'lever',region:'eu'},
    {...ash,ats:'personio',board:'north',region:'com',website:'north.example'}]
  const existing=decode(plan(rows)).map(({name,website,...id})=>id)
  const retry={existing,occupied:[base]}
  assert.deepEqual(plan(rows,retry),{files:[],added:0,skipped:4})
  const next={...ash,board:'Another',name:'Another River'}
  const result=plan([...rows,next],retry)
  assert.deepEqual(decode(result),[next])
  assert.equal(result.files[0].path,path(base+'.2'))
  assert.equal(result.skipped,4)
})

test('equate US defaults, isolate regional siblings and include the ATS in duplicate checks',()=>{
  for(const ats of ['greenhouse','lever']){
    const row={...ash,ats}
    const us={...row,region:'us'},eu={...row,region:'eu',name:'North Europe'}
    const rows=[eu,us,row,ash]
    const result=plan(rows)
    assert.deepEqual(decode(result),[ash,row,eu])
    assert.equal(result.skipped,1)
    assert.deepEqual(plan(rows.toReversed()),result)
    for(const existing of [[{ats,board:row.board}],[{ats,board:row.board,region:'us'}]]){
      const filtered=plan(rows,{existing})
      assert.deepEqual(decode(filtered),[ash,eu])
      assert.equal(filtered.skipped,2)
    }
    assert.deepEqual(decode(plan(rows,{existing:[{ats,board:row.board,region:'eu'}]})),[ash,row])
  }
  const id={ats:'personio',board:'northriver'}
  const de={...id,name:ash.name},com={...de,region:'com'}
  assert.deepEqual(decode(plan([com,de])),[de,com])
  assert.deepEqual(decode(plan([com,de],{existing:[id]})),[com])
  assert.deepEqual(decode(plan([com,de],{existing:[{...id,region:'com'}]})),[de])
})

test('do not pick a winner for conflicting names, account spellings or websites',()=>{
  const row={...ash,ats:'greenhouse',website:'north.example'}
  for(const changes of [{name:'Another company',region:'us'},{board:'northriver'},{website:'other.example'}]){
    const other={...row,...changes}
    for(const rows of [[row,ash,other],[other,ash,row]]){
      assert.throws(()=>plan(rows),{message:'Conflicting community board claims'})
      assert.throws(()=>plan(rows,{existing:[{ats:row.ats,board:row.board}]}),
        {message:'Conflicting community board claims'})
    }
  }
})

test('choose the first free contribution ID through .99 and never reuse an occupied ID',()=>{
  const occupied=Array.from({length:99},(_,i)=>i?base+'.'+(i+1):base)
  assert.equal(plan([ash],{occupied:[base+'.3','2026-12-20-'+login,base+'-other']}).files[0].path,path(base))
  assert.equal(plan([ash],{occupied:[base,base+'.3',base]}).files[0].path,path(base+'.2'))
  assert.equal(plan([ash],{occupied:occupied.slice(0,-1)}).files[0].path,path(base+'.99'))
  assert.throws(()=>plan([ash],{occupied}),{message:'No free community contribution number'})
  assert.deepEqual(plan([],{occupied}),{files:[],added:0,skipped:0})
  for(const suffix of ['-000','-001','-999']){
    const id=base+suffix
    assert.equal(plan([ash],{login:login+suffix}).files[0].path,path(id+'-001'))
    assert.equal(plan([ash],{login:login+suffix,occupied:[id]}).files[0].path,path(id+'.2-001'))
  }
  assert.equal(plan([ash],{login:'river-0001'}).files[0].path,path(date+'-river-0001'))
})

test('split only after deduplication, keep one ID and reject conflicts across a part boundary',()=>{
  const rows=Array.from({length:5001},(_,i)=>({...ash,board:'River'+String(i).padStart(4,'0')}))
  const limit=plan([...rows,rows[0]],{existing:[{ats:ash.ats,board:rows.at(-1).board}]})
  assert.deepEqual(limit.files.map(f=>f.path),[path(base)])
  assert.equal(limit.skipped,2)
  assert.deepEqual(decode(limit),rows.slice(0,5000))
  const result=plan(rows.toReversed(),{occupied:[base]})
  assert.deepEqual(result.files.map(f=>f.path),[path(base+'.2-001'),path(base+'.2-002')])
  assert.equal(result.files[0].content.split('\n').length,5001)
  assert.deepEqual(decode(result),rows)
  assert.deepEqual(plan(rows,{occupied:[base]}),result)
  assert.throws(()=>plan([...rows,{...rows[0],name:'Contradiction'}]),/Conflicting/)
})

test('require an exact UTC calendar day, lowercase GitHub login and bare contribution IDs',()=>{
  assert.equal(plan([ash],{date:'2024-02-29',login:'a'.repeat(39)}).added,1)
  for(const date of ['2025-02-29','2026-02-30','2026-13-01','2026-1-04','2026-12-21T00:00:00Z',null,7])
    invalid(()=>plan([ash],{date}))
  for(const login of ['',null,'Upper','a/b','a.b','-abc','abc-','a--b','a_b','a'.repeat(40),'a\n'])
    invalid(()=>plan([ash],{login}))
  for(const id of [base+'.0',base+'.1',base+'.02',base+'.100',base+'.2.3',base+'.ndjson',path(base),
    '2026-02-30-abc','2026-12-21-A','../'+base,null,1])
    invalid(()=>plan([ash],{occupied:[id]}))
})

test('reject invalid accounts, reserved labels, missing coordinates and incompatible regions or hosts',()=>{
  for(const board of ['',null,'42','../name','tenant/site','bad%2f','bad?key','bad@host','line\nend',
    'x y','test','embed','api','www','jobs','example','-account','account-','a'.repeat(91)])
    invalid(()=>plan([{...ash,board}]))
  for(const data of [{ats:'ashby',region:'us'},{ats:'lever',region:'com'},{ats:'greenhouse',region:'EU'},
    {ats:'lever',region:''},{ats:'lever',region:null},{ats:'personio',board:'river',region:'eu'},
    {ats:'ashby',workday_host:'jobs'},{ats:'workday',workday_host:'wrong'},
    {ats:null},{ats:'Bad'},{ats:'ab\ncd'}]){
    invalid(()=>plan([{...ash,...data}]))
    invalid(()=>plan([ash],{existing:[{board:ash.board,...data}]}))
  }
  for(const data of [
    {ats:'recruitee',board:'name.net'},{ats:'teamtailor',board:'NotLower'},
    {ats:'jazzhr',board:'x'.repeat(64)},{ats:'workable',board:'name.com'},
    {ats:'join',board:'no_underscore'},{ats:'pinpoint',board:'careers'},
    {ats:'workable',board:'placeholder'},{ats:'breezy',board:'template'}]){
    invalid(()=>plan([{...ash,...data}]))
  }
})

test('exclude contact details and reject control characters before normalizing for inspection',()=>{
  assert.equal(plan([{...ash,name:'Ä'.repeat(80),website:'river.co.uk'}]).added,1)
  const international={...ash,website:'xn--bcher-kva.example'}
  assert.deepEqual(decode(plan([international])),[international])
  for(const name of ['',null,12,' ','A'.repeat(81),' North','North\n','North\u0000Lab','R\u202eiver',
    'Ri\u2028ver','R\u0600iver','Bad\ud800','https://river.example','www.river.example','river.example/path',
    '//host/path','例子.公司','555/1234567',
    'River @contact','contact＠river.example','＠handle','+1 (555) 010-1234','５５５.０１０.１２３４'])
    invalid(()=>plan([{...ash,name}]))
  for(const website of ['',null,{},'https://river.example','www.river.example','jobs.river.example',
    'river.example/path','river.example:443','user@river.example','127.0.0.1','river.internal',
    'co.uk','foo.river.co.uk','bad..com','xn--a.com','jobs.ashbyhq.com','river.example\n'])
    invalid(()=>plan([{...ash,website}]))
})

test('reject unexpected data without calling user code or exposing private fields in errors',()=>{
  for(const key of ['ats','board','name']){
    const row={...ash}
    delete row[key]
    invalid(()=>plan([row]))
  }
  for(const field of ['user','receipt','receivedAt','jobs','source','careers_url','__proto__',Symbol()]){
    invalid(()=>plan([{...ash,[field]:'hidden'}]))
    invalid(()=>plan([ash],{existing:[{ats:ash.ats,board:ash.board,[field]:'hidden'}]}))
  }
  for(const key of ['rows','existing','occupied']){
    for(const bad of [null,undefined,{},'text',Array(1),[null]])invalid(()=>plan([ash],{[key]:bad}))
  }
  let calls=0
  const trap=()=>{calls++;throw Error('hidden')}
  const accessor={...ash,get name(){return trap()}}
  const iterator=Object.assign([ash],{[Symbol.iterator]:trap})
  for(const value of [accessor,new Proxy(ash,{ownKeys:trap}),{...ash,name:{toString:trap}},
    Object.create(ash),Object.defineProperty({...ash},'hidden',{value:1})])invalid(()=>plan([value]))
  invalid(()=>plan(iterator))
  invalid(()=>plan(Object.defineProperty([ash],0,{get:trap})))
  invalid(()=>communityInbox({...options([ash]),get date(){return trap()}}))
  invalid(()=>plan([ash],{token:'hidden'}))
  assert.equal(calls,0)
})

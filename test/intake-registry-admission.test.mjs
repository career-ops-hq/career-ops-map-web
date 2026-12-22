import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compareRegistryAdmission} from '../intake/registry-admission.mjs'

const board=id=>({ats:'ashby',board:'Synthetic'+id,name:'Synthetic Labs '+id,
  careers_url:'https://jobs.ashbyhq.com/Synthetic'+id})
const keyOf=({ats,region,board})=>ats==='unreadable'?null:
  ['board',ats,region??'',board.toLowerCase()].join('\n')
const referral=(row,origin='inbox',name=row.name)=>({
  key:keyOf(row),url:row.careers_url,origin,name,
  ...(origin==='public'?{evidence:'https://synthetic.example/careers'}:{})
})
const compare=(entries,before,after,registryBoardKey=keyOf)=>
  compareRegistryAdmission({entries,before,after,registryBoardKey})
const counts=(values={})=>({total:Object.values(values).reduce((a,b)=>a+b,0),
  added:0,existing:0,retired:0,absent:0,review:0,...values})
const expected=(inbox,external)=>({inbox:counts(inbox),public:counts(external)})

test('four referrals and a fifth unrelated addition yield only the two channel partitions',()=>{
  const [a,b,c,d,other]=[1,2,3,4,5].map(board)
  const entries=Object.freeze([referral(a),referral(b,'public'),referral(c),referral(d)].map(Object.freeze))
  const before=Object.freeze([Object.freeze({...board(6),retired:true})])
  const after=Object.freeze([other,d,a,c,b].map(Object.freeze))
  const result=compare(entries,before,after)
  assert.deepEqual(result,expected({added:3},{added:1}))
  result.inbox.total=0
  assert.deepEqual(compare(entries,before,after),expected({added:3},{added:1}))
})

test('all pairs of snapshot states distinguish additions, withdrawals, losses and returns',()=>{
  const row=board(1)
  const states=[[],[row],[{...row,retired:true}],[{...row,careers_url:board(2).careers_url}]]
  // Rows are the earlier state, columns the later one, in the order above.
  const outcomes=[
    ['absent','added','retired','review'],
    ['review','existing','retired','review'],
    ['review','review','retired','review'],
    ['review','review','review','review']
  ]
  for(const [i,before] of states.entries())for(const [j,after] of states.entries()){
    assert.deepEqual(compare([referral(row,'public')],before,after),
      expected({},{[outcomes[i][j]]:1}),i+' -> '+j)
  }
})

const workday=(instance,site)=>({ats:'workday',board:'synthetic/'+instance+'/'+site,name:'Synthetic',
  careers_url:'https://synthetic.'+instance+'.myworkdayjobs.com/'+site})
const oracle=site=>({ats:'oraclecloud',board:'synthetic.fa.ocs.oraclecloud.com/'+site,name:'Synthetic',
  careers_url:'https://synthetic.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/'+site+'/jobs'})

test('the full adapter key separates regions, systems, instances and sites of the same employer',()=>{
  const us={ats:'lever',region:'us',board:'Synthetic',name:'Synthetic',careers_url:'https://jobs.lever.co/Synthetic'}
  const eu={...us,region:'eu',careers_url:'https://jobs.eu.lever.co/Synthetic'}
  const ash={...us,ats:'ashby',region:'',careers_url:'https://jobs.ashbyhq.com/Synthetic'}
  const one=workday('wd5','Open_Roles'),two=workday('wd72','Open_Roles')
  const a=oracle('Campus_A'),b=oracle('Campus_B')
  const entries=[referral(us),referral(eu),referral(one),referral(two),
    referral(a,'public'),referral(b,'public'),referral(ash,'public')]
  const before=[eu,{...one,retired:true},workday('wd5','Other'),a]
  const after=[us,{...eu,retired:false},one,oracle('Campus_C'),{...a,retired:true},ash]
  assert.deepEqual(compare(entries,before,after),
    expected({added:1,existing:1,absent:1,review:1},{retired:1,absent:1,added:1}))
})

test('one key moved to another site claims both referrals, even across channels',()=>{
  const a=workday('wd5','Open_Roles'),b=workday('wd5','Campus'),c=board(3)
  const entries=[referral(a),referral(b,'public'),referral(c)]
  const crossed={...a,careers_url:b.careers_url}
  const totals=expected({review:1,added:1},{review:1})
  for(const rows of [[crossed],[crossed,a,b],[a,b,crossed]]){
    assert.deepEqual(compare(entries,rows,[a,b,c]),totals)
    assert.deepEqual(compare(entries.toReversed(),[],[c,...rows]),totals)
  }
})

test('only the adapter supplies a default region and the exact casing of the key',()=>{
  const entry={key:'board\nlever\nus\nSynthetic',origin:'inbox',name:'Synthetic',url:'https://jobs.lever.co/Synthetic'}
  const row={ats:'lever',board:'Synthetic',careers_url:entry.url,name:entry.name}
  const resolve=r=>['board',r.ats,r.region??'us',r.board].join('\n')
  assert.deepEqual(compare([entry],[],[row],resolve),expected({added:1}))
  const keyAlias={...row,board:'synthetic'},urlAlias={...row,careers_url:entry.url.toLowerCase()}
  for(const alias of [keyAlias,urlAlias,{...keyAlias,careers_url:urlAlias.careers_url}]){
    assert.deepEqual(compare([entry],[],[alias],resolve),expected({review:1}))
    assert.deepEqual(compare([entry],[alias],[row],resolve),expected({review:1}))
  }
})

test('separate claims, case aliases and duplicate rows block an exact match in either order',()=>{
  const row=board(1),other=board(2),entries=[referral(row)]
  const moved={...row,careers_url:other.careers_url}
  const reused={...other,careers_url:row.careers_url}
  const keyAlias={...moved,board:row.board.toUpperCase()}
  const urlAlias={...other,careers_url:row.careers_url.toLowerCase()}
  const rule=r=>r===keyAlias?'board\nashby\n\n'+r.board:keyOf(r)
  const review=expected({review:1})
  for(const rows of [[moved],[reused],[moved,reused],[keyAlias],[urlAlias],[row,row],
    [row,{...row,retired:true}],[row,moved],[reused,row],[keyAlias,row],[urlAlias,row]]){
    for(const claims of [rows,rows.toReversed()]){
      assert.deepEqual(compare(entries,claims,[],rule),review)
      assert.deepEqual(compare(entries,claims,[row],rule),review)
      assert.deepEqual(compare(entries,[],claims,rule),review)
    }
  }
})

test('an unreadable key still claims its URL and never taints unrelated referrals',()=>{
  const a=board(1),b=board(2),entries=[referral(a),referral(b,'public')]
  const unknown={...a,ats:'unreadable'}
  const other={...board(3),ats:'unreadable',retired:true}
  assert.deepEqual(compare(entries,[other],[a,b,other,other]),expected({added:1},{added:1}))
  for(const claim of [unknown,{...unknown,careers_url:a.careers_url.toLowerCase(),retired:true}]){
    assert.deepEqual(compare(entries,[claim],[a,b]),expected({review:1},{added:1}))
    assert.deepEqual(compare(entries,[],[claim]),expected({review:1},{absent:1}))
    assert.deepEqual(compare(entries,[a,b],[a,b,claim]),expected({review:1},{existing:1}))
  }
})

test('a submitted name must match exactly in every claimed revision',()=>{
  const row={...board(1),name:'Synthetíc Labs'},entries=[referral(row)]
  assert.deepEqual(compare(entries,[row],[row]),expected({existing:1}))
  for(const name of [undefined,null,'','Synthetic Labs',row.name.toLowerCase(),row.name+' ',row.name.normalize('NFD')]){
    const changed={...row,name}
    assert.deepEqual(compare(entries,[],[changed]),expected({review:1}))
    assert.deepEqual(compare(entries,[changed],[row]),expected({review:1}))
    assert.deepEqual(compare(entries,[row],[changed]),expected({review:1}))
    assert.deepEqual(compare(entries,[],[{...changed,retired:true}]),expected({review:1}))
  }
})

test('an empty name in the receipt defers to a nonempty registry name on each active row',()=>{
  const row=board(1),entries=[referral(row,'inbox','')]
  assert.deepEqual(compare(entries,[],[row]),expected({added:1}))
  assert.deepEqual(compare(entries,[{...row,name:'Earlier name'}],[row]),expected({existing:1}))
  for(const name of [undefined,null,23,'','  ','\u200b']){
    const unnamed={...row,name}
    assert.deepEqual(compare(entries,[],[unnamed]),expected({review:1}))
    assert.deepEqual(compare(entries,[unnamed],[row]),expected({review:1}))
  }
  assert.deepEqual(compare(entries,[],[{...row,name:'',retired:true}]),expected({retired:1}))
})

function rejected(options){
  assert.throws(()=>compareRegistryAdmission(options),error=>{
    assert.equal(error.message,'Unable to compare registry admission')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('reject incoherent inputs and folded receipt collisions before scanning either snapshot',()=>{
  const a=referral(board(1)),b=referral(board(2),'public')
  let calls=0
  const valid={entries:[a],before:[],after:[board(1)],registryBoardKey:row=>{calls++;return keyOf(row)}}
  rejected()
  rejected({...valid,before:null})
  rejected({...valid,after:{}})
  for(const entries of [null,{},[],new Array(1),Array.from({length:201},(_,i)=>referral(board(i))),
    [null],[a,a],[a,{...b,key:a.key}],[a,{...b,url:a.url}],
    [a,{...b,key:a.key.replace('synthetic','Synthetic')}],[a,{...b,url:a.url.toLowerCase()}],
    [{...a,origin:'constructor'}],[{...a,name:undefined}],[{...a,name:' '}],
    [{...a,key:'private diagnostic'}],[{...a,url:'https://synthetic.example/?private'}]]){
    rejected({...valid,entries})
  }
  assert.equal(calls,0)
})

test('bad adapter results and late failures never return partial counts or expose diagnostics',()=>{
  const row=board(1),other=board(2)
  const fail=()=>{throw Error('private diagnostic '+row.careers_url)}
  for(const registryBoardKey of [null,{},()=>undefined,()=>false,()=>'',()=>({}),async()=>fail(),
    ()=>Promise.reject(Error('private diagnostic')),r=>r===other?fail():keyOf(r)]){
    rejected({entries:[referral(row)],before:[row],after:[row,other],registryBoardKey})
  }
})

test('a full receipt requires one key lookup per row across two large snapshots',()=>{
  const sent=Array.from({length:200},(_,i)=>board(i))
  const entries=sent.map((row,i)=>referral(row,i%2?'inbox':'public'))
  const unrelated=Array.from({length:60000},(_,i)=>board(i+200))
  const before=[...sent.slice(0,100),...unrelated],after=[...unrelated,...sent]
  let calls=0
  const result=compare(entries,before,after,row=>{calls++;return keyOf(row)})
  assert.equal(calls,before.length+after.length)
  assert.deepEqual(result,expected({added:50,existing:50},{added:50,existing:50}))
})

import {test} from 'node:test'
import assert from 'node:assert/strict'
import {planRegistryDelivery,registryKeyCoordinates} from '../intake/registry-delivery.mjs'

const row=(ats,account,rank,origin='inbox',region='')=>({
  key:['board',ats,region,account].join('\n'),origin,rank
})
const keys=rows=>rows.map(r=>r.key)
const invalid=options=>assert.throws(()=>planRegistryDelivery(options),
  {name:'TypeError',message:'Invalid registry delivery input'})

test('every round compares the current heads and the inbox finishes before public work',()=>{
  const a=row('a','first',1),aa=row('a','second',100)
  const b=row('b','first',2),bb=row('b','second',3)
  const c=row('c','first',4),cc=row('c','second',5)
  const x=row('workday','Site',0,'public'),xx=row('workday','Another',9,'public')
  const y=row('d','first',1,'public'),yy=row('d','second',2,'public')
  const entries=[yy,bb,x,aa,b,y,cc,c,xx,a]
  const order=[a,b,c,bb,cc,aa,x,y,yy,xx]
  for(let limit=1;limit<=entries.length;limit++){
    assert.deepEqual(planRegistryDelivery({entries,limit}),{
      selected:keys(order.slice(0,limit)),deferred:keys(order.slice(limit))
    })
  }
})

test('equal ranks use the full ordinal key and preserve case, Unicode and empty regions',()=>{
  const entries=[
    row('a','Ágora',0),row('a','Z',0),row('a','A\u0301gora',0),row('a','a',0),
    row('a','A',0,'inbox','eu'),row('a','A',0),row('a','A',0,'inbox','us')
  ]
  const expected=keys(entries).sort()
  assert.deepEqual(planRegistryDelivery({entries}),{selected:expected,deferred:[]})
  const tied=[row('z9','same',0),row('a-new','same',0),row('constructor','same',0)]
  assert.deepEqual(planRegistryDelivery({entries:tied}),{selected:keys(tied).sort(),deferred:[]})
  const last=row('a','A',Number.MAX_SAFE_INTEGER),earlier=row('z','Z',Number.MAX_SAFE_INTEGER-1)
  assert.deepEqual(planRegistryDelivery({entries:[last,earlier]}).selected,keys([earlier,last]))
})

test('regions and origins share the allowance and skipped boards never spend a global slot',()=>{
  const a1=row('a','one',1,'inbox','eu'),a2=row('a','two',2,'inbox','us')
  const a3=row('a','three',3),a4=row('a','four',0,'public','eu')
  const b1=row('b','one',4),b2=row('b','two',2,'public'),b3=row('b','three',3,'public')
  const c1=row('c','one',1,'public'),c2=row('c','two',5,'public'),c3=row('c','three',6,'public')
  const entries=[a4,a3,c2,b1,b3,c3,a1,a2,c1,b2]
  assert.deepEqual(planRegistryDelivery({entries,maxPerProvider:2}),{
    selected:keys([a1,b1,a2,c1,b2,c2]),deferred:keys([a3,a4,b3,c3])
  })
  assert.deepEqual(planRegistryDelivery({entries,limit:4,maxPerProvider:2}),{
    selected:keys([a1,b1,a2,c1]),deferred:keys([a3,a4,b2,b3,c2,c3])
  })
  assert.deepEqual(planRegistryDelivery({entries,limit:3,maxPerProvider:2}),{
    selected:keys([a1,b1,a2]),deferred:keys([a3,a4,c1,b2,b3,c2,c3])
  })
})

test('200 inbox boards leave no daily slots for public discoveries at any rank',()=>{
  const inbox=Array.from({length:41},(_,i)=>
    ['a','b','c','d','e'].map(ats=>row(ats,'account'+i,i+1))).flat()
  const early=row('another','first',0,'public')
  assert.deepEqual(planRegistryDelivery({entries:[early,...inbox.toReversed()]}),{
    selected:keys(inbox.slice(0,200)),deferred:keys([...inbox.slice(200),early])
  })
})

test('5,000 boards retain every key under extreme concentration and maximum diversity',()=>{
  const inbox=Array.from({length:4840},(_,i)=>row('large','account'+i,i,'inbox',i%2?'eu':'us'))
  const discovered=Array.from({length:40},(_,i)=>
    ['b','c','d','workday'].map(ats=>row(ats,'account'+i,i,'public'))).flat()
  const entries=[...inbox,...discovered]
  const expected={selected:keys([...inbox.slice(0,40),...discovered]),deferred:keys(inbox.slice(40))}
  assert.deepEqual(planRegistryDelivery({entries}),expected)
  assert.deepEqual(planRegistryDelivery({entries:entries.toReversed()}),expected)
  assert.deepEqual(planRegistryDelivery({entries:inbox}),{
    selected:keys(inbox.slice(0,40)),deferred:keys(inbox.slice(40))
  })
  assert.deepEqual(planRegistryDelivery({entries:inbox,maxPerProvider:200}),{
    selected:keys(inbox.slice(0,200)),deferred:keys(inbox.slice(200))
  })
  const distinct=Array.from({length:5000},(_,i)=>row('ats-'+i,'account'+i,4999-i))
  const ordered=keys(distinct).toReversed()
  assert.deepEqual(planRegistryDelivery({entries:distinct}),{
    selected:ordered.slice(0,200),deferred:ordered.slice(200)
  })
  invalid({entries:[...entries,row('last','additional',0)],limit:1})
})

test('empty and frozen inputs are replayable and result arrays belong to the caller',()=>{
  assert.deepEqual(planRegistryDelivery({entries:[]}),{selected:[],deferred:[]})
  const entries=Object.freeze([row('a','second',2),row('a','first',1)].map(Object.freeze))
  const options=Object.freeze({entries,limit:1,maxPerProvider:1})
  const before=structuredClone(options),plan=planRegistryDelivery(options)
  plan.selected.length=0
  plan.deferred.push('other')
  assert.deepEqual(planRegistryDelivery(options),{selected:[entries[1].key],deferred:[entries[0].key]})
  assert.deepEqual(options,before)
})

test('duplicate keys fail even across origins, ranks and the last deferred position',()=>{
  const entries=Array.from({length:201},(_,i)=>row('a','unit'+i,i))
  for(const duplicate of [entries[0],{...entries[0],rank:99},{...entries[0],origin:'public'}]){
    invalid({entries:[...entries,duplicate],limit:1,maxPerProvider:1})
    invalid({entries:[duplicate,...entries.toReversed()]})
  }
})

test('blocked providers and malformed keys fail without case folding or silent repair',()=>{
  const good=row('a','private-marker',0)
  const badKeys=[null,1,{},'','opaque',String.raw`board\nalpha\neu\nOne`,'Board\na\n\nx',
    'board\na\nx','board\na\n\n','board\na\n\nx\n','board\na\n\nx\ny',
    'board\r\na\r\neu\r\nx','board\na\n eu\nx','board\na\ne\tu\nx',
    'board\na\n\nA B','board\na\n\n x','board\na\n\nx\u0000','board\na\n\nx\u007f',
    'board\na\n\nx\ud800','board\na\n\nx\u2028','board\na\n\nhttps://boards.example/x',
    'board\na\n\nname@boards.example','board\na\n\na?b','board\na\n\na#b',
    'board\na\n\na\\b','board\na\n\nx'.padEnd(1025,'x')]
  for(const ats of ['icims','rippling','iCIMS','Rippling','Workday','UPPER','aB','',
    'á','a.b','a_b','two words','-a','a-','a--b','a'.repeat(65)]){
    badKeys.push(row(ats,'account',1).key)
  }
  for(const key of badKeys){
    for(const origin of ['inbox','public'])invalid({
      entries:[good,{key,rank:1,origin}],limit:1
    })
  }
  const longest={...good,key:good.key.padEnd(1024,'x')}
  assert.deepEqual(planRegistryDelivery({entries:[longest]}).selected,[longest.key])
})

test('invalid input shapes, provenance, ranks and limits never produce a partial delivery',()=>{
  const good=row('a','first',0)
  for(const options of [null,undefined,[],false,{},Object.create({entries:[good]})])invalid(options)
  for(const entries of [null,undefined,{},'array',Array(1),[null],[[]],[{}],[Object.create(good)],
    [good,{...row('b','second',0),name:'private-marker'}],[{...good,[Symbol()]:1}]]){
    invalid({entries})
  }
  for(const origin of ['web','cli','catalog','INBOX',' public','inbox ',null,1,{}]){
    invalid({entries:[{...good,origin}]})
  }
  for(const rank of [-1,0.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'1',2n,false,null,undefined,{}]){
    invalid({entries:[good,{...row('b','second',0),rank}],limit:1})
  }
  for(const value of [0,-1,201,1.5,Infinity,NaN,'40',2n,true,null,{}]){
    invalid({entries:[],limit:value})
    invalid({entries:[],maxPerProvider:value})
  }
})

test('getters are never called and property inspection failures do not expose input',()=>{
  const good=row('a','private-marker',0)
  let calls=0
  const accessor={get(){calls++;throw Error('private-marker')}}
  for(const name of ['entries','limit','maxPerProvider','extra']){
    invalid(Object.defineProperty({entries:[good]},name,accessor))
  }
  for(const name of ['key','rank','origin','extra']){
    const tail=Object.defineProperty(row('a','second',1),name,accessor)
    invalid({entries:[good,tail],limit:1,maxPerProvider:1})
  }
  invalid({entries:Object.defineProperty([good],1,accessor)})
  invalid({entries:Object.defineProperty([good],Symbol.iterator,accessor)})
  invalid({entries:[new Proxy(good,{ownKeys(){throw Error('private-marker')}})]})
  invalid(new Proxy({entries:[good]},{getOwnPropertyDescriptor(){throw Error('private-marker')}}))
  assert.equal(calls,0)
})

// Independently simulate a pass by finding the best remaining entry for
// each ATS, removing all those heads, and recomputing the next round.
const provider=key=>key.split('\n')[1]
const ordinal=entry=>String(entry.rank).padStart(16,'0')+entry.key
function referenceOrder(entries){
  const result=[]
  for(const origin of ['inbox','public']){
    let remaining=entries.filter(r=>r.origin===origin)
    while(remaining.length){
      const heads=new Map()
      for(const entry of remaining){
        const ats=provider(entry.key)
        if(!heads.has(ats)||ordinal(entry)<ordinal(heads.get(ats)))heads.set(ats,entry)
      }
      const turn=[...heads.values()].map(ordinal).sort()
      for(const label of turn)result.push(label.slice(16))
      remaining=remaining.filter(entry=>heads.get(provider(entry.key))!==entry)
    }
  }
  return result
}

function reference(order,limit,maxPerProvider){
  const left=new Map(),selected=[],deferred=[]
  for(const key of order){
    const ats=provider(key),available=left.get(ats)??maxPerProvider
    if(!available||selected.length===limit)deferred.push(key)
    else{
      selected.push(key)
      left.set(ats,available-1)
    }
  }
  return {selected,deferred}
}

test('all four-row origin and ATS assignments partition identically after input reordering',()=>{
  const choices=['inbox','public'].flatMap(origin=>['a','b','c'].map(ats=>({ats,origin})))
  let cases=0
  for(const a of choices)for(const b of choices)for(const c of choices)for(const d of choices){
    const entries=[a,b,c,d].map(({ats,origin},i)=>
      row(ats,'ZaAx'[i],[2,0,1,1][i],origin,i%2?'eu':''))
    const shuffled=[entries[3],entries[0],entries[2],entries[1]]
    const order=referenceOrder(entries)
    for(let limit=1;limit<=4;limit++)for(let maxPerProvider=1;maxPerProvider<=4;maxPerProvider++){
      const options={limit,maxPerProvider}
      const expected=reference(order,limit,maxPerProvider)
      assert.deepEqual(planRegistryDelivery({entries,...options}),expected)
      assert.deepEqual(planRegistryDelivery({entries:shuffled,...options}),expected)
      cases++
    }
  }
  assert.equal(cases,20736)
})

test('every global cut preserves every deferred position, including interleaved provider holds',()=>{
  const entries=Array.from({length:257},(_,i)=>row(i%3?'p'+(i%7):'busy','unit'+i,
    i*37%11,i%5<3?'inbox':'public',i%2?'eu':'us'))
  const order=referenceOrder(entries)
  const inputKeys=keys(entries).sort()
  for(const maxPerProvider of [1,2,7,40,200]){
    const capacity=[...new Set(inputKeys.map(provider))].reduce((total,ats)=>
      total+Math.min(maxPerProvider,inputKeys.filter(key=>provider(key)===ats).length),0)
    for(let limit=1;limit<=200;limit++){
      const actual=planRegistryDelivery({entries,limit,maxPerProvider})
      assert.deepEqual(actual,reference(order,limit,maxPerProvider))
      assert.equal(actual.selected.length,Math.min(limit,capacity))
      assert.deepEqual([...actual.selected,...actual.deferred].sort(),inputKeys)
    }
  }
})

test('all provider limits carry the inbox balance into the public rounds',()=>{
  const entries=Array.from({length:211},(_,i)=>
    row('same','unit'+i,i%17,i<73?'inbox':'public',i%2?'eu':'us'))
  const order=referenceOrder(entries)
  for(let maxPerProvider=1;maxPerProvider<=200;maxPerProvider++){
    const plan=planRegistryDelivery({entries,maxPerProvider})
    assert.deepEqual(plan,{selected:order.slice(0,maxPerProvider),deferred:order.slice(maxPerProvider)})
  }
})

test('sites and instances keep exact keys but share turns and allowances across origins',()=>{
  const host='unit-7.fa.ocs.oraclecloud.com'
  const w1=row('workday','Lab_A/wd5/Site-US',0),w2=row('workday','Lab_A/wd12/Site-US',4)
  const o1=row('oraclecloud',host+'/Site_US',1),o2=row('oraclecloud',host+'/site_US',1)
  const other=row('b','first',5)
  const w3=row('workday','Lab_A/wd5/Site-UK',0,'public')
  const o3=row('oraclecloud','unit-8.fa.eu.ocs.oraclecloud2.com/Site_US',1,'public')
  const next=row('c','second',2,'public'),legacy=row('workday','Single',3,'public')
  const entries=[legacy,w2,o2,next,w3,other,o3,w1,o1]
  const order=keys([w1,o1,other,o2,w2,w3,o3,next,legacy])
  for(const input of [entries,entries.toReversed()]){
    for(let limit=1;limit<=order.length;limit++)for(let maxPerProvider=1;maxPerProvider<=4;maxPerProvider++){
      assert.deepEqual(planRegistryDelivery({entries:input,limit,maxPerProvider}),
        reference(order,limit,maxPerProvider))
    }
  }
  for(const duplicate of [w1,o2]){
    invalid({entries:[...entries,{...duplicate,origin:'public',rank:99}],limit:1})
  }
})

test('all instance widths and Oracle host variants respect the provider and daily limits',()=>{
  const workday=[],oracle=[]
  for(let width=1;width<=3;width++)for(let n=0;n<10**width;n++){
    const instance='wd'+String(n).padStart(width,'0')
    workday.push(row('workday','Ten-ant_1/'+instance+'/My_Site-2',workday.length))
  }
  for(const zone of ['','ocs.','zone-1.','zone-1.ocs.'])for(let n=0;n<=99;n++){
    const host='name.fa.'+zone+'oraclecloud'+(n||'')+'.com'
    oracle.push(row('oraclecloud',host+'/My_Site-2',oracle.length))
  }
  const entries=[...workday,...oracle].toReversed()
  // Equal ranks put Oracle first in each round until it runs out of sites.
  const order=keys(workday.flatMap((board,i)=>oracle[i]?[oracle[i],board]:[board]))
  assert.deepEqual(planRegistryDelivery({entries}),{selected:order.slice(0,80),deferred:order.slice(80)})
  assert.deepEqual(planRegistryDelivery({entries,maxPerProvider:200}),{
    selected:order.slice(0,200),deferred:order.slice(200)
  })
})

test('composite syntax is confined to the account of the matching provider',()=>{
  const wd='tenant/wd5/site',oc='name.fa.ocs.oraclecloud.com/site'
  const first=row('a','first',0)
  for(const [ats,account] of [['workday',wd],['oraclecloud',oc]]){
    const good=row(ats,account,1)
    const longest={...good,key:good.key.padEnd(1024,'x')}
    assert.deepEqual(planRegistryDelivery({entries:[good,longest]}).selected,keys([good,longest]))
    for(const entry of [
      {...longest,key:longest.key+'x'},row(ats,account,1,'inbox','eu'),
      row(ats,'site',1,'inbox',account),row(ats+'/extra','site',1),
      row(ats,account.replaceAll('/','%2F'),1),row(ats,account.replaceAll('/','\\'),1),
      ...['other','icims','rippling',ats+'-extra'].map(other=>row(other,account,1))
    ])invalid({entries:[first,entry],limit:1})
  }
  invalid({entries:[row('workday',oc,1)]})
  invalid({entries:[row('oraclecloud',wd,1)]})
})

test('single identifiers still work but cannot stand in for a host or a relative path',()=>{
  const entries=[row('workday','Old_Site-1',0),row('oraclecloud','Old_Site-2',1),row('other','A.b',2)]
  assert.deepEqual(planRegistryDelivery({entries}),{selected:keys(entries),deferred:[]})
  for(const bare of ['Name.fa.ocs.oraclecloud.com','name.fa.oraclecloud01.com','tenant.wd5.example.invalid']){
    for(const ats of ['workday','oraclecloud'])invalid({entries:[row(ats,bare,0)]})
  }
  for(const token of ['.','..','eu%2fus']){
    invalid({entries:[row('other',token,0)]})
    invalid({entries:[row('other','unit',0,'inbox',token)]})
  }
})

test('incomplete coordinates, malformed hosts and path-like input reject the entire batch',()=>{
  const host='name.fa.ocs.oraclecloud.com'
  const badWorkday=['/wd5/site','tenant/wd5','tenant//site','tenant/wd5/','tenant/wd5/site/child',
    'tenant/WD5/site','tenant/wd/site','tenant/wd1234/site','tenant/wd-1/site','tenant/wd1a/site',
    '../wd5/site','te.nant/wd5/site','tenant%2Fpart/wd5/site','tenant/wd5/..','tenant/wd5/Sité']
  const badOracle=[host,host+'/','/site',host+'/site/child',host+'/..',host+'/site.json',
    'Name.fa.ocs.oraclecloud.com/site','a_b.fa.oraclecloud.com/site','name.fa..oraclecloud.com/site',
    'name.ocs.oraclecloud.com/site','name.fa.a.b.oraclecloud.com/site',host+'.invalid/site',
    'name.fa.oraclecloud0.com/site','name.fa.oraclecloud01.com/site','name.fa.oraclecloud100.com/site']
  const first=row('a','first',0)
  for(const [ats,accounts,prefix] of [['workday',badWorkday,'tenant/wd5/'],['oraclecloud',badOracle,host+'/']]){
    const valid=prefix+'site'
    for(const account of [...accounts,'https://'+valid,'//'+valid,'user@'+valid,'user:pass@'+valid,
      valid+'?x',valid+'#x',valid+'/','./'+valid,prefix+'.',prefix+'%2e%2e',valid+'%252Fchild']){
      invalid({entries:[first,row(ats,account,1,'public')],limit:1,maxPerProvider:1})
    }
  }
})

test('every ASCII character is checked in its own coordinate even after the daily cut',()=>{
  const digits='0123456789',letters='abcdefghijklmnopqrstuvwxyz'
  const label=letters+digits+'-',segment=label+letters.toUpperCase()+'_'
  const positions=[
    ['workday',segment,c=>'A'+c+'1/wd5/Site'],
    ['workday',digits,c=>'A/wd'+c+'/Site'],
    ['workday',segment,c=>'A/wd5/S'+c+'te'],
    ['oraclecloud',label,c=>'n'+c+'m.fa.ocs.oraclecloud.com/Site'],
    ['oraclecloud',label,c=>'name.fa.a'+c+'b.ocs.oraclecloud.com/Site'],
    ['oraclecloud',segment,c=>'name.fa.ocs.oraclecloud.com/S'+c+'te']
  ]
  const first=row('other','First',0)
  for(const [ats,alphabet,account] of positions)for(let i=0;i<128;i++){
    const c=String.fromCharCode(i),item=row(ats,account(c),9,'public')
    const options={entries:[first,item],limit:1}
    if(alphabet.includes(c))assert.deepEqual(planRegistryDelivery(options),{
      selected:[first.key],deferred:[item.key]
    })
    else invalid(options)
  }
})

test('key coordinates preserve the exact region and a rejected key still invalidates delivery',()=>{
  const ats='a'.repeat(64),longest=row(ats,'Unit',0,'inbox','Region_X').key.padEnd(1024,'x')
  const valid=[
    [longest,ats,'Region_X'],[row('workday','Single',0,'inbox','wd3').key,'workday','wd3'],
    [row('workday','Lab_A/wd005/Site-US',0).key,'workday',''],
    [row('oraclecloud','unit.fa.zone.ocs.oraclecloud99.com/Site_US',0).key,'oraclecloud','']
  ]
  for(const [key,ats,region] of valid){
    assert.deepEqual(registryKeyCoordinates(key),{ats,region})
    assert.deepEqual(planRegistryDelivery({entries:[{key,origin:'inbox',rank:0}]}),{selected:[key],deferred:[]})
  }
  const first=row('lever','Unit',0)
  for(const key of [null,{},longest+'x',row(ats+'a','Unit',1).key,row('icims','Unit',1).key,
    row('rippling','Unit',1).key,row('workday','Lab_A/wd005/Site-US',1,'inbox','wd005').key,
    row('oraclecloud','unit.fa.oraclecloud.com/Site/More',1).key,row('other','A/B',1).key]){
    assert.equal(registryKeyCoordinates(key),null)
    invalid({entries:[first,{key,origin:'public',rank:1}],limit:1})
  }
})

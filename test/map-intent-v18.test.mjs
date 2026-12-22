// V2 search contract. Use the same word prefixes as entity-index.mjs and
// give Enter only the seed and the fragments requested by search.js.
import test from 'node:test'
import assert from 'node:assert/strict'
import model from '../experiments/entities/model.js'

const {norm,shard,index,filters,partsFor,interpretations,submission,refine}=model
const city=(name,cc,value,n=1)=>({type:'city',name,cc,value,n})
const country=(name,cc,...aliases)=>({type:'country',name,value:cc,cc,aliases:[cc,...aliases]})
const data=[
  ...model.coreRoles.map(name=>({type:'role',name,weight:10000})),
  {type:'role',name:'Site reliability engineer',weight:8},
  ...['Python','SQL','Kubernetes'].map(name=>({type:'skill',name})),
  {type:'mode',name:'Remote',value:'remote',aliases:['remoto','teletrabajo']},
  {type:'mode',name:'Hybrid',value:'hybrid',aliases:['híbrido','híbrida']},
  country('Spain','ES','España'),country('United Kingdom','GB'),country('Canada','CA'),
  country('United States','US'),country('Mexico','MX','México'),
  {...city('Madrid','ES','1'),region:'Madrid'},
  {...city('London','GB','2',90),region:'England'},city('London','CA','3',20),
  city('Santander','ES','4'),city('Mexico','US','5'),city('Barcelona','ES','6'),
  {type:'org',name:'Banco Santander, S.A.',value:'a'.repeat(20)},
  {type:'company',name:'Acme'}, {type:'company',name:'Remote'}
].map(index)
function dictionary(...extra){
  const rows=data.concat(extra.map(index))
  const seed=rows.filter(e=>['country','skill','mode'].includes(e.type)||e.type==='region'&&e.cc==='US'||e.weight===10000)
  const groups=new Map()
  for(const row of rows){
    const keys=new Set(row.terms.flatMap(term=>term.split(' ').slice(0,4).map(shard)))
    keys.delete('seed')
    for(const key of keys){
      if(!groups.has(key))groups.set(key,[])
      groups.get(key).push(row)
    }
  }
  return {rows,seed,groups}
}
const standard=dictionary()
function read(input,cc='',{rows,seed,groups}=standard){
  const loaded=new Set(['seed',shard(norm(input)),...partsFor(input).map(t=>shard(norm(t)))])
  assert.ok(loaded.size<=8,input)
  let calls=0
  const lookup=q=>{
    assert.ok(loaded.has(shard(q)),'Unexpected fragment for '+input+': '+q)
    calls++
    return shard(q)==='seed'?seed:groups.get(shard(q))||[]
  }
  const options=interpretations(input,lookup,seed,cc)
  assert.ok(calls<=16&&options.length<=3,input)
  assert.deepEqual(options,interpretations(input,()=>rows,seed,cc),input)
  return options
}
const plans=(input,cc)=>read(input,cc).map(filters)
const decision=(input,matches=0,count=5)=>submission(matches,read(input).map(entries=>({entries,count})))
const role=(name,hybrid=false)=>({entities:JSON.stringify([...(hybrid?[['mode','hybrid']]:[]),['role',name]])})
const madrid={country:'ES',city:'1'},london={country:'GB',city:'2'}
const engineer=role('Data engineer')
const bank={employer:'Banco Santander, S.A.',org:'a'.repeat(20),exact:'1'}
const hybrid={entities:'[["mode","hybrid"]]'}

const phrases=[
  [madrid,hybrid,[
    'híbrido en Madrid','Busco un trabajo híbrido en Madrid','Quiero un trabajo híbrido en Madrid',
    'Busco un trabajo en Madrid que sea híbrido','Hybrid jobs in Madrid','I am looking for hybrid work in Madrid'
  ]],
  [madrid,role('Data engineer',true),[
    'Ingeniera de datos en híbrido en Madrid','Busco trabajo híbrido de ingeniera de datos en Madrid',
    'Estoy buscando un puesto de ingeniero de datos en modalidad híbrida en Madrid.',
    'Busco ofertas híbridas de ingeniería de datos en Madrid',
    'Quiero trabajar como ingeniera de datos en Madrid en híbrido',
    'Hybrid data engineer jobs in Madrid','Hybrid data engineer role in Madrid',
    'I’m looking for a hybrid job as a data engineer in Madrid',
    'I am looking for a hybrid data engineer position in Madrid.',
    'I want to work as a data engineer in Madrid (hybrid)'
  ]],
  [{from:'ES'},{},['remoto desde España','trabajo en remoto desde España','remote from Spain',
    'remote jobs from Spain','Looking for remote work from Spain']],
  [{from:'ES'},engineer,[
    'Ingeniero de datos en remoto desde España','Quiero trabajar en remoto desde España como ingeniero de datos',
    'Estoy buscando trabajo como ingeniera de datos en remoto desde España.',
    'Busco un empleo remoto como ingeniera de datos desde España','Busco teletrabajo como ingeniera de datos desde España',
    'Remote data engineer jobs from Spain','I want to work remotely from Spain as a data engineer',
    'Data engineer working remotely from Spain','I want a remote job from Spain as a data engineer',
    "I'm looking for a remote job as a data engineer from Spain",'Remote jobs from Spain for data engineers'
  ]],
  [{remote:'1',country:'ES'},engineer,[
    'Ingeniera de datos en remoto en España','Remote data engineer jobs in Spain'
  ]],
  [london,role('Waiter'),['camarero en Londres','waiter in London, UK']],
  [london,{...role('Waiter'),radius:'25'},[
    'camarero en las afueras de Londres','Estoy buscando trabajo de camarero en las afueras de Londres',
    'Trabajar como camarero en las afueras de Londres',
    'Me gustaría trabajar de camarero cerca de Londres','¿Hay ofertas de camarero cerca de Londres?',
    'Me gustaría encontrar trabajo de camarero cerca de Londres','Busco trabajo de camarero por las afueras de Londres',
    'Waiter near London UK','Waiter jobs around London, UK','I’m looking for a job as a waiter on the outskirts of London, UK'
  ]],
  [london,{...role('Waiter'),radius:'50'},['Busco trabajo de camarero a 50 km de Londres','Waiter within 50 km of London UK']],
  [madrid,role('Backend developer',true),['Busco un puesto híbrido de desarrollador backend en Madrid']],
  [london,role('Senior software engineer'),['Ingeniera de software sénior en Londres','Senior software engineer in London UK']],
  [madrid,role('Product designer'),['Busco trabajo de diseñadora de producto en Madrid']],
  [{from:'ES'},role('Python developer'),['Python developer remote from Spain',
    'I’m looking for a remote job as a Python developer from Spain','I want to work as a Python developer remotely from Spain']],
  [madrid,role('Site reliability engineer',true),['Looking for a hybrid job as a site reliability engineer in Madrid']],
  [madrid,{entities:'[["mode","hybrid"],["role","Data engineer"],["skill","Python"]]'},
    ['Busco trabajo de ingeniera de datos con Python en híbrido en Madrid']],
  [london,{...engineer,from:'ES'},['Data engineer in London, UK remote from Spain']]
]
for(const [location,job,queries] of phrases)for(const input of queries){
  test('understands '+input,()=>{
    assert.deepEqual(plans(input),[{...location,...job}])
    assert.equal(decision(input),job.radius==='25'?'choose':'open')
  })
}

test('remote eligibility from a city always needs review and never implies a listing city',()=>{
  for(const q of ['Data engineer remote from Madrid, Spain','Ingeniera de datos en remoto desde Madrid',
    'Vivo en Madrid y busco trabajo en remoto como ingeniera de datos',
    'I live in Madrid and I’m looking for a remote job as a data engineer']){
    assert.deepEqual(plans(q),[{...engineer,from:'ES'}],q)
    assert.equal(read(q)[0].find(e=>e.type==='from').review.city,'Madrid')
    assert.equal(decision(q),'choose')
  }
  assert.deepEqual(plans('remote from London'),[{from:'GB'},{from:'CA'}])
  assert.equal(decision('remote from London'),'choose')
  assert.deepEqual(plans('remote from London, UK'),[{from:'GB'}])
  assert.deepEqual(plans('remote from Madrid, UK'),[])
  assert.deepEqual(plans('remote from Madird'),[])
  for(const q of ['Soy ingeniera de datos y busco trabajo en remoto desde España',
    'I am a data engineer looking for remote work from Spain']){
    assert.deepEqual(plans(q),[{...engineer,from:'ES'}],q)
    assert.equal(decision(q),'choose')
  }
})

const origins=(...extra)=>dictionary(country('Colombia','CO'),
  {...city('Madrid','US','7'),region:'Iowa'},{...city('Madrid','CO','8'),region:'Cundinamarca'},
  {type:'region',name:'Iowa',cc:'US',value:'US.IA'},...extra)
const origin=entries=>entries.find(e=>e.type==='from')

test('remote homonyms explain each country without putting residence details in filters',()=>{
  const places=origins()
  for(const q of ['remoto desde Madrid','remote from Madrid']){
    const options=read(q,'',places)
    assert.deepEqual(options.map(filters),[{from:'ES'},{from:'US'},{from:'CO'}])
    assert.deepEqual(options.map(origin).map(e=>[e.review.city,e.review.region]),[
      ['Madrid',undefined],['Madrid','Iowa'],['Madrid','Cundinamarca']
    ])
    assert.ok(!Object.hasOwn(origin(options[0]).review,'region'))
    assert.equal(submission(0,options.map(entries=>({entries,count:0}))),'choose')
  }
})

test('a remote region must be shared by all matching cities in the country, even beyond the menu limit',()=>{
  for(const region of ['Nebraska',undefined,'  ',42]){
    const places=origins({...city('Madrid','US','9',0),region})
    for(const q of ['remote from Madrid','remoto desde Madrid, Estados Unidos','remote from Madrid US']){
      const options=read(q,'',places)
      const us=options.map(origin).find(e=>e.cc==='US')
      assert.equal(us.review.city,'Madrid',q)
      assert.ok(!Object.hasOwn(us.review,'region'),q)
      assert.equal(options.filter(entries=>filters(entries).from==='US').length,1)
    }
    for(const q of ['remoto desde Madrid, Iowa','remote from Madrid, IA']){
      const options=read(q,'',places)
      assert.deepEqual(options.map(filters),[{from:'US'}])
      assert.equal(origin(options[0]).review.region,'Iowa')
    }
  }
})

test('a region qualifier can select a lower-ranked homonym while a country alone cannot',()=>{
  const duplicates=[9,10].map(id=>({...city('Madrid','US',String(id)),region:'Iowa'}))
  const same=origins(...duplicates)
  const mixed=origins(...duplicates,{...city('Madrid','US','11',0),region:'Nebraska'},
    {type:'region',name:'Nebraska',cc:'US',value:'US.NE'})
  for(const q of ['remote from Madrid US','remoto desde Madrid, Estados Unidos']){
    assert.equal(origin(read(q,'',same)[0]).review.region,'Iowa')
    assert.ok(!Object.hasOwn(origin(read(q,'',mixed)[0]).review,'region'))
  }
  const options=read('remote from Madrid, NE','',mixed)
  assert.deepEqual(options.map(filters),[{from:'US'}])
  assert.equal(origin(options[0]).review.region,'Nebraska')
})

test('remote aliases, titles and preferences keep the reviewed origin separate from a job location',()=>{
  for(const q of ['Ingeniera de datos en remoto desde Londres','Data engineer remote from London UK']){
    const [entries]=read(q)
    assert.deepEqual(filters(entries),{...engineer,from:'GB'})
    assert.deepEqual([origin(entries).review.city,origin(entries).review.region],['London','England'])
    assert.equal(decision(q,3),'choose')
  }
  const q='Data engineer in London, UK remote from Madrid, Iowa'
  const [entries]=read(q,'GB',origins())
  assert.deepEqual(filters(entries),{...engineer,...london,from:'US'})
  assert.equal(entries.find(e=>e.type==='city').region,'England')
  assert.equal(origin(entries).review.region,'Iowa')
  const preferred=read('Data engineer remote from London, UK for European companies, ideally with Python')
  assert.equal(preferred.length,2)
  for(const plan of preferred)assert.deepEqual(origin(plan).review,{
    city:'London',region:'England',employers:'Europe',prefer:'Python'
  })
})

test('missing regions, repeated city names and whole countries do not add regional context',()=>{
  const places=dictionary({...city('San José','US','10'),region:' SAN JOSE '})
  for(const q of ['remote from London, Canada','remoto desde San José']){
    const [entries]=read(q,'',places)
    assert.ok(!Object.hasOwn(origin(entries).review,'region'))
    assert.equal(submission(0,[{entries,count:4}]),'choose')
  }
  for(const [q,from] of [['remoto desde México','MX'],['remote from United States','US']]){
    const [entries]=read(q)
    assert.deepEqual(filters(entries),{from})
    assert.equal(origin(entries).review,undefined)
    assert.equal(decision(q),'open')
  }
  const [profile]=read('I am a data engineer looking for remote work from Spain')
  assert.equal(origin(profile).review.city,'')
  assert.ok(!Object.hasOwn(origin(profile).review,'region'))
})

test('an exact country stays available alongside a namesake city without auto-opening either',()=>{
  const input='Data engineer in Mexico'
  assert.deepEqual(plans(input),[{...engineer,country:'MX'},{...engineer,country:'US',city:'5'}])
  assert.equal(decision(input),'choose')
  assert.deepEqual(plans(input,'MX'),[{...engineer,country:'MX'}])
  assert.deepEqual(plans('Data engineer in Mexico, US'),[{...engineer,country:'US',city:'5'}])
  assert.deepEqual(plans('Data engineer remote from México'),[{...engineer,from:'MX'}])
  assert.deepEqual(plans('Data engineer in London').map(f=>f.country),['GB','CA'])
  assert.equal(decision('Data engineer in London'),'choose')
  assert.deepEqual(plans('Data engineer in London, Spain'),[])
  assert.deepEqual(plans('Data engineer in London, UK','CA'),[])
})

test('explicit employers survive mode words and homonymous locations',()=>{
  for(const q of ['jobs at Santander in Madrid','Trabajo para Santander en Madrid','Busco empleo en Santander en Madrid'])
    assert.deepEqual(plans(q),[{...bank,...madrid}],q)
  assert.deepEqual(plans('Santander en Santander'),[{...bank,country:'ES',city:'4'}])
  assert.deepEqual(plans('jobs in Santander'),[{country:'ES',city:'4'}])
  assert.equal(decision('empleo en Santander'),'choose')
  assert.deepEqual(plans('jobs at Remote in Madrid'),[{...madrid,employer:'Remote',exact:'1'}])
  assert.deepEqual(plans('Data engineer at Acme in London, UK'),[{...london,...engineer,employer:'Acme',exact:'1'}])
})

test('the fragment budget allows two qualified locations only for distinct dimensions',()=>{
  const q='I want a remote job as a data engineer at Acme in London, UK from Madrid, Spain'
  assert.deepEqual(plans(q),[{...london,...engineer,from:'ES',employer:'Acme',exact:'1'}])
  assert.equal(decision(q),'choose')
  for(const input of ['in London, UK in Madrid, Spain in Barcelona, ES in Mexico, US',
    'Data engineer at Acme in London with Python with SQL']){
    assert.deepEqual(partsFor(input),[],input)
    assert.deepEqual(plans(input),[],input)
  }
  const personal='I am a data engineer looking for remote work from Spain with Python with SQL with Kubernetes at Acme'
  assert.ok(model.phrase(personal).review)
  assert.deepEqual(partsFor(personal),[])
  assert.deepEqual(plans(personal),[])
})

test('retain unknown terms and technical punctuation and never submit a partial interpretation',()=>{
  for(const text of ['C++ developer','C# developer','.NET developer','Senior platform engineer observability',
    'ingeniera de datos sénior de plataforma','Data engineer 100%']){
    const q=text+' in London, UK'
    assert.deepEqual(plans(q),[{...london,q:text}],q)
    assert.equal(decision(q,2),'literal')
  }
  assert.equal(decision('C++ developer in London',0),'choose')
  assert.deepEqual(plans('Looking for a job as a C++ developer in London, UK'),[{...london,q:'C++ developer'}])
  for(const q of ['Data engineer with Python and Rust in Madrid','Busco trabajo híbrido en Madrid solo por las tardes',
    'Data engineer remote from Spain excluding Madrid','Data engineer in London and Madrid','Data engineer in Madrid*',
    'Data engineer in Madrid with Python with SQL with Kubernetes','a'.repeat(161)+' in Madrid'])
    assert.deepEqual(plans(q),[],q)
})

test('negations, exclusions, disjunctions and contradictory modes stay literal',()=>{
  for(const q of ['no remoto desde España','ingeniera de datos sin teletrabajo en Madrid',
    'ni remoto ni híbrido en Madrid','no quiero trabajar en híbrido en Madrid','not remote in Spain',
    "I don't want remote jobs in Madrid",'non-remote jobs in Madrid','never hybrid in Madrid',
    'jobs in Madrid except remote','remote or hybrid jobs in Madrid','remoto o híbrido desde España',
    'hybrid remote data engineer in Madrid','remote from Spain or France']){
    assert.deepEqual(plans(q),[],q)
    assert.equal(model.shorthand(q),undefined)
  }
})

test('confirmed filters, zero results and missing counts remain editable',()=>{
  const roleOnly=read('Data engineer in Madrid')[0].filter(e=>e.type==='role')
  const [entries]=read('Ingeniera de datos en híbrido en Madrid')
  assert.deepEqual(filters(refine(roleOnly,entries)),{...madrid,...role('Data engineer',true)})
  for(const e of [{type:'mode',value:'remote'},city('Barcelona','ES','6'),country('Canada','CA')])
    assert.equal(refine([e],entries),undefined)
  assert.equal(refine([{type:'from',value:'GB'}],read('remote from Spain')[0]),undefined)
  assert.equal(refine([{...city('London','GB','2'),radius:'50'}],read('waiter near Londres')[0]),undefined)
  assert.equal(decision('Data engineer in Madrid',0,0),'open')
  assert.equal(decision('Data engineer in Madrid',2,0),'literal')
  assert.equal(submission(0,[{entries}]),'literal')
})

import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {copyFileSync,cpSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {batchGeocode} from '../intake/batch-geocode.mjs'
import {makeSnapshot} from '../intake/snapshot.mjs'
import {joinEdition} from '../map-edition.mjs'

const card=(location,...countries)=>({locations:[location],countries})
const reading=(...cards)=>({cards})
const west=[92,'US','West','CO',40,-105],east=[14,'CA','East','ON',45,-76]

test('lazy projection skips a sealed prefix and replays each request in its own order',async()=>{
  const readings=[
    reading(card('Already built','US'),card('Studio West','US'),card('Remote, Spain')),
    reading(card('Studio West','US','CA'),card('Remote, Spain'),card('Studio West','US','CA')),
    reading(card('Studio West','US'),card('Remote, Spain'))
  ]
  const original=structuredClone(readings)
  const signal=new AbortController().signal
  const calls=[]
  const geocode=batchGeocode(readings,async(rows,received)=>{
    assert.equal(received,signal)
    calls.push(rows)
    // Keep the resolver's order within each row, even across a shuffled reply.
    return rows.toReversed().flatMap(([i,,geo])=>geo==='CA US'?[[i,...west],[i,...east]]:geo?[[i,...west]]:[])
  })
  assert.equal(typeof geocode,'function')
  assert.deepEqual(await geocode([],signal),[])
  assert.equal(calls.length,0)
  const rows=[[91,'Remote, Spain',''],[7,'Studio West','CA US'],[5,'Studio West','CA US']]
  const first=await geocode(rows,signal)
  assert.deepEqual(first,[[7,...west],[7,...east],[5,...west],[5,...east]])
  first[0][1]=0
  assert.deepEqual(await geocode([[91,'Studio West','US'],[7,'Remote, Spain','']],signal),[[91,...west]])
  assert.deepEqual(await geocode([[12,'Studio West','CA US']],signal),[[12,...west],[12,...east]])
  assert.equal(calls.length,1)
  assert.deepEqual(calls[0].map(row=>row.slice(1)),[['Remote, Spain',''],['Studio West','CA US'],['Studio West','US']])
  assert.deepEqual(readings,original)
})

test('unplanned rows, concurrent calls, empty results and separate publications stay isolated',async()=>{
  const readings=[reading(card('Twinvale','US')),reading(card('Nowhere','CA'))]
  const requested=[]
  const geocode=batchGeocode(readings,async rows=>{
    requested.push(...rows.map(([,text])=>text))
    return rows.flatMap(([id,where])=>where==='Nowhere'?[]:[[id,...west]])
  })
  const known=[4,'Twinvale','US'],absent=[5,'Nowhere','CA']
  assert.deepEqual(await Promise.all([geocode([known]),geocode([absent])]),[[[4,...west]],[]])
  assert.deepEqual(await geocode([[6,'Other','US']]),[[6,...west]])
  assert.deepEqual(await geocode([absent,known]),[[4,...west]])
  assert.deepEqual(requested,['Twinvale','Nowhere','Other'])
  const changed=batchGeocode(readings,async()=>[])
  assert.deepEqual(await changed([known]),[])
})

test('a large run fills bounded batches across employers rather than launching once per board',async()=>{
  const readings=Array.from({length:6},(_,i)=>reading(...Array.from({length:500},(_,j)=>card('Town '+(500*i+j),'US'))))
  const batches=[]
  const geocode=batchGeocode(readings,async rows=>{
    batches.push(rows.length)
    return rows.map(([id,text])=>[id,1,'US',text,'CO',40,-105])
  })
  for(const {cards} of readings){
    const rows=cards.map(({locations},i)=>[i+1,locations[0],'US'])
    assert.deepEqual(await geocode(rows),rows.map(([id,text])=>[id,1,'US',text,'CO',40,-105]))
  }
  assert.ok(batches.length>1&&batches.length<readings.length)
  assert.equal(batches.reduce((a,b)=>a+b),3000)
})

test('cancellation and invalid surrogate IDs cannot populate a cache',async()=>{
  const stop=new AbortController()
  let calls=0
  const geocode=batchGeocode([],async rows=>{
    calls++
    // Cancel after the resolver has returned, before the cache is committed.
    if(calls===1)queueMicrotask(()=>queueMicrotask(()=>stop.abort()))
    if(calls===2)return [[rows.length+1,...west]]
    return [[rows[0][0],...west]]
  })
  const input=[[20,'Twinvale','US']]
  await assert.rejects(geocode(input,AbortSignal.abort()),{name:'AbortError'})
  assert.equal(calls,0)
  await assert.rejects(geocode(input,stop.signal),{name:'AbortError'})
  await assert.rejects(geocode(input),/Invalid batch/)
  assert.deepEqual(await geocode(input),[[20,...west]])
  await assert.rejects(geocode(input,stop.signal),{name:'AbortError'})
  assert.equal(calls,3)
})

test('large multi-city and long UTF-8 requests are bounded and a failed chunk leaks no partial results',async()=>{
  const input=Array.from({length:500},(_,i)=>[900-i,'Aster · Brume · Crest · Dale · Town '+i,'US'])
  const calls=[]
  const geocode=batchGeocode([],async rows=>{
    calls.push(rows.length)
    assert.ok(Buffer.byteLength(JSON.stringify(rows))<=1024*1024)
    if(calls.length===2)throw Error('offline failure')
    return rows.map(([id])=>[id,...west])
  })
  await assert.rejects(geocode(input),/offline failure/)
  assert.deepEqual(await geocode(input),input.map(([id])=>[id,...west]))
  assert.equal(calls.slice(2).reduce((a,b)=>a+b),input.length)
  const large=Array.from({length:300},(_,i)=>[i+1,'é'.repeat(2000)+i,'US'])
  assert.deepEqual(await geocode(large),large.map(([id])=>[id,...west]))
})

test('one oversized location stays intact, runs alone and is projected only once',async()=>{
  const huge='Twinvale, '.repeat(110000)+'US'
  const batches=[]
  const geocode=batchGeocode([],async rows=>{
    batches.push(rows.length)
    return rows.flatMap(([id,where])=>where===huge?[[id,...west]]:[])
  })
  const rows=[[11,'A','US'],[12,huge,'US'],[13,'B','US'],[14,huge,'US']]
  assert.deepEqual(await geocode(rows),[[12,...west],[14,...west]])
  assert.deepEqual(batches,[1,1,1])
})

const built='2026-03-01T10:00:00Z'
function closed(dir){
  const hash='b'.repeat(64)
  const base={id:'a'.repeat(24),built,manifest:{hash,built,listed:0},
    catalog:join(dir,'catalog.sqlite'),cities:join(dir,'cities.sqlite'),brands:join(dir,'brands.sqlite'),
    slugs:join(dir,'slugs.json')}
  const db=new DatabaseSync(base.catalog)
  try{
    db.prepare('attach ? as cities').run(base.cities)
    db.prepare('attach ? as brands').run(base.brands)
    db.exec(`create table metadata(json);create table card(url);create table posting(ref blob);
      create virtual table words using fts5(title,company,location,tags,content='');
      create table cities.places(id integer primary key,country,name,region,lat,lon);
      create table brands.companies(slug)`)
    db.prepare('insert into metadata values(?)').run(JSON.stringify({
      built,seal:hash,total:0,unique:0,boards:0,remote:0,mapped:0,recent:0,dated:0
    }))
  }finally{db.close()}
  writeFileSync(base.slugs,'[]')
  return base
}

// Use the production Python adapter with an isolated, synthetic gazetteer.
function offline(dir){
  const geo=join(dir,'data','geo')
  mkdirSync(geo,{recursive:true})
  mkdirSync(join(dir,'intake'))
  for(const name of ['cities.py','intake/places.py'])
    copyFileSync(new URL('../'+name,import.meta.url),join(dir,name))
  writeFileSync(join(dir,'data','countries.csv'),'code,name\nES,Spain\nFR,France\nPT,Portugal\n')
  writeFileSync(join(geo,'regions.txt'),'')
  const towns=[[111,'Twinvale','ES'],[112,'Twinvale','PT'],[80,'Penvale','FR'],[99,'Zorendale','FR']]
  writeFileSync(join(geo,'cities1000.txt'),towns.map(([id,name,cc])=>
    [id,name,name,'',1,2,'P','PPL',cc,'','01','','','',1000,'','','',''].join('\t')).join('\n'))
  execFileSync('python3',['-I','-B','-m','zipfile','-c','cities1000.zip','cities1000.txt'],{cwd:geo})
  return async(rows,signal)=>JSON.parse(execFileSync('python3',['-I','-B','-X','utf8','intake/places.py'],{
    cwd:dir,signal,input:JSON.stringify(rows),maxBuffer:4*1024*1024,timeout:30000
  }))
}

test('six synthetic snapshots are byte-identical with one Python lookup and zero on replay',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'map-batch-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const primary=closed(dir),python=offline(dir)
  let number=0
  const readings=[
    [card('Zorendale','FR')],[card('Twinvale','ES')],
    [{locations:['Twinvale, Spain','Penvale, France']},card('Remote, Spain')],
    [card('Twinvale','PT'),card('Twinvale','ES')],[card('Unmapped','FR')],
    [card('Penvale, France'),card('Twinvale','PT')]
  ].map((group,i)=>{
    const name='Employer '+i,url='https://board.example/'+i
    return {key:'board'+i,url,profile:{name,domain:i+'.example'},cards:group.map(fields=>({
      ...fields,id:'jc_'+String(++number).padStart(24,'0'),url:url+'/'+number,title:'Designer',
      employer:{name},listing:{state:'listed',first_seen_at:built}
    }))}
  })
  const calls=[]
  const locate=(rows,signal)=>{calls.push(rows);return python(rows,signal)}
  async function build(folder,geocode){
    let base=primary
    const parts=[]
    for(const reading of readings){
      const part=await makeSnapshot({root:join(dir,folder),base,reading,geocode})
      parts.push(part)
      base=joinEdition(primary,part)
    }
    return parts
  }
  const direct=await build('direct',locate)
  assert.equal(calls.length,6)
  assert.equal(JSON.parse(readFileSync(direct.at(-1).slugs)).length,4)
  // An interrupted earlier build can leave only the first two parts sealed.
  for(const {id} of direct.slice(0,2))
    cpSync(join(dir,'direct',id),join(dir,'resumed',id),{recursive:true})
  for(const folder of ['grouped','resumed']){
    calls.length=0
    const parts=await build(folder,batchGeocode(readings,locate))
    assert.equal(calls.length,1)
    assert.equal(calls[0].some(([,location])=>location==='Zorendale'),folder==='grouped')
    for(const [i,{id}] of parts.entries()){
      assert.equal(id,direct[i].id)
      for(const file of ['manifest.json','catalog.sqlite','cities.sqlite','brands.sqlite','slugs.json']){
        const expected=readFileSync(join(dir,'direct',id,file))
        assert.ok(expected.equals(readFileSync(join(dir,folder,id,file))),file)
      }
    }
  }
  calls.length=0
  await build('grouped',batchGeocode(readings,locate))
  assert.equal(calls.length,0)
})

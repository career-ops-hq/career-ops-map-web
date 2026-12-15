// Edition-backed integration checks. Importing the server itself is
// unnecessary here. Exercise the pool boundary, including failure handling.
import assert from 'node:assert/strict'
import test from 'node:test'
import {encodeColumns} from '../../search-columns.mjs'
import {searchColumns,search,cityDB} from '../../catalog.mjs'
import {searchService} from '../../search-service.mjs'
import {originMetrics} from '../../origin-metrics.mjs'

const bytes=encodeColumns(searchColumns())
const snapshot=()=>Uint8Array.from(bytes)
const examples=['q=Data+engineer','country=ES&city=3117735&radius=50&q=engineer','q=dev*&count=1',
  'q=designer&discover=1','q=product+manager&insights=1','q=designer&scope=title&offset=10',
  'remote=1&country=US','q=F%23','q=C%2B%2B&scope=title','q=.NET&remote=1']

test('invalid configurations and damaged indexes fail before serving a page',()=>{
  for(const n of [-1,1.5,NaN,9])assert.throws(()=>searchService(snapshot,n),/workers/)
  assert.throws(()=>searchService(()=>bytes.subarray(0,8),1),/Damaged/)
})

// Compare serialized bytes so a worker cannot silently change field order, grouping
// or numeric representation across transfer modes.
test('direct, transferred and shared modes return the same serialized results',async()=>{
  const expected=examples.map(input=>JSON.stringify(search(new URLSearchParams(input))))
  const {seen,remote}=searchColumns()
  let wire
  for(const size of [0,1,2]){
    const service=searchService(snapshot,size)
    try{
      const data=await Promise.all(examples.map(input=>service.run('search',input)))
      const payload=data.map(x=>JSON.stringify(x))
      wire??=payload
      assert.deepEqual(payload,wire)
      // Check the two presentation fields independently, then require *all*
      // remaining bytes to match the unadorned search, including posted dates.
      for(const [i,result] of data.entries()){
        const copy=structuredClone(result)
        const cards=new Set([...(copy.cards||[]),copy.job,copy.featured].filter(Boolean))
        for(const card of cards){
          const time=seen[card.id]
          assert.equal(card.remote,remote[card.id]?true:undefined)
          if(time){
            assert.match(card.firstSeen,/^\d{4}-\d{2}-\d{2}$/)
            assert.equal(Date.parse(card.firstSeen),Math.floor(time/86400)*86400000)
          }else assert.equal(card.firstSeen,undefined)
          delete card.remote
          delete card.firstSeen
        }
        assert.equal(JSON.stringify(copy),expected[i])
      }
      await assert.rejects(service.run('search','country=invalid'))
      assert.equal(JSON.stringify(await service.run('search',examples[0])),wire[0])
    }finally{await service.close()}
  }
})

// Fill the queue before the worker gets a turn. A cancelled visitor frees work for
// the next client without exposing a partial result.
test('a saturated pool sheds excess work and skips disconnected clients',async()=>{
  const metrics=originMetrics()
  const service=searchService(snapshot,1,metrics)
  try{
    const first=service.run('search','q=engineer&count=1')
    let disconnected=false
    const waiting=Array.from({length:32},(_,i)=>service.run('search',examples[2],()=>disconnected&&i%2===0))
    const checks=Promise.allSettled(waiting)
    const rejected=assert.rejects(service.run('search',examples[0]),{status:429})
    disconnected=true
    const fresh=service.run('search',examples[0])
    await rejected
    assert((await first).matches>0)
    assert((await fresh).matches>0)
    const settled=await checks
    assert.equal(settled.filter(x=>x.reason?.message==='Request closed').length,16)
    assert.equal(settled.filter(x=>x.status==='fulfilled').length,16)
    const report=metrics.snapshot()
    assert.equal(report.peakWaiting,32)
    assert.equal(report.busy,1)
    assert.equal(report.cancelled,16)
    assert.equal(report.runMs.count,18)
  }finally{await service.close()}
  await assert.rejects(service.run('search',''),{status:503})
})

test('accelerated place prefixes preserve exact matches and popularity order',()=>{
  const places=cityDB.dictionary()
  for(const prefix of ['','new','s','santa','london','tokyo','madrid','zzzzz']){
    const ref=places.filter(p=>p.slug.startsWith(prefix))
      .sort((a,b)=>Number(b.slug===prefix)-Number(a.slug===prefix)).slice(0,12)
    assert.deepEqual(cityDB.find(prefix),ref)
  }
  assert.deepEqual(cityDB.find('São'),cityDB.find('sao'))
})

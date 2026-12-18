// Optional, offline parity check against the operator's own public edition.
// Exercise every listed town and all four radii, with the same search
// columns each time. No catalog, result or visitor data is written to disk.
import assert from 'node:assert/strict'
import {gzipSync} from 'node:zlib'
import {cityDB,installColumns,search,searchIndex,searchColumns} from '../../catalog.mjs'
import {drives} from './files.mjs'

const country=process.argv[2]||'ES'
assert(/^[A-Z]{2}$/.test(country))
assert(!process.env.MAP_SITE_ORIGIN,'Run against a private local edition')
const regional=process.argv.includes('--served')
const towns=cityDB.dictionary().filter(t=>t.country===country&&
  (!regional||drives?.from(t,cityDB.place)||drives?.route(t)))
assert(towns.length)
const columns=searchColumns()
const baseline=new Map()
const percentile=(xs,p)=>xs.length?Number(xs.slice().sort((a,b)=>a-b)[Math.ceil(xs.length*p)-1].toFixed(3)):null

// Independently cross-check the streaming counts with set unions of
// posting IDs from the per-city SQLite index. Only the test materialises
// these sets. An error here can make a multi-city vacancy appear twice.
function checkGains({drive,driveTotals,driveOverlap,towns,radius},postings,matches){
  const active=new Set()
  for(const town of towns)if(town.km<=radius)
    for(const id of postings.get(town.id))active.add(id)
  assert.equal(active.size,matches)
  if(radius!==0)return
  const origin=String(towns[0].id)
  const within=[25,50].map(limit=>{
    const jobs=new Set()
    for(const town of towns)if(town.km<=limit)for(const id of postings.get(town.id))jobs.add(id)
    return [limit,jobs]
  })
  for(const budget of [30,45,60]){
    for(const [city,duration] of drive)if(duration<=budget)
      for(const id of postings.get(city))active.add(id)
    assert.equal(driveTotals[budget],active.size)
    for(const [limit,jobs] of within){
      let both=0
      for(const id of jobs)if(active.has(id))both++
      assert.equal(driveOverlap[limit][budget],both,origin+' at '+limit+' km and '+budget+' min')
    }
    const p=new URLSearchParams({country,city:origin,drive:String(budget)})
    const times=drives.from(cityDB.place(origin),cityDB.place)
    const result=search(p,times)
    assert.equal(result.matches,active.size)
    assert.equal(result.vicinity.minutes,budget)
    for(const card of result.cards)assert(active.has(card.id))
    for(const item of result.vicinity.examples)assert.equal(item.inResults,active.has(item.id))
    p.set('count','1')
    assert.equal(search(p,times).matches,active.size)
  }
}

function run(preview){
  // Reset the result and facet caches, but reuse the same immutable dataset.
  delete process.env.MAP_CONTEXT_DIR
  process.env.MAP_CITY_SAMPLES=preview?'1':'0'
  installColumns(columns)
  const durations=[],annotationBytes=[],attachMs=[]
  let previews=0,pairs=0,origins=0
  search(new URLSearchParams({country}))
  let postings
  if(preview&&drives?.countries.includes(country)){
    const index=searchIndex(),all=index.select('',0,null)
    const region=regional?cityDB.dictionary().filter(t=>t.country===country):towns
    postings=new Map(region.map(t=>[t.id,index.selectedCity(all,t)]))
  }
  for(const town of towns){
    const city=String(town.id)
    for(const radius of ['0','25','50','100']){
      const params=new URLSearchParams({city,country,radius})
      const start=performance.now()
      const times=preview&&drives?drives.from(town,cityDB.place):undefined
      const before=performance.now()
      const result=search(params,times)
      const end=performance.now()
      durations.push(end-start)
      const {examples,drive,totals}=result.vicinity
      const fields=[result.matches,totals,result.cards.map(c=>c.id)]
      const key=city+'/'+radius
      if(!preview){
        assert(!examples&&!drive)
        baseline.set(key,fields)
        continue
      }
      assert.deepEqual(fields,baseline.get(key),'Changed search results for '+key)
      assert(examples.length<=56)
      // A geometry-only town must not acquire an apparently usable
      // Drive time tab or alter counts at any of the four distances.
      if(!times)assert(!drive&&!result.vicinity.driveTotals&&!result.vicinity.driveOverlap)
      if(drive){
        const {30:short,45:medium,60:long}=result.vicinity.driveTotals
        assert(short>=totals[0]&&short<=medium&&medium<=long&&long<=totals[100])
        checkGains(result.vicinity,postings,result.matches)
      }
      if(radius!=='0')continue
      previews+=examples.length
      if(drive){
        pairs+=drive.length
        origins++
        attachMs.push(before-start)
        annotationBytes.push(gzipSync(JSON.stringify({drive,driveTotals:result.vicinity.driveTotals,driveOverlap:result.vicinity.driveOverlap})).length)
        const valid=new Set(result.local.places.filter(p=>p.n).map(p=>p.id))
        for(const [to,minutes] of drive){
          assert(to!==town.id&&valid.has(to)&&minutes>0&&minutes<=60&&minutes%5===0)
        }
      }
      for(const sample of examples){
        assert(sample.city!==town.id&&sample.id&&sample.title&&sample.company)
        assert(!('url' in sample))
        assert(!/^prueba$/i.test(sample.title))
        assert(cityDB.locations(sample.id).some(loc=>loc.id===sample.city))
      }
    }
  }
  const metrics={preview,country,towns:towns.length,queries:durations.length,medianMs:percentile(durations,.5),
    p95Ms:percentile(durations,.95)}
  if(preview)Object.assign(metrics,{previews,origins,pairs,lookupP95Ms:percentile(attachMs,.95),
    drivingGzipMedian:percentile(annotationBytes,.5),drivingGzipMax:percentile(annotationBytes,1)})
  console.log(JSON.stringify(metrics))
}
run(false)
run(true)

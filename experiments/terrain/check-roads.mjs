// Run after an offline --routes build. Decode the actual compressed bytes
// with the browser's parser, before pointing any local server at this edition.
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {dirname,basename,extname,join} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {createHash} from 'node:crypto'
import {decodeRoads,projectRoads} from './routes.mjs'

const [file,baseline]=process.argv.slice(2)
assert(file,'Usage: node check-roads.mjs <times.json> [unchanged-times.json]')
const table=JSON.parse(read(file))
if(baseline){
  const before=JSON.parse(read(baseline))
  for(const field of ['schema','country','asOf','rows'])
    assert.deepEqual(table[field],before[field],'Changed '+field+' in '+file)
}
const files=new Map(table.routes)
assert(files.size&&files.size===table.routes.length)
const folder=join(dirname(file),basename(file,extname(file))+'.routes')
const towns=new Map(table.rows.map(([id,y,x,times])=>[id,{x,y,times:new Map(times)}]))
function near({x,y},lon,lat){
  const r=Math.PI/180
  const s=Math.sin((y-lat)*.5*r)**2+Math.cos(y*r)*Math.cos(lat*r)*Math.sin((x-lon)*.5*r)**2
  return 12742000*Math.asin(Math.sqrt(s))<=750
}
let trips=0,longer=0,arcs=0,references=0,total=0
const sizes=[]
for(const [id,key] of files){
  assert.match(key,/^[a-f0-9]{24}$/)
  const data=read(join(folder,key))
  const raw=gunzipSync(data)
  assert.equal(key,createHash('sha256').update(raw).digest('hex').slice(0,24))
  const source=JSON.parse(raw)
  assert.equal(new Set(source.arcs.map(a=>a.join(','))).size,source.arcs.length,
    'Duplicate projected road for '+id)
  const shapes=decodeRoads(source,id)
  const used=new Set()
  const origin=towns.get(id)
  for(const [target,{minutes,ids,centre}] of shapes.trips){
    const first=shapes.arcs[ids[0]],last=shapes.arcs[ids.at(-1)]
    if(minutes===null){
      assert(!origin.times.has(target))
      const town=towns.get(target)
      assert.deepEqual(centre,[town.x,town.y])
      longer++
    }else assert.equal(origin.times.get(target),minutes)
    assert(near(origin,first[0],first[1]),'Incorrect start '+id)
    assert(near(towns.get(target),last.at(-2),last.at(-1)),'Incorrect end '+target)
    for(const n of ids)used.add(n)
    references+=ids.length;trips++
  }
  assert.equal(used.size,shapes.arcs.length)
  // Stress the complete road network, even though the UI limits itself
  // to a handful of visible routes. A fork must never emit a second stem.
  const projected=projectRoads(shapes,shapes.trips.keys(),{at:(x,y)=>[x,y,1]})
  assert.equal(projected.length,used.size)
  assert.equal(new Set(projected.map(a=>a.id)).size,used.size)
  for(const a of projected)assert(Number.isFinite(a.offset+a.span)&&a.span>0)
  arcs+=used.size
  sizes.push(data.length)
  total+=data.length
}
sizes.sort((a,b)=>a-b)
const times=table.rows.reduce((n,[,,,row])=>n+row.length,0)
// Co-located centres can have a time band but no useful road to draw.
console.log(JSON.stringify({country:table.country,origins:files.size,trips,longer,times,arcs,references,
  bytes:total,median:sizes[Math.floor(sizes.length/2)],max:sizes.at(-1)}))

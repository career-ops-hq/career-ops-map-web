// Turn the independently checked static inventory into a directory that can
// live on a plain file CDN. The HTTP server keeps only the lookup tables.
// Do not copy the inventory, source directory or job data into the public tree.
import assert from 'node:assert/strict'
import {lstatSync,mkdirSync,readFileSync as read,renameSync,writeFileSync as write} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {gzipSync,gunzipSync} from 'node:zlib'
import {address,scanSheets,scanWorld,sha,sheet,slots,worldIndex} from '../world-grid.mjs'
import {openTimes} from './open-times.mjs'
import terrainRenderer from '../paint.js'
import {readRoadFile} from '../routes.mjs'

// A pack only contains neighbours at one zoom. Interleaving x and y keeps
// adjacent squares in the same file without shipping a global spatial index.
function order(z,x,y){
  let key=0
  for(let i=0;i<z;i++)key+=(((x>>i)&1)+2*((y>>i)&1))*4**i
  return z*4**10+key
}

export function compressPack(entries){
  assert(entries.length>0&&entries.length<=2048)
  const sizes=Buffer.from(JSON.stringify(entries.map(([name,body])=>[name,body.length])))
  const header=Buffer.alloc(4)
  header.writeUInt32LE(sizes.length)
  const raw=Buffer.concat([header,sizes,...entries.map(([,body])=>body)])
  assert(sizes.length+4<=96*1024&&raw.length<=4*1024*1024)
  return gzipSync(raw,{level:6})
}

function checked(dir,row,max){
  const src=join(dir,'objects',row.path)
  const stat=lstatSync(src)
  assert(stat.isFile()&&stat.size===row.bytes&&stat.size<=max+4096,'Invalid atlas input')
  const bytes=read(src)
  assert.equal(sha(bytes),row.sha256,'Input digest changed')
  const body=gunzipSync(bytes,{maxOutputLength:max})
  assert.equal(sha(body),row.decoded,'Incorrect decoded digest')
  return body
}

export function prepareAtlas(input,destination,env=process.env){
  const {MAP_CONTEXT_DIR:urban,MAP_WORLD_DIR:world,MAP_DRIVE_TIMES:drive,
    MAP_ORIGIN_DRIVES:extra,MAP_COMMUTE_MENU:menu}=env
  assert(urban&&world&&drive?.endsWith('.sqlite')&&Boolean(extra)===Boolean(menu),
    'Prepare an urban, world and driving edition. Supply the menu and supplemental table together.')
  const base=read(join(urban,'index.json')),regional=JSON.parse(base)
  const {grid,path}=worldIndex(world,base)
  const renderer=terrainRenderer()
  const {bytes:times,keys,origins,estimates,countries,dates}=openTimes(drive,extra)
  const roads=new Map(),cells=[],sheets=new Map(),owners=new Uint16Array(slots)
  const records=read(join(input,'inventory.ndjson'))
  // Every accepted identifier must be canonical before it can form a path.
  for(const line of records.toString('utf8').trimEnd().split('\n')){
    const row=JSON.parse(line)
    if(row.type==='blocks')continue // reproduced by packing original cells
    if(row.type==='roads'){
      const key=/^\/map-roads\/([0-9a-f]{24})$/.exec(row.path)?.[1]
      assert(key&&keys.delete(key)&&row.decoded.startsWith(key),'Unexpected road edition')
      const id=parseInt(key.slice(0,4),16)>>>3
      if(!roads.has(id))roads.set(id,[])
      roads.get(id).push({key,row})
      continue
    }
    const parts=/^(\/map-urban\/[a-f0-9]{8,64}\/)([\w.-]+)$/.exec(row.path)
    assert(parts,'Unexpected terrain path')
    const [,root,key]=parts
    if(row.type==='sheets'){
      assert(root===path&&!sheets.has(key)&&/^g-\d+-\d+-coverage\.json$/.test(key))
      sheets.set(key,row)
      continue
    }
    assert(row.type==='cells'&&/^(?:7|8|9|10)-(?:0|[1-9]\d{0,3})-(?:0|[1-9]\d{0,3})$/.test(key))
    const [z,x,y]=key.split('-').map(Number)
    assert(x<2**z&&y<2**z)
    const slot=address(z,x,y)
    assert(grid[slot]<2&&root===(grid[slot]===0?path:renderer.tileRoot(regional.path,regional.versions,key)))
    cells.push({row,z,key,slot,rank:order(z,x,y)})
  }
  assert(keys.size===0&&roads.size&&cells.length&&sheets.size===256,'Incomplete inventory')
  const pending=join(destination,'incomplete')
  mkdirSync(destination)
  mkdirSync(pending)
  const files=[]
  function save(name,bytes){
    assert(bytes.length>0&&bytes.length<=24*1024*1024)
    write(join(pending,name),bytes,{flag:'wx'})
    files.push([name,bytes.length,sha(bytes)])
  }
  let n=0,size=0,inflated=0,batch=[],last
  function flush(){
    if(!batch.length)return
    assert(++n<=65535)
    save('t-'+n+'.bin',compressPack(batch))
    batch=[];size=inflated=0
  }
  for(const {row,z,key,slot} of cells.sort((a,b)=>a.rank-b.rank)){
    const body=checked(input,row,131072)
    renderer.decode(key,body)
    if(last!==z||size+row.bytes>104*1024||inflated+body.length>3800*1024||batch.length>=2048)flush()
    assert(!owners[slot],'Duplicate tile')
    owners[slot]=n+1
    batch.push([key,body])
    last=z;size+=row.bytes;inflated+=body.length
  }
  flush()
  // Verify every one of the four zoom levels, including implicit water and
  // land. A missing tile must fail staging rather than turn into empty land.
  scanWorld(slot=>assert.equal(Boolean(owners[slot]),grid[slot]<2))
  scanSheets((name,x,y)=>{
    const source=checked(input,sheets.get(name),512*1024)
    assert(source.equals(sheet(x,y,grid,regional.versions)),'Incorrect world window')
    const data=JSON.parse(source)
    delete data.versions
    for(let z=7;z<=10;z++){
      const [l,t,w,h]=data[z],references=Buffer.alloc(w*h*2)
      for(let j=0;j<h;j++)for(let i=0;i<w;i++)
        references.writeUInt16LE(owners[address(z,l+i,t+j)],2*(j*w+i))
      data[z].push(references.toString('base64'))
    }
    save('g-'+x+'-'+y+'.bin',gzipSync(JSON.stringify(data)))
  })
  let networks=0
  for(const [id,rows] of roads){
    const entries=rows.map(({key,row})=>{
      const body=checked(input,row,4*1024*1024)
      readRoadFile(body)
      return [key,body]
    })
    networks+=entries.length
    save('r-'+id+'.bin',compressPack(entries))
  }
  save('times.jsonl.gz',times)
  const manifest={format:1,license:'https://opendatacommons.org/licenses/odbl/1-0/',
    attribution:'© OpenStreetMap contributors via Protomaps and Geofabrik. GeoNames CC BY 4.0.',
    sources:['https://www.openstreetmap.org/copyright','https://docs.protomaps.com/basemaps/downloads',
      'https://download.geofabrik.de/','https://www.geonames.org/export/','https://creativecommons.org/licenses/by/4.0/'],
    changes:'Simplified and grouped map vectors and landmarks. Example routes and five-minute driving estimates between centres computed offline with Valhalla.',
    reader:'https://github.com/career-ops-hq/career-ops-map-web/tree/main/experiments/terrain',
    counts:{cells:cells.length,tiles:n,sheets:sheets.size,networks,roadFiles:roads.size,origins,estimates},
    countries,dates,files}
  const index=Buffer.from(JSON.stringify(manifest)+'\n')
  const release=sha(index).slice(0,24)
  write(join(pending,'manifest.json'),index,{flag:'wx'})
  const out=join(destination,'public')
  mkdirSync(out)
  renameSync(pending,join(out,release))
  // Only runtime/ belongs in the application container. Keep it separate
  // from both the downloadable map data and the original source files.
  const runtime=join(destination,'runtime')
  mkdirSync(runtime)
  const hashes={}
  for(const [name,file] of Object.entries({'index.json':join(urban,'index.json'),'world.json':join(world,'index.json'),
    'times.sqlite':drive,'extra.drive':extra,'menu.json':menu})){
    if(!file)continue
    assert(lstatSync(file).isFile())
    const body=read(file)
    hashes[name]=sha(body)
    write(join(runtime,name),body,{flag:'wx'})
  }
  write(join(runtime,'atlas.json'),JSON.stringify({format:1,release,hashes,world:path,counts:manifest.counts,
    countries,dates,inventory:sha(records)})+'\n')
  return {release,counts:manifest.counts,dates,countries:countries.length,assets:files.length+1,
    bytes:files.reduce((sum,[,n])=>sum+n,index.length)}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  assert(process.argv.length===4,'Usage: node atlas.mjs checked-stage fresh-directory')
  console.log(JSON.stringify(prepareAtlas(...process.argv.slice(2).map(p=>resolve(p)))))
}

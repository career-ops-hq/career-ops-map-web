// Fill gaps around the existing high-traffic blocks with single cells.
// Inputs are the same simplified, gzipped z-x-y payloads used by
// bundle-cells.mjs. A source may supply a reader backed by an archive.
import assert from 'node:assert/strict'
import {constants,closeSync,existsSync,fstatSync,mkdirSync,openSync,readFileSync as read,writeFileSync as write} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {gzipSync,gunzipSync} from 'node:zlib'
import {gridKeys} from './bundle-cells.mjs'
import {compactCell} from './compact-cells.mjs'
import terrainRenderer from '../paint.js'
import {address,revision,scanSheets,scanWorld,sha,sheet,slots,xyz} from '../world-grid.mjs'

// Read only the expected filenames from private offline inputs. Reject a
// stale grid before writing the first cell of a new edition.
function file(path,limit){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    const stat=fstatSync(fd)
    assert(stat.isFile()&&stat.size<=limit,'Unexpected source file '+path)
    return read(fd)
  }finally{closeSync(fd)}
}

export function worldReader(folder,base){
  const path=join(folder,'world.idx')
  const cell=key=>file(join(folder,key),135168)
  if(!existsSync(path))return key=>cell(key)
  const size=32+slots*4
  const refs=file(path,size)
  assert(refs.length===size&&refs.subarray(0,32).toString('hex')===sha(base),'Different map editions')
  // Many empty cells can share one source. A reference can only point
  // directly to a representative, never to a chain or a regional hole.
  const ref=i=>refs.readUInt32LE(32+i*4)-1
  const memo=new Map()
  return (key,i)=>{
    const slot=ref(i)
    assert(slot>=0&&slot<slots&&ref(slot)===slot,'Missing world cell or bad reference '+key)
    const hit=memo.get(slot)
    if(hit)return hit
    const data=cell(xyz(slot))
    if(data.length<=256){
      memo.set(slot,data)
      if(memo.size>64)memo.delete(memo.keys().next().value)
    }
    return data
  }
}

export function extendWorld(urban,source,out){
  const base=read(join(urban,'index.json')),index=JSON.parse(base)
  const surfaces=new Map(),home=gridKeys(index,surfaces)
  const grid=Buffer.alloc(slots)
  for(const key of home){
    const kind=surfaces.get(key)
    grid[address(...key.split('-').map(Number))]=kind===6?3:kind===7?5:1
  }
  const renderer=terrainRenderer(),sea=renderer.surface(6),land=renderer.surface(7)
  const id=revision(base)
  const report={cells:0,bytes:0,sheets:0,indexBytes:0,uniform:0}
  const lookup=typeof source==='function'?source:worldReader(source,base)
  mkdirSync(out)
  function put(name,body,raw){
    write(join(out,name),body,{flag:'wx'})
    id.add(name,raw)
  }

  // The ocean is especially repetitive. Memoise only these two exact
  // byte strings, so memory stays bounded as the grid grows.
  let seaBytes,landBytes
  scanWorld((i,z,x,y)=>{
    if(grid[i])return
    const key=z+'-'+x+'-'+y
    const compressed=lookup(key,i)
    assert(Buffer.isBuffer(compressed)&&compressed.length<=135168,'Missing map cell '+key)
    if(seaBytes&&seaBytes.equals(compressed))grid[i]=2
    else if(landBytes&&landBytes.equals(compressed))grid[i]=4
    else{
      const payload=gunzipSync(compressed,{maxOutputLength:131072})
      if(payload.equals(sea)){grid[i]=2;seaBytes=Buffer.from(compressed)}
      else if(payload.equals(land)){grid[i]=4;landBytes=Buffer.from(compressed)}
      else{
        const raw=compactCell(payload)
        renderer.decode(key,raw)
        const body=raw===payload?compressed:gzipSync(raw)
        put(key,body,raw)
        report.cells++
        report.bytes+=body.length
        return
      }
    }
    report.uniform++
  })
  scanSheets((name,x,y)=>{
    const raw=sheet(x,y,grid,index.versions)
    const gz=gzipSync(raw)
    put(name,gz,raw)
    report.sheets++
    report.indexBytes+=gz.length
  })
  write(join(out,'coverage.bin'),grid,{flag:'wx'})
  // A killed or failed process never leaves a readable entry point.
  const info={format:1,path:id.finish(),base:sha(base),coverage:sha(grid)}
  write(join(out,'index.json'),JSON.stringify(info),{flag:'wx'})
  return {...report,path:info.path}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  assert(process.argv.length===5,'Usage: node world.mjs bundled-folder globe-singles new-world-folder')
  console.log(extendWorld(...process.argv.slice(2)))
}

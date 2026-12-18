// The complete background is independent of searches. Each global XYZ
// slot holds a byte on disk. Bit 0 selects a pre-bundled area, bits 1–2
// select a real tile (0), unbroken water (2) or unbroken land (4).
// The browser reads one small geographic window, never this entire grid.
import {createHash} from 'node:crypto'
import {readFileSync as read} from 'node:fs'
import {join} from 'node:path'

const first=[0,16384,81920,344064]
export const slots=1392640
export const address=(z,x,y)=>first[z-7]+y*2**z+x
export function xyz(slot){
  if(!Number.isInteger(slot)||slot<0||slot>=slots)throw Error('Invalid map slot')
  const z=7+first.findLastIndex(i=>i<=slot)
  const pos=slot-first[z-7]
  return z+'-'+(pos%(2**z))+'-'+(pos>>z)
}
export const sha=data=>createHash('sha256').update(data).digest('hex')

export function worldIndex(folder,base){
  const info=JSON.parse(read(join(folder,'index.json')))
  if(info.format!==1||!/^\/map-urban\/[0-9a-f]{16}\/$/.test(info.path)||
    info.base!==sha(base))throw Error('Different map editions')
  const grid=read(join(folder,'coverage.bin'))
  if(grid.length!==slots||info.coverage!==sha(grid))throw Error('Incomplete world coverage')
  return {path:info.path,grid}
}

// All four levels share a 16 × 16 directory. Six cells of overlap
// cover most viewports even when centred directly on a sheet boundary.
// A very wide view or a date-line crossing can use a second sheet.
export function sheet(x,y,grid,versions){
  const record={}
  for(let z=7;z<=10;z++){
    const n=2**z,step=n/16
    const l=Math.max(0,x*step-6),t=Math.max(0,y*step-6)
    const r=Math.min(n,(x+1)*step+6),b=Math.min(n,(y+1)*step+6)
    let values=''
    for(let row=t;row<b;row++){
      const i=address(z,l,row)
      for(let j=0;j<r-l;j++)values+=grid[i+j]
    }
    record[z]=[l,t,r-l,b-t,values]
    if(versions)for(let a=l;a<r;a+=2)for(let d=t;d<b;d+=2){
      const key=z+'-'+a+'-'+d
      if(versions[key])(record.versions??={})[key]=versions[key]
    }
  }
  return Buffer.from(JSON.stringify(record))
}

export const sheetName=(x,y)=>'g-'+x+'-'+y+'-coverage.json'
export function scanWorld(visit){
  for(let z=7;z<=10;z++){
    const n=2**z
    for(let y=0;y<n;y++)for(let x=0;x<n;x++)visit(address(z,x,y),z,x,y)
  }
}
export function scanSheets(visit){
  for(let y=0;y<16;y++)for(let x=0;x<16;x++)visit(sheetName(x,y),x,y)
}

// Hash the uncompressed data in fixed row order. This also lets
// staging check the entire edition before publishing any new URL.
export function revision(base){
  const hash=createHash('sha256').update('world-v1').update(base)
  return {
    add(name,raw){hash.update(name+'\n'+sha(raw)+'\n')},
    finish(){return '/map-urban/'+hash.digest('hex').slice(0,16)+'/'}
  }
}

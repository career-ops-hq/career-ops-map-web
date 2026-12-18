// Read only the Protomaps cells in a supplied (already clipped) XYZ extract.
// The emitted intermediates are local build data, never browser requests.
import {VectorTile} from '@mapbox/vector-tile'
import {PbfReader} from 'pbf'
import {gzipSync,gunzipSync} from 'node:zlib'
import {readFileSync,writeFileSync,mkdirSync,readdirSync} from 'node:fs'
import {join,resolve} from 'node:path'

const [input,out]=process.argv.slice(2)
if(!input||!out||resolve(input)===resolve(out))throw Error('Use read-cells.mjs INPUT EMPTY_WORK_DIR')
// Stale files from a previous extract must not fill a gap in a new one.
mkdirSync(out)
const kinds={
  earth:{earth:7},
  water:{water:1,canal:1,river:1,dock:1,ocean:6,lake:1,reservoir:1},
  landuse:{park:2,grass:2,wood:2,forest:2,nature_reserve:2,recreation_ground:2,garden:2,golf_course:2,
    residential:8,industrial:9,commercial:9,university:9,hospital:9,school:9,aerodrome:10},
  roads:{motorway:4,trunk:4,primary:5,secondary:5,motorway_link:5,trunk_link:5,tertiary:5,runway:11}
}

function midpoint(paths){
  let longest=0,point
  for(const path of paths){
    const steps=path.map(({x,y},i)=>i?Math.hypot(path[i-1].x-x,path[i-1].y-y):0)
    const length=steps.reduce((a,b)=>a+b,0)
    if(length<410||length<=longest)continue
    longest=length
    let at=length/2
    for(let i=1;i<path.length;i++){
      if(at<=steps[i]&&steps[i]){
        const {x,y}=path[i-1],t=at/steps[i]
        point={x:x+t*(path[i].x-x),y:y+t*(path[i].y-y)}
        break
      }
      at-=steps[i]
    }
  }
  return [point,longest]
}

function extract(tile,z){
  const paths=[],labels=[]
  const label=(kind,p,text,score)=>{
    if(!p||p.x<0||p.x>=4096||p.y<0||p.y>=4096||!text)return
    const name=String(text).replace(/[\p{C}]/gu,'').trim()
    if(!name||name.length>60)return
    labels.push([kind,Math.round(p.x),Math.round(p.y),name,Math.round(score)])
  }
  for(const [name,layer] of Object.entries(tile.layers)){
    if(!kinds[name]&&name!=='pois'&&name!=='places')continue
    for(let i=0;i<layer.length;i++){
      const f=layer.feature(i),p=f.properties
      if(f.extent!==4096)throw Error('Unexpected MVT extent')
      if(f.type===1){
        if(z<9)continue
        const point=f.loadGeometry()[0]?.[0]
        if(name==='pois'){
          if(p.kind==='station')label('rail',point,p.name,16-(p.min_zoom||11))
          if(p.kind==='aerodrome'&&/^[A-Z]{3}$/.test(p.iata))label('air',point,p.iata,22)
          if(['monument','attraction','museum','castle','stadium','tower'].includes(p.kind))label('sight',point,p.name,18)
        }else if(name==='places'&&p.kind==='macrohood'&&z>=10)
          label('district',point,p.name,Math.log2(1+(p.population||0)))
        continue
      }
      const k=name==='water'&&f.type===2?3:kinds[name]?.[name==='roads'?p.kind_detail:p.kind]
      if(!Number.isInteger(k)||z<9&&k>=8||f.type!==((k>=3&&k<=5||k===11)?2:3))continue
      const geometry=f.loadGeometry()
      if(z>=9){
        if(k===4&&p.ref){
          const ref=p.ref.split(/[;,]/)[0].trim()
          if(/^[A-Z]{1,3}[- ]?\d{1,3}[A-Z]?$/.test(ref)){
            const [point,length]=midpoint(geometry)
            label('road',point,ref,length)
          }
        }
        if(k===3&&p.kind==='river'&&p.name){
          const [point,length]=midpoint(geometry)
          label('river',point,p.name,length)
        }
      }
      // Drop tiny woods and buildings with their inner rings, not just
      // their exteriors. Leave water and the shoreline at higher fidelity.
      if((k===2||k===8||k===9)&&!geometry.some(line=>{
        let a=0
        for(let j=1;j<line.length;j++)a+=line[j-1].x*line[j].y-line[j-1].y*line[j].x
        return Math.abs(a)>=(k===2?19000:8400)
      }))continue
      paths.push([k,f.type,geometry.map(line=>line.map(({x,y})=>[x,y]))])
    }
  }
  return {paths,labels}
}
const keys=readdirSync(input).filter(key=>/^\d+-\d+-\d+$/.test(key))
for(const key of keys){
  const tile=new VectorTile(new PbfReader(gunzipSync(readFileSync(join(input,key)))))
  writeFileSync(join(out,key),gzipSync(JSON.stringify(extract(tile,parseInt(key,10))),{level:1}))
}
console.log(keys.length+' cells prefiltered')

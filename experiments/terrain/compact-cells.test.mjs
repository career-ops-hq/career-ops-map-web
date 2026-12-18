import test from 'node:test'
import assert from 'node:assert/strict'
import renderer from './paint.js'
import {compactCell} from './build/compact-cells.mjs'

const key='10-601-412'
// Build legacy wire data without a geographic archive or projection library.
function sample(){
  const raw=[]
  function put(n){
    while(n>=128){raw.push(128+(n&127));n>>=7}
    raw.push(n)
  }
  function line(points){
    put(points.length)
    let x=0,y=0
    for(const [u,v] of points){
      for(const d of [u-x,v-y])put(d<0?-2*d-1:2*d)
      x=u;y=v
    }
  }
  raw.push(6,3);put(4096);put(2)
  line([[0,0],[4096,0],[4096,4096],[0,4096],[0,0]])
  line([[512,512],[512,3000],[3584,3584],[512,512]])
  const name=Buffer.from('Río Azul')
  raw.push(0,3,7,9,2,name.length,...name)
  raw.push(4,2);put(4096);put(2)
  line([[512,512],[632,392],[751,273],[2790,2312],[750,272],[4096,0]])
  line(Array.from({length:64},(_,i)=>[4096-120*i%2048,120*i%4096]))
  return Buffer.from(raw)
}

test('compact blocks preserve every vertex, closure, island, label and delta boundary',()=>{
  const {decode,unpack}=renderer()
  const raw=sample()
  const packed=compactCell(raw)
  assert(packed.length<raw.length)
  assert.equal(packed[0],12)
  assert.deepEqual(decode(key,packed),decode(key,raw))
  const other='10-602-412'
  const chunk=Buffer.concat([packed,raw].flatMap(b=>{
    const len=Buffer.alloc(4)
    len.writeUInt32LE(b.length)
    return [len,b]
  }))
  assert.deepEqual(unpack([key,other],chunk),[decode(key,raw),decode(other,raw)])
})

test('tiny originals stay compatible and incomplete drawings fail closed',()=>{
  const {decode}=renderer()
  const small=Buffer.from([0,5,12,10,1,1,88])
  assert.equal(compactCell(small),small)
  const raw=sample(),packed=compactCell(raw)
  const open=Buffer.from(raw)
  open[18]=253
  assert.throws(()=>compactCell(open))
  assert.throws(()=>compactCell(raw.subarray(0,-1)))
  for(const b of [
    packed.subarray(0,-1),
    [12,2],[12,1],
    [12,1,6,1,2,0,0],
    [12,1,4,1,2,0,0,0,250],
    [12,1,4,1,2,0,0,0,255],
    [12,1,4,1,2,0,0,0,255,255,255,255,255,15]
  ])assert.throws(()=>decode(key,Uint8Array.from(b)))
})

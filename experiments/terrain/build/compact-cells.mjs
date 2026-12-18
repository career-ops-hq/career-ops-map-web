// Optional offline pass on a simplified cell. Keep all coordinates on
// the original 4096 grid and retain UTF-8 labels byte-for-byte. The
// runtime supports both encodings, even across a single block of cells.
import assert from 'node:assert/strict'

export function compactCell(raw){
  if(raw.length<96)return raw
  const out=[12,1] // 0 is a label, 1..11 are layers. 12 introduces version 1.
  let pos=0,u=0,v=0
  function read(){
    let n=0
    for(let k=0;k<35&&pos<raw.length;k+=7){
      const b=raw[pos++]
      n+=(b&127)*(1<<k)
      if(b<128)return n
    }
    throw Error('Bad terrain integer')
  }
  function put(n){
    while(n>=128){out.push(128+(n&127));n=Math.floor(n/128)}
    out.push(n)
  }
  const signed=x=>x&1?-(x+1)/2:x/2
  function delta(x){
    const value=x<0?-2*x-1:2*x
    if(value<240)out.push(value)
    else if(value<4080)out.push(240+((value-240)>>8),(value-240)&255)
    else{out.push(255);put(value-4080)}
  }
  while(pos<raw.length){
    const kind=read()
    put(kind)
    if(kind===0){
      const start=pos
      read();read();read();read()
      const n=read()
      assert(n<=240&&pos+n<=raw.length)
      out.push(...raw.subarray(start,pos+n))
      pos+=n
      continue
    }
    const ring=kind!==11&&(kind<3||kind>5)
    assert(kind<=11&&read()===(ring?3:2)&&read()===4096)
    const paths=read()
    put(paths)
    for(let i=0;i<paths;i++){
      const n=read()
      assert(n>=(ring?4:2)&&2*n<=raw.length-pos)
      put(n)
      const x=signed(read()),y=signed(read())
      delta(x-u);delta(y-v)
      u=x;v=y
      for(let j=1;j<n;j++){
        const dx=signed(read()),dy=signed(read())
        u+=dx;v+=dy
        // Every closed ring ends at its first point. Record that fact
        // through its layer. Check it before omitting the final pair.
        if(ring&&j===n-1)assert(x===u&&y===v)
        else{delta(dx);delta(dy)}
      }
    }
  }
  return out.length<raw.length?Buffer.from(out):raw
}

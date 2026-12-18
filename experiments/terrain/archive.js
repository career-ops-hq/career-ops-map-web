// Static packs contain geographical data only. Keep the loader independent of
// the application so the drawing worker never sees a search or a job. A pack
// is a gzip file, not an HTTP Content-Encoding. The CDN needs only GET and
// immutable caching, even on hosts that don't implement byte ranges.
function atlasReader(base,request=fetch){
  const limit=4*1024*1024
  function check(ok){if(!ok)throw Error('Invalid map archive')}
  const utf8=new TextDecoder('utf-8',{fatal:true})
  async function bytes(name,signal,max=limit){
    const res=await request(base+name,{signal,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'})
    check(res.status===200&&res.body)
    // Reject oversized output before decoding a single coordinate. A corrupt
    // file must only affect this view, never the active search or the radius.
    const stream=res.body.pipeThrough(new DecompressionStream('gzip')).getReader()
    const chunks=[]
    let total=0
    try{
      for(;;){
        const {done,value}=await stream.read()
        if(done)break
        total+=value.byteLength
        check(total<=max)
        chunks.push(value)
      }
    }catch(error){await stream.cancel().catch(()=>{});throw error}
    const result=new Uint8Array(total)
    let pos=0
    for(const chunk of chunks){result.set(chunk,pos);pos+=chunk.byteLength}
    return result
  }
  async function sheet(name){
    check(/^g-(?:[0-9]|1[0-5])-(?:[0-9]|1[0-5])-coverage\.json$/.test(name))
    const data=JSON.parse(utf8.decode(await bytes(name.split('-coverage')[0]+'.bin',undefined,128*1024)))
    for(let z=7;z<=10;z++){
      const row=data[z],raw=atob(row[5])
      check(raw.length===row[2]*row[3]*2&&raw.length<=76*76*2)
      const packs=new Uint16Array(raw.length/2)
      for(let i=0;i<packs.length;i++)packs[i]=raw.charCodeAt(2*i)+256*raw.charCodeAt(2*i+1)
      row[5]=packs
    }
    return data
  }
  async function read(name,signal){
    const data=await bytes(name,signal)
    check(data.length>=8)
    const end=4+new DataView(data.buffer).getUint32(0,true)
    check(end<=Math.min(96*1024,data.length))
    const index=JSON.parse(utf8.decode(data.subarray(4,end)))
    check(Array.isArray(index)&&index.length>0&&index.length<=2048)
    const records=new Map()
    let pos=end
    for(const [key,n] of index){
      check(typeof key==='string'&&!records.has(key)&&Number.isSafeInteger(n)&&n>0&&pos+n<=data.length)
      records.set(key,data.subarray(pos,pos+n))
      pos+=n
    }
    check(pos===data.length)
    return records
  }
  // HTTP caches handle revisits. Retain the last few already-inflated
  // neighbourhoods for a small pan, with a second ceiling in bytes.
  const recent=new Map()
  let size=0
  async function tiles(id,keys,signal){
    check(Number.isInteger(id)&&id>0&&id<65536)
    let items=recent.get(id)
    if(!items){
      items=await read('t-'+id+'.bin',signal)
      if(!signal?.aborted&&!recent.has(id)){
        size+=items.values().next().value.buffer.byteLength
        recent.set(id,items)
        while(recent.size>8||size>limit){
          const oldest=recent.keys().next().value
          size-=recent.get(oldest).values().next().value.buffer.byteLength
          recent.delete(oldest)
        }
      }
    }
    return keys.map(key=>{
      const data=items.get(key)
      check(data?.length<=131072)
      return data
    })
  }
  async function road(key,signal){
    check(/^[a-f0-9]{24}$/.test(key))
    const id=parseInt(key.slice(0,4),16)>>>3
    const row=(await read('r-'+id+'.bin',signal)).get(key)
    check(row)
    // A drive can include a second network. Check its content key before
    // the renderer reads any of the topology or schedules a second download.
    const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',row))
    check(Array.from(hash.subarray(0,12),b=>b.toString(16).padStart(2,'0')).join('')===key)
    return row.slice().buffer
  }
  return {sheet,tiles,road}
}

if(typeof module!=='undefined')module.exports=atlasReader

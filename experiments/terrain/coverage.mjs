// A world grid can be far larger than the search controls. Keep the
// country directory in the page and load one immutable, static index
// when somebody actually zooms in. Group small markets to keep the
// directory small. Boxes in a group still belong to separate countries.
export function coverageManifest({grids,path,blocks,versions,world},asset){
  // The planet edition uses small geographical sheets on the static
  // host. No city list or country directory is sent with the home page.
  if(world)return {path,blocks,maps:[],world}
  const byCountry=new Map()
  for(const [z,rectangles] of Object.entries(grids)){
    for(const [l,t,r,b,code,mask] of rectangles){
      if(!/^[A-Z]{2}$/.test(code))continue
      if(!byCountry.has(code))byCountry.set(code,{})
      const levels=byCountry.get(code)
      // Keep slot 5 free for the country on the server. The worker
      // already knows the active country and can read the same mask.
      ;(levels[z]??=[]).push(mask?[l,t,r,b,null,mask]:[l,t,r,b])
      // A caller exploring one country needs only revisions touching it.
      // Even if only the bottom-right cell is in this market, use the
      // address of the top-left cell of its aligned square.
      if(versions)for(let x=l-l%2;x<=r;x+=2)for(let y=t-t%2;y<=b;y+=2){
        const id=z+'-'+x+'-'+y
        if(versions[id])(levels.versions??={})[id]=versions[id]
      }
    }
  }
  const maps=[]
  let group={},size=0
  function save(){
    if(!size)return
    maps.push([Object.keys(group).join(' '),asset('coverage.json',JSON.stringify(group))])
    group={};size=0
  }
  for(const [code,levels] of byCountry){
    const bytes=JSON.stringify(levels).length+6
    if(size+bytes>8192)save()
    group[code]=levels
    size+=bytes
  }
  save()
  return {path,blocks,maps}
}

// Constant-time validation for previews and the share renderer. The same
// tile can be shared by many cities or countries, so index its presence
// just once. All four zoom levels together take at most 174,080 bytes.
// Keep this bitset on the server, separate from the page manifest.
export function coverageLookup(grids){
  const planes=new Map()
  for(const [z,rectangles] of Object.entries(grids)){
    if(!/^(?:[7-9]|10)$/.test(z)||!Array.isArray(rectangles))throw Error('Invalid zoom grid')
    const n=2**z, plane=new Uint8Array(n*n/8)
    for(const [l,t,r,b] of rectangles){
      if(![l,t,r,b].every(v=>Number.isInteger(v)&&v>=0&&v<n)||l>r||t>b)throw Error('Invalid map bounds')
      for(let y=t;y<=b;y++){
        for(let i=y*n+l,last=y*n+r;i<=last;i++)plane[i>>3]|=1<<(i&7)
      }
    }
    planes.set(+z,plane)
  }
  return (z,x,y)=>{
    const plane=planes.get(z),n=2**z
    if(!plane||!Number.isInteger(x)||!Number.isInteger(y)||x<0||y<0||x>=n||y>=n)return false
    const i=y*n+x
    return Boolean(plane[i>>3]&(1<<(i&7)))
  }
}

// End-to-end smoke check for an opt-in global background. Only request
// map assets. The coordinates probe coastlines, a seam, open water and
// the date line, without depending on which employers are hiring today.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'

const drivers=createRequire(import.meta.url)('playwright-core')
const host=new URL(process.env.CITY_HOST||'http://127.0.0.1:3323').origin
const name=process.argv[2]||'chromium'
const browser=await drivers[name].launch({headless:true,...(name==='chromium'?{channel:process.env.CHROME_CHANNEL||'chrome'}:{})})
const cases=[
  ['Madrid',-3.70256,40.4165],
  ['Yucatán',-88.567,20.68],
  ['Tórshavn',-6.77,62.01],
  ['Rapa Nui',-109.35,-27.13],
  ['Taveuni',179.994,-16.77],
  ['Pacific',-145,-18]
]
try{
  const page=await browser.newPage({viewport:{width:1000,height:710},extraHTTPHeaders:{DNT:'1'}})
  const errors=[],network=[]
  page.on('pageerror',err=>errors.push(err.message))
  page.context().on('response',response=>{
    const url=new URL(response.url())
    if(url.pathname.startsWith('/map-urban/')){
      if(response.status()!==200||url.search||url.origin!==host)errors.push([url.pathname,response.status()])
      network.push({path:url.pathname,size:+response.headers()['content-length']||0})
    }
  })
  await page.goto(host+'/map',{waitUntil:'domcontentloaded'})
  const config=await page.evaluate(()=>JSON.parse(document.getElementById('map-data').textContent).terrain)
  assert(config?.world,'Enable the optional world background')
  await page.evaluate(({worker,path,blocks,world})=>{
    const w=new Worker(worker)
    let id=0
    window.renderBackground=(lon,lat)=>new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('World map timeout')),9000)
      w.onmessage=({data})=>{
        clearTimeout(timer)
        if(!data.bitmap||data.id!==id)return reject(Error('Map failed to draw'))
        const canvas=document.createElement('canvas')
        canvas.width=560;canvas.height=378
        const ctx=canvas.getContext('2d')
        const {x,y,w:width,h}=data.box
        ctx.drawImage(data.bitmap,x,y,width,h)
        data.bitmap.close()
        const pixels=ctx.getImageData(15,15,530,348).data
        let solid=0,hash=0
        for(let i=0;i<pixels.length;i+=4){
          if(pixels[i+3])solid++
          hash=Math.imul(hash^pixels[i],16777619)
        }
        resolve({solid,hash})
      }
      w.postMessage({id:++id,view:{lon,lat,r:81700,W:560,H:378,cx:280,cy:189,ratio:1,top:0,bottom:0},grids:{world},path,blocks})
    })
  },config)
  const report=[]
  for(const [place,lon,lat] of cases){
    const start=network.length
    const render=()=>page.evaluate(([x,y])=>window.renderBackground(x,y),[lon,lat])
    const image=await render()
    assert(image.solid>0,place)
    const assets=network.slice(start)
    const files=assets.filter(o=>!o.path.endsWith('coverage.json'))
    assert(files.length<=40,place)
    assert.deepEqual(await render(),image,place)
    assert.equal(network.length,start+assets.length,'Repeat transferred more data in '+place)
    report.push({place,cells:files.length,bytes:assets.reduce((v,o)=>v+o.size,0)})
  }
  assert.deepEqual(errors,[])
  assert(network.some(o=>o.path.startsWith(config.world)&&!o.path.endsWith('coverage.json')))
  console.log(name,JSON.stringify(report))
}finally{await browser.close()}

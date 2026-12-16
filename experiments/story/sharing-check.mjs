// Inspect real story frames at fixed phases of the sharing animation. Image
// decoding and geometry use the local release, without a remote logo service.
import {createCanvas,loadImage} from '@napi-rs/canvas'
import {writeFileSync as write} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'

export async function checkExchange({w,$,js,wait,desktop,canvases,out,errors}){
  let requests=[]
  w.Image=class{
    set src(url){
      assert.match(url,/^\/map-assets\/.+-(orbit|logo)\.webp$/)
      requests.push(w.fetch(url).then(r=>r.bytes()).then(loadImage).then(pic=>{
        this.complete=true;this.naturalWidth=pic.width;this.naturalHeight=pic.height
        canvases.set(this,pic)
      }))
    }
  }
  const native=process.env.MAP_TEST_TZ
  const country=native?js('storyModel.place.code'):process.env.MARKET||(process.env.SPAIN?'ES':'')
  if(native){
    assert.equal(country,process.env.EXPECT_MARKET)
    assert.equal(js('device.country'),'')
    assert.match($('#marketSource').textContent,/time zone/)
  }
  if(country&&!native){
    assert.match(country,/^[A-Z]{2}$/)
    const role=country==='ES'?'Supervisor':'NoSuchRoleXYZ'
    $('#countryChoice').value=country
    $('#countryChoice').dispatchEvent(new w.Event('change'))
    await wait(()=>js('storyModel.place.code')===country,'chapter three country')
    await js("updateStory('"+role+"')")
    await wait(()=>js('storyModel.place.code')===country,'country')
    if(country!=='ES'){
      assert.equal(js('storyModel.city'),null)
      assert.equal(js('storyModel.data.matches'),0)
    }
  }
  const canvas=$('#globeCanvas'),ink=canvases.get(canvas)
  const base=canvases.get($('.planet>.scenery'))
  const foreground=ink.getContext('2d')
  const seen=new Set()
  const draw=foreground.drawImage.bind(foreground)
  foreground.drawImage=(img,...args)=>{
    if(canvases.has(img)&&img.naturalWidth)seen.add(img)
    draw(img,...args)
  }
  const sharing=js('atlas.opening.sharing')
  let layer
  const position=sharing.position
  sharing.position=(...args)=>{layer=position(...args);return layer}
  w.exchange=1
  js('Object.defineProperty(motion,"matches",{value:false});toggle(false);sparkStart=10000')
  const phase=js('sharingPhase')
  assert.equal(phase(5,11000),1)
  assert(phase(5,15200)<2,'The neighbourhood must still be sharing halfway through')
  assert(phase(5,15800)>2)
  assert(phase(5,16900)>2.54&&phase(5,16900)<2.78)
  assert.equal(phase(5,17500),2.8)
  assert.equal(phase(5.4,10000),2.8,'Continue without waiting')
  js('sharingPhase=()=>window.exchange')
  w.scrollTo(0,js('anchors[5]'))
  await wait(()=>js('currentChapter===5')&&requests.length>0&&layer?.hubs,'Sharing chapter')
  await js('cityShapes()')
  if(!country||country==='ES')await js('cityBoundaries.get(storyModel.place.code)')
  await delay(120)
  await Promise.all(requests)
  assert.equal(requests.length,3)
  const ww=ink.width,hh=ink.height,view=desktop?'desktop':'mobile'
  const k=desktop?.45:.74
  const sheet=createCanvas(Math.round(ww*k*2),Math.round(hh*k*3))
  const contact=sheet.getContext('2d')
  const frames=[1,1.225,1.48,1.74,1.985,2.46]
  const first=layer.hubs.map(h=>h.place)
  console.log(country,first[0].name,layer.hubs.map(h=>[Math.round(h.x),Math.round(h.y),!!h.schematic]))
  assert(first.length>=5)
  if(!country||country==='ES')assert(layer.area,'Expected a provincial map behind the illustration')
  assert.equal(first[0].name,js('storyModel.city?.name||storyModel.place.name'))
  if(country==='PR')assert(layer.coasts?.length,'Puerto Rico must show its own coastline')
  for(const hub of layer.hubs){
    if(hub.schematic)continue
    if(!hub.place.id&&hub.parent>=0&&!hub.region)
      assert.equal(js('countryAt')(layer.coasts,[hub.place.lon,hub.place.lat]),country)
  }
  console.log(view,ww,hh,first.map(h=>h?.name),new Set(layer.hubs.map(h=>h.region).filter(Boolean)).size,'regions')
  const labels=[]
  for(const [step,s] of frames.entries()){
    w.exchange=s
    js('drawStory()')
    await delay(92)
    assert.deepEqual(errors,[])
    if(s<2.1)assert.deepEqual(layer.hubs.map(h=>h.place),first)
    assert.equal(seen.size,Math.min(step,3),'Readable hand-offs in sequence')
    const shot=createCanvas(ww,hh),ctx=shot.getContext('2d')
    ctx.fillStyle='#0b0a09';ctx.fillRect(0,0,ww,hh)
    ctx.drawImage(base,ww-base.width,desktop?0:-56)
    ctx.drawImage(ink,0,0)
    contact.drawImage(shot,step%2*ww*k,Math.floor(step/2)*hh*k,ww*k,hh*k)
    labels.push([s,seen.size])
    if(step===2)write(out+'light-'+view+(country?'-'+country.toLowerCase():'')+'.png',shot.toBuffer('image/png'))
  }
  console.log('Logo counts by phase',labels)
  write(out+'exchange-'+view+(country?'-'+country.toLowerCase():'')+(native?'-local':'')+'.png',sheet.toBuffer('image/png'))
  assert.equal(seen.size,3,'The shared logos were not drawn')
  w.exchange=2.8
  js('drawStory()')
  await delay(75)
  assert.equal(requests.length,3)
  assert.deepEqual(errors,[])
}

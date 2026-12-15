// Drive the live search and geographic renderer together. The four poses
// straddle the old 12-pixel radius cut and the selected city leaving view.
import assert from 'node:assert/strict'
import {writeFileSync as write} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {createCanvas} from '@napi-rs/canvas'

export async function checkSubdivisions({w,d,$,js,wait,desktop,canvases,out,errors,resize}){
  const [width,height]=desktop?[1039,976]:[440,632]
  resize([width,height])
  const calls=[]
  const fetch=w.fetch
  w.fetch=(url,options)=>{
    if(String(url).includes('subdivision'))calls.push(url)
    return fetch(url,options)
  }
  const map=js('regional')
  const search=async(country,city='',q='Data scientist',scope='title')=>{
    const params={q,scope,country,city}
    if(!js('selected()'))await js('explore')(params,'jobs')
    else await js('load')(params,true,{tab:'jobs'})
    await wait(()=>js('state.country')===country&&!$('.regional').hidden&&map.snapshot(),'load '+country)
    await delay(145)
    assert.deepEqual(errors,[])
    const data=js('last')
    const boundaries=js('cityBoundaries')
    const area=await boundaries.get(country)
    const matches=boundaries.matches(area,country,data)
    console.log(country,city,js('last.matches'),[...matches].map(s=>s.label[0]).slice(0,8))
    return [...matches].map(s=>s.label[0])
  }
  const unit=js('globeRadius')(width,height)
  const surface=canvases.get($('.regional .scenery'))
  const canvas=canvases.get($('#cityCanvas'))
  const g=surface.getContext('2d')
  let names=new Set()
  const paint=g.fillText.bind(g)
  g.fillText=(text,...args)=>{
    if(text===text.toUpperCase()&&text.length>=3&&!/[0-9]/.test(text))names.add(text)
    paint(text,...args)
  }
  const go=async(name,x,y,r,expected=[])=>{
    names=new Set()
    map.pose({x,y,z:r/unit})
    await delay(105)
    assert.deepEqual(errors,[])
    const shot=createCanvas(width,height),ctx=shot.getContext('2d')
    ctx.drawImage(surface,0,0)
    ctx.drawImage(canvas,0,0)
    write(out+name+'.png',shot.toBuffer('image/png'))
    console.log(name,names.size,[...names].slice(0,18).join(' / '))
    for(const text of expected)assert(names.has(text),'Missing '+text+' in '+name)
    // Compare the median colour inside a patch of land. Dots, roads
    // and antialiasing should not dominate the exposure measurement.
    const project=js('globeProjection')(x,y,r,width/2,height/2+(desktop?13.5:14))
    return (lon,lat)=>{
      const [px,py]=project.at(lon,lat)
      assert(px>=8&&px<=width-8&&py>=8&&py<=height-8,[px,py])
      const img=g.getImageData(Math.round(px)-7,Math.round(py)-7,15,15)
      const reds=img.data.filter((_,i)=>!(i%4)).sort()
      return reds[112]
    }
  }
  if(desktop){
    assert.deepEqual(await search('US','4067994'),['Alabama'])
    const before=(await go('hoover-out',-88.6,34.45,3020))(-90,36)
    const after=(await go('hoover-in',-88.6,34.45,3140))(-90,36)
    assert(Math.abs(before-after)<4,'US zoom exposure '+[before,after])
    assert(names.size>7)
    assert.deepEqual(await search('MX','4005937'),['Nuevo León'])
    const east=(await go('monterrey',-105.55,25.65,4690))(-108.5,29.3)
    const west=(await go('tijuana',-112.95,29.7,4690))(-108.5,29.3)
    assert(Math.abs(east-west)<4,'MX pan exposure '+[east,west])
    assert(names.size>1)
    console.log('Stable red channel at US zoom',before,after,'MX pan',east,west)
    assert.deepEqual(await search('ES','3128760','MSL',''),['Barcelona'])
    const scoped=await go('barcelona-msl',-3.1,40.5,4210)
    assert(names.size>7)
    assert(scoped(1.86,41.85)>scoped(-1.3,40.7)+14,'Only Barcelona should be illuminated')
    const all=await search('ES','','MSL','')
    assert(all.includes('Madrid')&&all.includes('Barcelona'))
    await go('spain-msl',-3.1,40.5,4210)
    const cards=[...d.querySelectorAll('#neighbors button')]
    for(const label of cards){
      const code=label.dataset.country
      const country=js('last.countries').find(p=>p.code===code)
      assert.equal(label.querySelector('small').textContent,country.n.toLocaleString('en-US'))
      label.onpointerenter({pointerType:'mouse'})
      label.onpointerleave()
    }
    await delay(65)
    assert.equal(new Set(calls).size,4,'Only index, US, MX and ES should have loaded')
    assert.equal(calls.length,4)
  }else{
    await search('SE','','Project Manager')
    await go('sweden',12.15,59.7,4500)
    const norway=$('#neighbors button[data-country="NO"]')
    assert(norway,'Show Norway from Sweden')
    const total=js('last.countries.find(p=>p.code==="NO").n')
    assert.equal(norway.querySelector('small').textContent,total.toLocaleString('en-US'))
    assert.equal(calls.length,2,'Only index and Sweden')
    console.log('Sweden label',norway.title)
    norway.click()
    await wait(()=>js('state.country==="NO"')&&!$('#explorer').hasAttribute('aria-busy'),'open Norway')
    await delay(125)
    assert.equal(js('last.matches'),total)
    assert.equal(calls.length,3,'Only now load Norway')
    await go('norway',9.4,60.9,4500)
    assert(names.size)
    assert(!names.has('VÄRMLAND'))
  }
  // The explorer at 3440 x 1440 reserves 620 px for jobs and two
  // horizontal strips for navigation. Use the actual remaining map area.
  const [ww,hh]=desktop?[2820,1294]:[440,632]
  resize([ww,hh])
  map.bounds(true)
  await search('ES','','Supervisor')
  const places=js('last.local.places')
  const cityNames=new Set(places.map(p=>p.name))
  const pins=canvas.getContext('2d')
  const label=pins.fillText.bind(pins)
  const seen=new Map()
  pins.fillText=(text,x,y,...args)=>{
    if(cityNames.has(text))seen.set(text,[x,y])
    label(text,x,y,...args)
  }
  names.clear()
  map.reset()
  await delay(240)
  assert.deepEqual(errors,[])
  console.log(ww,hh,'Supervisor',seen.size,'of',places.length,'cities',Array.from(seen.keys()).join(' / '))
  assert.equal(canvas.width,ww)
  assert(seen.size>=(desktop?18:4))
  for(const name of desktop?['Madrid','Barcelona','Zaragoza','Sevilla']:['Madrid','Barcelona']){
    assert(seen.has(name),'Missing '+name+' city label')
    assert(!names.has(name.toUpperCase()),'Duplicate '+name+' province')
  }
  const image=createCanvas(ww,hh),ctx=image.getContext('2d')
  ctx.drawImage(surface,0,0)
  ctx.drawImage(canvas,0,0)
  write(out+'supervisor-'+(desktop?'wide':'mobile')+'.png',image.toBuffer('image/png'))
  if(desktop){
    const crop=createCanvas(1440,1010)
    crop.getContext('2d').drawImage(image,-690,-145)
    write(out+'supervisor-center.png',crop.toBuffer('image/png'))
  }
  const baseline=new Map(seen)
  const other=places.find(p=>!baseline.has(p.name))
  if(other){
    seen.clear()
    map.highlight(other.id)
    await delay(95)
    for(const [name,point] of baseline)assert.deepEqual(seen.get(name),point,'Hover moved '+name)
    map.highlight(0)
  }
  assert.deepEqual(errors,[])
}

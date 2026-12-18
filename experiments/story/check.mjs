// Integration harness for the enhanced map. Drive actual scripts with a
// deterministic DOM, Canvas2D and a layout engine. Browser frame timing belongs in
// performance.mjs.
import {JSDOM} from 'jsdom'
process.env.TZ=process.env.MAP_TEST_TZ||'UTC'
import {readFileSync as read, writeFileSync as write, mkdirSync} from 'node:fs'
import {loadHTMLEngine} from '@open-pencil/html-engine'
import {createCanvas,loadImage} from '@napi-rs/canvas'
import {runInContext} from 'node:vm'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {sizes} from '../../viewports.mjs'
const review=process.env.REVIEW
const offline=process.argv.includes('--in-process')
// A release test needs the same page origin as the real browser. All its
// requests still use the in-process server.
const origin=offline?(process.env.MAP_SITE_ORIGIN||'http://127.0.0.1:'+process.argv[2]):
  process.argv[2]||'http://127.0.0.1:3292'
// This harness inspects intentional search markers. A separate HTTP check
// verifies persistence with an ephemeral key and a private temporary path.
if(offline)delete process.env.MAP_DEMAND_PUBLIC_KEY
// Exercise the real preview handler without needing an open TCP port.
const serve=offline&&!review?(await import('../../server.mjs')).serveMap:null
// A busy test origin can otherwise look like a missing UI element. Keep
// status and wait time only, never the URL, query, or response payload.
let busyRequests=0,lastDelay
function observeResponse(response){
  if(response.status===429||response.status===503){
    busyRequests++
    lastDelay=response.status+' Retry-After '+(response.headers.get('retry-after')||'missing')
  }
  return response
}
async function request(url,options){
  if(!serve)return observeResponse(await fetch(url,options))
  const {host,pathname,search,origin:requested}=new URL(url)
  assert([origin,process.env.MAP_API_ORIGIN,process.env.MAP_SITE_ORIGIN].includes(requested))
  const upstream=requested===process.env.MAP_SITE_ORIGIN?new URL(process.env.MAP_API_ORIGIN).host:host
  const req={method:options?.method||'GET',url:pathname+search,
    headers:{host:upstream,origin,...Object.fromEntries(new Headers(options?.headers))},
    socket:{remoteAddress:'127.0.0.1'},async *[Symbol.asyncIterator](){if(options?.body)yield options.body}}
  const headers=new Headers()
  let status=200,response
  await serve(req,{
    set statusCode(code){status=code},
    setHeader:(key,value)=>headers.set(key,value),
    writeHead(code,values){status=code;for(const [k,v] of Object.entries(values||{}))headers.set(k,v)},
    end(data){response=new Response(data,{status,headers})}
  })
  return observeResponse(response)
}
const out='.qa/story-trial/'
mkdirSync(out,{recursive:true})
const engine=await loadHTMLEngine()
for(const [file,family] of [['Inter-latin','Inter'],['Instrument','Instrument Serif'],['InstrumentItalic','Serif'],['JetBrainsMono-400','Mono']])
  engine.addFont(engine.decodeFont(read('public/fonts/'+file+'.woff2')),family)
engine.setGenericFamily('sans-serif',['Inter'])
engine.setGenericFamily('serif',['Serif'])
const html=review?read('.qa/proposal/index.html','utf8'):await (await request(origin+'/map')).text()
const experienceScript=html.match(process.env.MAP_SITE_ORIGIN?
  /src="(\/map-assets\/[a-f0-9]+-map\.js)"/:/src="(\/map-assets\/[a-f0-9]+-story-trial\.js)"/)?.[1]
assert(review||experienceScript,'Missing map experience')
// A prepared release can place static assets and queries on different origins. Keep
// both routed through the same candidate during this offline exercise.
if(process.env.MAP_SITE_ORIGIN){
  assert(html.includes('name="entity-search"'))
  const releaseJS=await (await request(origin+experienceScript)).text()
  for(const feature of ['closingSky','cityControls.vicinity','entityOptions'])assert(releaseJS.includes(feature),feature)
}
if(offline&&!review){
  const {meta}=await import('../../catalog.mjs')
  assert.equal((await (await request(origin+'/map-version.json')).json()).version,meta.version)
  assert(html.includes(meta.version),'Story and API must use the same catalog')
}
assert.match(html,/viewport-fit=cover/)
const direct=!!process.env.CHAPTER
const startID=process.env.CHAPTER==='1'?'opportunity':process.env.CHAPTER
const meter=!!process.env.FPS
const dom=new JSDOM(html,{url:(review?'file:///review/index.html':origin+'/map')+(meter?'?fps=1':'')+(direct?'#'+startID:''),runScripts:'outside-only',pretendToBeVisual:true})
const w=dom.window,d=w.document,$=s=>d.querySelector(s)
const js=src=>runInContext(src,dom.getInternalVMContext())
const usageCalls=[]
const replay=!!process.env.REPLAY
const work={steps:0,masks:0,ink:0,progress:0,globe:0,country:0,lines:0,dots:0,tiles:0}
const errors=[]
w.addEventListener('error',e=>errors.push(e.message))
const sprite=await loadImage('public/flags.png')
Object.defineProperty(sprite,'src',{set(){}})
w.Image=function(){return sprite}
w.fetch=(url,options)=>{
  if(process.env.USAGE_CHECK){
    assert(!String(url).includes('map-insights'))
    if(new URL(url,origin).pathname==='/api/map'){
      assert.equal(options?.method,'POST')
      assert.equal(new URL(url,origin).search,'')
      const params=new URLSearchParams(options.body)
      usageCalls.push({marker:params.has('action'),q:params.get('q')})
    }
  }
  return request(new URL(url,origin),options)
}
w.AbortController=AbortController
if(review)w.Response=Response
// These suites exercise different controls on compact and desktop layouts.
// A named desktop run must not silently fall back to the phone viewport.
const areaTest=process.env.VICINITY||process.env.PROVINCES
const desktop=[areaTest,process.env.FINALE,process.env.ORBIT,process.env.ROUTES,process.env.RETRY,
  process.env.SELECTION_CHECK,process.env.ENTITIES].includes('desktop')
w.innerWidth=desktop?1440:430;w.innerHeight=desktop?900:724
const media=[]
w.matchMedia=query=>{
  const item={query,addEventListener(_,fn){this.update=fn},get matches(){
    if(query.includes('and (orientation: portrait)'))return w.innerWidth<=999&&w.innerWidth<=w.innerHeight
    // A deep link into the spark must start with motion enabled, before
    // the first story frame. Reduced motion deliberately skips the flash.
    return query.includes('reduced-motion: reduce')&&!(startID==='shared'&&process.env.PULSE)||
      // The globe and the story use the same breakpoint with different spacing.
      /max-width:\s*999px/.test(query)&&w.innerWidth<=999||
      query.includes('orientation: portrait')&&(w.innerWidth<=w.innerHeight||w.innerWidth<480)
  }}
  media.push(item)
  return item
}
let orbitIntersection,measureOpening
const planetObservers=[]
w.ResizeObserver=class{
  constructor(callback){this.callback=callback}
  disconnect(){if(measureOpening===this.callback)measureOpening=undefined}
  observe(el){if(el.matches('.hero'))measureOpening=this.callback;if(el.matches('.planet'))planetObservers.push(this.callback)}
}
w.IntersectionObserver=class{
  constructor(callback){this.callback=callback}
  observe(el){if(el.matches('.closingSky'))orbitIntersection=isIntersecting=>this.callback([{isIntersecting,intersectionRatio:Number(isIntersecting)}])}
}
if(!$('#panel').showModal){
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'))}
}
d.fonts={ready:Promise.resolve()}
w.scrollTo=(x,y)=>{w.scrollY=y;w.dispatchEvent(new w.Event('scroll'))}
w.HTMLElement.prototype.scrollIntoView=function(){w.scrollTo(0,this.getBoundingClientRect().top+w.scrollY)}
w.HTMLCanvasElement.prototype.setPointerCapture=()=>{}
// Associate each DOM canvas with a real backing surface. Tests can inspect pixels
// and drawing work without replacing the production projection.
const canvases=new WeakMap()
w.HTMLCanvasElement.prototype.getContext=function(){
  if(!canvases.has(this)){
    const tile=!this.isConnected&&this.height<=96||this.width===this.height&&[5,7].includes(this.width)
    const mirror=tile?createCanvas(this.width,this.height):createCanvas(this.clientWidth||430,this.clientHeight||241)
    const ctx=mirror.getContext('2d')
    if(replay){
      if(this.matches('.regional .scenery')){
        const line=ctx.lineTo.bind(ctx),rect=ctx.fillRect.bind(ctx)
        ctx.lineTo=(...args)=>{work.lines++;line(...args)}
        ctx.fillRect=(...args)=>{if(args[2]===1.3)work.dots++;rect(...args)}
      }
      const clear=ctx.clearRect.bind(ctx)
      ctx.clearRect=(...args)=>{
        if(this.matches('.scenery'))work[this.closest('.regional')?'country':'globe']++
        clear(...args)
      }
    }
    const draw=ctx.drawImage.bind(ctx)
    ctx.drawImage=(img,...args)=>draw(canvases.get(img)||img,...args)
    const pattern=ctx.createPattern.bind(ctx)
    ctx.createPattern=(img,...args)=>{
      if(replay&&this.matches('.regional .scenery'))work.tiles++
      return pattern(canvases.get(img)||img,...args)
    }
    canvases.set(this,mirror)
  }else if(!this.isConnected&&this.height<=96||areaTest&&this.matches('#cityCanvas, .regional .scenery')||
    this.matches('.closingFlight,.orbital .stage #globeCanvas,.orbital .stage .planet>.scenery')){
    // The full map and the detached tag scratchpad can change size in place.
    const surface=canvases.get(this)
    if(surface.width!==this.width)surface.width=this.width
    if(surface.height!==this.height)surface.height=this.height
  }
  return canvases.get(this).getContext('2d')
}
const sections=['home','opportunity','city','career','search','shared','close']
const rail=()=>desktop?0:$('.stage').classList.contains('folded')?56:297
const pageHeight=()=> (desktop?900:724)-rail()
let areaSize=desktop?[734,738]:[440,342]
const dims=el=>{
  if(el.matches('.selectedGlobe,.selectedSurface'))return desktop?[418,323]:[390,167]
  if(process.env.CAMERA_CHECK&&d.body.classList.contains('exploring')&&el.matches('#cityCanvas,#globeCanvas')){
    return desktop?[924,790]:[430,382]
  }
  if(areaTest&&el.matches('#cityCanvas, .regional .scenery'))return areaSize
  if(el.width===48&&el.height===48)return [48,48]
  if(el.matches('.closingFlight,.closingRim'))return [el.width,el.height]
  const fixed=el.matches('.stage .scenery')
  if(desktop&&d.body.classList.contains('orbital')&&el.matches('.stage .planet>.scenery,.stage #globeCanvas'))return [1440,900]
  if(desktop)return fixed?[el.closest('.regional')?1440:968,900]:el.id==='globeCanvas'?[968,900]:[734,738]
  return [430,fixed?420:241]
}
if(desktop)Object.defineProperties($('.planet'),{clientWidth:{value:734},clientHeight:{value:738}})
// In the shortlist, the clipped container owns the layout. jsdom reports
// zero for a div even when the canvas stub above knows its dimensions.
// Give the actual measured element the same viewport as its backing store.
for(const [axis,key] of ['clientWidth','clientHeight'].entries()){
  const native=Object.getOwnPropertyDescriptor(w.Element.prototype,key).get
  Object.defineProperty(w.HTMLDivElement.prototype,key,{configurable:true,get(){
    return this.classList.contains('selectedSurface')?dims(this)[axis]:native.call(this)
  }})
}
for(const proto of [w.HTMLCanvasElement.prototype]){
  Object.defineProperties(proto,{
    clientWidth:{get(){return dims(this)[0]}},clientHeight:{get(){return dims(this)[1]}},
    offsetLeft:{get(){return desktop&&this.id==='globeCanvas'?(d.body.classList.contains('orbital')?-706:-234):0}},
    offsetTop:{get(){return desktop&&(this.matches('.stage .scenery')||this.id==='globeCanvas')?-72:this.matches('.stage .scenery')?-56:0}}
  })
}
Object.defineProperty($('.stage'),'offsetHeight',{get:rail,configurable:true})
if(process.env.ORBIT)Object.defineProperties($('.hero'),{offsetTop:{value:desktop?99:66},offsetHeight:{value:desktop?367:343}})
if(areaTest){
  Object.defineProperty($('.trail'),'offsetHeight',{value:desktop?57:50})
  Object.defineProperty($('.credits'),'offsetHeight',{value:desktop?30:22})
}
for(const [i,id] of sections.entries()){
  const el=$('#'+id)
  el.getBoundingClientRect=()=>({top:i*pageHeight()+(i===6?0:rail())-w.scrollY,height:pageHeight()})
  if(i<6)el.querySelector('.storyPage').getBoundingClientRect=el.getBoundingClientRect
}
$('#open').getBoundingClientRect=()=>({top:7*pageHeight()+rail()-w.scrollY,height:w.innerHeight})
const css=review?[...d.querySelectorAll('style')].map(e=>e.textContent).join('\n'):(await Promise.all([...d.querySelectorAll('link[rel="stylesheet"]')].map(async el=>(await w.fetch(el.href)).text()))).join('\n')
const style=d.createElement('style');style.textContent=css;d.head.append(style)
const cssFor=w.getComputedStyle.bind(w)
w.getComputedStyle=el=>el===$('.stage')?{position:'sticky'}:el===$('.journey')?{display:desktop?'grid':'block'}:el===$('#fold')?{display:desktop?'none':'inline-flex'}:cssFor(el)
async function wait(check,reason){
  for(let n=0;n<150;n++){if(check())return;await delay(35)}
  const note=busyRequests?' ('+busyRequests+' busy responses in this run, last '+lastDelay+')':''
  throw Error(reason+note+' '+errors.join(' / '))
}
function meta(width,height){
  w.innerWidth=width;w.innerHeight=height
  for(const item of media)item.update?.()
}
const ids=['header','sceneTools','storyMenu','sound','pauseMap','progress','sceneDock','storyPrev','storyNext','expandMap','stage','planet','globeCanvas','scenery','home','hero','roleForm','roleIdeas','roleShare','roleJobs','cityJobs','story','scoreCard','career','search','opportunity','chapter','storyPage','primary','h1','h2','number','wrap','overline','sheetBar','mapView','listView','brand']
ids.push('matchBoard','matchHeader','matchRow','matchSummary','jobIdentity','featuredScore','matchLogo','matchVerdict',
  'matchMarket','matchNote','matchTitle','matchScore','matchCompany','summaryLinks','close','echo','open','insideHead','insideLinks','insideNotes','closingStatus','closingTools','closingActions','closingSky','again')
// Resolve CSS against the requested viewport and optional device insets. Only
// visible boxes participate in the assertions.
function layout(width,height,insets={}){
  meta(width,height)
  const copy=d.body.cloneNode(true)
  for(const removed of copy.querySelectorAll('#map-data,script,.defs,#explorer[hidden]'))removed.remove()
  // The layout engine has no OS cutout or home indicator of its own.
  // The offline engine understands media queries but not container
  // queries. In mobileSearch the sheet is exactly the visual viewport,
  // so evaluate its width rules against that same simulated viewport.
  const sheetCSS=copy.querySelector('#panel.entityDialog.mobileSearch')?
    css.replaceAll('@container search-sheet (','@media ('):css
  const resolved=sheetCSS.replace(/env\(safe-area-inset-(\w+),\s*0px\)/g,(_,side)=>(insets[side]||0)+'px')
  const src='<!doctype html><html><head><style>'+resolved+'</style></head>'+copy.outerHTML+'</html>'
  const {nodes}=engine.layoutSync(src,{viewport:{width,height}})
  const visible=nodes.filter(n=>n.box&&n.box[2]&&n.box[3])
  const find=key=>visible.find(n=>n.attrs?.id===key||n.attrs?.class?.split(' ').includes(key)||n.tag===key)
  const get=key=>find(key)?.box
  const boxes=visible.map(n=>[n.attrs?.id||n.attrs?.class?.split(' ')[0]||n.tag,n.box]).filter(n=>ids.includes(n[0]))
  if(d.body.classList.contains('exploring')){
    const labels=['home','planet','query','back','find','openFilters','moreMap','trail','world','countryHome','clearCity','sheetBar','switch','jobsTab','discoverTab','cityCanvas','resultPane','fitMap','zoomIn','zoomOut','explorer','credits','primary','input','areaCard','areaJobs','areaPicker','areaOption','areaValue','areaLift','sheetTotal']
    const mobile=visible.map(n=>[n.attrs?.id||n.attrs?.class?.split(' ')[0]||n.tag,n.box]).filter(n=>labels.includes(n[0]))
    write(out+'explore-'+width+'x'+height+'-'+js('sheetState()')+'.json',JSON.stringify(mobile))
  }else write(out+width+'x'+height+'.json',JSON.stringify(boxes))
  return {get,find}
}
// Exercise logo-only and banner layouts. A square mark needs to remain fully visible
// in a short detail sheet.
async function checkCompanyIcons(){
  const panel=$('#panel')
  const filter={scope:'title',q:'Data engineer',exact:'1'}
  for(const [employer,square,inset] of [
    ['Patrianna',true,false],['Leroy Merlin España',true,false],['OBRAMAT ES',true,false],
    ['Ebury',false,false],['T-Systems Iberia',false,true],['Accenture',false,true]
  ]){
    const query={...filter,employer}
    if(!['Patrianna','Ebury','T-Systems Iberia'].includes(employer))query.q=''
    if(!js('selected()'))await js('explore')(query,'jobs')
    else await js('load')(query,false,{push:false,tab:'jobs'})
    const card=js('last.cards[0]')
    assert.equal(card.company,employer)
    assert.equal(!card.brand.mark,square,employer)
    const row=$('#items .result'),icon=row.querySelector('.companyIcon img')
    const bytes=await (await w.fetch(icon.src)).bytes()
    const original=await loadImage(bytes)
    if(square)assert.equal(original.width,original.height)
    icon.onload()
    assert.equal(icon.classList.contains('logoInset'),inset,employer)
    assert.equal(cssFor(icon).objectFit,'contain')
    row.click()
    const mark=$('#panel .dialogBar .brandMark')
    assert(mark&&panel.open&&panel.classList.contains('jobPanel'),employer)
    assert.equal(panel.scrollTop,0)
    assert.equal(mark.getAttribute('src'),card.brand.mark||card.logo)
    assert.equal(mark.classList.contains('squareMark'),square)
    assert.equal(cssFor(mark).objectFit,'contain')
    if(employer==='Patrianna'){
      assert.equal($('#panelTitle').textContent,'Data Engineer')
      const path=js('mapPath(state,last,view,last.cards[0])')
      const shared=await request(origin+path)
      assert.equal(shared.status,200)
      const source=await shared.text()
      assert(source.includes(experienceScript)&&source.includes('viewport-fit=cover'),'Shared job uses the mobile trial')
      console.log('Direct job link',path)
      $('.orgBrief summary').click()
      await wait(()=>$('.orgBrief .orgIcon'),'Open Patrianna company brief')
      assert.equal(cssFor($('.orgBrief .orgIcon')).marginTop,'0px')
    }else if(employer==='Ebury'){
      mark.onerror()
      assert.equal($('.dialogBar .squareMark').getAttribute('src'),card.logo)
    }
    if(square){
      for(const [width,height,top,bottom] of [[320,568,0,0],[390,664,0,0],[440,742,0,0],[440,956,62,34],[1440,900,0,0]]){
        const {get}=layout(width,height,{top,bottom})
        const bar=get('dialogBar'),image=get('brandMark'),close=get('dismiss'),title=get('panelTitle')
        assert.deepEqual(image.slice(2),[48,48])
        assert(Math.abs(image[1]+24-close[1]-close[3]/2)<=1,'Logo and close must align')
        assert(image[0]+image[2]<close[0]&&image[1]>=bar[1]&&image[1]+48<=bar[1]+bar[3])
        assert(title[1]>=bar[1]+bar[3])
        if(width<=600){
          const gap=Math.max(10,top)
          assert.equal(get('panel')[3],height-gap,'Phone job panel height')
          assert(title[1]-bar[1]<100,'Keep job title near the top')
        }
      }
      meta(430,724)
    }
    console.log(employer,card.id,square?'square':'wordmark',inset?'glyph':'tile')
    panel.scrollTop=92
    $('#contents .primary').click()
    assert(!$('.brandMark')&&!panel.classList.contains('jobPanel'))
    assert(panel.open&&panel.classList.contains('jobFlow')&&panel.scrollTop===0)
    if(employer==='Patrianna'){
      const step=()=>{
        for(const [width,height,top,bottom] of [[320,568,0,0],[440,956,62,34],[1280,720,0,0]]){
          const {get}=layout(width,height,{top,bottom})
          const bar=get('dialogBar'),title=get('panelTitle')
          if(width<=600)assert.equal(get('panel')[3],height-Math.max(10,top))
          // Unlike the posting title, follow-up titles share the sticky
          // toolbar with Back and Close, even if they wrap on a phone.
          assert($('.dialogBar #panelTitle'))
          assert(title[1]>=bar[1]-1&&title[1]+title[3]<=bar[1]+bar[3]+1,'Follow-up heading stays inside toolbar')
          const back=get('panelBack'),close=get('dismiss')
          assert(back[0]+back[2]<=title[0]+1&&title[0]+title[2]<=close[0]+1,'Heading leaves both controls free')
        }
      }
      step()
      assert(!$('.promptPreview').open)
      $('.promptPreview').open=true
      panel.scrollTop=132
      $('.scoreHelp').click()
      step()
      assert.equal(d.querySelectorAll('dialog[open]').length,1)
      assert.equal(d.activeElement,$('#panelTitle'))
      $('#panelBack').click()
      assert.equal(d.activeElement,$('.scoreHelp'))
      assert.equal(panel.scrollTop,132)
      assert($('.promptPreview').open)
      meta(430,724)
    }
    $('#panelBack').click()
    assert.equal(d.activeElement,$('.evaluateJob'))
    assert.equal(panel.scrollTop,92)
    assert.equal(d.querySelectorAll('.brandMark').length,1)
    $('.shareJob').click()
    assert(panel.classList.contains('jobFlow')&&!$('.brandMark'))
    $('#panelBack').click()
    assert.equal(d.activeElement,$('.shareJob'))
    panel.close()
    await delay(50)
  }
  assert.deepEqual(errors,[])
}
// Exercise one selected city at several radii and in multiple layouts. Compare
// advertised increments with the result counts after each change.
async function checkVicinity(){
  const lens=js('cityControls.vicinity')
  const paint=lens.paint
  let tags=[]
  lens.paint=(...args)=>{tags=paint(...args);return tags}
  const query={q:'Data engineer',scope:'title',country:'FI',city:'658225'}
  const option=km=>$('.areaOption[data-radius="'+km+'"]')
  const values=()=>[...d.querySelectorAll('.areaOption .areaValue')].map(e=>e.textContent)
  // Reconcile the UI against the nearest-town contributions in this snapshot.
  function checkTotals(){
    const data=js('last')
    const {radius,towns}=data.vicinity
    const radii=[0,25,50,100]
    const totals={}
    for(const km of radii)totals[km]=towns.reduce((sum,town)=>sum+(town.km<=km?town.extra:0),0)
    assert.equal(data.matches,totals[radius])
    assert.deepEqual(values(),radii.map(km=>{
      const n=totals[km],gain=n-data.matches,larger=km>radius
      assert.equal(option(km).classList.contains('sameJobs'),larger&&gain===0)
      assert.equal(option(km).classList.contains('moreJobs'),larger&&gain>0)
      assert(!option(km).disabled)
      const count=n.toLocaleString('en-US')+(n===1?' job':' jobs')
      const label=count+(larger?' · '+(gain?gain.toLocaleString('en-US')+' more':'No additional jobs'):'')
      assert(option(km).getAttribute('aria-label').endsWith(label))
      if(larger&&gain)return '+'+gain.toLocaleString('en-US')
      if(larger&&n)return n===1?'Same job':'Same jobs'
      return count
    }))
    return totals
  }
  let hints=0
  $('.areaLift').animate=()=>{hints++}
  const capture=async name=>{
    await delay(110)
    assert.deepEqual(errors,[])
    const surface=canvases.get($('.regional .scenery'))
    assert.deepEqual([surface.width,surface.height],areaSize)
    write(out+areaTest+'-'+name+'.png',surface.toBuffer('image/png'))
    const card=$('.areaCard')
    assert(!card.hidden&&!$('.vicinity').hidden,name+' card missing')
    const [x,y]=card.style.transform.match(/[-.\d]+px/g).map(parseFloat)
    const right=x+parseFloat(card.style.width),bottom=y+parseFloat(card.style.height)
    assert(x>=0&&right<=areaSize[0]&&y>=0&&bottom<=areaSize[1]-78,[name,x,y,right,bottom])
    assert(tags.every(b=>b.x+b.width<=x||b.x>=right||b.y+b.height<=y||b.y>=bottom))
    const occupied=[...tags,{x,y,width:right-x,height:bottom-y}]
    for(const direction of d.querySelectorAll('.areaDirections:not([hidden]) .areaFlight')){
      const [a,b]=direction.style.transform.match(/[-.\d]+px/g).map(parseFloat)
      const box={x:a,y:b,width:parseFloat(direction.style.width),height:48}
      assert(a>=6&&a+box.width<=areaSize[0]-6&&b>=50&&b+box.height<=areaSize[1]-78)
      assert(js('labelFits')(box,occupied),'Direction overlaps city, tag or leader')
      occupied.push(box)
      const total=js('last.local.places').find(p=>String(p.id)===direction.dataset.city)?.n
      assert(total&&direction.title.includes(total.toLocaleString('en-US')+' job'))
    }
    assert.equal(card.tagName,'BUTTON')
    assert.equal(card.getAttribute('aria-controls'),'resultPane')
    assert.equal($('.areaJobs').textContent,'View '+js('last.matches')+' jobs')
    console.log(name,card.style.transform,$('.areaJobs').textContent,tags.map(t=>t.m.name))
  }
  await js('explore')(query,'jobs')
  await capture('helsinki')
  const helsinki=checkTotals()
  assert(helsinki[25]>10&&helsinki[25]>helsinki[0])
  assert(tags.some(t=>t.m.name==='Espoo'))
  const cityLink=js('mapPath(state,last,view)')
  assert((await (await request(origin+cityLink)).text()).includes(experienceScript))
  if(!desktop){
    for(const [w,h] of [[320,216],[320,342],[375,272],[390,292],[440,707],[440,342]]){
      areaSize=[w,h]
      for(const observe of planetObservers)observe([{target:$('.planet'),contentRect:{width:w,height:h}}])
      js('regional.bounds(true)')
      await capture('size-'+w+'x'+h)
      assert(tags.some(t=>t.m.name==='Espoo'),'Espoo label missing at '+w+'×'+h)
      if(h===216||h===272){
        const get=layout(w,h===216?480:633).get
        assert(get('areaOption')[3]>=44&&get('areaJobs')[3]>=44)
        // The layout engine returns boxes before translateY(-50%).
        const bottom=get('fitMap')[1]+get('fitMap')[3]-get('planetTools')[3]/2
        assert(bottom<=get('areaPicker')[1],'Map control covers the radius selector')
      }
    }
    meta(430,724)
  }
  assert(!$('.areaWiden'))
  assert($('.areaEmployers').children.length)
  option(25).click()
  await wait(()=>js('state.radius==="25"&&last.matches')===helsinki[25],'25 km')
  await capture('espoo')
  assert.equal($('.areaOption[aria-pressed=true]').dataset.radius,'25')
  checkTotals()
  assert.match(w.location.hash,/radius=25/)
  const url=js('mapPath(state,last,view)')
  const shared=await (await request(origin+url)).text()
  assert(shared.includes(experienceScript))
  assert.match(shared,/25 km/)
  const ids=js('last.cards.map(c=>c.id)')
  $('#next').click()
  await wait(()=>js('state.offset===10'),'next page')
  assert.equal(new Set([...ids,...js('last.cards.map(c=>c.id)')]).size,Math.min(20,helsinki[25]))
  for(const km of [50,100,0]){
    $('.areaOption[data-radius="'+km+'"]').click()
    await wait(()=>js('last.vicinity?.radius')===km,'radius '+km)
    assert.equal(js('state.offset'),0)
    assert.equal(js('last.matches'),helsinki[km])
  }
  await delay(110)
  const tag=tags.find(t=>t.m.name==='Espoo')
  function tap(x,y){
    const point={isPrimary:true,button:0,pointerId:1,offsetX:x,offsetY:y,clientX:x,clientY:y}
    $('#cityCanvas').onpointerdown(point)
    $('#cityCanvas').onpointerup(point)
  }
  // Use projected coordinates to exercise hit testing. A second tap should reach the
  // results for the already selected city.
  function tapActiveCity(){
    const camera=js('regional.snapshot()'),bounds=js('regional.bounds()')
    const city=js('last.city')
    const [x,y]=js('globeProjection')(camera.x,camera.y,bounds.radius,bounds.x,bounds.y).at(city.lon,city.lat)
    tap(x,y)
  }
  tap(tag.x+tag.width/2,tag.y+tag.height/2)
  await wait(()=>js('last.city?.name==="Espoo"'),'select nearby city')
  assert(js('last.matches')>0)
  checkTotals()
  const settled=()=>js('Math.abs(regional.snapshot().z-cityControls.vicinity.zoom)<.001')
  if(!desktop){
    await js('load')({country:'GB',city:''},true,{tab:'jobs'})
    $('#mapView').click()
    areaSize=[440,707]
    js('regional.bounds(true);regional.reset()')
    await delay(110)
    assert.equal(js('sheetState()'),'map')
    assert.equal(hints,0,'Reduced motion')
    const city=js('last.local.places.find(p=>p.name==="Manchester")')
    const start=js('regional.snapshot()')
    const bounds=js('regional.bounds()')
    const [x,y]=js('globeProjection')(start.x,start.y,bounds.radius,bounds.x,bounds.y).at(city.lon,city.lat)
    const frames=[],draw=lens.paint
    lens.paint=(...args)=>{
      frames.push({z:js('regional.snapshot().z'),point:args[1].at(city.lon,city.lat),sheet:js('sheetState()')})
      return draw(...args)
    }
    js('Object.defineProperty(motion,"matches",{value:false});toggle(false)')
    tap(x,y)
    if($('#panel').open)[...d.querySelectorAll('.touchChoices button')].find(b=>b.textContent.includes('Manchester')).click()
    // The browser toolbar can change height while the city data arrives.
    areaSize=[440,730]
    await wait(()=>js('last.city?.name==="Manchester"'),'select Manchester')
    assert.equal(js('sheetState()'),'map')
    await wait(()=>frames.length&&settled(),'Manchester zoom')
    lens.paint=draw
    js('toggle(true)')
    assert.equal(w.history.state.sheet,'map')
    assert.equal($('#fitMap').getAttribute('aria-pressed'),'true')
    assert.equal($('#mapView').getAttribute('aria-pressed'),'true')
    assert(frames.every(f=>f.sheet==='map'))
    assert.equal(frames[0].z,start.z)
    assert(frames.filter(f=>f.z>start.z&&f.z<lens.zoom).length>=2,'Missing intermediate zoom frames')
    assert(frames.every((f,i)=>!i||f.z>=frames[i-1].z),'City zoom reversed direction')
    assert(frames.every(({point:[x,y]})=>x>=0&&x<=440&&y>=50&&y<=730-22),'Manchester left the map during zoom')
    await capture('manchester')
    assert.equal(hints,1)
    checkTotals()
    const map=layout(440,873,{bottom:34}).get
    assert.equal(map('cityCanvas')[3],730)
    assert(!map('resultPane')&&!map('switch'))
    assert(map('areaLift'),'Full map should indicate the results below')
    assert(map('areaOption')[3]>=44)
    assert(map('areaJobs')[3]>=44)
    assert(tags.length,'Missing nearby towns')
    const urlBefore=w.location.href,length=w.history.length
    tapActiveCity()
    assert.equal(js('sheetState()'),'split','Tap Manchester a second time')
    const split=layout(440,873,{bottom:34}).get
    assert(split('resultPane')&&!split('areaLift'))
    assert.equal(w.history.length,length)
    assert.equal(w.location.href,urlBefore)
    js('toggle(false)')
    $('#mapView').click()
    assert.equal(hints,1,'Only hint once')
    js('toggle(true)')
    option(25).click()
    await wait(()=>js('last.vicinity?.radius===25'),'Manchester 25 km')
    assert.equal(js('sheetState()'),'map')
    w.history.back()
    await wait(()=>js('!restoring&&last.vicinity?.radius===0'),'Back to Manchester')
    assert.equal(js('sheetState()'),'map')
    w.history.forward()
    await wait(()=>js('!restoring&&last.vicinity?.radius===25'),'Forward to 25 km')
    assert.equal(js('sheetState()'),'map')
    console.log('Map → Manchester → 25 km',frames.length,'zoom frames')
    await wait(settled,'Manchester 25 km camera')
    const data=js('last')
    $('.areaCard').click()
    assert.equal(js('sheetState()'),'split')
    assert(js('view==="jobs"&&state.radius==="25"'))
    assert.equal(js('last'),data)
    assert.equal(d.activeElement,$('#resultPane'))
    $('#mapView').click()
    $('#grip').click()
    assert.equal(js('sheetState()'),'split')
    assert(layout(440,758).get('resultPane'))
    meta(430,724)
    areaSize=[440,342]
    js('regional.bounds(true)')
  }
  // The gains change with the current radius. Smaller areas show absolute totals.
  await js('load')({city:'2643743',country:'GB'},true,{tab:'jobs'})
  await capture('london')
  const london=checkTotals()
  for(const km of [25,50,100]){
    option(km).focus({preventScroll:true})
    option(km).click()
    await wait(()=>js('last.vicinity?.radius')===km,'London picker '+km)
    assert.equal(d.querySelectorAll('.areaOption[aria-pressed=true]').length,1)
    assert.equal($('.areaOption[aria-pressed=true]').dataset.radius,String(km))
    assert.deepEqual(checkTotals(),london)
    assert.equal(cssFor(option(km)).outlineStyle,'solid','Preserve keyboard focus')
    assert.equal($('.areaJobs').textContent,'View '+js('last.matches')+' jobs')
  }
  await wait(settled,'London camera')
  $('#countryTab').click()
  assert.equal(js('view'),'countries')
  tapActiveCity()
  assert(js('view==="jobs"&&state.radius==="100"'))
  $('#countryTab').click()
  $('.areaCard').click()
  assert(js('view==="jobs"&&state.radius==="100"'))
  assert.equal(d.activeElement,$('#resultPane'))
  console.log('London picker and city actions OK')
  // Repeat the zoom transition with a dense market to catch jumps between the
  // country camera and the neighborhood view.
  await js('load')({city:'5128581',country:'US'},true,{tab:'jobs'})
  await capture('new-york')
  assert($('.areaLogo img'))
  for(const km of [25,50,100]){
    $('.areaOption[data-radius="'+km+'"]').click()
    await wait(()=>js('last.vicinity?.radius')===km,'NY '+km)
    await capture('new-york-'+km)
  }
  checkTotals()
  $('#compareTab').click()
  await wait(()=>js('view==="compare"')&&$('.vicinity').hidden,'compare')
  $('#jobsTab').click()
  await wait(()=>js('view==="jobs"')&&!$('.vicinity').hidden,'city after compare')
  // The card is in the DOM before the next animation frame sets the camera.
  await wait(settled,'city camera after compare')
  js('Object.defineProperty(motion,"matches",{value:false});toggle(false)')
  const samples=[]
  lens.paint=(...args)=>{
    samples.push(args[2])
    tags=paint(...args)
    return tags
  }
  $('.areaOption[data-radius="100"]').click()
  await wait(()=>js('state.radius==="100"')&&samples.length>2,'animated area zoom')
  await wait(settled,'100 km camera')
  assert(samples.length>3&&samples.at(-1)<samples[0],JSON.stringify(samples))
  js('toggle(true)')
  console.log('Animated zoom',samples.length,'frames')
  await js('load')({city:'3117735',country:'ES',radius:''},true,{tab:'jobs'})
  await capture('madrid')
  const logos=js('last.vicinity.employers.filter(e=>e.logo).length')
  assert(logos>0)
  assert.equal(d.querySelectorAll('.areaLogo img').length,logos)
  for(const img of d.querySelectorAll('.areaLogo img')){
    const logo=await w.fetch(img.src)
    assert(logo.ok&&logo.headers.get('content-type').includes('image'))
  }
  await js('load')({q:'NoSuchPostxyz789'},false,{tab:'jobs'})
  assert.equal(js('last.matches'),0)
  assert.equal(d.querySelectorAll('.areaLogo').length,0)
  assert.equal($('.areaJobs').textContent,'See alternatives')
  assert.deepEqual(values(),['0 jobs','0 jobs','0 jobs','0 jobs'])
  assert(!$('.areaFlight'))
  // Select an off-screen destination without leaving the map, losing
  // the search, or carrying the old radius to a new city.
  await js('load')({q:'Data engineer',scope:'title',city:'2643123',country:'GB',radius:'25'},true,{tab:'jobs'})
  if(!desktop){
    $('#mapView').click()
    areaSize=[440,707]
    js('regional.bounds(true);regional.reset()')
  }
  await wait(()=>settled()&&$('.areaFlight'),'flight control')
  await capture('departure')
  const londonButton=$('.areaFlight[data-city="2643743"]')
  assert(londonButton,Array.from(d.querySelectorAll('.areaFlight'),b=>b.title).join(', '))
  assert.match(londonButton.title,/26\d km/)
  const original=js('regional.snapshot()')
  const travel=[]
  lens.paint=(...args)=>{
    travel.push(js('regional.snapshot()'))
    tags=paint(...args)
    return tags
  }
  js('toggle(false)')
  londonButton.click()
  await wait(()=>js('state.city==="2643743"')&&travel.length>3&&settled(),'fly to London')
  js('toggle(true)')
  await capture('arrival')
  assert.equal(js('state.q'),'Data engineer')
  assert.equal(js('state.scope'),'title')
  assert(!js('state.radius'))
  if(!desktop)assert.equal(js('sheetState()'),'map')
  const zooms=travel.map(p=>p.z)
  const low=Math.min(...zooms)
  assert(low<.9*Math.min(original.z,zooms.at(-1)),'The trip needs a wider view between the two city cameras')
  console.log('Manchester → London',travel.length,'frames',londonButton.title)
  // Clearing a filter must not lose the patch of the map being explored.
  // Zooming back out to the whole country is a separate, explicit action.
  const beforeClear=js('regional.snapshot()')
  $('#clearCity').click()
  await wait(()=>!js('state.city')&&$('.vicinity').hidden&&!$('#regionFit').hidden,'exit city')
  assert(!js('state.radius'))
  const afterClear=js('regional.snapshot()')
  for(const axis of ['x','y','z'])assert.equal(afterClear[axis],beforeClear[axis],'Preserve '+axis+' on exit')
  assert.equal($('#regionFit').getAttribute('aria-label'),'Fit country')
  $('#regionFit').click()
  await wait(()=>js('regional.snapshot().z')<beforeClear.z&&$('#regionFit').hidden,'fit country on request')
  assert.deepEqual(errors,[])
}
// Measure the explorer with a constrained mobile viewport. Cover toolbar actions,
// safe areas and the space reclaimed by maximizing the map.
async function checkMobileExplorer(){
  const bottom=r=>r[1]+r[3],right=r=>r[0]+r[2]
  const initial=js('({...state})')
  const query=$('#explorer .query')
  assert.equal(query.firstElementChild.id,'back')
  assert.equal(query.lastElementChild.id,'moreMap')
  assert.equal($('#back').getAttribute('aria-label'),'Back to story')
  assert.equal($('#find .primary use').getAttribute('href'),'#lens')
  assert($('#clearCity').textContent)
  const cases=[
    [320,480],[375,633],[390,664],[430,724],[440,758],[440,850,{bottom:34}],
    [440,956,{top:62,bottom:34}],[768,1024],[844,390,{left:47,right:47,bottom:21}]
  ]
  for(const [w,h,safe={}] of cases){
    const {get:b}=layout(w,h,safe)
    const controls=['back','input','primary','openFilters','moreMap']
    const toolbar=b('query')
    assert.equal(toolbar[1],safe.top||0)
    assert.equal(toolbar[3],56)
    assert.equal(bottom(toolbar),b('planet')[1])
    let edge=safe.left||0
    for(const id of controls){
      const box=b(id)
      assert(box&&box[2]>=44&&box[3]>=44&&box[0]>=edge&&box[1]>=toolbar[1]&&bottom(box)<=bottom(toolbar),w+' toolbar '+id+' '+box)
      edge=right(box)
    }
    assert(edge<=w-(safe.right||0))
    for(const id of ['world','countryHome','clearCity']){
      const box=b(id)
      assert(box&&box[2]>=44&&box[3]>=44&&right(box)<=right(b('planet')),w+' location button '+id+' '+box)
    }
    assert(b('trail')[2]<b('cityCanvas')[2]&&b('trail')[1]===b('cityCanvas')[1])
    assert.equal(bottom(b('jobsTab')),h-(safe.bottom||0))
    assert(b('jobsTab')[3]>=44&&b('discoverTab')[3]>=44)
    assert(b('resultPane')[3]>90)
    const [, ,width,height]=b('planet')
    for(const observe of planetObservers)observe([{target:$('.planet'),contentRect:{width,height}}])
    assert.equal($('.planetTools').classList.contains('shortMap'),height<248)
  }
  meta(440,758)
  await js("load({q:'Data engineer',scope:'title',country:'FI',city:''},true,{push:false,tab:'jobs'})")
  await wait(()=>$('#countryHome').textContent.includes('Finland')&&!$('.regional').hidden,'Finland')
  const b=layout(440,758).get
  assert(b('trail')[2]<220&&!b('clearCity')&&b('planet')[3]>=340)
  assert.equal($('#openFilters span').textContent,'2')
  console.log('Finland', $('#sheetTotal').textContent,'toolbar',b('query'),'trail',b('trail'),'map',b('planet'),'results',b('resultPane'))
  $('#fitMap').click()
  const map=layout(440,850,{bottom:34}).get
  assert(!map('switch')&&!map('resultPane'))
  assert.equal(bottom(map('planet')),map('sheetBar')[1]-1)
  assert(bottom(map('listView'))<=850-34)
  $('#listView').click()
  const list=layout(440,850,{bottom:34}).get
  assert.equal(list('query')[3],56)
  assert(list('resultPane')[3]>600)
  $('#listView').click()
  // Simulate the visual viewport with the software keyboard open.
  w.visualViewport={offsetTop:10,height:273,scale:1}
  $('#find input').focus()
  const keyboard=layout(440,758).get
  assert(d.body.classList.contains('shortKeyboard'))
  assert.equal(keyboard('query')[1],10)
  assert.equal(keyboard('query')[3],56)
  assert(!keyboard('switch')&&!keyboard('sheetBar'))
  assert(bottom(keyboard('resultPane'))<=283)
  $('#find input').blur()
  delete w.visualViewport
  js('mobileKeyboard()')
  $('#openFilters').click()
  assert.equal($('#draftCountry').value,'FI')
  $('#panel').close()
  $('#moreMap').click()
  $('#contents .touchChoices button').click()
  assert($('#panel').open&&$('#contents .shareChannels'))
  $('#panel').close()
  $('#world').click()
  await wait(()=>js('state.country===""&&!state.city')&&!$('#explorer').hasAttribute('aria-busy'),'return to world')
  // Return to the city used by the dashboard fixture after exploring Finland.
  await js('load')(initial,true,{push:false,tab:'jobs'})
  assert.equal(js('state.city'),initial.city)
  meta(430,724)
}
// Replay the same route with a real Canvas2D surface. Count the expensive
// operations instead of interpreting jsdom's timer frequency as device FPS.
async function replayScroll(){
  await wait(()=>js('shapes&&!loadingShapes'),'country shapes')
  const set=w.CSSStyleDeclaration.prototype.setProperty
  w.CSSStyleDeclaration.prototype.setProperty=function(name,...args){
    if(name==='--copy-edge')work.masks++
    if(name==='--story-ink')work.ink++
    if(name==='--progress')work.progress++
    return set.call(this,name,...args)
  }
  js('Object.defineProperty(motion,"matches",{value:false});toggle(false)')
  const tick=()=>new Promise(resolve=>w.requestAnimationFrame(resolve))
  const anchors=Array.from(js('anchors'))
  await tick()
  await tick()
  for(const key of Object.keys(work))work[key]=0
  const route=process.env.FLIGHTS?[1,2,3,4,5,6,5,4,3,2,1]:[1,0,1,2,3,2,1,0,1]
  for(let i=1;i<route.length;i++){
    const before={...work}
    const from=anchors[route[i-1]],to=anchors[route[i]]
    for(let n=1;n<=24;n++){
      w.scrollTo(0,from+(to-from)*n/24)
      await tick()
      if(Math.min(route[i-1],route[i])===2)
        assert(!$('.regional').hidden,'Keep the regional map throughout city ↔ career')
      work.steps++
    }
    await tick()
    assert.equal(js('currentChapter'),route[i])
    assert.equal(w.scrollY,to)
    if(route[i]===3)assert(!$('.matchRoutes').hidden,'Show the score pins over the city')
    if(route[i]===4)assert(!$('.agentOrbits').hidden,'Zoom out to the satellites')
    if(route[i]===4)assert([...d.querySelectorAll('.agentMoon')].every(b=>!b.style.maskImage&&b.firstChild.src))
    if(route[i]>=5){
      assert($('.regional').hidden&&$('.matchRoutes').hidden&&$('.agentOrbits').hidden)
      assert.equal($('.stage').style.getPropertyValue('--scene-light'),route[i]===5?'1':'0')
    }
    if(process.env.FLIGHTS)console.log(route[i-1]+'→'+route[i],Object.fromEntries(
      ['country','lines','dots','globe'].map(k=>[k,work[k]-before[k]])))
  }
  console.log('Replay',JSON.stringify(work))
  assert.equal(work.masks+work.ink,0,'Scroll should not restyle individual chapters')
  assert(work.progress<=work.steps,'The camera and the dock should share a progress update')
  assert(work.country>0&&work.country<work.steps/(process.env.FLIGHTS?2:4),'Do not redraw the same map during the report')
  if(process.env.FLIGHTS){
    assert.equal(work.dots,0,'Use one repeating texture for the country')
    assert.equal(work.tiles,1,'Reuse the texture on the return trip')
    assert(work.lines>0)
  }
  if(meter)assert.match($('.sceneRate').textContent,/^\d+ fps · \d+ ms$/)
  assert.deepEqual(errors,[])
}
// Simulate snapshot boundaries without simulating browser frame timings. Check
// asynchronous cancellation, keyboard focus, a skipped snapshot and a user
// opting out while the browser is still capturing the previous frame.
async function checkStoryReturn(){
  const item=$(desktop?'#roleJobs':'#expandMap')
  const y=w.scrollY
  const enter=async()=>{
    item.getClientRects=()=>[{width:96,height:44}]
    item.focus()
    item.click()
    await wait(()=>js('selected()')&&!$('#explorer').hasAttribute('aria-busy'),'open results')
  }
  let update,finish,skipped=0,calls=0
  d.startViewTransition=callback=>{
    calls++
    update=callback
    const finished=new Promise(resolve=>{finish=resolve})
    return {ready:Promise.resolve(),finished,skipTransition(){skipped++;finish()}}
  }
  await enter()
  $('#back').click()
  assert(!js('selected()')&&!calls,'No transition with reduced motion')
  assert.equal(w.scrollY,y)
  assert.equal(d.activeElement,item)
  js('Object.defineProperty(motion,"matches",{value:false});toggle(false)')
  await enter()
  const depth=w.history.length
  $('#back').click();$('#back').click()
  assert.equal(calls,1)
  assert(d.documentElement.classList.contains('storyReturn'))
  update();update()
  assert.equal(w.history.length,depth+1)
  assert(!js('selected()'))
  assert.equal(w.scrollY,y)
  await enter()
  assert.equal(skipped,1,'Reopening cancels the last transition')
  assert(!d.documentElement.classList.contains('storyReturn'))
  d.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape'}))
  assert.equal(calls,2)
  js('toggle(true)')
  update()
  assert.equal(skipped,2)
  assert(!js('selected()'))
  assert.equal(w.scrollY,y)
  js('toggle(false)')
  await enter()
  $('#back').click()
  js('stopReturn()')
  update()
  assert(js('selected()'),'A stale return cannot override history')
  d.startViewTransition=()=>{throw Error('capture skipped')}
  $('#back').click()
  assert(!js('selected()'))
  assert(!d.documentElement.classList.contains('storyReturn'))
  assert.equal(w.scrollY,y)
  assert.deepEqual(errors,[])
  console.log('Return handoff, reduced motion, focus and race conditions passed',w.innerWidth)
}

// Compare the pins against the city dots, including reversals of a one-pixel
// scroll. A moving map is expected, swapping sides of a city is not.
async function checkRouteMotion(){
  await wait(()=>!$('.matchRoutes').hidden&&d.querySelectorAll('.fitPoint').length===3,'score pins')
  js('Object.defineProperty(motion,"matches",{value:false});toggle(false)')
  const tick=()=>new Promise(resolve=>w.requestAnimationFrame(resolve))
  const scroll=async y=>{w.scrollTo(0,y);await tick();await tick()}
  const canvas=$('#cityCanvas'),layer=$('.matchRoutes'),planet=$('.planet')
  const [start,end]=Array.from(js('anchors')).slice(3,5)
  const pins=[...layer.querySelectorAll('.fitPoint')]
  const sample=()=>pins.map((pin,i)=>{
    const dot=layer.querySelectorAll('.fitPath circle')[i]
    return {x:parseFloat(pin.style.left),y:parseFloat(pin.style.top),
      cx:Number(dot.getAttribute('cx')),cy:Number(dot.getAttribute('cy'))}
  })
  const visible=()=>{
    assert(!layer.hidden&&Number(planet.style.getPropertyValue('--routes'))>.99,'Comparison should stay lit during pan')
    assert(pins.every(p=>p.isConnected&&!p.hidden))
    assert.equal(layer.querySelector('[aria-pressed=true]').textContent,'4.8')
  }
  const initial=sample()
  let worst=0,drift=0,previous=initial
  for(const direction of [1,-1]){
    for(let n=0;n<=40;n++){
      const progress=.18+.24*(direction===1?n:40-n)/40
      const y=start+Math.round((end-start)*progress)
      await scroll(y)
      assert(!layer.hidden)
      const current=sample()
      current.forEach(({x,y,cx,cy},i)=>{
        const p=previous[i]
        const jump=Math.hypot(x-p.x,y-p.y)
        worst=Math.max(worst,jump)
        drift=Math.max(drift,Math.hypot((x-cx)-(p.x-p.cx),(y-cy)-(p.y-p.cy)))
      })
      if(n%10===5){
        await scroll(y+direction)
        const onePixel=sample()
        onePixel.forEach(({x,y},i)=>assert(Math.hypot(x-current[i].x,y-current[i].y)<4,'Jump after 1px of scroll'))
        await scroll(y)
        assert.deepEqual(sample(),current,'Reversing the scroll should restore every pin')
      }
      previous=current
    }
  }
  console.log('Scroll, largest score step and change in pin offset (px)',worst.toFixed(3),drift.toFixed(3))
  await scroll(start)
  for(const pointerType of ['mouse','touch']){
    const dispatch=(name,dx)=>canvas.dispatchEvent(new w.PointerEvent('pointer'+name,{
      isPrimary:true,pointerType,pointerId:1,button:0,clientX:200+dx,clientY:120,bubbles:true
    }))
    dispatch('down',0)
    for(const delta of [12,25,14,-16]){
      dispatch('move',delta);await tick();await tick()
      visible()
      assert(Math.abs(sample()[1].x-initial[1].x)>5,'Pin must follow the pan')
    }
    dispatch('up',-16);await tick()
    visible()
    await scroll(start+8)
    visible()
    assert(Math.abs(sample()[1].x-initial[1].x)>5,'Smoothly release the dragged camera')
    $('#resume').click()
    await scroll(start)
    visible()
    assert.deepEqual(sample(),initial,'Reset returns to the same layout')
  }
  assert(drift<.05,'A score switched sides while its city barely moved')
  pins[1].click()
  await scroll(end)
  assert(layer.hidden,'No score pins in the agent chapter')
  await scroll(start)
  assert(!layer.hidden)
  assert.equal(layer.querySelector('[aria-pressed=true]').textContent,'4.2')
  assert.deepEqual(sample(),initial,'Returning from the orbit restores the comparison')
  assert.deepEqual(errors,[])
  console.log('Score tracking, drag, scroll release and reset OK',w.innerWidth)
}
// Sweep responsive layouts independently of interactive navigation. Collect failures
// across sizes so breakpoint regressions are easier to compare.
async function checkScreens(){
  if(direct){
    if(startID==='close'||startID==='open'){
      assert.equal($('#'+startID).getBoundingClientRect().top,0)
      assert(d.body.classList.contains('sceneEnded'))
    }else{
      assert.equal($('#expandMap').textContent,({career:'Get career-ops',opportunity:'Explore jobs',city:'Explore jobs'})[startID]||'Explore map')
      assert.equal(w.scrollY,js('anchors')[sections.indexOf(startID)])
    }
    js('goToChapter(0)')
    await delay(100)
    console.log('Direct chapter link OK')
  }
  assert($('footer#open')&&!$('#open .number'))
  assert.equal(d.querySelectorAll('footer#open details').length,3)
  const repo='https://github.com/career-ops-hq/career-ops'
  assert.equal($('#coreRepo').href,repo)
  assert.equal($('.insideLinks a:has(svg use[href="#githubMark"])').href,repo)
  assert($('#mapCode a[href="https://github.com/career-ops-hq/career-ops-map-web"]'))
  for(const domain of ['geonames.org','naturalearthdata.com']){
    assert($('#mapCode a[href*="'+domain+'"]'))
    assert(!$('.regional a[href*="'+domain+'"]'))
  }
  assert($('#coreRepo svg use')&&$('#coreRepo .repoStars svg'))
  for(const href of [repo,repo+'/tree/main/employers']){
    assert($('#open .insideLinks a[href="'+href+'"]'))
    assert($('#open details a[href="'+href+'"]'))
  }
  assert(!d.querySelector('a[href*="logo.dev"]'))
  assert.equal(js('chapters[lastChapter].id'),'close')
  // The product signs the final chapter. Keep the decorative monogram out
  // of the spoken name and ship the original vector in the shared sheet.
  assert.equal($('#close .brand').textContent.trim(),'career-ops')
  assert.equal($('#close .coMark').getAttribute('aria-hidden'),'true')
  assert(css.includes('data:image/svg+xml;base64,'+read('public/career-ops.svg').toString('base64')))
  const issues=[]
  const verify=(v,x)=>{if(!v)issues.push(x)}
  const bottom=a=>a[1]+a[3],right=a=>a[0]+a[2]
  const cases=process.env.ONE?[[430,724]]:[[390,664],[390,705],[430,765],[430,724],[430,730],[430,810],[393,660],[375,633],[402,734],[440,750],[440,850],[360,620],[320,640],...sizes]
  for(const [width,height] of cases){
    const {get:b,find}=layout(width,height)
    const echo=b('echo'),footer=b('open')
    const mark=b('coMark'),product=b('productName')
    // The engine rounds each edge to a pixel, so a square with fractional
    // coordinates can appear one pixel taller or wider in the layout dump.
    const icon=find('coMark').style,name=find('productName').style
    const size=parseFloat(icon.width)
    verify(icon.width===icon.height&&size>=32&&size<=56&&Math.abs(mark[2]-mark[3])<=1,width+' closing mark distorted')
    verify(name['font-family'].includes('Instrument Serif')&&name['font-weight']==='400'&&
      Math.abs(parseFloat(name['font-size'])-size*.75)<.05,width+' closing name style')
    verify(Math.abs(product[0]-right(mark)-mark[2]*10/32)<=1,width+' closing brand gap')
    verify(Math.abs((mark[0]+right(product)-width)/2)<=1,width+' closing brand off center')
    verify(Math.max(bottom(mark),bottom(product))<=echo[1]+1,width+' closing brand overlaps text')
    verify(Math.abs(echo[0]+echo[2]/2-width/2)<=1,width+' closing line off center')
    verify(footer[1]>=bottom(b('close'))-1&&right(footer)<=width+1,width+' footer overlaps the globe')
    verify(right(b('meetPeople'))<=width+1&&b('meetPeople')[3]>=44,width+' contributor control clipped')
    verify(b('portrait')[2]>=44&&b('portrait')[3]>=44,width+' small avatar target')
    verify(right(b('communityLink'))<=width+1&&b('communityLink')[3]>=44,width+' community links clipped')
    verify(right(b('insideLinks'))<=width+1,width+' footer links overflow')
    verify(b('closingSky')[1]>=bottom(b('closingStatus'))-1,width+' closing globe obscures links')
    verify(Math.abs(bottom(b('closingSky'))-bottom(b('close')))<=1,width+' horizon not at bottom')
    // On a very short screen a fixed 220px minimum puts the controls
    // below the fold. Use all remaining height up to that minimum and
    // reserve a clear arc between the status line and the controls.
    const sky=b('closingSky'),tools=b('closingTools')
    const horizonRoom=height-(sky[1]-b('close')[1])
    const wanted=height>510?220:Math.max(112,Math.min(220,horizonRoom))
    verify(sky[3]>=wanted-1&&sky[2]===width,width+' horizon too small')
    verify(tools[1]>=sky[1]+42&&bottom(tools)<=bottom(sky)+1,width+' closing controls cover horizon')
    const cue=width>720?b('insideCode'):b('insideAbout')
    verify(cue&&cue[3]>=44&&right(cue)<=width&&cue[0]>=right(b('again')),width+' footer cue clipped')
    verify((width>720)===!!b('insideGuide'),width+' wrong closing links')
    if(horizonRoom>=112)verify(bottom(cue)<=b('close')[1]+height+1,width+' footer cue below first screen')
    verify(b('again')[3]>=44&&right(b('again'))<=width,width+' map CTA clipped')
    verify(right(b('matchScore'))<=right(b('matchBoard'))+1,width+' score exceeds shortlist')
    verify(right(b('summaryLinks'))<=right(b('matchBoard'))+1,width+' actions exceed shortlist')
    verify(right(b('matchTitle'))<=right(b('matchBoard'))+1,width+' job title exceeds row')
    const board=b('matchBoard')
    verify(board&&board[0]+board[2]<=width*(width>=1000?.5:1)+1,width+' dashboard overflows map')
    verify(b('matchRow')?.[3]>=44,width+' short dashboard row')
    verify(!!b('installOps')===(width>=1000),width+' install placement')
    if(width>=1000){assert(!b('sceneDock'));continue}
    if(width<=height){
      const end=bottom(b('stage'))+bottom(b('matchSummary'))-b('career')[1]
      const room=b('sceneDock')[1]-end
      console.log('Job action',width+'×'+height,room,'px clear of dock')
      verify(room>=-1,width+'×'+height+' job action under dock by '+(-room)+'px')
    }
    const controls=['sound','pauseMap','storyMenu','storyPrev','storyNext','expandMap']
    for(const id of controls){
      const box=b(id)
      verify(box&&box[2]>=44&&box[3]>=44&&box[0]>=-1&&right(box)<=width+1&&bottom(box)<=height+1,width+'×'+height+' '+id+' '+box)
    }
    verify(right(b('brand'))<=b('sceneTools')[0]+1,width+' brand overlap')
    if(meter)verify(right(b('sceneRate'))<=b('sceneTools')[0]+1,width+' FPS overlap')
    verify(b('progress')[1]<3,width+' progress')
    verify(!b('roleJobs')&&!b('cityJobs'),width+' duplicate actions')
    const portrait=width<=height
    if(portrait){
      // Check the actual cascading styles. Previous sections remained visible
      // behind the header once the JS mask switched to the following chapter.
      const stage=find('stage').style,dock=find('sceneDock').style
      verify(stage.position==='sticky'&&stage.top==='0px'&&b('stage')[2]===width,width+' map not pinned')
      verify(stage['background-color']==='rgb(10, 9, 8)',width+' map is transparent')
      for(const key of ['story','storyPage']){
        verify(+stage['z-index']>+find(key).style['z-index'],width+' copy can cover map')
      }
      verify(dock.position==='fixed'&&dock['background-image']?.includes('rgb(10, 9, 8) 14px'),width+' unprotected dock')
      const chapter=b('opportunity')
      const screenY=bottom(b('stage'))+bottom(b('roleIdeas'))-chapter[1]
      const space=b('storyPrev')[1]-screenY
      console.log(width+'×'+height,'map',b('globeCanvas').join(','),'paint',b('scenery').join(','),'space',space)
      verify(bottom(b('scenery'))>=bottom(b('stage'))+65,width+' no overlap')
      verify(space>=0,width+' chapter 2 controls covered')
      verify(b('roleShare')[3]>=44&&right(b('roleShare'))<width,width+' share target')
      verify(bottom(b('roleShare'))<=b('roleForm')[1],width+' share misplaced')
    }else if(width>=480){
      // A full-width fade protects text in portrait. In landscape it
      // would cover only the right column, cutting the scene in two.
      const dock=find('sceneDock').style
      verify(!dock['background-image']||dock['background-image']==='none',width+' landscape dock paints over the map')
      verify(!dock['background-color']||['transparent','rgba(0, 0, 0, 0)'].includes(dock['background-color']),width+' opaque landscape dock')
      verify(b('storyNext')[1]>=b('sceneDock')[1],width+' arrow outside landscape dock')
    }
  }
  const phone=layout(956,440,{left:62,right:62,bottom:21})
  verify(phone.get('brand')[0]>=62,'landscape brand under cutout')
  verify(right(phone.get('storyMenu'))<=956-62,'landscape menu under cutout')
  verify(bottom(phone.get('storyNext'))<=440-21,'landscape arrow under home indicator')
  verify(phone.get('globeCanvas')[2]>=955,'landscape sky stops at the column edge')
  console.log('Issues',issues)
  for(const inset of [0,34]){
    const b=layout(440,850,{bottom:inset}).get
    assert.equal(850-b('storyNext')[1]-b('storyNext')[3],Math.max(8,inset))
  }
  meta(430,724);js('measureStory()')
  await delay(80)
  const sky=$('.closingSky')
  Object.defineProperties(sky,{clientWidth:{value:430},clientHeight:{value:360}})
  const scene=$('.closingScene'),flight=$('.closingFlight')
  Object.defineProperty(scene,'offsetHeight',{value:724})
  assert.equal(scene.querySelectorAll('canvas').length,1)
  assert.equal(canvases.has(flight),false,'Do not start the closing globe offscreen')
  orbitIntersection(true)
  assert(canvases.has(flight))
  const surface=canvases.get(flight)
  // The halo has to cross the old sky boundary and end in transparency.
  for(const [width,height] of [[390,420],[844,242],[2048,600],[3440,460]]){
    const sample=flight.cloneNode(false)
    const H=height+344
    js('closingPlanet')(sample,width,height,H)(4,23)
    const ctx=canvases.get(sample).getContext('2d')
    const edge=ctx.getImageData(0,0,sample.width,1).data
    assert(!edge.some((v,i)=>i%4===3&&v),'Halo cut off at '+width)
    const center=y=>ctx.getImageData(sample.width/2,Math.round(y*sample.height/H),1,1).data[3]
    if(width>=1440)assert(center(H-height-1)>0,'Glow should cross the original seam')
    assert(center(H-height+Math.ceil(Math.min(46,height*.095))+2)===255,'Keep the planet opaque')
  }
  const frozen=surface.toBuffer('image/png')
  await delay(90)
  assert(frozen.equals(surface.toBuffer('image/png')),'Honor reduced motion at the end of the page')
  js('Object.defineProperty(motion,"matches",{value:false})')
  $('#pauseOrbit').click()
  await delay(170)
  const moving=surface.toBuffer('image/png')
  assert(!frozen.equals(moving),'Globe should rotate after play')
  orbitIntersection(false)
  await delay(100)
  assert(moving.equals(surface.toBuffer('image/png')),'Globe should stop offscreen')
  $('#pauseOrbit').click()
  assert(js('paused'))
  assert.match($('.closingStatus').textContent,/Catalog/)
  $('.closingActions .primary').click()
  assert.match($('#contents').textContent,/npx @santifer\/career-ops init/)
  $('#panel').close()
  $('.closingActions [data-agent]').click()
  assert.match($('#contents').textContent,/mcp\.career-ops\.org/)
  $('#panel').close()
  for(const name of sections.slice(0,7)){
    if(name!=='home')$('#storyNext').click()
    await delay(110)
    assert.equal(js('currentChapter'),sections.indexOf(name))
    const regional=!$('.regional').hidden
    for(const selector of regional?['.regional .scenery','#cityCanvas']:['.planet>.scenery','#globeCanvas']){
      const c=canvases.get($(selector))
      if(c)write(out+name+'-'+(selector.includes('scenery')?'paint':'labels')+'.png',c.toBuffer('image/png'))
    }
    if(name==='home'){
      assert.equal(d.title,js('full.total')>=2000000?
        "Who's hiring: search millions of job postings | career-ops Map":
        'The shared map of who’s hiring. | career-ops Map')
      assert.match($('meta[property="og:title"]').content,/shared map of who’s hiring/)
      assert.match($('#home h1').textContent,/Built by the people looking/)
      assert.match($('meta[property="og:description"]').content,/Built by the people looking/)
      assert(!$('#home .pinJob'))
      assert(js('storyModel.pulses.length>0&&storyModel.pulses.every(p=>p.n>0)'))
    }
    if(name==='shared'){
      assert.equal($('#shared a.primary').href,$('#open [data-add-board]').href)
      assert($('.regional').hidden)
      assert(!$('#alone'))
    }
    if(name==='opportunity'){
      assert.equal($('#expandMap').textContent,'Explore jobs')
      $('#storyMenu').click();assert.equal(d.querySelectorAll('.sceneLink').length,7)
      $('#contents .touchChoices button').click()
      assert(js('mapFolded&&currentChapter===1'))
      $('#storyMenu').click();$('#contents .touchChoices button').click()
      await delay(120)
      assert(js('!mapFolded&&currentChapter===1'))
      const y=w.scrollY
      $('#expandMap').click()
      await wait(()=>js("selected()&&state.q==='Data scientist'&&view==='jobs'")&&!$('#explorer').hasAttribute('aria-busy'),'open jobs')
      assert(js('atlas.flat()&&state.country===""'))
      $('#zoomIn').click()
      const zoom=js('atlas.snapshot().z')
      $('#fitMap').click()
      assert.equal(js('sheetState()'),'map')
      assert.equal($('#fitMap').getAttribute('aria-pressed'),'true')
      assert.equal($('#fitMap').getAttribute('aria-label'),'Show map and list')
      assert.equal(js('atlas.snapshot().z'),zoom)
      $('#fitMap').click()
      assert.equal(js('sheetState()'),'split')
      assert.equal($('#fitMap').getAttribute('aria-pressed'),'false')
      $('#moreMap').click()
      const options=[...d.querySelectorAll('#contents .touchChoices button')]
      assert.equal(options[0].textContent,'Share map')
      assert(options.some(b=>b.textContent==='Turn sound on'))
      options.find(b=>b.textContent==='Recenter map').click()
      assert(!$('#panel').open)
      $('#back').click();await delay(100)
      assert(!js('selected()'))
      assert.equal(w.scrollY,y)
    }
    if(name==='city'){
      const country=js('storyModel.filters.country')
      $('#expandMap').click()
      await wait(()=>js('selected()&&state.country===storyModel.filters.country')&&!$('#explorer').hasAttribute('aria-busy'),'city jobs '+country)
      await wait(()=>!$('.regional').hidden,'visible country')
      $('#fitMap').click()
      assert(js('sheetState()==="map"&&state.country===storyModel.filters.country'))
      $('#fitMap').click()
      await checkMobileExplorer()
      $('#back').click();await delay(110)
    }
    if(name==='career'){
      assert.match($('.matchHeader').textContent,/Your shortlist/)
      await wait(()=>[...d.querySelectorAll('.agentMoon img')].every(img=>img.src),'Prepare satellites before the next chapter')
      const rows=[...d.querySelectorAll('.matchRow')]
      assert.equal(rows.length,3)
      assert.equal(rows[0].getAttribute('aria-pressed'),'true')
      assert.equal(rows[0].querySelector('.matchScore').textContent,'4.8')
      assert.equal($('.matchVerdict').textContent,'Apply first')
      assert.equal(d.querySelectorAll('#career .matchLogo').length,3)
      assert(d.querySelectorAll('#career .matchLogo img').length>0)
      assert.equal($('.matchSummary button:last-child').title,rows[0].title)
      for(const img of d.querySelectorAll('#career .matchLogo img')){
        const logo=await w.fetch(img.src)
        assert(logo.ok&&logo.headers.get('content-type').includes('image'))
      }
      assert.equal($('#expandMap').textContent,'Get career-ops')
      assert.match($('.matchNote').textContent,/Sample fit scores/)
      assert.match($('.matchBoard').getAttribute('aria-label'),/fictional candidate/)
      await wait(()=>!$('.matchRoutes').hidden&&$('.fitPoint'),'missing geographic scores')
      console.log(rows.map(r=>r.title),$('.matchMarket').textContent)
      assert.equal(d.querySelectorAll('.fitPoint').length,3)
      assert.equal(d.querySelectorAll('.fitPath').length,3)
      const points=[...d.querySelectorAll('.fitPoint')]
      for(const pin of points){
        const x=parseFloat(pin.style.left),y=parseFloat(pin.style.top)
        assert(x>=22&&x<=408&&y>=22&&y<=219)
        assert(!points.some(other=>other!==pin&&Math.hypot(parseFloat(other.style.left)-x,parseFloat(other.style.top)-y)<44))
      }
      rows[1].click()
      assert.equal($('.fitPoint[aria-pressed=true]').textContent,'4.2')
      assert.equal($('.matchSummary button:last-child').title,rows[1].title)
      assert.equal($('#explainScore').textContent,'Why 4.2?')
      points[2].click()
      assert(!rows[2].hidden)
      assert.equal($('.matchRow[aria-pressed=true] .matchScore').textContent,'3.2')
      $('#expandMap').click()
      assert.match($('#contents').textContent,/npx @santifer\/career-ops init/)
      assert($('#contents').textContent.includes(rows[2].querySelector('.matchTitle').textContent))
      assert(!$('#contents .setupHandoff').textContent.includes('3.2/5'))
      assert.match($('#contents').textContent,/Compare 3 jobs/)
      assert.equal([...d.querySelectorAll('#contents .copy')].at(-1).textContent.split('https://').length,4)
      $('#panel').close()
      $('#explainScore').click()
      assert($('#contents .scoreCard'))
      assert.equal($('#contents .featuredJob strong').textContent,rows[2].querySelector('.matchTitle').textContent)
      assert.equal($('#contents .featuredScore').textContent,'3.2/5')
      $('#contents .textLink').click()
      assert($('#contents .scoreBands')&&!$('#contents .scoreBar'))
      $('#panelBack').click()
      assert.equal($('#contents .featuredScore').textContent,'3.2/5')
      $('#panel').close()
    }
    if(name==='search'){
      assert($('.matchRoutes').hidden)
      assert(!$('.agentOrbits').hidden)
      $('#globeCanvas').dispatchEvent(new w.Event('mapgesture'))
      await delay(55)
      assert(js('manual.layer===atlas'))
      assert(!$('.agentOrbits').hidden&&!$('.agentOrbits').inert,'Keep agents clickable during a globe drag')
      $('#resume').click()
      await delay(55)
      $('#agentInstall').click()
      assert.match($('#panelTitle').textContent,/Get career-ops/)
      $('#panel').close()
      const satellites=[...d.querySelectorAll('.agentMoon')]
      assert.equal(satellites.length,8)
      assert(satellites.every(moon=>!moon.style.maskImage),'No moving masks on mobile')
      assert(satellites.some(moon=>Number(moon.style.opacity)===1))
      assert(satellites.some(moon=>Number(moon.style.opacity)<.7||moon.style.maskImage?.includes('radial-gradient')))
      for(const moon of satellites){
        const url=moon.firstChild.src
        assert.equal((await w.fetch(url)).status,200)
        assert.match(moon.style.transform,/translate3d/)
        moon.click()
        assert.match($('#contents').textContent,/mcp\.career-ops\.org/)
        const title=$('#panelTitle'),mark=$('#panelTitle img')
        assert.equal(d.activeElement,title)
        assert.equal(mark.width,36)
        assert.equal(mark.height,36)
        const tabs=d.querySelectorAll('#contents .agentChoice')
        assert.equal(tabs.length,9)
        assert.equal([...tabs].filter(b=>b.getAttribute('aria-pressed')==='true').length,1)
        if(moon.title==='Perplexity'){
          assert.equal(title.textContent,'Connect Perplexity')
          assert.equal(cssFor(title).outlineStyle,'none')
          assert.equal(cssFor(mark).width,'36px')
          assert.equal(cssFor(mark).height,'36px')
          assert.equal(cssFor(mark).marginTop,'0px')
          tabs[0].focus()
          assert.equal(cssFor(tabs[0]).outlineStyle,'solid')
          tabs[0].click()
          assert.equal(title.textContent,'Connect Claude Code')
          tabs[1].click()
          assert.equal(title.textContent,'Connect Codex')
          $('#contents [data-client="perplexity"]').click()
          assert.equal(title.textContent,'Connect Perplexity')
          assert.equal(mark.src,url)
        }
        $('#panel').close()
      }
    }
  }
  for(let i=5;i>=0;i--){
    $('#storyPrev').click();await delay(65)
    assert.equal(js('currentChapter'),i)
  }
  // Exercise an animated flight as well as the reduced-motion loop.
  js('Object.defineProperty(motion,"matches",{value:false})')
  $('#pauseMap').click()
  assert.equal(js('paused'),false)
  // Native gestures work before the first chapter-button tap. Scripted
  // scrolling, tiny nudges and a finger still on the page remain free.
  js('guided=false')
  const span=js('anchors[1]')
  const touch=(type,y)=>{
    const event=new w.Event(type)
    event.touches=type==='touchstart'?[{clientY:y}]:[]
    event.changedTouches=[{clientY:y}]
    w.dispatchEvent(event)
  }
  touch('touchstart',500)
  w.scrollTo(0,span*.16)
  touch('touchend',420)
  await delay(190)
  assert.equal(w.scrollY,span*.16,'A small gesture must not advance a chapter')
  touch('touchstart',500)
  w.scrollTo(0,span*.98)
  await delay(190)
  assert.equal(w.scrollY,span*.98,'Still holding the page')
  touch('touchend',130)
  await wait(()=>js('!wheel&&currentChapter===1&&Math.abs(scrollY-anchors[1])<1'),'finish a short landing')
  assert.equal(js('guided'),false,'Scrolling must not take over the keyboard')
  // An upward swipe must also work. A fresh press cancels it immediately.
  touch('touchstart',150)
  w.scrollTo(0,span*.42)
  touch('touchend',400)
  await wait(()=>js('wheel?.chapter===0'),'returning to hero')
  w.dispatchEvent(new w.Event('pointerdown'))
  const stoppedY=w.scrollY
  await delay(230)
  assert.equal(w.scrollY,stoppedY)
  w.scrollTo(0,0)
  await wait(()=>js('currentChapter===0'),'hero visible again')
  const steps=[]
  w.addEventListener('scroll',()=>steps.push(w.scrollY))
  $('#storyNext').click()
  await delay(105)
  w.dispatchEvent(new w.Event('resize'))
  await wait(()=>js('currentChapter===1&&Math.abs(scrollY-anchors[1])<.01'),'animated next after resize')
  assert(steps.length>2&&steps.every((v,i)=>!i||v>=steps[i-1]))
  $('#storyPrev').click()
  await delay(145)
  w.dispatchEvent(new w.Event('resize'))
  await wait(()=>js('currentChapter===0&&scrollY===0'),'animated previous after resize')
  $('#pauseMap').click()
  assert.equal(js('paused'),true)
  $('#storyMenu').click()
  d.querySelectorAll('.sceneLink')[1].click()
  await delay(80)
  assert.equal(js('currentChapter'),1)
  assert.equal($('#expandMap').textContent,'Explore jobs')
  assert.equal($('#roleShare').parentElement.className,'number')
  if(process.env.SEARCH){
    await js("updateStory('Data engineer',{cc:'ES'})")
    await wait(()=>$('.matchMarket').textContent.includes('Spain')&&$('.matchRow'),'Spanish offers')
    js('goToChapter(3)')
    await delay(110)
    assert(!$('.matchRoutes').hidden)
    console.log('ES refresh',Array.from(d.querySelectorAll('.matchRow'),b=>b.title))
    await js("updateStory('Nurse',{cc:'US'})")
    await wait(()=>$('.matchMarket').textContent.includes('Nurse')&&$('.matchRow'),'changed role')
    assert(!$('.matchMarket').textContent.includes('Spain'))
    // A real, narrow search. The extra rows need to be identified and
    // must not leak into the user's filters or the prompt for Santander.
    await js("updateStory('Santander',{cc:'US',filters:{q:'',scope:'',remote:'1',employer:'Banco Santander, S.A.',exact:'1'}})")
    await wait(()=>$('.matchMarket').textContent.includes('Santander')&&$('.matchRow'),'sparse shortlist')
    const thin=[...d.querySelectorAll('.matchRow')]
    assert.equal(thin.length,3)
    assert(thin[0].textContent.includes('Banco Santander'))
    assert.match(thin[0].querySelector('.matchScope').textContent,/Unmapped/)
    assert.equal(js('storyModel.city'),null)
    assert($('.matchRoutes').hidden)
    assert(thin.slice(1).every(row=>/Similar title|Other example/.test(row.querySelector('.matchScope').textContent)))
    assert.equal(js('storyModel.world.total'),1)
    assert.equal(js('storyModel.filters.remote'),'1')
    $('.installOps').click()
    const prompt=[...d.querySelectorAll('#contents .copy')].at(-1).textContent
    assert(prompt.includes(js('storyModel.world.cards[0].url')))
    assert.equal(prompt.split('https://').length,2)
    $('#panel').close()
    await js("updateStory('NoSuchPostxyz789',{cc:'US'})")
    await wait(()=>$('.matchEmpty')&&!$('.matchRow')&&$('.matchRoutes').hidden,'empty market')
    assert($('.matchSummary').hidden)
    assert(!$('#career .matchLogo'))
  }
  meta(1200,800)
  assert(!d.body.classList.contains('sceneTrial'))
  assert($('.stage .planetTools #expandMap')&&$('.stage .planetTools #sound'))
  assert.equal($('#roleShare').parentElement.className,'wrap')
  assert.equal(d.querySelectorAll('#pauseMap').length,1)
  assert.equal($('.sceneDock'),null)
  assert.equal($('.sceneRate'),null)
  assert($('header #back')&&$('header #moreMap')&&!$('#explorer #back'))
  assert.equal($('#find .primary use').getAttribute('href'),'#arrow')
  assert.deepEqual(errors,[])
  assert.deepEqual(issues,[])
  console.log('7 chapters, controls, menu, fold, global and country job actions, camera and history OK')
}
// Exercise the real layout and timeline together. The unit test covers each
// keyframe. Here a stale camera or missing script must also fail.
async function checkSharePulse(){
  const title=$('#shared h2')
  title.id='shareTitle'
  const words=[...title.querySelectorAll('span')]
  words.forEach((word,i)=>word.id='waveWord'+i)
  const {get,find}=layout(w.innerWidth,w.innerHeight)
  const [left,top,width,height]=get('globeCanvas')
  $('#globeCanvas').getBoundingClientRect=()=>({left,top,width,height})
  const atChapter=get('shared')[1]-rail()
  const [,y,,h]=get('shareTitle')
  title.getBoundingClientRect=()=>({top:y-atChapter,bottom:y-atChapter+h})
  for(const word of words){
    const [x,y,w,h]=find(word.id).box
    const box={left:x,top:y-atChapter,width:w,height:h}
    word.getBoundingClientRect=()=>box
  }
  const animations=[]
  w.HTMLElement.prototype.animate=function(keys,options){
    const animation={keys,options,cancel(){this.cancelled=true}}
    animations.push(animation)
    return animation
  }
  js('Object.defineProperty(motion,"matches",{value:false});toggle(false)')
  const anchors=js('anchors')
  w.scrollTo(0,anchors[5])
  await wait(()=>js('currentChapter===5'),'Sharing chapter')
  assert(!$('.sharePulse')&&!$('#shared.shareLit'))
  // Feed the real projection at known phases. Never depend on whether
  // a slow machine happens to sample the 180 ms at the rim.
  const realPhase=js('sharingPhase')
  w.sharingPhase=()=>w.testSpark
  const tick=()=>new Promise(resolve=>w.requestAnimationFrame(resolve))
  let previous=0,edge
  for(const spark of [2.4,2.54,2.58,2.62,2.66,2.69,2.72,2.75,2.78,2.8]){
    w.testSpark=spark
    js('drawStory()')
    await tick();await tick()
    if(spark<2.54){assert(!$('.sharePulse'));continue}
    const {x,y,radius}=js('atlas.bounds()')
    const half=parseFloat($('.sharePulse').style.getPropertyValue('--diameter'))/2
    const style=$('.shareFront').style
    const [,left,top,scale]=style.transform.match(/translate3d[(]([^p]+)px,([^p]+)px,.*scale[(]([0-9.]+)[)]/)
    assert(Math.abs(+left+half-x)<.01&&Math.abs(+top+half-y)<.01)
    const crest=half*.84*scale
    assert(crest>=previous-.001&&crest<=radius+.001)
    if(spark>=2.72)assert(Math.abs(crest-radius)<.001)
    if(spark===2.72)edge=style.transform
    if(spark>=2.72)assert.equal(style.transform,edge)
    previous=crest
    assert.equal(animations.length,spark<2.78?0:words.length+3)
    console.log(w.innerWidth,spark,crest.toFixed(2),radius.toFixed(2),style.opacity)
  }
  w.sharingPhase=realPhase
  js('sparkStart=performance.now()-sharingDurationMs-20')
  const overlay=$('.sharePulse')
  assert.equal(w.getComputedStyle(overlay).pointerEvents,'none')
  assert.equal(overlay.style.getPropertyValue('--title-start'),y-atChapter+'px')
  assert.equal(overlay.style.getPropertyValue('--title-end'),y-atChapter+h+'px')
  assert($('#shared.shareLit .shareGold'))
  w.scrollTo(0,anchors[5]+.15*(anchors[6]-anchors[5]))
  await wait(()=>!$('.sharePulse'),'Cancel when the camera leaves')
  assert(animations.every(a=>a.cancelled))
  w.scrollTo(0,anchors[5])
  await delay(120)
  assert($('#shared.shareLit')&&animations.length===words.length+3)
  w.scrollTo(0,anchors[4])
  await wait(()=>!$('#shared.shareLit'),'Replay on the next visit')
  assert.deepEqual(errors,[])
  console.log('Sharing pulse, title, departure and replay passed',w.innerWidth)
}

// Verify that the opening, rotating chapters and final horizon use the same
// presentation model. Include reduced motion, reverse scrolling and pause.
async function checkFinale(){
  const scene=$('.closingScene'),sky=$('.closingSky'),flight=$('.closingFlight')
  const width=w.innerWidth,height=w.innerHeight
  const mock=(el,key,value)=>Object.defineProperty(el,key,{value,configurable:true})
  mock(scene,'offsetHeight',height)
  mock(sky,'clientWidth',width)
  mock(sky,'clientHeight',Math.round(height*.52))
  mock($('.stage'),'offsetHeight',desktop?height:297)
  let progress,longitude,stagePaints=0
  const renderer=js('closingPlanet')
  w.observePlanet=(...args)=>{
    const draw=renderer(...args)
    return (time,heading,shot)=>{
      progress=shot?.move??1
      longitude=shot?.lon
      return draw(time,heading,shot)
    }
  }
  js('closingPlanet=observePlanet')
  const terrain=$('.planet>.scenery').getContext('2d')
  const clearTerrain=terrain.clearRect.bind(terrain)
  terrain.clearRect=(...args)=>{stagePaints++;clearTerrain(...args)}
  assert.equal($('.communityLink').href,'https://discord.gg/8pRpHETxa4')
  const people=JSON.parse(read('experiments/story/people/index.json')).contributors
  assert.equal(people.length,20)
  const faces=[...d.querySelectorAll('.builders .portrait')]
  assert.equal(faces.length,6)
  faces.forEach((face,i)=>{
    assert.equal(face.href,'https://github.com/'+people[i].login)
    mock(face,'getBoundingClientRect',()=>({left:25+i*44,top:height*.67,bottom:height*.67+44,width:44,height:44}))
  })
  assert.match($('.meetPeople').textContent,/900\+ contributors/)
  $('.meetPeople').click()
  assert($('#panel').open)
  const profiles=[...d.querySelectorAll('.peopleGrid a')]
  assert.equal(profiles.length,people.length)
  for(const [i,{login,contributions,file}] of people.entries()){
    assert(!['santifer','careerops-ledger','openagents-bot'].includes(login)&&!login.includes('[bot]'))
    if(i)assert(people[i-1].contributions>=contributions)
    const a=profiles[i],img=a.querySelector('img')
    assert.equal(a.href,'https://github.com/'+login)
    assert(a.textContent.includes(contributions+' commits'))
    assert(a.rel.includes('noopener')&&a.target==='_blank')
    assert(img.getAttribute('src').startsWith('/map-assets/'))
    const res=await w.fetch(img.src)
    assert.equal(res.status,200)
    assert.match(res.headers.get('content-type'),/^image\/(jpeg|png)/)
    assert(read('experiments/story/people/'+file).equals(Buffer.from(await res.arrayBuffer())))
  }
  assert.equal($('.closingLinks a:nth-child(2)').href,'https://github.com/career-ops-hq/career-ops#builders')
  $('#panel').close()
  const roles=js('roleChoices')
  assert(roles.length>20&&roles.every(role=>role.total>=500&&role.markets>=10))
  js('goToChapter(1)')
  await wait(()=>js('currentChapter===1'),'profession chapter')
  assert.equal($('.moreRoles').textContent,'More roles')
  for(const chip of d.querySelectorAll('.roleStrip button')){
    assert(chip.querySelector('svg[aria-hidden=true] path'))
    assert(chip.getAttribute('aria-label').includes(chip.dataset.field))
  }
  $('.moreRoles').click()
  assert.equal(d.querySelectorAll('.professionRow').length,roles.length)
  const icons=[...d.querySelectorAll('.professionList h3 svg path')].map(p=>p.getAttribute('d'))
  assert.equal(new Set(icons).size,js('professionGroups.length'))
  const field=$('.professionField')
  field.value='Education & people'
  field.dispatchEvent(new w.Event('change'))
  assert.equal(d.querySelectorAll('.professionList h3').length,1)
  const teacher=[...d.querySelectorAll('.professionRow')].find(row=>row.textContent.startsWith('Teacher'))
  teacher.click()
  await wait(()=>!$('#panel').open&&js("storyModel.global.q==='Teacher'"),'profession selection')
  assert.equal(js('storyModel.world.total'),roles.find(row=>row.title==='Teacher').total)
  js('Object.defineProperty(motion,"matches",{value:false});toggle(false)')
  const lon=()=>js('atlas.snapshot().x')
  const tick=()=>new Promise(resolve=>w.requestAnimationFrame(resolve))
  const scroll=async pos=>{
    const i=Math.floor(pos),a=js('anchors')
    w.scrollTo(0,a[i]+(a[i+1]-a[i])*(pos-i))
    await tick();await tick()
  }
  // Measure the direction on screen. Checking the angle alone would
  // miss a camera pan or a shrinking radius that pulls the pin backwards.
  function checkSharingTurn(){
    const atlas=js('atlas'),projection=js('globeProjection')
    const duration=js('sharingLiftMs')/1000
    const frames=120
    const sample=(t,lat=41)=>{
      const spark=2.12+.68*t
      const pose={x:179,y:lat,z:1}
      const frame=atlas.compose(0,5,spark,5)
      atlas.opening.compose(pose,5,frame,spark)
      return {angle:pose.x,x:projection(pose.x,pose.y,frame.radius,frame.x,frame.y).at(179,lat)[0]}
    }
    for(const lat of [0,41,-65]){
      const path=Array.from({length:frames+1},(_,i)=>sample(i/frames,lat))
      const steps=path.slice(1).map((p,i)=>path[i].x-p.x)
      assert(steps.every(dx=>dx>0),'The sharing orbit must not reverse at '+lat+'°')
      const lastSpeed=(path.at(-1).angle-path.at(-2).angle)*frames/duration
      assert(Math.abs(lastSpeed-1.5)<.1,'Join the idle orbit at its own speed')
      console.log('Sharing turn',width,lat,'travel',Math.round(path[0].x-path.at(-1).x),'end speed',lastSpeed.toFixed(2))
    }
    const start=sample(0),end=sample(1)
    atlas.advanceOrbit(1/30)
    assert(sample(1).x<end.x,'Continue in the same direction after the reveal')
    atlas.advanceOrbit(61)
    atlas.opening.compose({x:0,y:0,z:1},4,{},0)
    assert.deepEqual(sample(0),start,'Return to the searcher on replay')
    assert.deepEqual(sample(1),end,'A previous visit must not spin the next reveal')
  }
  // Stop partway through each approach, including the opening light wave.
  // An equality check against the exact anchor used to freeze these poses.
  // Sample both sides of chapter boundaries. A discontinuity in camera angle or
  // illumination is easiest to see during a slow manual scroll.
  for(const chapter of [0,.5,.89,1,1.08,3.91,4,4.14,5,5.17]){
    if(chapter===5){
      checkSharingTurn()
      js('sparkStart=performance.now()-sharingDurationMs-20')
    }
    await scroll(chapter)
    const inFlight=d.body.classList.contains('closingCut')
    const visibleLon=()=>inFlight?longitude:lon()
    const base=canvases.get(inFlight?flight:$('.planet>.scenery'))
    const before=base.toBuffer('image/png')
    // PNG encoding can block the test thread longer than the interval
    // between paints. Time the turn between two actual frame callbacks.
    const start=await tick(),from=visibleLon()
    let end
    do{end=await tick()}while(end-start<320)
    const speed=(visibleLon()-from)*1000/(end-start)
    console.log('Rotation',width,chapter,speed.toFixed(2))
    assert(speed>.8&&speed<2.1,'Gentle drift at '+chapter)
    assert(!before.equals(base.toBuffer('image/png')),'Visible rotation at '+chapter)
  }
  const state=name=>Number(scene.style.getPropertyValue('--'+name))
  // The closing line fades in at its resting size and position.
  const echoBox=()=>{
    const style=w.getComputedStyle($('#close .echo'))
    return [style.transform,style.translate,style.scale,style.fontSize,style.margin,style.color,style.textShadow]
  }
  const restingEcho=echoBox()
  // Compare the actual projected lights before and during the dissolve.
  // A second paint style must not turn on while the camera is stationary.
  const source=canvases.get($('.planet>.scenery'))
  const sample=(canvas,y,h)=>canvas.getContext('2d').getImageData(0,y,width,h).data
  const top=desktop?0:56,span=desktop?height:241
  await scroll(5.055)
  const still=sample(source,top,span)
  await scroll(5.115)
  const shot=sample(canvases.get(flight),top,span)
  let delta=0,energy=0
  for(let i=0;i<shot.length;i+=4){
    delta+=Math.abs(shot[i]-still[i])
    energy+=still[i]
  }
  console.log('Departure difference',width,delta/energy)
  assert(energy>0&&delta/energy<.14,'Preserve globe lighting during handoff')
  const moves=[]
  for(let i=12;i<=98;i+=2){
    await scroll(5+i/100)
    moves.push(progress)
    if(state('echo')>0)assert.deepEqual(echoBox(),restingEcho,'Keep the closing line still')
    if(i===14)stagePaints=0
  }
  assert.equal(stagePaints,0,'The hidden globe should do no drawing')
  const steps=moves.slice(1).map((t,i)=>t-moves[i])
  assert(steps.every(step=>step>0&&step<.031),'Continuous camera trajectory')
  assert(moves.at(-1)>.995&&moves[1]<.005)
  console.log('Manual steps, peak, hidden paints',steps.length,Math.max(...steps),stagePaints)
  await scroll(5.48)
  const before=longitude
  await delay(240)
  assert(longitude>before&&longitude-before<.8,'No freeze between wheel notches')
  await scroll(5.42)
  assert(Math.abs(progress-moves[15])<.0001,'Reverse follows the same camera path')
  if(process.env.SHOTS){
    const sw=desktop?480:215,sh=Math.round(sw*height/width)
    const strip=createCanvas(sw*3,sh*2),ctx=strip.getContext('2d')
    ctx.fillStyle='#090807';ctx.fillRect(0,0,strip.width,strip.height)
    for(const [index,p] of [.115,.28,.44,.60,.76,.98].entries()){
      await scroll(5+p)
      ctx.drawImage(canvases.get(flight),index%3*sw,Math.floor(index/3)*sh,sw,sh)
    }
    write(out+'flight-'+width+'.png',strip.toBuffer('image/png'))
  }
  await scroll(5.53)
  assert(d.body.classList.contains('closingPass')&&state('echo')>.9&&state('title')===0)
  assert.equal(scene.inert,true)
  const surface=canvases.get(flight)
  const first=surface.toBuffer('image/png')
  await scroll(5.72)
  // Holding a partial scroll must finish the timed sequence. A browser
  // can take longer to paint than our synthetic test scroll.
  await wait(()=>state('title')===1,'The closing headline must finish')
  assert.equal(state('action'),0)
  assert(!first.equals(surface.toBuffer('image/png')))
  if(process.env.SHOTS)write(out+'horizon-'+width+'.png',surface.toBuffer('image/png'))
  await scroll(5.8)
  await wait(()=>state('links')===1,'The closing links must finish')
  assert(state('action')===1&&state('links')===1&&!scene.inert,
    'The readable final headline must include the actions even on a partial scroll')
  assert(!scene.querySelector('.closingLinks').inert)
  await scroll(5.91)
  assert(state('action')===1&&!scene.inert&&state('landed')>0)
  await scroll(5.53)
  assert.equal(state('action'),0)
  // WebKit can stop a fractional pixel short of scrollTo's target.
  w.scrollTo(0,js('anchors[lastChapter]')-.984375)
  await tick();await tick()
  assert(!d.body.classList.contains('closingPass')&&!scene.inert)
  await scroll(6)
  assert(!d.body.classList.contains('closingPass')&&!scene.inert)
  assert(flight.width>0&&canvases.get(flight)===surface,'Keep the same visible surface after landing')
  assert.deepEqual(echoBox(),restingEcho,'The line must retain its light at rest')
  // Render the last moving pose and the first resting pose at identical
  // longitude and clock time. Compare all channels, including the halo.
  const testCanvas=flight.cloneNode(false)
  const closing=renderer(testCanvas,width,sky.clientHeight,height)
  const layer=canvases.get(testCanvas)
  const pixels=()=>layer.getContext('2d').getImageData(0,0,layer.width,layer.height).data
  const pose={x:width*.7,y:height*.45,radius:width*.32,lat:9,lon:123,move:1-1e-10}
  closing(5,118.5,pose)
  const approach=pixels()
  closing(5,118.5)
  const landed=pixels()
  let deltaLight=0,light=0
  for(let i=0;i<landed.length;i++){
    deltaLight+=Math.abs(landed[i]-approach[i])
    if(i%4!==3)light+=landed[i]
  }
  console.log('Final light change',width,deltaLight/light)
  assert(light>0&&deltaLight/light<.001,'Visible lighting cut at the resting horizon')
  closing(5,118.5,{...pose,move:1})
  assert(pixels().every((value,i)=>value===landed[i]),'Identical pose must retain identical colour')
  await scroll(5.71)
  assert.deepEqual(echoBox(),restingEcho,'Keep the line still on reversal')
  js('toggle(true)')
  await tick();await tick()
  assert(!d.body.classList.contains('closingPass'))
  assert.deepEqual(errors,[])
  console.log('Roles, rotation, horizon, copy, reverse and pause passed',width)
}
// The story blits a high-resolution texture per country. Exercise a real
// pointer hit on that texture, independently of the classic text renderer.
async function checkCountrySurface(){
  const globe=$('#globeCanvas'),g=globe.getContext('2d')
  const clear=g.clearRect.bind(g),draw=g.drawImage.bind(g),fill=g.fill.bind(g)
  let boxes=[],tinted=false
  g.save()
  g.fillStyle='#ffae4436'
  const color=g.fillStyle
  g.restore()
  g.clearRect=(...args)=>{boxes=[];tinted=false;clear(...args)}
  g.drawImage=(img,...args)=>{
    if(args.length===4&&args[2]>50&&args[3]<100)boxes.push(args)
    draw(img,...args)
  }
  g.fill=(...args)=>{if(g.fillStyle===color)tinted=true;return fill(...args)}
  js('atlas.pause(true);atlas.pose({x:-85,y:32,z:1})')
  await wait(()=>boxes.length,'country textures')
  const initial=boxes
  const [x,y,w,h]=initial.reduce((best,next)=>best[2]>next[2]?best:next)
  const scale=globe.width/globe.clientWidth
  assert(!tinted)
  globe.onpointermove({isPrimary:true,offsetX:(x+w/2)/scale,offsetY:(y+h/2)/scale})
  await wait(()=>tinted,'surface under story label')
  assert.deepEqual(boxes,initial,'country highlight must not change label placement')
  if(process.env.SHOTS){
    const base=canvases.get($('.planet>.scenery')),ink=canvases.get(globe)
    const frame=createCanvas(ink.width,ink.height)
    const ctx=frame.getContext('2d')
    ctx.fillStyle='#090807';ctx.fillRect(0,0,frame.width,frame.height)
    ctx.drawImage(base,0,0,frame.width,frame.height)
    ctx.drawImage(ink,0,0)
    write(out+'country-ink.png',frame.toBuffer('image/png'))
  }
  globe.onpointerleave()
  await wait(()=>!tinted,'clear country surface')
  assert.deepEqual(errors,[])
  console.log('Story country hover passed with',initial.length,'stable labels')
}
try{
  for(const script of d.querySelectorAll('script[src]'))js(review?read('.qa/proposal/'+script.getAttribute('src'),'utf8'):await (await w.fetch(script.src)).text())
  w.dispatchEvent(new w.Event('DOMContentLoaded'))
  await wait(()=>js('storyModel&&currentChapter==='+(startID==='open'?6:direct?sections.indexOf(startID):0)),'startup')
  await delay(120)
  assert.equal(!!$('.sceneRate'),meter)
  if(process.env.SELECTION_CHECK){
    await (await import('../launch/shortlist.mjs')).checkShortlist({w,d,$,js,wait,layout,desktop,canvases,out,errors})
  }else if(process.env.CAMERA_CHECK){
    await (await import('./camera-check.mjs')).checkCamera({w,$,js,wait,desktop,media,errors})
  }else if(process.env.USAGE_CHECK){
    assert(serve,'Inspect the search transport in process only')
    assert($('#searchPrivacy .insightsChoice input'))
    await js("explore({...empty(),q:'Data engineer',scope:'title',country:'ES',city:'3117735'},'jobs',true)")
    await wait(()=>!!$('#items .result'),'results')
    $('#items .result').click()
    await wait(()=>$('#panel').open,'open posting')
    $('#dismiss').click()
    await js("load({...empty(),q:'NeverStoreThisValue',country:'ES'},true,{tab:'jobs',personal:true})")
    assert.equal(js('last.matches'),0)
    const box=$('#method .insightsChoice input')
    box.click()
    assert($('#searchPrivacy .insightsChoice input').checked)
    await js("load({...empty(),q:'OptedOutQuery'},true,{tab:'jobs',personal:true})")
    assert(usageCalls.some(c=>!c.marker&&c.q==='OptedOutQuery'))
    $('#searchPrivacy .insightsChoice input').click()
    await js("mapData({q:'AutomaticRead',count:1})")
    assert(usageCalls.some(c=>!c.marker&&c.q==='AutomaticRead'))
    assert.deepEqual(usageCalls.filter(c=>c.marker).map(c=>c.q),['Data engineer','NeverStoreThisValue'])
    assert.deepEqual(errors,[])
    console.log('Search transport and privacy choices passed')
  }
  else if(process.env.COUNTRY_INK)await checkCountrySurface()
  else if(process.env.EXCHANGE)await (await import('./sharing-check.mjs')).checkExchange({w,$,js,wait,desktop,canvases,out,errors})
  else if(process.env.RETRY)await (await import('../entities/check.mjs')).checkRetry({w,$,js,wait,origin,errors})
  else if(process.env.PULSE)await checkSharePulse()
  else if(process.env.FINALE)await checkFinale()
  else if(process.env.ORBIT_GRID){
    await (await import('./orbit-check.mjs')).checkGrid({w,d,$,js,layout,measureOpening,sizes})
  }else if(process.env.ORBIT){
    await (await import('./orbit-check.mjs')).checkOpening({w,d,$,js,wait,layout,errors,desktop,canvases,out})
  }else if(review){
    assert(js('full.countries.length>0'))
    for(let i=1;i<sections.length;i++){
      $('#storyNext').click()
      await wait(()=>js('currentChapter')===i,sections[i])
      if(i===2)await wait(()=>!$('.regional').hidden,'local city')
      if(i===3)assert.equal(d.querySelectorAll('.matchRow').length,3)
      if(i===4)await wait(()=>!$('.agentOrbits').hidden,'agent orbits')
    }
    assert.deepEqual(errors,[])
    console.log('Offline story, city, jobs and agents passed')
  }else if(process.env.ENTITIES)await (await import('../entities/check.mjs')).checkEntities({w,d,$,js,wait,origin,request,layout,errors})
  else if(process.env.COMPANY_ICONS)await checkCompanyIcons()
  else if(process.env.PROVINCES)await (await import('./subdivision-check.mjs')).checkSubdivisions({
    w,d,$,js,wait,desktop,canvases,out,errors,resize:value=>{areaSize=value}
  })
  else if(areaTest)await checkVicinity()
  else if(process.env.RETURN)await checkStoryReturn()
  else if(process.env.ROUTES)await checkRouteMotion()
  else if(replay){
    if(startID!=='opportunity')js('goToChapter(1)')
    await replayScroll()
  }else await checkScreens()
}finally{w.close()}

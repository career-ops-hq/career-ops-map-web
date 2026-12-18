// Run the actual search controller with a small DOM and static shard fixture.
// No browser, catalogue or search service is needed for these keyboard paths.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import model from './model.js'

const source=readFileSync(new URL('./search.js',import.meta.url),'utf8')
class Element extends EventTarget{
  constructor(tag,text='',classes=''){
    super();this.tag=tag;this.textContent=text;this.children=[];this.dataset={};this.attrs={};this.value='';this.scrollTop=0
    const set=new Set(classes.split(' ').filter(Boolean))
    this.classList={add:c=>set.add(c),remove:c=>set.delete(c),contains:c=>set.has(c),
      toggle:(c,on=!set.has(c))=>on?set.add(c):set.delete(c)}
  }
  append(...items){
    for(const item of items){
      if(item.tag==='fragment')this.append(...item.children)
      else{item.parentNode=this;this.children.push(item)}
    }
  }
  replaceChildren(...items){this.children=[];this.append(...items)}
  get lastChild(){return this.children.at(-1)}
  before(item){item.parentNode=this.parentNode;this.parentNode.children.splice(this.parentNode.children.indexOf(this),0,item)}
  setAttribute(k,v){this.attrs[k]=String(v)}
  getAttribute(k){return this.attrs[k]??null}
  removeAttribute(k){delete this.attrs[k]}
  querySelector(selector){return this.all(selector)[0]??null}
  all(selector){
    const matches=e=>selector[0]==='.'?e.classList.contains(selector.slice(1)):selector[0]==='#'?e.id===selector.slice(1):e.tag===selector
    return this.children.flatMap(e=>[...(matches(e)?[e]:[]),...e.all(selector)])
  }
  // Match a browser edit, including the composition state and the timing
  // used to delay remote previews while the user is still typing.
  typeText(value){
    this.value=value
    this.oninput(Object.assign(new Event('input'),{isComposing:false,inputType:'insertText'}))
  }
  focus(){} select(){}
  getBoundingClientRect(){return {top:0,bottom:0}}
  get text(){return this.textContent+this.children.map(e=>e.text).join(' ')}
}
const node=(...args)=>new Element(...args)
const rows=[{type:'city',name:'Valdemoro',value:'2',cc:'ES',region:'Madrid',originOnly:true,commute:true,drive:'30'},
  {type:'city',name:'Madrid',value:'1',cc:'ES',region:'Madrid',commute:true,n:99},
  {type:'city',name:'Alcorcón',value:'3',cc:'ES',region:'Madrid',originOnly:true,radius:'50'},
  {type:'role',name:'Data engineer'}]

function controller({state={},city,withOrigins=true}={}){
  const elements=new Map(),requests=[],applied=[],native=[]
  const $=selector=>{
    if(!elements.has(selector))elements.set(selector,node('div'))
    return elements.get(selector)
  }
  for(const name of ['#heroForm','#roleForm','#find']){
    const form=$(name);form.id=name.slice(1);form.append(node('input'))
    form.onsubmit=()=>native.push(name)
  }
  const field=$('#find').children[0],roleEntry=$('#roleForm').children[0]
  const dialog=node('dialog'),contents=node('div'),app=node('div')
  dialog.open=false;dialog.close=()=>{dialog.open=false;dialog.dispatchEvent(new Event('close'))}
  const full={matches:99,total:99,countries:[],places:[],local:{places:[]},cards:[]}
  const dictionary=withOrigins?rows:rows.filter(e=>!e.originOnly).map(e=>({...e,commute:undefined}))
  const groups={}
  for(const e of dictionary)for(const term of model.index(e).terms){
    const k=model.shard(term);(groups[k]??=[]).push(e)
  }
  const atlas={opening:false,highlight(){},flat:()=>true}
  const context={EntitySearch:model,node,$,field,roleEntry,roleLabel:'',dialog,contents,app,full,last:{...full,city},state,
    entityIndex:'manifest',readJSON:async file=>file==='manifest'?{seed:[],groups:Object.fromEntries(Object.keys(groups).map(k=>[k,k]))}:groups[file],
    sharedRead:(_key,signal,load)=>load(signal??new AbortController().signal),
    mapData:async params=>{requests.push(params);return full},
    explore:params=>{applied.push(params)},empty:()=>({}),selected:()=>false,pending:null,
    reviewForEvaluation:null,device:{saved:[]},countryName:()=> 'Spain',jobCountText:n=>n+' jobs',fmt:String,
    hasFlag:()=>false,mapConfig:withOrigins?{terrain:{departures:true}}:{},atlas,regional:{},visibleMap:()=>atlas,cityControls:{vicinity:true},
    activeCompany:null,orgCache:new Map(),storyModel:null,window:new EventTarget(),document:{createElementNS:(_ns,tag)=>node(tag),createDocumentFragment:()=>node('fragment')},
    action:(label,run,cls)=>Object.assign(node('button',label,cls),{onclick:run}),
    panel:()=>{dialog.open=true;contents.replaceChildren(Object.assign(node('h2'),{id:'panelTitle'}))},
    trackSearchViewport:()=>()=>{},metric:()=>{},searchId:JSON.stringify,
    AbortController,setTimeout,clearTimeout}
  runInNewContext(source,context)
  return {dialog,contents,requests,applied,native,field,hero:$('#heroForm'),app}
}

test('native Enter before debounce confirms standalone and explicit journeys without count requests',async()=>{
  for(const [text,city,drive] of [['Valdemoro','2','30'],['ingeniero de datos a 45 minutos en coche desde Valdemoro','2','45'],
    ['data engineer within a 45 minute drive of Madrid','1','45']]){
    const ui=controller()
    ui.hero.children[0].value=text
    await ui.hero.onsubmit({preventDefault(){}})
    assert.equal(ui.dialog.open,true)
    assert.equal(ui.applied.length,0)
    assert.equal(ui.requests.length,0)
    const plan=ui.contents.querySelector('.entityPlan')
    assert.match(plan.text,new RegExp('Within '+drive+' min by car from'))
    assert.match(plan.text,city==='2'?/Starting point · jobs nearby/:/Starting point/)
    assert.equal(plan.querySelector('.entityPlanCount').textContent,'')
    assert.equal(plan.getAttribute('aria-selected'),'true')
    assert.ok(ui.contents.querySelector('.keywordChoice'))
    plan.onclick()
    assert.equal(ui.applied[0].city,city)
    assert.equal(ui.applied[0].drive,drive)
    assert.equal(ui.applied[0].radius,undefined)
  }
})

test('origin without a driving layer uses its distance budget; ordinary native search is preserved',async()=>{
  const ui=controller()
  ui.hero.children[0].value='Alcorcon'
  await ui.hero.onsubmit({preventDefault(){}})
  const plan=ui.contents.querySelector('.entityPlan')
  assert.match(plan.text,/Within 50 km of Alcorcón/)
  plan.onclick()
  assert.equal(ui.applied[0].radius,'50')
  assert.equal(ui.applied[0].drive,undefined)
  const ordinary=controller({withOrigins:false})
  ordinary.hero.children[0].value='Madrid'
  await ordinary.hero.onsubmit({preventDefault(){}})
  assert.deepEqual(ordinary.native,['#heroForm'])
  assert.equal(ordinary.dialog.open,false)
})

test('prefix suggestions and restored journey chips preserve budgets without centre counts',async()=>{
  const ui=controller({state:{employer:'Example'},city:undefined})
  ui.field.dispatchEvent(new Event('editfilters'))
  const input=ui.contents.querySelector('.entityInput')
  input.typeText('Vald')
  await new Promise(setImmediate)
  const suggestion=ui.contents.all('.entityOption').find(row=>row.text.includes('Within 30 min by car from Valdemoro'))
  assert.ok(suggestion)
  assert.match(suggestion.text,/Starting point · jobs nearby/)
  assert.equal(suggestion.querySelector('.entityNumber'),null)
  // Let the normal keyword preview finish; it must not count every
  // supplemental centre in the unqualified prefix menu.
  await new Promise(resolve=>setTimeout(resolve,380))
  assert.ok(ui.requests.every(p=>!p.count))
  ui.dialog.close()
  const restored=controller({state:{city:'2',country:'ES',drive:'45'},city:{name:'Valdemoro',originOnly:true}})
  restored.field.dispatchEvent(new Event('editfilters'))
  assert.match(restored.contents.querySelector('.entityChip').text,/From Valdemoro · 45 min by car/)
  assert.equal(restored.requests[0].drive,'45')
  assert.equal(restored.requests[0].radius,undefined)
  restored.dialog.close()
})

test('journey proposals retain confirmed filters and offer the full keyword route',async()=>{
  const ui=controller({state:{employer:'Example'}})
  ui.field.dispatchEvent(new Event('editfilters'))
  const input=ui.contents.querySelector('.entityInput')
  input.typeText('data engineer within a 45 minute drive of Madrid')
  // Submit via the footer before either the debounce or shards resolve.
  await ui.contents.querySelector('.entitySubmit').onclick()
  assert.ok(ui.contents.querySelector('.entityPlan'))
  ui.contents.querySelector('.entityPlan').onclick()
  assert.equal(ui.applied[0].employer,'Example')
  assert.equal(ui.applied[0].drive,'45')
  const literal=controller()
  literal.hero.children[0].value='Valdemoro'
  await literal.hero.onsubmit({preventDefault(){}})
  await literal.contents.querySelector('.keywordChoice').onclick()
  assert.equal(literal.applied[0].q,'Valdemoro')
  assert.equal(literal.applied[0].city,undefined)
  const unsupported=controller({withOrigins:false})
  unsupported.hero.children[0].value='within 45 minutes of Madrid'
  await unsupported.hero.onsubmit({preventDefault(){}})
  assert.equal(unsupported.applied[0].q,'within 45 minutes of Madrid')
  assert.equal(unsupported.applied[0].drive,undefined)
})

test('an approximate area needs a choice and names the included centre before the search',async()=>{
  for(const withOrigins of [false,true]){
    const ui=controller({withOrigins})
    const words='ingeniero de datos en las afueras de Madrid'
    ui.hero.children[0].value=words
    await ui.hero.onsubmit({preventDefault(){}})
    assert.equal(ui.dialog.open,true)
    assert.equal(ui.applied.length,0)
    assert(ui.requests.every(p=>!p.q),'Only proposed filters may be counted automatically')
    const plan=ui.contents.querySelector('.entityPlan')
    assert.match(plan.text,/Madrid \+25 km/)
    assert.equal(plan.getAttribute('aria-describedby'),'entityLimits')
    assert.match(ui.contents.querySelector('.entityLimit').text,/25 km radius includes the city centre/)
    assert.ok(ui.contents.querySelector('.keywordChoice'))
    plan.onclick()
    assert.equal(ui.applied[0].city,'1')
    assert.equal(ui.applied[0].radius,'25')
    assert.equal(ui.applied[0].drive,undefined)
    assert.equal(ui.applied[0].entities,'[["role","Data engineer"]]')
  }
})

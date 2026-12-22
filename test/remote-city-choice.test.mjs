import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
import model from '../experiments/entities/model.js'

const source=readFileSync(new URL('../experiments/entities/search.js',import.meta.url),'utf8')
const countries={ES:'Spain',US:'United States',CO:'Colombia',GB:'United Kingdom'}
const seed=[
  ...Object.entries(countries).map(([cc,name])=>({type:'country',cc,name,value:cc,aliases:[cc]})),
  {type:'skill',name:'Python'},{type:'role',name:'Data engineer'},{type:'role',name:'Nurse'}
]
const cities=[
  {type:'city',value:'1',name:'Madrid',cc:'ES',region:'Madrid',n:10},
  {type:'city',value:'2',name:'Madrid',cc:'US',region:'Iowa',n:5},
  {type:'city',value:'3',name:'Madrid',cc:'CO',region:'Cundinamarca',n:3},
  {type:'city',value:'4',name:'London',cc:'GB',region:'England',n:7}
]
const shards={}
for(const row of [...seed,...cities]){
  for(const key of new Set(model.index(row).terms.map(model.shard)))(shards[key]??=[]).push(row)
}
const groups=Object.fromEntries(Object.keys(shards).map(key=>[key,key]))

async function search(t,value,{regions={ES:'Madrid',US:'Iowa',CO:'Cundinamarca'},count=()=>5}={}){
  // Exercise the real interpretations with either version of the optional metadata.
  const EntitySearch={...model,interpretations(...args){
    return model.interpretations(...args).map(plan=>plan.map(e=>{
      if(e.type!=='from'||!e.review?.city)return e
      const review={...e.review}
      if(regions[e.cc])review.region=regions[e.cc]
      else delete review.region
      return {...e,review}
    }))
  }}
  const w=new JSDOM('<div id="app"><form id="heroForm"><input></form><button id="heroOptions"></button>'+
    '<form id="roleForm"><input></form><form id="find"><input></form></div><dialog><main></main></dialog>',
    {url:'https://map.test/map',runScripts:'outside-only'}).window
  t.after(()=>w.close())
  const $=s=>w.document.querySelector(s)
  const node=(tag,text='',cls='')=>Object.assign(w.document.createElement(tag),{textContent:text,className:cls})
  const dialog=$('dialog'),contents=$('main'),atlas={highlight(){},flat:()=>true}
  const full={matches:5,total:5,cards:[],places:[],local:{places:[]},countries:[]}
  const opened=[],requests=[],events=[]
  dialog.close=()=>{dialog.open=false;dialog.dispatchEvent(new w.Event('close'))}
  Object.assign(w,{$,EntitySearch,node,dialog,contents,full,state:{},atlas,last:full,app:$('#app'),
    field:$('#find input'),roleEntry:$('#roleForm input'),roleLabel:'',storyModel:null,
    mapConfig:{version:'v'},activeCompany:null,orgCache:new Map(),reviewForEvaluation:null,pending:null,
    entityIndex:'manifest',readJSON:async file=>file==='manifest'?{seed,groups}:shards[file],
    sharedRead:(_key,signal,load)=>load(signal??new w.AbortController().signal),
    visibleMap:()=>atlas,regional:{},cityControls:{},selected:()=>false,trackSearchViewport:()=>()=>{},
    hasFlag:()=>false,device:{saved:[]},fmt:String,countryName:cc=>countries[cc],jobCountText:n=>n+' jobs',
    controlIcon:()=>node('i'),empty:()=>({}),explore:q=>opened.push({...q}),
    action:(s,onclick,cls)=>Object.assign(node('button',s,cls),{onclick,type:'button'}),
    panel:title=>{dialog.open=true;contents.replaceChildren(Object.assign(node('h2',title),{id:'panelTitle'}))},
    searchId:JSON.stringify,metric:(...args)=>events.push(args),
    mapData:async q=>{requests.push({...q});return {...full,matches:count(q)}}})
  w.eval(source)
  $('#heroOptions').click()
  const input=$('.entityInput')
  const key=name=>input.dispatchEvent(new w.KeyboardEvent('keydown',{key:name,cancelable:true}))
  input.value=value
  input.dispatchEvent(new w.InputEvent('input',{inputType:'insertText'}))
  key('Enter')
  await flush()
  const rows=[...w.document.querySelectorAll('.entityPlan')]
  return {$,key,input,rows,opened,requests,events}
}

test('Enter explains each remote country before applying only the confirmed country',async t=>{
  const {$,key,input,rows,opened,requests,events}=await search(t,'remoto desde Madrid')
  assert.deepEqual(opened,[])
  assert.deepEqual(rows.map(row=>row.querySelector('bdi').textContent),
    ['Remote from Spain','Remote from United States','Remote from Colombia'])
  const origins=['Madrid','Madrid, Iowa','Madrid, Cundinamarca']
  assert.deepEqual(rows.map(row=>row.querySelector('small').textContent),origins)
  for(const [i,row] of rows.entries()){
    assert.ok(row.getAttribute('aria-label').includes(origins[i]))
    assert.equal(row.getAttribute('aria-describedby'),'entityLimits')
  }
  assert.match($('#entityLimits').textContent,/by country of residence.*Check remote eligibility in each posting/)
  assert.equal(input.getAttribute('aria-activedescendant'),rows[0].id)
  key('ArrowDown')
  assert.equal(rows[1].getAttribute('aria-selected'),'true')
  key('Enter')
  assert.deepEqual(opened,[{from:'US'}])
  assert.deepEqual(events,[['interpretation_selected']])
  assert.doesNotMatch(JSON.stringify(requests),/Iowa|Cundinamarca/)
})

test('the job location stays separate when both cities carry review details',async t=>{
  const {$,rows,opened}=await search(t,'Data engineer near London remote from Madrid, US')
  assert.equal(rows.length,1)
  assert.match(rows[0].textContent,/Data engineer.*London.*Remote from United States/)
  assert.match(rows[0].querySelector('small').textContent,/Work from Madrid, Iowa.*Jobs in England, United Kingdom/)
  assert.match($('#entityLimits').textContent,/25 km.*by country of residence.*remote eligibility/)
  rows[0].click()
  assert.deepEqual(opened,[{country:'GB',city:'4',radius:'25',from:'US',entities:'[["role","Data engineer"]]'}])
})

test('a translated job title keeps the remote city and country advice after zero matches',async t=>{
  const {$,rows,opened}=await search(t,'Nurse in Spain remote from Madrid, US',{
    count:q=>q.entities?.includes('Enfermera')?3:0
  })
  assert.deepEqual(opened,[])
  assert.equal(rows.length,2)
  assert.match(rows[0].textContent,/Enfermera or Enfermero.*Remote from United States.*Madrid, Iowa/)
  assert.match($('#entityLimits')?.textContent||'',/by country.*remote eligibility/)
})

test('remote origin accompanies both preference choices and the shared posting advice',async t=>{
  const {$,key,rows,requests,opened}=await search(t,'Data engineer remote from Madrid, US for European companies, preferably with Python')
  assert.equal(rows.length,2)
  assert.match(rows[0].textContent,/Madrid, Iowa.*Python optional/)
  assert.match(rows[1].textContent,/Python in title.*Madrid, Iowa.*Require a title mention/)
  assert.match($('#entityLimits').textContent,/by country.*remote eligibility.*Europe.*Python.*each posting/)
  assert.doesNotMatch(JSON.stringify(requests),/Madrid|Iowa|European/)
  key('Enter')
  assert.deepEqual(opened,[{from:'US',entities:'[["role","Data engineer"]]'}])
})

test('city-only reviews still show the origin and allow a literal search',async t=>{
  const value='ingeniera de datos en remoto desde Madrid'
  const {$,rows,opened}=await search(t,value,{regions:{}})
  assert.deepEqual(rows.map(row=>row.querySelector('small').textContent),['Madrid','Madrid','Madrid'])
  $('.keywordChoice').click()
  assert.deepEqual(opened,[{q:value}])
})

test('an explicit country does not acquire a city confirmation',async t=>{
  const {opened}=await search(t,'remote from Spain')
  assert.deepEqual(opened,[{from:'ES'}])
})

test('a reviewed country without a city retains its posting reminder',async t=>{
  const {$,rows}=await search(t,'I am a data engineer looking for remote work from Spain')
  assert.equal(rows.length,1)
  assert.equal(rows[0].querySelector('small').textContent,'Eligible location · check the posting')
  assert.equal($('#entityLimits'),null)
})

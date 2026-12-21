import {before,test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createCanvas} from '@napi-rs/canvas'
import {digest} from '../artifacts.mjs'
import {accentColor} from '../brand-palette.mjs'
import {boardId} from '../search-parts.mjs'
import {asSource} from '../intake/snapshot.mjs'
import {openInbox} from '../intake/store.mjs'
import {profileSlug} from '../intake/company-kit.mjs'

// Importing the live catalog opens the active edition. Substitute synthetic
// search results and a session worker, keeping the real kit, registries and
// JSON writer. Only the presenter needs the simulated worker's edition.
const catalog=new URL('../catalog.mjs',import.meta.url).href
const presenter=new URL('../intake/presentation.mjs',import.meta.url).href
let presentation
before(async()=>{
  const hooks=registerHooks({resolve(specifier,context,next){
    const target=next(specifier,context)
    const worker=context.parentURL===presenter&&['node:cluster','../map-edition.mjs'].includes(specifier)
    return target.url===catalog||worker?{url:import.meta.url,shortCircuit:true}:target
  }})
  try{presentation=await import(presenter)}
  finally{hooks.deregister()}
})
export const meta={built:'2026-03-01T10:00:00Z',version:'joined',total:5}
export const cityDB={slug:()=>false},identities=new Map(),orbitPostings=()=>[],titleReach=()=>0
const source=(name,domain,n)=>asSource({url:'https://'+domain+'/jobs',profile:{name,domain},cards:Array(n).fill({})})
const added=source('Ámber Studio','amber.example',3),blank=source('Plain Lab','plain.example',1)
const jobs=[[added,'Data Engineer',3],[added,'Data Engineer',null],[added,'Old role',366],[blank,'Analyst',0]]
export function search(params){
  const cards=jobs.flatMap(([org,title],i)=>boardId(org)===params.get('org')?[{id:i+2,company:org.name,title}]:[])
  return {meta,cards,total:cards.length,remote:1,unplaced:0,countries:[{code:'ES',name:'Spain',n:cards.length}]}
}
export function withPostingFacts(data){
  if(data.cards.length)data.cards[0].remote=true
  return data
}
export let isWorker=false
export const mapEdition=()=>edition(process.env.MAP_INTAKE_DIR)
function edition(directory){
  const brands=join(directory,'brands.sqlite')
  const supplement={catalog:join(directory,'jobs.sqlite'),brands:join(directory,'added.sqlite')}
  return {brands,supplement,manifest:{intake:{base:'reviewed',sources:[added,blank]}}}
}

function artwork(color){
  const canvas=createCanvas(80,80),ctx=canvas.getContext('2d')
  ctx.fillStyle=color
  ctx.fillRect(0,0,80,80)
  return canvas.toBuffer('image/webp')
}
function output(){
  const assets=new Map()
  function asset(name,content){
    const bytes=Buffer.from(content),path='/map-assets/'+digest(bytes)+'-'+name
    assets.set(path,bytes)
    return path
  }
  return {asset,assets}
}
function fixture(t){
  const directory=mkdtempSync(join(tmpdir(),'map-public-profiles-'))
  t.mock.property(process,'env',{MAP_CACHE_DIR:join(directory,'cache'),MAP_SITE_ORIGIN:'https://map.example'})
  t.after(()=>rmSync(directory,{recursive:true,force:true}))
  const selected=edition(directory),{brands,supplement}=selected
  const file=join(directory,'bundle.sqlite')
  const bundle=new DatabaseSync(file)
  bundle.prepare('ATTACH ? AS base').run(brands)
  bundle.prepare('ATTACH ? AS extra').run(supplement.brands)
  bundle.prepare('ATTACH ? AS jobs').run(supplement.catalog)
  bundle.exec(`CREATE TABLE resources(path TEXT PRIMARY KEY,bytes BLOB);
    CREATE TABLE base.companies(slug);
    CREATE TABLE base.logos(card INTEGER PRIMARY KEY,domain,identity);
    CREATE TABLE extra.logos(card INTEGER PRIMARY KEY,domain,identity);
    CREATE TABLE jobs.card(title);
    CREATE TABLE jobs.facts(day)`)
  for(const [i,[org,title,day]] of jobs.entries()){
    bundle.prepare('INSERT INTO extra.logos VALUES(?,?,NULL)').run(i+2,org.brandKey)
    bundle.prepare('INSERT INTO jobs.card(rowid,title) VALUES(?,?)').run(i+2,title)
    bundle.prepare('INSERT INTO jobs.facts(rowid,day) VALUES(?,?)').run(i+2,day)
  }
  const base=output(),domain='reviewed.example'
  const logo=base.asset('logo.webp',artwork('#224466'))
  const summary={id:'a'.repeat(20),name:'Zénith',slug:'zenith',logo,seo:true}
  const profile={...summary,version:'base',bio:'Reviewed copy.'}
  const data={meta:{version:'base',total:1},cards:[{id:1,title:'Designer',logo}]}
  const original=base.asset('company.json',JSON.stringify({profile,data}))
  const info={index:[{...summary,file:original}],redirects:[['prior','zenith']],
    brands:[[domain,{logo,employer:summary.name}]],domains:[[digest(domain),domain],['extra','other.example']]}
  bundle.prepare('INSERT INTO base.logos VALUES(1,?,?)').run(domain,summary.id)
  for(const [path,bytes] of base.assets)bundle.prepare('INSERT INTO resources VALUES(?,?)').run(path,bytes)
  bundle.close()
  const db=new DatabaseSync(file,{readOnly:true})
  t.after(()=>db.close())
  return {db,info,selected,directory}
}

test('reviewed profiles get the current metadata without changing the base or copying its images',t=>{
  const options=fixture(t),{info,selected}=options
  const original=structuredClone(info)
  const target=output()
  const reuse=presentation.publicPresentation({...options,selected:{brands:selected.brands,manifest:{}}})
  const {logos,companies}=reuse(target)
  assert.deepEqual(info,original)
  assert.deepEqual([...logos.brands],info.brands)
  assert.deepEqual([...logos.domains],info.domains)
  assert.deepEqual([...companies.redirects],info.redirects)
  const {profile,data,file}=companies.entries.get('zenith')
  assert.equal(profile.name,'Zénith')
  assert.equal(profile.version,meta.version)
  assert.equal(data.meta,meta)
  assert.equal(data.cards[0].title,'Designer')
  assert.notEqual(file,info.index[0].file)
  assert.equal(companies.index[0].file,file)
  assert.deepEqual(JSON.parse(target.assets.get(file)),{profile,data})
  assert.deepEqual([...target.assets.keys()],[file,companies.file])
  assert.equal(logos.decorate({cards:[{id:1}]}).cards[0].logo,profile.logo)
})

test('published profiles, search results and pins share static artwork without an inbox',t=>{
  const options=fixture(t),{info,directory}=options
  const original=structuredClone(info),store=openInbox(directory)
  const colors=['#114488','#228844'],tile=artwork(colors[0])
  store.saveKit(added,{colors,bio:'We design maps.',icon:{bytes:tile,source:'board'},
    mark:artwork(colors[1]),banner:artwork('#ee9900')})
  const {ticket}=store.submit('https://pending.example/','reviewed')
  store.close()
  const reuse=presentation.publicPresentation(options),target=output()
  const {logos,companies}=reuse(target)
  const repeat=output()
  reuse(repeat)
  assert.deepEqual(repeat.assets,target.assets)
  assert.deepEqual(info,original)
  rmSync(join(directory,'inbox.sqlite'))
  assert.equal(logos.addedIcons.size,2)
  const {assets,asset}=target
  const directoryRows=JSON.parse(assets.get(companies.file))
  assert.deepEqual(directoryRows.map(c=>c.name),[added.name,blank.name,'Zénith'])
  for(const org of [added,blank]){
    const id=boardId(org),slug=profileSlug(org.name,id)
    const {profile,data,file}=companies.entries.get(slug)
    const icon=logos.addedIcons.get(org.brandKey)
    assert.equal(profile.seo,false)
    assert.equal(profile.community,true)
    assert.equal(profile.version,meta.version)
    assert.equal(profile.path,'/map/company/'+slug)
    assert.equal(profile.logo,icon.logo)
    assert.equal(profile.accent,icon.brand.accent)
    const summary=companies.index.find(row=>row.id===id)
    assert.equal(summary.accent,profile.accent)
    const row=directoryRows.find(row=>row.id===id)
    assert.equal(row.file,file)
    assert.equal(row.logo,icon.logo)
    assert.equal(data.cards[0].remote,true)
    assert.deepEqual(JSON.parse(assets.get(file)),{profile,data})
    const makeCard=()=>({id:data.cards[0].id})
    const result=logos.decorate({cards:[makeCard()],job:makeCard(),featured:makeCard(),
      vicinity:{employers:[makeCard()],examples:[makeCard()]}},asset)
    for(const card of [...data.cards,...result.cards,result.job,result.featured,...result.vicinity.employers,...result.vicinity.examples]){
      assert.equal(card.org,id)
      assert.equal(card.logo,profile.logo)
      assert.deepEqual(card.brand,icon.brand)
    }
    if(org===added){
      assert.equal(profile.logo,'/map-assets/'+digest(tile)+'-logo.webp')
      assert.deepEqual(profile.colors,colors)
      assert.equal(profile.accent,accentColor(colors))
      assert.equal(profile.bio,'We design maps.')
      assert.deepEqual(profile.roles,[{title:'Data Engineer',n:2}])
      assert.deepEqual([profile.old,profile.dated],[1,2])
      assert.deepEqual(assets.get(icon.logo),tile)
      assert.ok(assets.has(profile.banner)&&assets.has(icon.brand.mark))
    }else{
      assert.match(icon.logo,/-initials\.webp$/)
      assert.ok(assets.has(icon.logo))
    }
  }
  assert.equal(assets.has(info.index[0].logo),false)
  for(const [path,bytes] of assets){
    assert.ok(path.startsWith('/map-assets/'+digest(bytes)+'-'))
    if(path.endsWith('.json')){
      assert.doesNotMatch(bytes.toString(),/\/map\/intake\/|inbox\.sqlite|board:|brandKey|pending\.example|ticket/)
      assert.ok(!bytes.includes(ticket))
    }
  }
})

test('only a private worker retains the inbox icon across a session restart',t=>{
  const options=fixture(t),{selected,directory}=options
  const store=openInbox(directory)
  const bytes=artwork('#334455')
  const key=store.saveBrand(added.brandKey,{bytes,source:'board'})
  store.close()
  const slug=profileSlug(added.name,boardId(added))
  const published=presentation.publicPresentation(options)(output()).companies.entries.get(slug)
  const guarded=()=>assert.throws(()=>presentation.sessionPresentation(),/private company session/)
  const origin=process.env.MAP_SITE_ORIGIN
  delete process.env.MAP_SITE_ORIGIN
  process.env.MAP_INTAKE_SESSION=process.env.MAP_INTAKE_DIR=directory
  guarded()
  isWorker=true
  t.after(()=>{isWorker=false})
  delete process.env.MAP_INTAKE_SESSION
  guarded()
  process.env.MAP_INTAKE_SESSION=directory
  process.env.MAP_SITE_ORIGIN=origin
  guarded()
  delete process.env.MAP_SITE_ORIGIN
  process.env.MAP_BUNDLE_FILE='bundle.sqlite'
  guarded()
  delete process.env.MAP_BUNDLE_FILE
  const reuse=presentation.sessionPresentation()
  const base=presentation.publicPresentation({...options,selected:{...selected,manifest:{}}})
  const first=reuse({...output(),employers:asset=>base({asset})})
  for(const {logos,companies} of [first,reuse(output())]){
    const {profile,data}=companies.entries.get(slug)
    assert.deepEqual(profile,published.profile)
    assert.equal(logos.addedIcons.get(added.brandKey).logo,'/map/intake/'+key+'.webp')
    assert.equal(data.cards[0].logo,'/map/intake/'+key+'.webp')
    assert.deepEqual({...data,cards:data.cards.map(c=>({...c,logo:profile.logo}))},published.data)
    assert.equal(companies.entries.get('zenith').data.meta,meta)
  }
})

test('a missing reviewed resource, a URL collision or inconsistent job count stops publication',t=>{
  const options=fixture(t),{info,selected,directory}=options
  openInbox(directory).close()
  const publish=()=>presentation.publicPresentation(options)(output())
  const original=info.index[0].file
  info.index[0].file='missing'
  assert.throws(publish,/Missing reviewed company/)
  info.index[0].file=original
  info.redirects.push([profileSlug(added.name,boardId(added)),'zenith'])
  assert.throws(publish,/URL collision/)
  info.redirects.pop()
  selected.manifest.intake.sources=[{...added,n:2}]
  assert.throws(publish,/search results disagree/)
})

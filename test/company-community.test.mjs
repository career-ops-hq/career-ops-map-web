import assert from 'node:assert/strict'
import {hash} from 'node:crypto'
import {test} from 'node:test'
import {addCommunityPages} from '../company-community.mjs'

const version='synthetic-edition'
const body='UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA'
const pathFor=(file,bytes)=>'/map-assets/'+hash('sha256',bytes).slice(0,24)+'-'+file

// Different tenants can have the same display name, including a reviewed one.
function kit(tenant='first',art=true){
  const key=hash('sha256','https://boards.example/'+tenant),id=key.slice(0,20)
  const name='Cedar Labs',slug='cedar-labs-'+id.slice(0,8)
  const assets=[]
  function image(file){
    const path=pathFor(file,Buffer.from(body,'base64'))
    assets.push({path,body})
    return path
  }
  const logo=image(art?'logo.webp':'initials.webp'),accent='#fcad76'
  const brand={accent,inset:art}
  const fields={logo,colors:art?[accent]:[],accent,inset:art,bio:art?'A synthetic employer.':''}
  if(art){
    brand.mark=image('brandmark.webp')
    brand.darkMark=true
    fields.banner=image('banner.webp')
    fields.derived=true
    fields.indexed='2026-03-01'
  }
  return {id,name,slug,brandKey:'board:'+key,card:{org:id,community:true,brand,logo},fields,assets}
}

const jobs=[
  {title:'Data Analyst',day:365},{title:'Cloud Tutor',day:null},
  {title:' Data   Analyst ',day:0},{title:'Cloud Tutor',day:4},
  {title:'Lead Engineer',day:1},{title:'Zoologist',day:28},
  {title:'Archived role',day:366},{title:'Archived role',day:700},
  {title:'Do not apply',day:2},{title:'TEST JOB – sample',day:null},
  {title:'A'.repeat(81),day:3},{title:'A B C D E F G H I J K',day:null}
]

function fixture(profiles=[kit()]){
  const reviewed={id:'f'.repeat(20),name:'Cedar Labs',slug:'cedar',path:'/map/company/cedar',seo:true}
  const entries=new Map([[reviewed.slug,{profile:reviewed,data:{}}]])
  const index=[reviewed],redirects=new Map([['old-cedar',reviewed.slug]])
  const files=new Map(),pages=new Map(),calls=[]
  for(const [i,p] of profiles.entries()){
    const cards=jobs.slice(0,2).map(({title},j)=>({id:10*i+j+1,company:p.name,title,...p.card}))
    const countries=['ES','GB','BR','JP','US','FR'].map(code=>({code,name:code,n:2}))
    pages.set(p.id,{meta:{version},total:jobs.length,matches:jobs.length,offset:0,cards,
      remote:3,unplaced:1,countries})
  }
  const args={profiles,entries,index,redirects,version,citySlug:()=>false,
    search(id){calls.push(['search',id]);return pages.get(id)},
    *rows(id){calls.push(['rows',id]);yield* jobs},
    asset(file,bytes){
      assert.ok(Buffer.isBuffer(bytes))
      const path=pathFor(file,bytes)
      files.set(path,bytes)
      return path
    }}
  return {args,files,pages,calls}
}

test('the directory and the complete profile link to the same org without editorial promotion',()=>{
  const {args,files,pages,calls}=fixture()
  const {entries,index,redirects,profiles:[p]}=args
  const inputs=structuredClone([p,pages,entries.get('cedar'),index[0],redirects])
  addCommunityPages(args)
  assert.deepEqual(calls,[['search',p.id],['rows',p.id]])
  assert.deepEqual([p,pages,entries.get('cedar'),index[0],redirects],inputs)
  const summary={id:p.id,name:p.name,slug:p.slug,path:'/map/company/'+p.slug,total:12,remote:3,
    unplaced:1,markets:6,aliases:[],logo:p.fields.logo,inset:true,accent:p.fields.accent,community:true,seo:false}
  assert.equal(entries.size,2)
  assert.equal(index.length,2)
  assert.deepEqual(index[1],summary)
  assert.deepEqual(index.filter(c=>c.seo).map(c=>c.path),['/map/company/cedar'])
  const data=pages.get(p.id),entry=entries.get(p.slug)
  assert.deepEqual(entry,{profile:{...summary,...p.fields,old:2,dated:9,
    roles:[{title:'Cloud Tutor',n:2},{title:'Data Analyst',n:2},{title:'Lead Engineer',n:1}],
    top:data.countries.slice(0,5),related:[],version},data})
  assert.equal(files.size,3)
  for(const {path,body} of p.assets)assert.equal(files.get(path).toString('base64'),body)
  for(const card of entry.data.cards){
    assert.equal(card.org,entry.profile.id)
    assert.equal(card.logo,entry.profile.logo)
    assert.ok(files.has(card.brand.mark))
  }
  const wire=JSON.stringify([index,entry])
  assert.ok(!wire.includes(p.brandKey)&&!wire.includes(body))
  assert.doesNotMatch(wire,/boards\.example|map-icons|brandKey|assets":/)
})

test('namesakes retain their own paths and artwork, including the initials fallback',()=>{
  const profiles=[kit(),kit('second',false)]
  const {args,files,pages}=fixture(profiles)
  addCommunityPages(args)
  assert.deepEqual(args.index.slice(1).map(c=>c.id),profiles.map(p=>p.id))
  for(const {id,slug,fields} of profiles){
    const {profile,data}=args.entries.get(slug)
    assert.equal(profile.id,id)
    assert.equal(profile.logo,fields.logo)
    assert.ok(files.has(profile.logo))
    assert.deepEqual(data,pages.get(id))
    assert.ok(data.cards.every(card=>card.org===id))
    assert.deepEqual(profile.related,[])
    assert.deepEqual(profile.aliases,[])
  }
  assert.match(args.index.at(-1).logo,/-initials\.webp$/)
})

test('no community profiles leave reviewed entries, aliases and assets alone',()=>{
  const {args,calls,files}=fixture([])
  const {entries,index,redirects}=args
  const before=structuredClone([entries,index,redirects])
  addCommunityPages(args)
  assert.deepEqual([entries,index,redirects],before)
  assert.deepEqual(calls,[])
  assert.equal(files.size,0)
})

test('one unplaced remote posting keeps a profile even without recent roles or markets',()=>{
  const {args,pages}=fixture([kit('small',false)])
  const [p]=args.profiles,page=pages.get(p.id)
  const row={title:'Support Engineer',day:366}
  Object.assign(page,{total:1,matches:1,remote:1,unplaced:1,countries:[],
    cards:[{...page.cards[0],title:row.title,remote:true}]})
  args.rows=()=>[row]
  addCommunityPages(args)
  const {profile,data}=args.entries.get(p.slug)
  assert.deepEqual([profile.total,profile.remote,profile.unplaced,profile.markets],[1,1,1,0])
  assert.deepEqual([profile.old,profile.dated,profile.roles,profile.top],[1,1,[],[]])
  assert.deepEqual(data.cards,page.cards)
  assert.equal(profile.seo,false)
  assert.equal(args.index.at(-1).path,profile.path)
})

test('role limits are inclusive and placeholder titles never outrank real work',()=>{
  const {args,pages}=fixture()
  const [p]=args.profiles,page=pages.get(p.id)
  const long='D'.repeat(80),words='One Two Three Four Five Six Seven Eight Nine Ten'
  const titles=['Test','test UAT: draft','Prueba – interna','Test posting','do not apply',
    'test vacancy','dummy job','Test requisition','',null,' \t ',long+'X',words+' More',
    long,words,'Test Engineer',' Test  Engineer ']
  page.total=page.matches=titles.length
  page.cards=page.cards.map((card,i)=>({...card,title:titles[i]}))
  args.rows=()=>titles.map(title=>({title,day:null}))
  addCommunityPages(args)
  const {profile}=args.entries.get(p.slug)
  assert.deepEqual([profile.old,profile.dated],[0,0])
  assert.deepEqual(profile.roles,[{title:'Test Engineer',n:2},{title:long,n:1},{title:words,n:1}])
})

function rejects(args,reason){
  const {entries,index,redirects}=args
  const before=structuredClone([entries,index,redirects])
  assert.throws(()=>addCommunityPages(args),reason)
  assert.deepEqual([entries,index,redirects],before)
}

test('existing routes, aliases, cities and repeated tenants cannot be claimed even late in a batch',()=>{
  for(const collide of [
    (args,p)=>args.entries.set(p.slug,{profile:{name:'Existing'}}),
    (args,p)=>args.index.push({id:'1'.repeat(20),slug:p.slug}),
    (args,p)=>args.redirects.set(p.slug,'cedar'),
    (args,p)=>{args.citySlug=slug=>slug===p.slug},
    (args,p)=>{p.slug=args.profiles[0].slug},
    (args,p)=>{p.id=p.card.org=args.profiles[0].id},
    (args,p)=>{args.index[0].id=p.id},
    (args,p)=>{p.card.org=args.profiles[0].id}
  ]){
    const {args,files}=fixture([kit(),kit('second')])
    collide(args,args.profiles[1])
    rejects(args,/Community profile (URL|identity) collision/)
    assert.equal(files.size,0)
  }
})

test('presentation fields cannot change directory links, attribution or sitemap eligibility',()=>{
  for(const field of [{path:'/map/company/cedar'},{id:'f'.repeat(20)},{name:'Other'},{aliases:['Other']},
    {community:false},{seo:true}]){
    const {args,files}=fixture()
    Object.assign(args.profiles[0].fields,field)
    rejects(args,/Community profile and directory disagree/)
    assert.equal(files.size,0)
  }
})

test('every first-page card must match the pinned org, exact label and available artwork',()=>{
  for(const change of [
    page=>{page.cards[1].org='0'.repeat(20)},
    page=>{delete page.cards[1].org},
    page=>{page.cards[1].company='Cedar labs'},
    page=>{page.cards[1].logo='/map-icons/private'},
    page=>{page.cards[1].brand={mark:'/map-icons/private'}},
    page=>{page.cards[1].id=page.cards[0].id},
    page=>{page.cards=[]},
    page=>{page.cards[1]=null},
    page=>{page.offset=2},
    page=>{page.matches--},
    page=>{delete page.remote},
    page=>{page.unplaced=jobs.length+1},
    page=>{page.remote=-1},
    page=>{page.meta.version='other'},
    page=>{page.total=page.matches=page.remote=1},
    page=>{page.total=page.matches=0},
    page=>{page.total=page.matches=1.5}
  ]){
    const {args,files,pages,calls}=fixture([kit(),kit('second')])
    change(pages.get(args.profiles[1].id))
    rejects(args,/Profile and search results disagree/)
    assert.deepEqual(calls.filter(([op])=>op==='rows'),[['rows',args.profiles[0].id]])
    assert.equal(files.size,0)
  }
})

test('a short, excessive or interrupted catalog iterator cannot publish a partial batch',()=>{
  for(const failure of ['short','extra','interrupted']){
    const {args,files}=fixture([kit(),kit('second')])
    args.rows=function*(id){
      if(id===args.profiles[0].id){yield* jobs;return}
      if(failure==='short'){yield* jobs.slice(1);return}
      yield* jobs
      if(failure==='interrupted')throw Error('interrupted')
      yield jobs[0]
      assert.fail('continued past the declared count')
    }
    rejects(args,/Profile and search results disagree|interrupted/)
    assert.equal(files.size,0)
  }
})

test('unlinked, missing, renamed or altered images cannot reach the asset registry',()=>{
  for(const change of [
    p=>{p.assets[0].body=Buffer.from('different bytes').toString('base64')},
    p=>{p.assets[0].body+='\n'},
    p=>{p.assets[0].path=p.fields.logo=p.card.logo='/map-assets/'+'0'.repeat(24)+'-logo.webp'},
    p=>{p.assets[0].path=p.fields.logo=p.card.logo=p.card.logo.replace('logo.webp','../logo.webp')},
    p=>{p.card.logo='/map-icons/private'},
    p=>{p.assets.pop()},
    p=>{delete p.fields.banner},
    p=>{p.assets.push(p.assets[1])}
  ]){
    const {args,files}=fixture()
    change(args.profiles[0])
    rejects(args,/community asset/)
    assert.equal(files.size,0)
  }
})

test('a wrong path from the asset writer never leaves links to unpublished files',()=>{
  const {args}=fixture([kit(),kit('second',false)])
  args.asset=(file,bytes)=>pathFor(file==='initials.webp'?'logo.webp':file,bytes)
  rejects(args,/Invalid community asset/)
})

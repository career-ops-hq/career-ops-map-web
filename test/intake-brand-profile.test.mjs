import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,rmSync} from 'node:fs'
import {createCanvas} from '@napi-rs/canvas'
import {digest} from '../artifacts.mjs'
import {accentColor} from '../brand-palette.mjs'
import {asSource} from '../intake/snapshot.mjs'
import {kitReader,profileSlug,reviewedKits,profileReceipt} from '../intake/company-kit.mjs'
import {openInbox} from '../intake/store.mjs'
import {profileCoverage} from '../intake/check.mjs'
import {profileAllowance,profileBio,resolveProfile} from '../intake/brand.mjs'
test('allowance and text bounds',()=>{
  assert.deepEqual(profileAllowance({}),{limit:0,token:undefined})
  assert.equal(profileAllowance({MAP_INTAKE_BRAND_CREDITS:'11',LOGO_DEV_SECRET_KEY:'secret'}).limit,2)
  assert.throws(()=>profileAllowance({MAP_INTAKE_BRAND_CREDITS:'-1'}))
  assert.equal(profileBio('<script>bad</script>'),'')
  assert.equal(profileBio('Contact a@example.com'),'')
})
test('reservation and identity gate synthetic request',async()=>{
  let calls=0
  const request=async(url,options)=>{calls++;assert.equal(options.redirect,'error');return new Response(JSON.stringify({data:{status:'ready',name:'Example',domain:'example.com',description:'Example makes things.',colors:[{hex:'#AABBCC'}]}}))}
  assert.equal(await resolveProfile('example.com',{name:'Example',token:'x',allowPaid:true,request}),null)
  assert.equal(calls,0)
  const result=await resolveProfile('example.com',{name:'Example',token:'x',allowPaid:true,reserve:()=>true,request})
  assert.deepEqual(result,{bio:'Example makes things.',colors:['#aabbcc']})
  assert.equal(await resolveProfile('example.com',{name:'Other',token:'x',allowPaid:true,reserve:()=>true,request}),null)
})

// The same provider-shaped response exercises all three images. Use real
// PNG bytes to verify format checks, decoding, re-encoding and dark marks.
function art(w,h,fill='#030797',padding=0){
  const c=createCanvas(w,h)
  const g=c.getContext('2d')
  g.fillStyle=fill
  g.fillRect(padding,padding,w-2*padding,h-2*padding)
  return c.toBuffer('image/png')
}
const url='https://jobs.ashbyhq.com/Example'
const source=asSource({url,profile:{name:'Example',domain:'example.com'},cards:[{id:'one'}]})
const path='https://img.logo.dev/assets/'
const options={name:'Example',token:'not-a-real-key',allowPaid:true}
const response={name:'Example',domain:'example.com',status:'ready',description:'We build maps.',indexed_at:'2026-07-26T08:12:45.994Z',
  colors:[{hex:'#030797'},{hex:'#fff102'},{hex:'#FFF102'},{hex:'rgb(0,0,0)'},{hex:'#fff;background:url(x)'}],
  socials:{linkedin:'https://www.linkedin.com/company/example/'},
  logo:{url:path+'logo'},brandmark:{url:path+'mark'},social_banners:[{url:path+'banner'}]}
function transport(data=response){
  const calls=[]
  const request=async(url,params)=>{
    calls.push({url:new URL(url),...params})
    if(new URL(url).hostname==='api.logo.dev')return Response.json({data,metadata:{request_id:'private'}})
    const type=new URL(url).pathname.split('/').pop()
    const bytes=type==='mark'?art(246,76,'#ffffff',12):type==='banner'?art(1300,360,'#118833'):art(128,128)
    return new Response(bytes,{headers:{'content-type':'image/png'}})
  }
  return {calls,request}
}
function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'map-company-kit-'))
  const store=openInbox(dir)
  const db=new DatabaseSync(join(dir,'inbox.sqlite'),{readOnly:true})
  const assets=new Map()
  const asset=(name,bytes)=>{
    const path='/map-assets/'+digest(bytes)+'-'+name
    assets.set(path,bytes)
    return path
  }
  t.after(()=>{db.close();store.close();rmSync(dir,{recursive:true,force:true})})
  return {dir,db,store,assets,asset}
}
test('a complete kit survives a restart and supplies a local profile, card accent and wordmark',async t=>{
  const {dir,store,assets,asset}=setup(t)
  const {calls,request}=transport()
  const kit=await resolveProfile(source.domain,{...options,request,reserve:d=>store.reserveKit(d,1)})
  assert.equal(calls.length,4)
  assert.equal(calls[0].url.href,'https://api.logo.dev/v2/brands?domain=example.com&nosubscribe=true')
  assert.equal(calls[0].headers.authorization,'Bearer '+options.token)
  for(const image of calls.slice(1)){
    assert.equal(image.headers,undefined)
    assert.equal(image.credentials,'omit')
    assert.equal(image.redirect,'error')
    assert.equal(image.url.origin,'https://img.logo.dev')
  }
  assert.equal(store.saveKit(source,kit),true)
  assert.equal(store.saveKit(source,kit),false)
  assert.equal(store.hasKit(source),true)
  assert.equal(store.hasKit({...source,name:'Another'}),false)
  assert.equal(store.reserve(source.domain,50),false)
  const other=openInbox(dir)
  try{
    assert.equal(other.reserveKit(source.domain,9),false)
    assert.equal(other.reserveKit('another.example',1),false)
    assert.equal(other.reserveKit('another.example',2),true)
    assert.equal(other.brand(source.brandKey).origin,'logo.dev')
  }finally{other.close()}
  const db=new DatabaseSync(join(dir,'inbox.sqlite'),{readOnly:true})
  t.after(()=>db.close())
  const {card,fields}=kitReader(db)(source,asset)
  assert.equal(fields.bio,'We build maps.')
  assert.equal(fields.indexed,'2026-07-26')
  assert.equal(fields.linkedin,response.socials.linkedin)
  assert.deepEqual(fields.colors,['#030797','#fff102'])
  assert.equal(fields.domain,source.domain)
  assert.equal(fields.accent,accentColor(fields.colors))
  assert.equal(card.brand.accent,fields.accent)
  assert.equal(card.brand.darkMark,true)
  assert.match(profileSlug('Ëxample',card.org),/^example-[0-9a-f]{8}$/)
  assert.deepEqual(profileCoverage(db,[source]),{
    complete:1,icons:1,wordmarks:1,banners:1,palettes:1,sampled:0,bios:1,linkedin:1
  })
  assert.equal(assets.size,3)
  for(const path of [fields.logo,fields.banner,card.brand.mark]){
    assert.equal(assets.get(path).toString('ascii',8,12),'WEBP')
  }
  assert.doesNotMatch(JSON.stringify({card,fields}),/img\.logo\.dev|not-a-real-key|request_id|board:|private/)
  const mismatched=kitReader(db)({...source,name:'Different employer'},asset)
  assert.equal(mismatched.fields.domain,undefined)
  assert.equal(mismatched.fields.bio,'')
  assert.equal(mismatched.fields.banner,undefined)
})
test('unverified names, aliases, unavailable brands and unsafe links fail independently',async()=>{
  for(const change of [{name:'Namesake'},{domain:'other.com'},{status:'not_indexed'},{is_profane:true}]){
    const {calls,request}=transport({...response,...change})
    assert.equal(await resolveProfile(source.domain,{...options,request,reserve:()=>true}),null)
    assert.equal(calls.length,1)
  }
  const {calls,request}=transport({...response,logo:{url:'https://user@example.com/assets/logo'},
    brandmark:{url:'https://img.logo.dev.fake.example/assets/brand'},social_banners:[{url:'https://img.logo.dev/other'}],
    description:'Contact <name>',indexed_at:'1',socials:{linkedin:'https://www.linkedin.com:8787/company/fake/'}})
  const kit=await resolveProfile(source.domain,{...options,request,reserve:()=>true})
  assert.deepEqual(kit,{colors:['#030797','#fff102']})
  assert.equal(calls.length,1)
  for(const changed of [{allowPaid:false},{reserve:()=>false},{signal:AbortSignal.abort()}])
    assert.equal(await resolveProfile(source.domain,{...options,request,reserve:()=>true,...changed}),null)
  assert.equal(calls.length,1)
})
test('an available board image supplies colors when the kit is missing, never a fabricated link or bio',async t=>{
  const {store,db,asset}=setup(t)
  const {request}=transport()
  const {icon}=await resolveProfile(source.domain,{...options,request,reserve:()=>true})
  const read=kitReader(db)
  const blank=read(source,asset)
  assert.equal(blank.fields.accent,'#e7e5df')
  assert.equal(blank.fields.domain,undefined)
  assert.match(blank.fields.logo,/-initials.webp$/)
  assert.equal(profileCoverage(db,[source]).icons,0)
  store.saveBrand(source.brandKey,icon)
  const {fields}=read(source,asset)
  assert.deepEqual(profileCoverage(db,[source]),{
    complete:0,icons:1,wordmarks:0,banners:0,palettes:0,sampled:1,bios:0,linkedin:0
  })
  assert.equal(fields.derived,true)
  assert.ok(fields.colors.length)
  assert.equal(fields.accent,accentColor(fields.colors))
  assert.equal(fields.bio,'')
  assert.equal(fields.domain,undefined)
  assert.equal(read({...source,linked:true},asset).fields.domain,'example.com')
})
test('only an exact reviewed profile can be reused and only an active result gets its public link',()=>{
  const domain='example.com'
  const profile={id:'a'.repeat(20),name:'Example',domain,path:'/map/company/example',bio:'Reviewed copy.',total:3,
    logo:'/map-assets/'+'e'.repeat(24)+'-logo.webp',accent:'#ffffff'}
  const companies={file:'/map-assets/'+'d'.repeat(24)+'-companies.json',
    index:[profile],entries:new Map([['example',{profile}]])}
  const published={companies,logos:{brands:new Map([[domain,{employer:'Example',logo:profile.logo,colors:['#445566']}]])},
    assets:new Map([[profile.logo,Buffer.from('local')]])}
  const cache=reviewedKits(published)
  assert.equal(cache(domain,'unrelated'),null)
  assert.equal(cache(domain,'Example').bio,profile.bio)
  assert.equal(cache(domain,'Example').icon.bytes.toString(),'local')
  assert.equal(cache('other.com','Example'),null)
  const receipt=profileReceipt(companies,'v2')
  const ready={version:'v2',state:'ready',org:profile.id,matches:3}
  assert.deepEqual(receipt(ready).profile,{logo:profile.logo,accent:'#ffffff',path:profile.path,inset:false,index:companies.file})
  for(const partial of [{version:'v1'},{state:'finding'},{org:'b'.repeat(20)},{matches:2}])
    assert.equal(receipt({...ready,...partial}).profile,undefined)
  profile.community=true
  assert.equal(reviewedKits(published)(domain,'Example'),null)
})

test('public company links allow real diacritics and punctuation, but reject tracking and alternate paths',async()=>{
  const {companyLinkedIn}=await import('../intake/brand.mjs')
  const root='https://www.linkedin.com/company/'
  for(const name of ["o'reilly-auto-parts",'estel-ingeniería','a-&-b','inc.','foo.co']){
    const result=companyLinkedIn(root+name)
    assert.equal(decodeURIComponent(result),root+name)
  }
  for(const name of ['extra/fake','a%2fb','a%5Cb','x?ref=tracker','%00name','a#private','../admin','x%26%2Fpost','%ZZ']){
    assert.equal(companyLinkedIn(root+name),'')
  }
  assert.equal(companyLinkedIn('https://www.linkedin.com.evil.example/company/other'),'')
})
test('homepage copy is scoped, safe and lower priority than a confirmed brand',async t=>{
  const {homepageProfile}=await import('../intake/brand.mjs')
  const {db,store,asset}=setup(t)
  const linkedin='https://www.linkedin.com/company/example'
  const home={domain:source.domain,title:'Example | About',description:'Example supports small employers with modern tools.',socials:[linkedin,linkedin]}
  const info=homepageProfile(source,home)
  assert.deepEqual(info,{bio:home.description,linkedin})
  assert.equal(homepageProfile(source,{...home,domain:'other.example'}),null)
  assert.equal(homepageProfile(source,{...home,title:'ExampleX'}),null)
  assert.equal(homepageProfile(source,{...home,description:'Visit www.example.com for information.',socials:[]}),null)
  assert.equal(homepageProfile(source,{...home,socials:[linkedin,linkedin+'-partner']}).linkedin,'')
  store.saveSite(source,info)
  const get=kitReader(db)
  const first=get(source,asset).fields
  assert.equal(first.fromWebsite,true)
  assert.equal(first.bio,home.description)
  assert.equal(first.linkedin,linkedin)
  assert.equal(get({...source,name:'Another'},asset).fields.bio,'')
  store.saveKit(source,{bio:'An approved description.'})
  const updated=get(source,asset).fields
  assert.equal(updated.bio,'An approved description.')
  assert.equal(updated.fromWebsite,undefined)
  assert.equal(updated.linkedin,linkedin)
})
test('a gradient or colored wordmark fills the gap left by a monochrome icon',async t=>{
  const {db,store,asset}=setup(t)
  const {boardMark}=await import('../intake/brand.mjs')
  const id='12345678-1234-1234-1234-123456789abc'
  const url='https://app.ashbyhq.com/api/images/org-theme-wordmark/'+id+'/'+id+'/'+id+'.png'
  let calls=0
  const get=async(url,bytes)=>boardMark(id,{url,request:async(u,opts)=>{
    calls++
    assert.equal(opts.redirect,'error')
    assert.equal(opts.credentials,'omit')
    assert.equal(opts.headers,undefined)
    return new Response(bytes,{headers:{'content-type':'image/png'}})
  }})
  assert.equal(await get(url+'?tracking=bad',null),null)
  assert.equal(await get(url.replace('wordmark','logo'),null),null)
  assert.equal(await get(url.replace(id,'b'.repeat(36)),null),null)
  assert.equal(calls,0)
  const bytes=await get(url,art(2400,810,'#a82266',45))
  assert.equal(bytes.toString('ascii',8,12),'WEBP')
  const fake=Buffer.from(art(10,10))
  fake.writeUInt32BE(10240,16)
  fake.writeUInt32BE(4096,20)
  assert.equal(await get(url,fake),null)
  store.saveWordmark(source,bytes)
  const {fields,card}=kitReader(db)(source,asset)
  assert.ok(card.brand.mark)
  assert.equal(fields.derived,true)
  assert.equal(fields.colors.length,1)
  assert.notEqual(fields.accent,'#e7e5df')
  assert.equal(card.brand.accent,fields.accent)
  assert.equal(kitReader(db)({...source,name:'Different'},asset).card.brand.mark,undefined)
})
test('slender provider logos remain legible as letterboxed artwork and produce a 96px square',async()=>{
  const request=async url=>{
    if(new URL(url).hostname==='api.logo.dev')return Response.json({data:{...response,brandmark:null,social_banners:[]}})
    return new Response(art(256,41,'#2255ff'),{headers:{'content-type':'image/png'}})
  }
  const {Image}=await import('@napi-rs/canvas')
  const result=await resolveProfile('example.com',{...options,request,reserve:()=>true})
  const img=new Image()
  img.src=result.icon.bytes
  assert.deepEqual([img.width,img.height],[96,96])
})

test('a complete kit replaces the borrowed tile while keeping its original immutable URL readable',async t=>{
  const {store}=setup(t)
  const original=Buffer.from('prior board image')
  const old=store.saveBrand(source.brandKey,{bytes:original,source:'board'})
  const result=await resolveProfile(source.domain,{...options,request:transport().request,reserve:()=>true})
  assert.equal(store.saveKit(source,result),true)
  const current=store.brand(source.brandKey)
  assert.notEqual(current.id,old)
  assert.equal(current.origin,'logo.dev')
  assert.deepEqual(store.image(old),original)
  assert.deepEqual(store.icons().map(row=>row.id),[current.id])
})
test('only an unambiguous provider indexing response can schedule a follow-up',async()=>{
  for(const [status,state,delay] of [[404,'not_found','5'],[500,'not_indexed','30'],[202,'unknown','2'],[202,'not_indexed','invalid']]){
    let count=0
    const request=async()=>Response.json({data:{status:state}},{status,headers:{'retry-after':delay}})
    await resolveProfile(source.domain,{...options,request,reserve:()=>true,onIndexing:()=>count++})
    assert.equal(count,0)
  }
})

test('a public board introduction fills the profile and can never grant a domain or spend',async t=>{
  const {companyArtwork}=await import('../intake/artwork.mjs')
  const {db,store,asset}=setup(t)
  const plain=asSource({url:'https://job-boards.greenhouse.io/example',profile:{name:'Example',domain:null},cards:[{id:'one'}]})
  const {logoFor}=companyArtwork({store,core:{aggregatorDomains:new Set()},
    kit:{allowPaid:true,limit:10,token:'fixture',request:()=>assert.fail('no paid lookups')}})
  const intro='Example builds sustainable and efficient packaging.'
  assert.equal(await logoFor(plain,new AbortController().signal,{profile:{name:plain.name,intro}}),null)
  const read=kitReader(db)
  const {fields}=read(plain,asset)
  assert.equal(fields.fromBoard,true)
  assert.equal(fields.bio,intro)
  assert.equal(fields.domain,undefined)
  assert.equal(read({...plain,name:'ExampleX'},asset).fields.bio,'')
  assert.equal(db.prepare('select count(*) n from kit_spend').get().n,0)
})

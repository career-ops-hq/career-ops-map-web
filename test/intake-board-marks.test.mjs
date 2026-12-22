// No live companies, tokens or network in this suite.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createCanvas,Image} from '@napi-rs/canvas'
import {boardMarks,allowedMark} from '../intake/board-marks.mjs'
import {employerArtwork,resolveProfile,resolveBrand,reviewedIcon} from '../intake/brand.mjs'
import {employerHeader} from '../intake/boards.mjs'

const board='https://acme.jobs.personio.de'
const wordmark='https://assets.cdn.personio.de/logos/642/social/'+'1'.repeat(32)+'.png'
const art={ats:'personio',board,wordmark}
const header='<header role="banner"><a class="logo-wrapper" aria-label="Acme" href="'+board+
  '/"><img alt="Acme" src="'+wordmark+'"></a></header>'
const body='<head><link rel="canonical" href="'+board+'/?language=en">'+
  '<link rel="preload" as="image" href="'+wordmark+'"></head>'+header+
  '<footer><a href="https://www.acme.example/legal/">Imprint</a><img src="personio.png"></footer>'
const read=(html,extra)=>boardMarks({ats:'personio',board,url:board+'/',name:'Acme',bytes:Buffer.from(html),...extra})
function image(w=420,h=84,color='#a80000'){
  const canvas=createCanvas(w,h)
  const pen=canvas.getContext('2d')
  pen.fillStyle=color
  pen.fillRect(0,0,w,h)
  return canvas.toBuffer('image/png')
}
const png=bytes=>new Response(bytes,{headers:{'content-type':'image/png'}})

test('a named Personio header supplies a single mark and a separate, unverified domain hint',()=>{
  assert.deepEqual(read(body),{...art,website:'acme.example'})
  assert.deepEqual(read(header),art)
  assert.equal(read(body,{name:'Other'}),null)
  assert.equal(read(body,{url:board+'/job/42'}),null)
  assert.equal(read(body,{board:board+'.example'}),null)
  assert.equal(read(body.replace('alt="Acme"','alt="Other"')),null)
  assert.equal(read(body.replace('aria-label="Acme"','aria-label="Other"')),null)
  assert.equal(read(body.replace('642','321')),null)
  assert.equal(read(body.replace('logo-wrapper','generic')),null)
  assert.equal(read(body.replace(board,'https://other.jobs.personio.de')),null)
  assert.equal(read(body+header),null)
  assert.equal(read('<main>'+header+'</main>'),null)
  assert.equal(read('<footer>'+wordmark+'</footer>'),null)
  assert.equal(read(body+'<style>url(https://assets.cdn.personio.de/career-site/header/5/a)</style>'),null)
  assert.equal(read(body+'<b>'.repeat(32001)),null)
  assert.equal(read(body+' '.repeat(2_000_000)),null)
})

test('one bounded request supplies two local assets and cannot forward a credential',async()=>{
  let calls=0
  const files=await employerArtwork(art,{request:async(url,opts)=>{
    calls++
    assert.equal(url,wordmark)
    assert.equal(opts.redirect,'error')
    assert.equal(opts.credentials,'omit')
    assert.equal(opts.headers,undefined)
    return png(image())
  }})
  assert.equal(calls,1)
  assert.equal(files.icon.source,'board')
  for(const [bytes,expected] of [[files.icon.bytes,[96,96]],[files.mark,[420,84]]]){
    const decoded=new Image()
    decoded.src=bytes
    assert.deepEqual([decoded.width,decoded.height],expected)
    assert.equal(bytes.toString('ascii',8,12),'WEBP')
  }
  assert.equal(await reviewedIcon(image()),null)
  assert.equal((await reviewedIcon(image(96,96))).source,'reviewed')
})

test('invalid images, blocked providers, malicious URLs and aborts yield no assets',async()=>{
  for(const request of [
    async()=>png(image(96,96,'transparent')),async()=>png(Buffer.alloc(512001)),
    async()=>png(Buffer.from('<svg></svg>')),async()=>new Response(image(),{status:206}),
    async()=>new Response(image(),{headers:{'content-type':'image/webp'}}),
    async()=>new Response(image(),{headers:{'content-type':'image/png','cf-mitigated':'challenge'}}),
    async()=>{throw Error('offline')}
  ])assert.equal(await employerArtwork(art,{request}),null)
  let calls=0
  const request=async()=>{calls++;return png(image())}
  for(const url of [wordmark+'?token=a',wordmark+'/../secret',wordmark.replace('https','http'),
    wordmark.replace('.de/','.de.example/'),wordmark.replace('.png','.svg'),wordmark+'\n']){
    assert.equal(allowedMark('personio',board,url),false)
    assert.equal(await employerArtwork({...art,wordmark:url},{request}),null)
  }
  assert.equal(await employerArtwork(art,{request,signal:AbortSignal.abort()}),null)
  assert.equal(calls,0)
  const stop=new AbortController()
  const pending=employerArtwork(art,{signal:stop.signal,request:()=>new Promise(()=>{})})
  stop.abort()
  assert.equal(await pending,null)
})

test('a brand lookup can never use a board or its asset host as the employer',async()=>{
  let attempts=0
  const options={request:async()=>{attempts++},reserve:()=>{attempts++;return true},allowPaid:true,token:'fixture',name:'Acme'}
  for(const suffix of ['ashbyhq.com','greenhouse.io','lever.co','smartrecruiters.com','workable.com',
    'recruitee.com','pinpointhq.com','breezy.hr','jobs.personio.de','jobs.personio.com','teamtailor.com',
    'applytojob.com','join.com','teamtailor-cdn.com','recruiteecdn.com','amazonaws.com','logo.dev']){
    for(const host of [suffix,'tenant.'+suffix]){
      assert.equal(await resolveProfile(host,options),null)
      assert.equal(await resolveBrand(host,options),null)
    }
  }
  assert.equal(attempts,0)
})

test('the optional careers page follows robots, transport and byte limits',async()=>{
  const home='https://acme.teamtailor.com', company={ats:'teamtailor',board:'acme'}
  const url='https://images.teamtailor-cdn.com/images/s3/teamtailor-production/logotype-v3/image_uploads/11111111-1111-1111-1111-111111111111/original.png'
  const html='<a class="focus-visible-header" href="https://acme.example/">acme.example</a>'+
    '<a data-test="company-logo" href="'+home+'/"><img alt="Acme career site" src="'+url+'"></a>'
  const calls=[]
  let robots='User-agent: *\nDisallow: /'
  const request=async(target,opts)=>{
    calls.push(target)
    assert.equal(opts.credentials,'omit')
    assert.equal(opts.redirect,'error')
    return target.endsWith('robots.txt')?new Response(robots):new Response(html,{headers:{'content-type':'text/html'}})
  }
  assert.equal(await employerHeader(company,home,'Acme',{request}),null)
  assert.deepEqual(calls,[home+'/robots.txt'])
  robots='User-agent: *\nAllow: /'
  const hint=await employerHeader(company,home,'Acme',{request})
  assert.equal(hint.wordmark,url)
  assert.equal(hint.website,'acme.example')
  assert.equal(await employerHeader(company,home+'.example','Acme',{request}),null)
  assert.deepEqual(calls.slice(1),[home+'/robots.txt',home+'/'])
  await assert.rejects(employerHeader(company,home,'Acme',{request:async target=>
    target.endsWith('robots.txt')?new Response(robots):new Response(html,{headers:{'content-type':'text/html','content-length':'1048577'}})
  }),/Oversized/)
})

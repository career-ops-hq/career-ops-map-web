import {test} from 'node:test'
import assert from 'node:assert/strict'
import {tmpdir} from 'node:os'
import {mkdtempSync,mkdirSync,symlinkSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {boardEndpoints,greenhouseProfile,greenhousePosting,samePosting,metadataDelay} from '../intake/boards.mjs'
import {registryReader} from '../intake/reader.mjs'

const board='https://job-boards.greenhouse.io/acme'
const candidate={ats:'greenhouse',region:'us',board:'acme',name:'Guessed slug'}
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}})
function requestFor(data={name:'Verified Company'}){
  const calls=[]
  const request=async(url,opts)=>{
    calls.push(url)
    assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit')
    return url.endsWith('/robots.txt')?new Response('User-agent: *\nDisallow: /private'):json(data)
  }
  return {calls,request}
}
test('board coordinates and posting addresses require the same tenant and region',()=>{
  assert.equal(boardEndpoints(board,candidate).slug,'acme')
  for(const [url,row] of [[board,{...candidate,board:'other'}],[board,{...candidate,region:'eu'}],['https://job-boards.eu.greenhouse.io/acme',candidate],['https://job-boards.greenhouse.io.evil/acme',candidate],['https://jobs.lever.co/acme',{ats:'lever',region:'eu',board:'acme'}]])assert.equal(boardEndpoints(url,row),null)
  assert.ok(greenhousePosting(board+'/jobs/123','acme','123'))
  for(const id of [undefined,123,'124'])assert.equal(greenhousePosting(board+'/jobs/123','acme',id),false)
  for(const url of [board+'/jobs/123/x','https://job-boards.greenhouse.io/other/jobs/123','https://evil.example/acme/jobs/123','https://user@job-boards.greenhouse.io/acme/jobs/123'])assert.equal(greenhousePosting(url,'acme','123'),false)
})
test('profile uses documented organization name and does not infer a website or image',async()=>{
  const f=requestFor({name:'Verified Company',content:'<p>untrusted text</p>',website:'https://wrong.example',logo:'https://wrong.example/logo'})
  assert.deepEqual(await greenhouseProfile('acme',f),{name:'Verified Company',domain:null,id:null,image:null})
  assert.deepEqual(f.calls,['https://boards-api.greenhouse.io/robots.txt','https://boards-api.greenhouse.io/v1/boards/acme'])
  for(const name of [null,'','  ','<b>Impersonator</b>','a'.repeat(151)])assert.equal(await greenhouseProfile('acme',requestFor({name})),null)
})
test('refuses robot restrictions, bad responses, and malformed names',async()=>{
  let calls=0
  assert.equal(await greenhouseProfile('acme',{request:async()=>{calls++;return new Response('User-agent: *\nDisallow: /v1/*')}}),null)
  assert.equal(calls,1)
  assert.equal(await greenhouseProfile('acme',{request:async url=>url.endsWith('robots.txt')?new Response('',{status:404}):new Response('<html>error</html>',{headers:{'content-type':'text/html'}})}),null)
  assert.equal(await greenhouseProfile('../acme',{request:()=>{throw Error('unexpected')}}),null)
})
const root=process.env.MAP_TEST_REGISTRY_ROOT
test('registry reads synthetic cards only after verified metadata', {skip:!root},async()=>{
  const f=requestFor(),calls=[]
  const transport=async(url,init)=>{
    calls.push(url)
    if(url.endsWith('/robots.txt'))return {status:404,headers:{},body:Buffer.alloc(0)}
    return {status:200,headers:{'content-type':'application/json'},body:Buffer.from(JSON.stringify({jobs:[{id:123,title:'Engineer',absolute_url:board+'/jobs/123',location:{name:'Madrid'},content:'',first_published:'2026-01-01T00:00:00Z'}]}))}
  }
  const read=await registryReader(root,{request:f.request,transport})
  const result=await read(board,candidate)
  assert.equal(result?.profile.name,'Verified Company')
  assert.equal(result?.cards.length,1)
  assert.equal(result.cards[0].employer.name,'Verified Company')
  assert.ok(calls.every(url=>url.startsWith('https://boards-api.greenhouse.io/')))
  assert.deepEqual(await read.profile({url:board,key:result.key},candidate),result.profile)
  const prior=calls.length
  assert.equal(await read('https://jobs.lever.co/acme',{ats:'lever',region:'eu',board:'acme'}),null)
  assert.equal(calls.length,prior)
})

test('registry stop list blocks a system before metadata and an employer before jobs', {skip:!root},async()=>{
  const tmp=mkdtempSync(join(tmpdir(),'board-check-'))
  try{
    const dir=join(tmp,'catalog');mkdirSync(dir)
    for(const name of ['reading','fetch','systems','read-list','clock','listing','contract-check'])
      symlinkSync(join(root,'catalog',name+'.mjs'),join(dir,name+'.mjs'))
    symlinkSync(join(root,'catalog','registry-seed'),join(dir,'registry-seed'))
    let profileCalls=0,jobCalls=0
    const request=async url=>{profileCalls++;return url.endsWith('/robots.txt')?new Response('',{status:404}):json({name:'Verified Company'})}
    const transport=async()=>{jobCalls++;throw Error('must not fetch')}
    const stop=entry=>writeFileSync(join(dir,'stop-list.json'),JSON.stringify([entry]))
    const read=await registryReader(tmp,{request,transport})
    stop({kind:'system',ats:'greenhouse',since:'2026-01-01'})
    assert.equal(await read(board,candidate),null)
    assert.equal(profileCalls,0);assert.equal(jobCalls,0)
    stop({kind:'employer',name_key:'verified company',domains:[],since:'2026-01-01'})
    assert.equal(await read(board,candidate),null)
    assert.equal(profileCalls,2);assert.equal(jobCalls,0)
  }finally{rmSync(tmp,{recursive:true,force:true})}
})

test('regional job links must corroborate the board, id and tenant',()=>{
  const eu={...candidate,region:'eu'}
  const site='https://job-boards.eu.greenhouse.io/acme'
  assert.equal(boardEndpoints(site,eu).profile,'https://boards-api.greenhouse.io/v1/boards/acme')
  assert.ok(greenhousePosting(site+'/jobs/123','acme','123','eu'))
  assert.ok(!greenhousePosting(board+'/jobs/123','acme','123','eu'))
  assert.ok(!greenhousePosting(site+'/jobs/123','acme','123','us'))
  const tenant={ats:'lever',region:'eu',board:'acme'}
  const lever='https://jobs.eu.lever.co/acme'
  const source={...tenant,kind:'employer_board',posting_id:'role-1'}
  assert.equal(boardEndpoints(lever,tenant).api,'https://api.eu.lever.co')
  assert.ok(samePosting({source,url:lever+'/role-1'},lever,tenant))
  for(const url of [lever+'/role-2',lever+'/role-1/apply','https://jobs.lever.co/acme/role-1',
    'https://jobs.eu.lever.co/other/role-1'])assert.ok(!samePosting({source,url},lever,tenant))
})

test('the canonical Lever reader and name policy agree across both regions',{skip:!root},async()=>{
  for(const region of ['us','eu']){
    const prefix=region==='eu'?'eu.':''
    const tenant={ats:'lever',region,board:'example-hiring',name:'Guessed'}
    const site='https://jobs.'+prefix+'lever.co/example-hiring'
    const api='https://api.'+prefix+'lever.co'
    const requested=[]
    let title='Just a moment...'
    const request=async(url,opts)=>{
      assert.equal(opts.redirect,'error')
      assert.ok([site,new URL(site).origin+'/robots.txt'].includes(url))
      return url.endsWith('/robots.txt')?new Response('',{status:404}):
        new Response('<title>'+title+'</title>'+' '.repeat(540000),{headers:{'content-type':'text/html','content-length':'540032'}})
    }
    const job={id:'443390c8-2928-424d-a6aa-61c21f4e4690',text:'Researcher',categories:{location:'London, UK'}}
    job.hostedUrl=site+'/'+job.id
    const transport=async url=>{
      requested.push(url)
      if(url===api+'/robots.txt')return {status:404,headers:{},body:Buffer.alloc(0)}
      return {status:200,headers:{'content-type':'application/json'},body:Buffer.from(JSON.stringify([job]))}
    }
    const read=await registryReader(root,{request,transport})
    assert.equal(await read(site,tenant),null)
    assert.deepEqual(requested,[])
    title='Coast &amp; Hill'
    const result=await read(site,tenant)
    assert.ok(requested.some(url=>url.split('?')[0]===api+'/v0/postings/example-hiring'))
    assert.equal(result?.profile.name,'Coast & Hill')
    assert.equal(result.profile.domain,null)
    assert.equal(result.cards.length,1)
    assert.equal(result.cards[0].url,job.hostedUrl)
    assert.equal(result.cards[0].source.region,region)
    assert.equal(result.cards[0].employer.name,result.profile.name)
  }
})

test('fixed-host profile requests respect generic and explicit robots groups',()=>{
  const ok=rules=>metadataDelay(rules,'/acme')!==null
  assert.equal(metadataDelay('User-agent: *\nCrawl-delay: 1','/acme'),1000)
  assert.ok(ok('User-agent: *\nAllow: /\nUser-agent: Other\nDisallow: /'))
  assert.ok(!ok('User-agent: *\nDisallow: /ac*'))
  assert.ok(!ok('User-agent: *\nContent-Signal: search=no, ai-train=no'))
  assert.ok(!ok('User-agent: *\nCrawl-delay: 15'))
  assert.ok(!ok('User-agent: *\nAllow: /\nUser-agent: Other\nUser-agent: Career-Ops-Map\nDisallow: /'))
  assert.ok(!ok('User-agent: career-ops-map\nAllow: /\nUser-agent: career-ops-map\nDisallow: /acme$'))
  assert.ok(!ok('Disallow: /\nUser-agent: Other\nAllow: /acme'))
})

test('Greenhouse EU needs actual European posting addresses even when the API answers',{skip:!root},async()=>{
  const tenant={...candidate,region:'eu'}
  const eu='https://job-boards.eu.greenhouse.io/acme'
  for(const [site,expected] of [[eu,1],[board,0],[null,0]]){
    const jobs=site?[{id:123,title:'Engineer',absolute_url:site+'/jobs/123',
      location:{name:'Madrid'},content:'',first_published:'2026-01-01T00:00:00Z'}]:[]
    const transport=async url=>url.endsWith('robots.txt')?{status:404,headers:{},body:Buffer.alloc(0)}:
      {status:200,headers:{'content-type':'application/json'},body:Buffer.from(JSON.stringify({jobs}))}
    const read=await registryReader(root,{request:requestFor().request,transport})
    const result=await read(eu,tenant)
    if(expected){
      assert.equal(result?.cards.length,expected)
      assert.equal(result.cards[0].source.region,'eu')
    }else assert.equal(result,null)
  }
})

test('a job board introduction belongs to the employer without granting a website identity',async()=>{
  const text='Example builds rail services for passengers and businesses.'
  const body='<script>Example is unrelated to these jobs and this board.</script>'+
    '<p hidden>Example has a different slogan which belongs elsewhere.</p>'+
    '<div><p><strong>Example</strong> builds rail services for passengers and businesses.</p></div>'+
    '<section>Apply now for the latest positions</section>'
  const board=requestFor({name:'Example',content:body})
  assert.deepEqual(await greenhouseProfile('acme',board),
    {name:'Example',domain:null,id:null,image:null,intro:text})
  assert.equal(board.calls.length,2)
  for(const content of ['<iframe src="https://invalid.example/"></iframe>',17,{},null,'Our mission','Example is hiring specialists and engineers for our new store.',
    'Example provides fast service. Contact us at abc@example.test.',text.replace('Example','ExampleX'),text.repeat(600)]){
    const row=await greenhouseProfile('acme',requestFor({name:'Example',content}))
    assert.equal(row.name,'Example')
    assert.equal(row.intro,undefined)
  }
})

test('a withheld tenant cannot trigger an ATS read or an artwork lookup',{skip:!root},async()=>{
  for(const status of ['registered','retired','stopped','review']){
    let probes=0,checks=0
    const deny=()=>{probes++;throw Error('unexpected provider call')}
    const eligibility={status:async url=>{checks++;assert.equal(url,board);return status}}
    const read=await registryReader(root,{request:deny,transport:deny,eligibility})
    assert.equal(await read(board,candidate),null)
    assert.equal(await read.profile({url:board,key:'synthetic'},candidate),null)
    assert.equal(probes,0)
    assert.equal(checks,2)
  }
})

import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {companyRoutes} from '../intake/http.mjs'
import {boardProfile,employerProfile} from '../intake/reader.mjs'

const ticket='a'.repeat(32)
const submit='/map/intake/submit',progress='/map/intake/progress'
const site='https://map.example'
const json={'content-type':'application/json',origin:site,'sec-fetch-site':'same-origin'}
const payload={boards:['https://example.com/']}

function api(){
  const calls=[]
  const serve=companyRoutes({
    submit(url){calls.push(url);return {ticket,state:'queued'}},
    status(key,retry){calls.push([key,retry]);return key===ticket?{ticket,state:'review'}:null},
    icon:id=>id==='a'.repeat(24)?Buffer.from('local webp'):null
  },{site,client:()=>1})
  async function send(url,obj,headers=json,method='POST'){
    const req=Readable.from([Buffer.from(JSON.stringify(obj||{}))])
    Object.assign(req,{headers,method,url})
    const res={
      headers:{},
      setHeader(k,v){this.headers[k]=v},
      writeHead(status,h){this.status=status;Object.assign(this.headers,h)},
      end(bytes){this.bytes=bytes}
    }
    await serve(req,res)
    return res
  }
  return {calls,send}
}

test('receipt actions are same-origin, bounded and never shared by a cache',async()=>{
  const {calls,send}=api()
  for(const [req,status] of [
    [[submit,payload,{...json,origin:'https://other.example'}],403],
    [[submit,payload,{...json,'sec-fetch-site':'cross-site'}],403],
    [[submit,payload,{...json,'content-type':'text/plain'}],415],
    [[progress,{ticket},json,'GET'],405],
    [[submit,{boards:['x'.repeat(2048)]}],413],
    [[progress+'?ticket='+ticket,{ticket}],404],
    [[submit,{boards:['https://example.com/?token=some-data']}],400],
    [[submit,{...payload,profile:'unrelated data'}],400],
    [[progress,{ticket:'too short'}],400],[[progress,{ticket,retry:'1'}],400]
  ])assert.equal((await send(...req)).status,status)
  assert.deepEqual(calls,[])
  const a=await send(submit,payload)
  assert.equal(a.status,202)
  assert.equal(JSON.parse(a.bytes).results[0].progress.ticket,ticket)
  const b=await send(progress,{ticket,retry:true})
  assert.equal(b.status,200)
  assert.equal(b.headers['Cache-Control'],'private, no-store')
  assert.deepEqual(calls,[payload.boards[0],[ticket,true]])
  assert.equal((await send(progress,{ticket:'b'.repeat(32)})).status,404)
  const image='/map/intake/'+'a'.repeat(24)+'.webp'
  const tile=await send(image,null,{},'GET')
  assert.equal(tile.headers['Content-Type'],'image/webp')
  assert.ok(tile.headers['Cache-Control'].includes('immutable'))
  assert.equal((await send(image,null,{},'HEAD')).bytes,undefined)
  assert.equal((await send(image+'?x=1',null,{},'GET')).status,404)
  assert.equal((await send(image,null,{},'POST')).status,405)
})

test('retries consume the submission allowance and status checks remain available',async()=>{
  const {send}=api()
  for(let i=0;i<10;i++)assert.equal((await send('/api/v1/companies',payload)).status,202)
  const refused=await send(progress,{ticket,retry:true})
  assert.equal(refused.status,429)
  assert.ok(+refused.headers['Retry-After']>0)
  assert.equal((await send(progress,{ticket})).status,200)
})

const organization={hostedJobsPageSlug:'Example',name:'Example',allowJobPostIndexing:true,isDemoOrg:false,
  publicWebsite:'https://www.example.com/jobs',organizationId:'fixture',theme:{logoSquareImageUrl:'an image'}}
const html=(changes={})=>'<script>window.__appData = '+JSON.stringify({organization:{...organization,...changes}})+';</script>'
test('employer metadata is plain data scoped to one public tenant',()=>{
  assert.deepEqual(boardProfile(html(),'Example'),{name:'Example',domain:'example.com',id:'fixture',image:'an image'})
  for(const changes of [{hostedJobsPageSlug:'Other'},{isDemoOrg:true},{allowJobPostIndexing:false},{name:'<b>Wrong</b>'}])
    assert.equal(boardProfile(html(changes),'Example'),null)
  assert.equal(boardProfile('<script>window.__appData = (() => {throw Error()})()</script>','Example'),null)
  assert.equal(boardProfile(' '.repeat(524289),'Example'),null)
})

test('a submitted host is never the fetch destination for the employer profile',async()=>{
  const calls=[]
  const request=async(url,options)=>{
    calls.push(url)
    assert.equal(options.redirect,'error')
    assert.equal(options.credentials,'omit')
    if(url.endsWith('/robots.txt'))return new Response('User-agent: *\nDisallow: /Private')
    return new Response(html(),{headers:{'Content-Type':'text/html'}})
  }
  const host='https://jobs.ashbyhq.com'
  assert.equal(await employerProfile(host+'.example.com/Example',{request}),null)
  assert.equal(await employerProfile(host+'/Example/123',{request}),null)
  assert.equal(await employerProfile(host+'/Private',{request}),null)
  assert.deepEqual(calls,[host+'/robots.txt'])
  const profile=await employerProfile(host+'/Example',{request})
  assert.equal(profile.domain,'example.com')
  assert.deepEqual(calls.slice(1),[host+'/robots.txt',host+'/Example'])
})

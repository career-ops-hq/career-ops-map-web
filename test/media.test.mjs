// Use a small synthetic byte sequence. No commercial recording, browser,
// shared cache, project credentials or network connection is required.
import test from 'node:test'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {checkRecording} from '../deploy/origin/verify-audio.mjs'
import assert from 'node:assert/strict'
import {sendAudio} from '../media.mjs'
const file=Buffer.from('0123456789abcdefghij')
const key='a'.repeat(24)
function serve({range,method='GET',validator,versioned=true,ext='webm'}={}){
  const headers={}
  const res={statusCode:200,
    setHeader(name,value){headers[name.toLowerCase()]=String(value)},
    writeHead(status,extra){
      this.statusCode=status
      for(const [k,v] of Object.entries(extra))this.setHeader(k,v)
    },
    end(data){this.bytes=data||Buffer.alloc(0)}
  }
  sendAudio({method,headers:{range,'if-range':validator}},res,ext,file,versioned?key:null)
  assert.equal(headers['vercel-cdn-cache-control'],'no-store')
  assert.equal(headers['cdn-cache-control'],'no-store')
  assert.equal(headers['accept-ranges'],'bytes')
  assert(!headers['content-encoding'])
  assert(!headers['cache-control'].includes('public'))
  return {status:res.statusCode,headers,text:res.bytes.toString()}
}

test('the first range, resume, tail probe and full audio can share a URL',()=>{
  for(const ext of ['webm','m4a']){
    for(const [range,text,span] of [['bytes=0-1','01','0-1'],['bytes=4-8','45678','4-8'],
      ['bytes=-3','hij','17-19'],['bytes=18-','ij','18-19'],['bytes=18-99','ij','18-19']]){
      const r=serve({range,ext})
      assert.equal(r.text,text)
      assert.equal(r.status,206)
      assert.equal(r.headers['content-type'],ext==='webm'?'audio/webm':'audio/mp4')
      assert.equal(r.headers['content-range'],'bytes '+span+'/20')
      assert.equal(r.headers['content-length'],String(text.length))
      assert.equal(r.headers.etag,'"'+key+'"')
      assert.equal(r.headers['cache-control'],'private, max-age=31536000, immutable')
    }
    const full=serve({ext})
    assert.equal(full.status,200)
    assert.equal(full.headers['content-range'],undefined)
    assert.equal(full.text,file.toString())
  }
})

test('HEAD and mismatched validators describe the full file',()=>{
  const head=serve({method:'HEAD',range:'bytes=0-1'})
  assert.equal(head.status,200)
  assert.equal(head.text,'')
  assert.equal(head.headers['content-length'],'20')
  const range='bytes=1-3'
  assert.equal(serve({range,validator:'"'+key+'"'}).text,'123')
  assert.equal(serve({range,validator:'"old"'}).text,file.toString())
  const local=serve({range,validator:'"old"',versioned:false})
  assert.equal(local.headers.etag,undefined)
  assert.equal(local.headers['cache-control'],'private, max-age=86400')
  assert.equal(local.status,200)
})

test('an unsatisfiable range never becomes a reusable recording',()=>{
  for(const range of ['bytes=20-','bytes=8-5','bytes=-0','bytes=-','bytes=0-1,4-6']){
    const r=serve({range})
    assert.equal(r.status,416)
    assert.equal(r.headers['content-range'],'bytes */20')
    assert.equal(r.headers['cache-control'],'no-store')
    assert.equal(r.text,'')
  }
})

test('the public check detects a proxy replaying the initial range',async()=>{
  const body=Buffer.alloc(16384)
  for(let i=0;i<body.length;i++)body[i]=i%251
  const hash=createHash('sha256').update(body).digest('hex').slice(0,24)
  const path='/map-assets/'+hash+'-map-ambient-loop.webm'
  async function read(url,{range}={}){
    assert.equal(url,path)
    if(!range)return {bytes:body,h:new Headers()}
    const [start,end]={'bytes=0-1':[0,1],'bytes=8192-8291':[8192,8291],'bytes=-64':[16320,16383]}[range]
    const h=new Headers({'Content-Range':'bytes '+start+'-'+end+'/'+body.length})
    return {bytes:body.subarray(start,end+1),h}
  }
  assert.equal(await checkRecording(path,read),body.length)
  const stuck=await read(path,{range:'bytes=0-1'})
  await assert.rejects(checkRecording(path,(url,opts)=>opts?.range?stuck:read(url)),/bytes=8192-8291/)
  await assert.rejects(checkRecording(path,()=>stuck),/Partial response to a full GET/)
})

test('only non-media assets opt into external rewrite caching',()=>{
  const routes=fileURLToPath(new URL('../deploy/origin/routes.mjs',import.meta.url))
  const rules=JSON.parse(execFileSync(process.execPath,[routes,'https://transport.example.invalid']))
  const prefix='/map-assets/:file'
  for(const path of ['/map','/map/companies','/map/company/:slug','/map-version.json']){
    assert.deepEqual(rules.headers.filter(r=>r.source===path).flatMap(r=>r.headers),[
      {key:'x-vercel-enable-rewrite-caching',value:'0'}
    ])
  }
  for(const path of ['/map','/map/:path*','/map-version.json'])assert(rules.rewrites.some(r=>r.source===path))
  const assetRules=rules.headers.filter(r=>r.source.startsWith(prefix))
  // Match each generated file expression against typical production names.
  // A catch-all rule would enable the cache even if no-store was also set.
  function matching(file){
    return assetRules.filter(({source})=>new RegExp('^'+(source.slice(prefix.length)||'.*')+"$").test(file))
      .flatMap(rule=>rule.headers.map(h=>h.key+'='+h.value)).sort()
  }
  for(const ext of ['webm','m4a'])assert.deepEqual(matching(key+'-map-ambient-loop.'+ext),
    ['CDN-Cache-Control=no-store','Vercel-CDN-Cache-Control=no-store'])
  for(const ext of ['js','css','woff2','png'])assert.deepEqual(matching(key+'-map.'+ext),
    ['x-vercel-enable-rewrite-caching=1'])
  assert(rules.rewrites.some(r=>r.source===prefix))
})

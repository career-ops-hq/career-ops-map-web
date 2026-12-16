// Check the public URL after an external rewrite or a cache rule changes.
// An origin test alone cannot detect an intermediary replaying a cached 206.
// No credentials, disk writes, job searches or third-party requests.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {pathToFileURL} from 'node:url'

const digest=data=>createHash('sha256').update(data).digest('hex').slice(0,24)

// Fetch without a cache buster. All requests for one recording must have
// the same cache key for this check to catch a stale or partial response.
export async function checkRecording(path,read){
  const hash=path.match(/^\/map-assets\/([a-f0-9]{24})-map-ambient-loop\.(webm|m4a)$/)?.[1]
  assert(hash,'Expected a versioned map recording')
  const complete=await read(path)
  assert.equal(complete.h.get('content-range'),null,'Partial response to a full GET')
  const file=complete.bytes,n=file.length
  assert(n>8192&&digest(file)===hash,'Unexpected recording for '+path)
  const middle=Math.floor(n/2)
  // Probe the start, seek to a disjoint window, then request the last bytes
  // with a suffix range. The player's first two bytes alone can look valid.
  for(const [range,start,end] of [
    ['bytes=0-1',0,1],
    ['bytes='+middle+'-'+(middle+99),middle,middle+99],
    ['bytes=-64',n-64,n-1]
  ]){
    const part=await read(path,{range,status:206})
    assert.equal(part.h.get('content-range'),'bytes '+start+'-'+end+'/'+n,range)
    assert(file.subarray(start,end+1).equals(part.bytes),'Incorrect recording bytes for '+range)
  }
  const after=await read(path)
  assert.equal(after.h.get('content-range'),null)
  assert(file.equals(after.bytes),'A range request changed a subsequent full GET')
  return n
}

async function verify(site){
  assert(new URL(site).origin===site&&site.startsWith('https://'),'Use an HTTPS origin without a path')
  async function read(path,{range,status=200}={}){
    const headers={'DNT':'1','Sec-GPC':'1'}
    if(range)headers.Range=range
    const response=await fetch(site+path,{headers,redirect:'error',signal:AbortSignal.timeout(20000)})
    assert.equal(response.status,status,path+' '+(range||'full GET'))
    return {h:response.headers,bytes:Buffer.from(await response.arrayBuffer())}
  }
  // Resolve the filenames from this release. The public source can run the
  // check without bundling the licensed tracks or pinning their digests.
  const home=(await read('/map')).bytes.toString()
  const scripts=new Set(home.match(/\/map-assets\/[a-f0-9]{24}-[\w.-]+\.js\b/g))
  let source=home
  for(const script of scripts)source+='\n'+(await read(script)).bytes.toString()
  for(const ext of ['webm','m4a']){
    const path=source.match(new RegExp('/map-assets/[a-f0-9]{24}-map-ambient-loop\\.'+ext))?.[0]
    assert(path,'No '+ext+' recording in the release')
    console.log(ext,await checkRecording(path,read),'bytes verified through the website')
  }
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)await verify(process.argv[2])

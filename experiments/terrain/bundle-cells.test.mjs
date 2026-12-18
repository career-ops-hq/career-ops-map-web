import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,readFileSync as read,writeFileSync as write,rmSync} from 'node:fs'
import {gzipSync,gunzipSync} from 'node:zlib'
import {bundleCells} from './build/bundle-cells.mjs'
import renderer from './paint.js'

const {batches,unpack,decode}=renderer()
const square=['10-500-400','10-501-400','10-500-401','10-501-401']
test('every subset of visible, uncached tiles is fetched exactly once',()=>{
  const keys=[...square,'10-499-400','10-499-401','10-502-400','10-503-400','9-250-200']
  for(let subset=0;subset<1<<keys.length;subset++){
    const requested=keys.filter((_,i)=>subset&(1<<i))
    const plan=batches(requested,true)
    assert.deepEqual(plan.flatMap(group=>group.keys).sort(),[...requested].sort())
    assert(plan.length<=requested.length)
    assert.equal(batches(requested,false).length,requested.length)
  }
  assert.deepEqual(batches(keys,true).map(x=>x.name),[
    'q-10-500-400','h-10-502-400','v-10-499-400','9-250-200'
  ])
})

test('the offline exporter, worker and legacy share renderer decode identical content',t=>{
  const root=mkdtempSync(join(tmpdir(),'map-pack-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const out=join(root,'new')
  write(join(root,'index.json'),JSON.stringify({
    path:'/map-urban/1234abcd/',countries:['GB'],grids:{10:[[500,400,501,401,'GB']]}
  }))
  for(const [i,key] of square.entries()){
    const name=Buffer.from('Río '+i)
    const raw=Buffer.from([0,3,i,i,5,name.length,...name])
    write(join(root,key),gzipSync(raw))
  }
  const manifest=bundleCells(root,out)
  assert.equal(manifest.groups,5)
  assert.notEqual(manifest.path,'/map-urban/1234abcd/')
  assert.equal(JSON.parse(read(join(out,'index.json'))).blocks,1)
  for(let set=1;set<16;set++){
    const subset=square.filter((_,i)=>set&(1<<i))
    for(const {keys,name} of batches(subset,true)){
      const data=gunzipSync(read(join(out,name)))
      assert.deepEqual(unpack(keys,data),keys.map(key=>decode(key,gunzipSync(read(join(root,key))))))
      if(keys.length>1){
        assert.throws(()=>unpack(keys,data.subarray(0,data.length-1)))
        assert.throws(()=>unpack(keys,Buffer.concat([data,Buffer.of(1)])))
        assert.throws(()=>unpack(keys,Buffer.of(255,255,255,255)))
      }
    }
  }
  assert.throws(()=>bundleCells(root,out))
})

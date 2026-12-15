// Local development should never require a VPN. An operator can still opt
// into the current machine's private interface in server.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import {previewAddress,previewOrigin} from '../preview-address.mjs'

test('local preview can start and validate its own URLs without tunnel discovery',async()=>{
  assert.deepEqual(await previewAddress(3299,false),{listen:'127.0.0.1',name:'localhost'})
  for(const hostname of ['127.0.0.1','localhost']){
    const url='http://'+hostname+':3299'
    assert.equal(await previewOrigin(url+'/map#explore'),url)
  }
  for(const url of ['http://example.org:3299','http://name@127.0.0.1:3299','http://localhost','https://127.0.0.1:3299'])
    await assert.rejects(previewOrigin(url),/private preview/)
})
